// Run against a demo Hub. Each invocation creates an independent pipeline and evidence directory.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { AdapterRegistry, LocalBridge } from '../packages/client/src/bridge.mjs';
import { HubClient, operationId } from '../packages/client/src/index.mjs';

const execute = promisify(execFile);
const templateName = '跨组联调：清算日志回归';
const reportName = 'regression-report.json';
const bundledScript = fileURLToPath(new URL('../server/teamhub/sample_content/log-summary/summarize.py', import.meta.url));
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

async function resolvePython(explicit) {
  if (explicit) return explicit;
  // The sample needs only the standard library. Reuse the checkout's Python if available.
  const config = await fs.readFile(new URL('../.venv/pyvenv.cfg', import.meta.url), 'utf8').catch(() => '');
  const home = /^home\s*=\s*(.+)$/m.exec(config)?.[1].trim();
  const binary = process.platform === 'win32' ? 'python.exe' : 'python3';
  if (home) {
    const installed = path.join(home, binary);
    if (await fs.stat(installed).then(info => info.isFile(), () => false)) return installed;
  }
  return binary;
}

// A deterministic executor for this sample. Its only task input comes from LocalBridge.start.
async function writeReport(python, { run_id, workspace_ref, installed_capabilities, input_snapshot }) {
  const capability = installed_capabilities.find(item => item.slug === 'clearing/log-summary' && item.version === '0.1.0');
  assert.equal(capability?.entry, 'summarize.py', '模板应固定联调日志摘要脚本 0.1.0');
  const script = path.join(capability.directory, 'summarize.py');
  const localSource = await fs.readFile(bundledScript, 'utf8');
  const installedSource = await fs.readFile(script, 'utf8');
  assert.equal(installedSource.replaceAll('\r\n', '\n'), localSource.replaceAll('\r\n', '\n'), '脚本与随项目提供的示例内容不符');
  const sample = path.join(capability.directory, 'sample.jsonl');
  const { stdout } = await execute(python, ['-I', '-X', 'utf8', script, '--file', sample], { windowsHide: true });
  const report = { attempt_id: input_snapshot.pipeline_attempt_id, run_id, log_summary: JSON.parse(stdout) };
  if (input_snapshot.review_feedback) {
    report.review_feedback = input_snapshot.review_feedback;
    assert.match(report.review_feedback.reason, /reconnect/i, '此示例执行器只处理重连日志补证');
    const lines = (await fs.readFile(sample, 'utf8')).split(/\r?\n/);
    report.reconnect_evidence = lines.flatMap((line, index) => {
      if (!line.trim()) return [];
      const entry = JSON.parse(line);
      return entry.event === 'reconnect' ? [{ line: index + 1, event: entry.event, level: entry.level }] : [];
    });
  }
  await fs.writeFile(path.join(workspace_ref, run_id + '.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  return report.review_feedback ? '已按 QA 意见补充重连日志行。' : '已生成日志摘要。';
}

function logRegressionExecutor(python) {
  const results = new Map();
  return {
    async probe() { return { available: true, kind: 'executor', canInstallCapabilities: true }; },
    async start(input) {
      try {
        results.set(input.run_id, { status: 'succeeded', summary: await writeReport(python, input) });
      } catch (error) {
        results.set(input.run_id, { status: 'failed', summary: error.message.slice(0, 1000) });
      }
      return { run_id: input.run_id, status: 'running' };
    },
    async getStatus(handle) { return results.get(handle.run_id) ?? { status: 'unknown' }; },
  };
}

function currentInput(detail) {
  return { expected_version: detail.item.version, pipeline_attempt_id: detail.pipeline_context.attempt_id,
    pipeline_generation: detail.pipeline_context.generation };
}

async function openReport(qa, delivery, sha256) {
  const attachment = delivery.artifacts.find(item => item.kind === 'report' && item.label === reportName);
  assert.ok(attachment?.url.startsWith('artifact://'), '交付必须带本轮上传的报告');
  const id = attachment.url.slice('artifact://'.length);
  const response = await qa.fetch(qa.base + '/artifacts/' + encodeURIComponent(id), {
    headers: { Authorization: 'Bearer ' + qa.token }, redirect: 'error', signal: AbortSignal.timeout(20000),
  });
  assert.equal(response.status, 200, 'QA 读取报告失败');
  const bytes = Buffer.from(await response.arrayBuffer());
  assert.equal(digest(bytes), sha256, 'QA 读取的报告与上传内容不符');
  return { bytes, report: JSON.parse(bytes.toString('utf8')) };
}

async function runDemo({ url, python: explicitPython, output }) {
  const lead = new HubClient({ url, token: 'demo-lin' });
  assert.equal((await lead.request('GET', '/health')).demo_mode, true, '请指定演示模式的 Hub');
  const clearing = new HubClient({ url, token: 'demo-chen' });
  const qa = new HubClient({ url, token: 'demo-xu' });
  const catalog = await lead.request('GET', '/workflow-templates');
  const candidates = catalog.items.flatMap(template => template.versions).filter(v => {
    const [step] = v.definition.steps;
    return v.version === 1 && v.definition.name === templateName && v.definition.steps.length === 1
      && step.key === 'log_regression' && step.team_role === 'clearing' && step.reviewer_role === 'qa_reviewer';
  });
  assert.equal(candidates.length, 1, '演示 Hub 应有一份与内置清算日志回归流程匹配的首版模板');
  const [version] = candidates;
  // Surface a missing interpreter before creating business records.
  const python = await resolvePython(explicitPython);
  await execute(python, ['--version'], { windowsHide: true });
  await fs.mkdir(output, { recursive: true });
  const directory = await fs.mkdtemp(path.join(path.resolve(output), 'teamhub-rework-'));
  const registry = new AdapterRegistry();
  const adapter = 'demo-log-regression';
  registry.registerExecutor(adapter, logRegressionExecutor(python));
  const bridge = new LocalBridge(clearing, { registry, stateDir: directory });
  const title = '清算联调 · 退回重做 ' + path.basename(directory).slice(-6);
  const draft = await lead.request('POST', '/pipelines', { operation_id: operationId(), title,
    project_id: 'proj-interface', template_version_id: version.id,
    role_bindings: { clearing: 'team-clearing', qa_reviewer: 'u-xu' }, assignees: { log_regression: 'u-chen' } });
  const pipelineId = draft.pipeline.id;
  const started = await lead.request('POST', '/pipelines/' + pipelineId + '/start',
    { operation_id: operationId(), expected_version: draft.pipeline.version });
  const itemId = started.steps[0].item.id;
  await clearing.command(itemId, 'accept', currentInput(await clearing.getItem(itemId)));
  await clearing.command(itemId, 'start', currentInput(await clearing.getItem(itemId)));
  const feedback = '请补充 reconnect 事件对应的样例日志行号和级别，便于 QA 核对重连告警。';
  const rounds = [];
  let firstReview;
  for (const ordinal of [1, 2]) {
    const before = await clearing.getItem(itemId);
    const { run } = await bridge.start(itemId, { adapter, workspace_ref: directory, ...currentInput(before) });
    const execution = (await bridge.reconcile(run.dispatch_id)).run;
    assert.equal(execution.status, 'succeeded', execution.result_summary);
    const bytes = await fs.readFile(path.join(directory, run.id + '.json'));
    const attachment = await clearing.uploadArtifact(new Blob([bytes], { type: 'application/json' }), reportName);
    const active = await clearing.getItem(itemId);
    const delivery = await clearing.submitDelivery(itemId, { ...currentInput(active), spec_revision: active.item.spec_revision,
      summary: '第 ' + ordinal + ' 轮清算日志回归报告', run_ids: [run.id],
      artifacts: [{ label: reportName, kind: 'report', url: attachment.url }] });
    const awaiting = await qa.getItem(itemId);
    assert.equal(awaiting.item.current_delivery_id, delivery.id);
    const current = awaiting.deliveries.find(record => record.id === awaiting.item.current_delivery_id);
    const opened = await openReport(qa, current, attachment.sha256);
    assert.equal(opened.report.attempt_id, before.pipeline_context.attempt_id);
    assert.equal(opened.report.run_id, run.id);
    assert.equal(opened.report.log_summary.events.reconnect, 1);
    if (ordinal === 1) {
      assert.equal(opened.report.review_feedback, undefined);
      assert.equal(opened.report.reconnect_evidence, undefined);
    } else {
      assert.deepEqual(opened.report.review_feedback, { review_id: firstReview.id, delivery_id: rounds[0].delivery_id,
        reviewer_id: firstReview.reviewer_id, reason: feedback, source_attempt_id: rounds[0].attempt_id });
      assert.deepEqual(opened.report.reconnect_evidence, [{ line: 3, event: 'reconnect', level: 'WARN' }]);
    }
    const reportPath = path.join(directory, 'round-' + ordinal, reportName);
    await fs.mkdir(path.dirname(reportPath));
    await fs.writeFile(reportPath, opened.bytes, { flag: 'wx' });
    rounds.push({ attempt_id: opened.report.attempt_id, run_id: run.id, delivery_id: delivery.id,
      artifact_id: attachment.id, sha256: attachment.sha256, report_path: reportPath });
    await qa.reviewDelivery(delivery.id, { ...currentInput(awaiting), decision: ordinal === 1 ? 'request_changes' : 'approve',
      reason: ordinal === 1 ? feedback : '已核对本轮附件，行号、事件和级别与样例一致。' });
    if (ordinal === 1) firstReview = (await qa.getItem(itemId)).reviews.find(review => review.delivery_id === delivery.id);
  }
  const [completed, history] = await Promise.all([qa.getPipeline(pipelineId), qa.getItem(itemId)]);
  assert.equal(completed.pipeline.status, 'completed');
  assert.equal(history.item.current_delivery_id, rounds[1].delivery_id);
  assert.notEqual(rounds[0].attempt_id, rounds[1].attempt_id);
  assert.notEqual(rounds[0].artifact_id, rounds[1].artifact_id);
  for (const [i, round] of rounds.entries()) {
    assert.ok(completed.steps[0].attempts.some(attempt => attempt.id === round.attempt_id && attempt.ordinal === i + 1));
    const delivery = history.deliveries.find(record => record.id === round.delivery_id);
    assert.equal(delivery.pipeline_attempt_id, round.attempt_id);
    assert.deepEqual(delivery.run_ids, [round.run_id]);
    const review = history.reviews.find(record => record.delivery_id === delivery.id);
    assert.equal(review.reviewer_id, 'u-xu');
    assert.equal(review.decision, i === 0 ? 'request_changes' : 'approve');
    if (i === 0) assert.equal(review.reason, feedback);
    await openReport(qa, delivery, round.sha256);
  }
  return { pipeline_id: pipelineId, pipeline_title: title, item_id: itemId, item_number: history.item.number, feedback, rounds };
}

const { values } = parseArgs({ options: {
  url: { type: 'string', default: 'http://127.0.0.1:8765' },
  python: { type: 'string' },
  output: { type: 'string', default: os.tmpdir() },
} });
try { console.log(JSON.stringify(await runDemo(values), null, 2)); }
catch (error) { console.error(error.message); process.exitCode = 1; }
