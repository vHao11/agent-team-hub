import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const read = async relative => JSON.parse(await readFile(new URL(relative, import.meta.url), 'utf8'));

test('both DSH bundle manifests declare every verified 0.2.2 release', async () => {
  const supported = ['0.2.2-rc.1', '0.2.2-rc.2', '0.2.2-rc.3', '0.2.2-rc.4', '0.2.2-rc.5'];
  const list = value => value.split('||').map(entry => entry.trim());
  const plugin = await read('../package.json');
  const panel = await read('../../dsh-web-panel/package.json');
  assert.deepEqual(list(plugin.engines.dsh), supported);
  assert.deepEqual(list(panel.engines.dsh), supported);
  assert.deepEqual(list(plugin.peerDependencies['@deepseek-ai/dsh-tools']), supported);
  assert.equal(plugin.devDependencies['@deepseek-ai/dsh-tools'], supported.at(-1));
});
