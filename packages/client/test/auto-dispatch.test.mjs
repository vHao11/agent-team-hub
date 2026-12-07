import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AutoDispatcher } from '../src/auto-dispatch.mjs';

async function fixture(t) {
  const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'teamhub-auto-'));
  assert.ok(path.resolve(stateDir).startsWith(path.resolve(os.tmpdir()) + path.sep));
  t.after(() => fs.rm(stateDir, { recursive: true, force: true }));
  const actor = { id: 'worker-1', team_id: 'team-1' };
  const item = { id: 'item-1', status: 'open', pending_target_team_id: 'team-1', assignee_id: null, version: 1 };
  const context = { current: true, pipeline_id: 'pipe-1', pipeline_status: 'active', attempt_id: 'attempt-1', generation: 1, requested_assignee_id: actor.id };
  const view = { pipeline: { status: 'active' }, steps: [{ step_key: 'build', item, attempt: { id: context.attempt_id } }] };
  const runs = [], calls = { start: 0, accept: 0, reconcile: 0, cancel: 0 };
  let loseStart = false;
  const client = { base: 'http://hub.test/api/v1', async bootstrap() { return { me: actor }; },
    async getPipeline() { return structuredClone(view); },
    async getItem() { return { item: structuredClone(item), pipeline_context: structuredClone(context), runs: structuredClone(runs) }; },
    async command(id, action, data) {
      assert.equal(id, item.id); assert.equal(action, 'accept'); assert.equal(data.pipeline_attempt_id, context.attempt_id);
      calls.accept++; item.status = 'accepted'; item.assignee_id = actor.id; item.pending_target_team_id = null; item.version++;
    } };
  const bridge = { stateDir, registry: { executors: new Map() }, async instance() { return 'machine-1'; },
    async requireAdapter() { return {}; },
    async start(id, data) {
      calls.start++; assert.equal(id, item.id); assert.equal(data.pipeline_attempt_id, context.attempt_id);
      const run = { id: `run-${calls.start}`, dispatch_id: `dispatch-${calls.start}`, requested_by: actor.id, client_instance_id: 'machine-1',
        pipeline_attempt_id: context.attempt_id, status: loseStart ? 'unknown' : 'running' };
      runs.push(run); if (loseStart) throw Object.assign(new Error('response lost'), { code: 'LAUNCH_UNCERTAIN' });
      return { run };
    },
    async reconcile() { calls.reconcile++; },
    async cancel() { calls.cancel++; return { confirmed: false }; } };
  return { actor, item, context, view, runs, calls, client, bridge, auto: new AutoDispatcher(client, bridge),
    loseStart() { loseStart = true; } };
}

function advanceAttempt(f) {
  f.context.attempt_id = 'attempt-2';
  f.view.steps[0].attempt = { id: f.context.attempt_id };
  f.item.version++;
}

test('auto execution accepts only the designated member and starts once across ticks and restarts', async t => {
  const f = await fixture(t);
  await f.auto.enable({ pipeline_id: 'pipe-1', adapter: 'executor', workspace_ref: '/workspace', auto_accept: true });
  await f.auto.tick(); await f.auto.tick();
  assert.equal(f.calls.accept, 1); assert.equal(f.calls.start, 1); assert.equal(f.calls.reconcile, 1);
  f.runs[0].status = 'succeeded';
  const restarted = new AutoDispatcher(f.client, f.bridge);
  await restarted.tick();
  assert.equal(f.calls.start, 1);
  assert.equal((await restarted.disable('pipe-1')).removed, true);
});

test('automatic dispatch resumes an enabled policy after a coalesced retry', { timeout: 10000 }, async t => {
  const f = await fixture(t);
  await f.auto.enable({ pipeline_id: 'pipe-1', adapter: 'executor', workspace_ref: '/workspace', auto_accept: true });
  const firstStarted = Promise.withResolvers(), retryStarted = Promise.withResolvers();
  const disconnect = Promise.withResolvers(), reconnect = Promise.withResolvers();
  let checks = 0;
  f.client.bootstrap = async () => {
    if (++checks === 1) {
      firstStarted.resolve();
      await disconnect.promise;
      throw Object.assign(new Error('Hub unavailable'), { code: 'NETWORK_ERROR' });
    }
    retryStarted.resolve();
    await reconnect.promise;
    return { me: f.actor };
  };

  f.auto.scheduleTick();
  await firstStarted.promise;
  const current = f.auto.tick();
  const failure = assert.rejects(current, { code: 'NETWORK_ERROR' });
  for (let interval = 0; interval < 4; interval++) f.auto.scheduleTick();
  assert.equal(f.auto.tick(), current);
  assert.equal(checks, 1);
  assert.equal(f.calls.start, 0);
  disconnect.resolve();
  await failure;
  assert.equal(f.auto.lastResult.state, 'degraded');
  await retryStarted.promise;
  const recovered = f.auto.tick();
  reconnect.resolve();
  assert.equal((await recovered)[0].steps[0].action, 'started');
  assert.equal(f.auto.lastResult.state, 'running');
  assert.equal(checks, 2);
  assert.equal(f.calls.accept, 1);
  assert.equal(f.calls.start, 1);
});

