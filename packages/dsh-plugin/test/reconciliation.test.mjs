import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const entry = process.env.TEAMHUB_PACKED_DSH
  ? pathToFileURL(process.env.TEAMHUB_PACKED_DSH)
  : new URL('../lib/index.mjs', import.meta.url);
const { Config, apply } = await import(entry);

test('DSH coalesces four timer ticks during an outage and manual tools share the current result',
  { timeout: 10000 }, async t => {
    const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'teamhub-dsh-reconcile-'));
    assert.equal(path.dirname(path.resolve(stateDir)), path.resolve(os.tmpdir()));
    t.after(() => fs.rm(stateDir, { recursive: true, force: true }));
    const tokenFile = path.join(stateDir, 'token.txt');
    await fs.writeFile(tokenFile, 'synthetic-token');
    const firstStarted = Promise.withResolvers(), reconnectStarted = Promise.withResolvers();
    const disconnect = Promise.withResolvers(), reconnect = Promise.withResolvers();
    let requests = 0;
    t.mock.method(globalThis, 'fetch', async url => {
      assert.equal(url.pathname, '/api/v1/bootstrap');
      const number = ++requests;
      if (number <= 2) {
        if (number === 2) firstStarted.resolve();
        await disconnect.promise;
        throw new Error('Hub unavailable');
      }
      if (number === 4) reconnectStarted.resolve();
      await reconnect.promise;
      return Response.json({ me: { id: 'member', team_id: 'team' } });
    });

    let timer;
    const timerId = Symbol('DSH reconciliation interval');
    t.mock.method(globalThis, 'setInterval', (callback, delay) => {
      assert.equal(delay, 5000);
      timer = callback;
      return timerId;
    });
    t.mock.method(globalThis, 'clearInterval', handle => {
      assert.equal(handle, timerId);
      timer = undefined;
    });

    const tools = new Map(), disposers = [], boardHealth = [];
    const board = { apiVersion: 1, async ensureLinkedCard() {}, async setSyncStatus(state) { boardHealth.push(state); } };
    apply({
      tools: { register(tool) { tools.set(tool.name, tool); } },
      get: name => name === 'todoKanbanHub' ? board : undefined,
      effect(register) { disposers.unshift(register()); },
    }, Config({ stateDir, tokenFile, tokenEnv: 'TEAMHUB_TEST_COALESCED_RECONCILIATION', boardSyncSeconds: 5 }));
    const manual = () => [
      tools.get('teamhub_pipeline_sync').execute({}),
      tools.get('teamhub_pipeline_automation').execute({ action: 'tick' }),
    ];
    try {
      await firstStarted.promise;
      for (let interval = 0; interval < 4; interval++) timer();
      const failures = manual().map(result => assert.rejects(result, { code: 'NETWORK_ERROR' }));
      assert.equal(requests, 2);
      disconnect.resolve();
      await Promise.all(failures);
      await reconnectStarted.promise;
      assert.deepEqual(boardHealth, ['offline']);

      const recovered = Promise.all(manual());
      reconnect.resolve();
      assert.deepEqual((await recovered).map(JSON.parse), [[], []]);
      assert.equal(requests, 4);
      assert.deepEqual(boardHealth, ['offline', 'idle']);
    } finally {
      disconnect.resolve();
      reconnect.resolve();
      for (const dispose of disposers) dispose?.();
    }
    assert.equal(timer, undefined);
  });
