/** Called by verify-dsh-host.py inside its temporary, isolated environment. */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const require = createRequire(path.join(process.env.DSH_SMOKE_RUNTIME_DIR, 'package.json'));
const { runProfile } = await import(pathToFileURL(require.resolve('@deepseek-ai/dsh/profile-boot')));
const dshRequire = createRequire(path.join(process.env.DSH_SMOKE_RUNTIME_DIR, 'node_modules/@deepseek-ai/dsh/package.json'));
const { createLaunchEnvironmentSnapshot } = await import(pathToFileURL(dshRequire.resolve('@deepseek-ai/dsh-launch-environment')));

const environment = createLaunchEnvironmentSnapshot([{ source: 'process', values: { ...process.env } }]);
const runtime = await runProfile({
  environment, profile: 'web', patchFiles: [],
  args: ['--host', '127.0.0.1', '--port', process.env.DSH_SMOKE_PORT, '--no-open'],
});
try {
  const names = runtime.ctx.tools.definitions().map(tool => tool.name).filter(name => name.startsWith('teamhub_'));
  assert.equal(names.length, 27);
  assert.equal(new Set(names).size, 27);
  assert.ok(names.includes('teamhub_pipeline_automation'));
  assert.ok(names.includes('teamhub_pipeline_rollback'));
  assert.ok(names.includes('teamhub_ledger_decline'));
  assert.ok(names.includes('teamhub_ledger_reassign'));
  const status = JSON.parse(await runtime.ctx.tools.get('teamhub_status').execute({}));
  assert.equal(status.context.me.id, 'u-lin');
  assert.ok(status.client_instance_id);
  assert.equal(status.adapters.boards.length, 1);
  assert.equal(status.adapters.boards[0].name, 'dsh-todo-kanban');
  assert.equal(status.adapters.boards[0].available, false);
  assert.deepEqual(status.adapters.executors, []);
  assert.equal(Object.hasOwn(status, 'host_validation'), false);
  const contract = JSON.parse(await runtime.ctx.tools.get('teamhub_integration_contract').execute({}));
  assert.equal(contract.local_adapter_protocol.version, 1);
  const catalog = JSON.parse(await runtime.ctx.tools.get('teamhub_catalog_search').execute({ kind: 'script' }));
  assert.equal(catalog.items.length, 1);
  const item = JSON.parse(await runtime.ctx.tools.get('teamhub_ledger_create').execute({ operation_id: 'host-create-ordinary',
    data_json: JSON.stringify({ title: '隔离宿主重新指派验证', project_id: 'proj-interface', target_team_id: 'team-trading',
      assignee_id: 'u-lin', acceptance_spec: ['检查重新指派'] }) }));
  const declined = JSON.parse(await runtime.ctx.tools.get('teamhub_ledger_decline').execute({ work_item_id: item.id,
    operation_id: 'host-decline-ordinary', expected_version: item.version, reason: '需要另一团队处理' }));
  const reassigned = JSON.parse(await runtime.ctx.tools.get('teamhub_ledger_reassign').execute({ work_item_id: item.id,
    operation_id: 'host-reassign-ordinary', expected_version: declined.version, target_team_id: 'team-clearing', assignee_id: 'u-chen' }));
  assert.equal(reassigned.pending_target_team_id, 'team-clearing');
  assert.equal(reassigned.requested_assignee_id, 'u-chen');
  console.log('TEAMHUB_HOST_SMOKE=' + JSON.stringify({
    boot: 'passed', registered_tools: names.length,
    status_identity: status.context.me.id, catalog_scripts: catalog.items.length,
    adapter_boards: status.adapters.boards.length, adapter_executors: status.adapters.executors.length,
    ordinary_item_reassignment: 'passed', model_calls: 0,
  }));
} finally {
  await runtime.shutdown.shutdown(0);
}