test('unknown launch is not replayed and cancellation is sent at most once', async t => {
  const f = await fixture(t); f.loseStart();
  await f.auto.enable({ pipeline_id: 'pipe-1', adapter: 'executor', workspace_ref: '/workspace', auto_accept: true });
  assert.equal((await f.auto.tick())[0].ok, false);
  await f.auto.tick();
  assert.equal(f.calls.start, 1);
  f.runs[0].status = 'cancel_requested';
  await f.auto.tick();
  await new AutoDispatcher(f.client, f.bridge).tick();
  assert.equal(f.calls.cancel, 1);
});

test('cancellation of a previous attempt stays pending across dispatcher restarts', async t => {
  const f = await fixture(t);
  await f.auto.enable({ pipeline_id: 'pipe-1', adapter: 'executor', workspace_ref: '/workspace', auto_accept: true });
  await f.auto.tick();
  advanceAttempt(f);
  const previous = f.runs[0];
  previous.status = 'cancel_requested';

  const [pending] = await f.auto.tick();
  assert.equal(pending.ok, false);
  assert.deepEqual(pending.steps.find(step => step.error === 'ACTIVE_RUN_EXISTS'), {
    step: 'build', action: 'start_pending', error: 'ACTIVE_RUN_EXISTS',
    run_id: previous.id, dispatch_id: previous.dispatch_id,
  });
  await new AutoDispatcher(f.client, f.bridge).tick();
  assert.deepEqual(f.calls, { accept: 1, start: 1, reconcile: 2, cancel: 1 });
  assert.equal(previous.status, 'cancel_requested');
});

test('a previous run from another client blocks the new attempt without touching the host', async t => {
  const f = await fixture(t);
  await f.auto.enable({ pipeline_id: 'pipe-1', adapter: 'executor', workspace_ref: '/workspace', auto_accept: true });
  await f.auto.tick();
  advanceAttempt(f);
  const previous = f.runs[0];
  previous.client_instance_id = 'machine-2';
  previous.status = 'cancel_requested';
  const [pending] = await f.auto.tick();
  assert.equal(pending.steps[0].run_id, previous.id);
  assert.equal(pending.steps[0].error, 'ACTIVE_RUN_EXISTS');
  assert.deepEqual(f.calls, { accept: 1, start: 1, reconcile: 0, cancel: 0 });
});

test('the dispatcher sees a pause that happens while reconciling a previous attempt', async t => {
  const f = await fixture(t);
  await f.auto.enable({ pipeline_id: 'pipe-1', adapter: 'executor', workspace_ref: '/workspace', auto_accept: true });
  await f.auto.tick();
  advanceAttempt(f);
  f.bridge.reconcile = async dispatchId => {
    assert.equal(dispatchId, f.runs[0].dispatch_id);
    f.calls.reconcile++;
    f.runs[0].status = 'succeeded';
    f.context.pipeline_status = 'paused';
  };

  await f.auto.tick();
  assert.equal(f.calls.reconcile, 1);
  assert.equal(f.calls.start, 1);
});

test('unassigned or paused steps do not launch', async t => {
  const f = await fixture(t);
  f.context.requested_assignee_id = 'another-member';
  await f.auto.enable({ pipeline_id: 'pipe-1', adapter: 'executor', workspace_ref: '/workspace', auto_accept: true });
  await f.auto.tick();
  assert.equal(f.calls.accept, 0); assert.equal(f.calls.start, 0);
  f.item.status = 'accepted'; f.item.assignee_id = f.actor.id; f.item.pending_target_team_id = null;
  f.view.pipeline.status = f.context.pipeline_status = 'paused';
  await f.auto.tick();
  assert.equal(f.calls.start, 0);
});
