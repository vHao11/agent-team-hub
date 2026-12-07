/** 在临时演示空间验证并行模板、创建和跨步骤回退的真实页面。 */
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const python = process.env.TEAMHUB_TEST_PYTHON || (process.platform === 'win32' ? path.join(root, '.venv', 'Scripts', 'python.exe') : 'python');
const entry = process.env.TEAMHUB_PLAYWRIGHT_ENTRY || path.join(root, 'web', 'node_modules', 'playwright', 'index.mjs');
const chrome = process.env.TEAMHUB_CHROME;
const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'teamhub-parallel-ui-'));
if (!(await fs.realpath(dir)).startsWith((await fs.realpath(os.tmpdir())) + path.sep)) throw new Error('演示空间不在系统临时目录。');
const port = await new Promise((resolve, reject) => {
  const server = net.createServer(); server.once('error', reject);
  server.listen(0, '127.0.0.1', () => { const value = server.address().port; server.close(() => resolve(value)); });
});
const base = `http://127.0.0.1:${port}`;
const allowed = new Set(['path', 'home', 'userprofile', 'systemroot', 'windir', 'comspec', 'pathext', 'temp', 'tmp', 'tmpdir', 'lang']);
const childEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => allowed.has(key.toLowerCase())));
const pythonPath = [path.join(root, 'server'), process.env.TEAMHUB_TEST_PYTHONPATH].filter(Boolean).join(path.delimiter);
const hub = spawn(python, ['-m', 'teamhub', 'serve', '--demo', '--host', '127.0.0.1', '--port', String(port), '--data-dir', path.join(dir, 'hub')], {
  cwd: root, env: { ...childEnv, PYTHONPATH: pythonPath, PYTHONUTF8: '1' }, windowsHide: true, stdio: 'ignore',
});
let browser;
try {
  for (let i = 0; i < 100; i++) {
    if (hub.exitCode !== null) throw new Error('隔离 Hub 启动失败。');
    try { if ((await fetch(`${base}/api/v1/health`)).ok) break; } catch { /* 等待服务。 */ }
    if (i === 99) throw new Error('隔离 Hub 健康检查超时。');
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  const { chromium } = await import(pathToFileURL(entry).href);
  browser = await chromium.launch({ ...(chrome ? { executablePath: chrome } : {}), headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  const pipelineReads = [];
  let templateReads = 0;
  page.on('request', request => {
    if (request.method() !== 'GET') return;
    const url = new URL(request.url());
    if (url.pathname === '/api/v1/pipelines') pipelineReads.push(url.searchParams);
    if (url.pathname === '/api/v1/workflow-templates') templateReads++;
  });
  let expected503s = 0;
  let observedExpected503s = 0;
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => {
    if (!['error', 'warning'].includes(message.type())) return;
    if (message.text().includes('status of 503') && observedExpected503s < expected503s) { observedExpected503s++; return; }
    errors.push(message.text());
  });
  await page.goto(`${base}/#pipelines`);
  assert.match(await page.title(), /Team Hub/);
  assert.equal(await page.locator('vite-error-overlay').count(), 0);
  await page.getByText('还没有流水线任务', { exact: true }).waitFor();
  assert.ok(pipelineReads.some(query => query.get('view') === 'summary' && query.get('offset') === '0'));
  assert.equal(templateReads, 0);
  await page.route('**/api/v1/workflow-templates', route => route.fulfill({ json: { items: [] } }), { times: 1 });
  await page.getByRole('button', { name: '创建流水线', exact: true }).first().click();
  await page.getByRole('button', { name: '前往流水线模板' }).click();
  assert.ok(templateReads > 0);
  await page.getByRole('heading', { name: '流水线模板', exact: true }).waitFor();
  await page.getByRole('button', { name: '新建模板' }).first().click();
  let dialog = page.getByRole('dialog');
  await dialog.getByLabel('模板名称').fill('【系统测试】并行模板');
  await dialog.getByLabel('步骤名称').fill('分支 A');
  await dialog.getByLabel('验收标准').fill('验证分支 A');
  assert.equal(await dialog.getByLabel('跟随承接团队工具集').isChecked(), true);
  await dialog.getByLabel('指定固定版本').check();
  await dialog.getByLabel('选择工具', { exact: true }).selectOption({ label: '接口变更影响分析' });
  const pinnedCapabilityId = await dialog.getByLabel('选择工具', { exact: true }).inputValue();
  await dialog.getByLabel('选择工具版本').selectOption('0.1.0');
  await dialog.getByRole('button', { name: '添加或更新工具' }).click();
  await dialog.locator('.capability-pins').getByText('接口变更影响分析').waitFor();
  await page.screenshot({ path: path.join(dir, 'capability-desktop.png'), fullPage: true });
  await dialog.getByRole('button', { name: '添加并行步骤' }).click();
  await dialog.getByLabel('步骤名称').fill('分支 B');
  await dialog.getByLabel('验收标准').fill('验证分支 B');
  await dialog.getByLabel('指定固定版本').check();
  await dialog.getByText('当前未指定工具。').waitFor();
  await dialog.getByRole('button', { name: '添加后续步骤' }).click();
  await dialog.getByLabel('步骤名称').fill('汇合');
  await dialog.getByLabel('验收标准').fill('验证汇合');
  await dialog.getByRole('checkbox', { name: '分支 A' }).check();
  await dialog.getByRole('button', { name: '上移当前步骤' }).click();
  assert.equal(await dialog.getByRole('checkbox', { name: '分支 B' }).isChecked(), true);
  await dialog.getByRole('button', { name: '下移当前步骤' }).click();
  await dialog.locator('.builder-step-choice').first().click();
  assert.equal(await dialog.getByRole('checkbox', { name: '汇合' }).isDisabled(), true);
  await dialog.locator('.builder-step-choice').last().click();
  await page.screenshot({ path: path.join(dir, 'template-desktop.png'), fullPage: true });
  await dialog.getByRole('button', { name: '保存草稿' }).click();
  const card = page.locator('.workflow-card').filter({ hasText: '【系统测试】并行模板' });
  await card.getByRole('button', { name: '编辑草稿' }).click();
  dialog = page.getByRole('dialog');
  await dialog.locator('.capability-pins').getByText('接口变更影响分析').waitFor();
  await dialog.getByLabel('跟随承接团队工具集').check();
  await dialog.getByLabel('指定固定版本').check();
  await dialog.locator('.capability-pins').getByText('接口变更影响分析').waitFor();
  await dialog.getByRole('button', { name: '保存草稿' }).click();
  await card.getByRole('button', { name: '发布版本' }).click();
  await page.evaluate(async id => {
    const headers = { Authorization: `Bearer ${sessionStorage.getItem('teamhub.session.v1')}` };
    const original = await fetch(`/api/v1/capabilities/${id}/releases/0.1.0`, { headers });
    if (!original.ok) throw new Error('无法读取固定能力测试版本。');
    const release = await original.json();
    const published = await fetch(`/api/v1/capabilities/${id}/releases`, {
      method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ operation_id: crypto.randomUUID(), version: '0.2.0',
        manifest: { ...release.manifest, version: '0.2.0' }, files: release.files }),
    });
    if (!published.ok) throw new Error('无法发布用于验证固定版本的新版本。');
  }, pinnedCapabilityId);
  await card.getByText('已发布版本').click();
  await card.getByRole('button', { name: '按此创建流水线' }).click();
  dialog = page.getByRole('dialog');
  await dialog.getByText('交付要求').first().click();
  await dialog.getByText('验收标准：验证分支 A').waitFor();
  await dialog.getByText('步骤工具：接口变更影响分析 v0.1.0').waitFor();
  await dialog.getByText('交付要求').first().click();
  await dialog.getByLabel('任务名称').fill('【系统测试】并行流程');
  await dialog.getByRole('button', { name: '下一步' }).click();
  await dialog.getByLabel('承接团队（团队）').selectOption('team-clearing');
  await dialog.getByLabel('验收人（验收人）').selectOption('u-lin');
  await dialog.getByLabel('分支 A处理人（可选）').selectOption('u-chen');
  await dialog.getByLabel('验收人（验收人）').selectOption('u-xu');
  assert.equal(await dialog.getByLabel('分支 A处理人（可选）').inputValue(), 'u-chen');
  await dialog.getByLabel('验收人（验收人）').selectOption('u-chen');
  assert.equal(await dialog.getByLabel('分支 A处理人（可选）').inputValue(), '');
  await dialog.getByLabel('验收人（验收人）').selectOption('u-lin');
  await dialog.getByLabel('分支 A处理人（可选）').selectOption('u-chen');
  await page.screenshot({ path: path.join(dir, 'wizard-desktop.png'), fullPage: true });
  await dialog.getByRole('button', { name: '创建流水线' }).click();
  dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: '启动流水线' }).click();
  await dialog.getByText('待接单').first().waitFor();
  const readPipelines = () => page.evaluate(async () => {
    const result = await fetch('/api/v1/pipelines', { headers: { Authorization: `Bearer ${sessionStorage.getItem('teamhub.session.v1')}` } });
    if (!result.ok) throw new Error('无法读取演示流水线。');
    return (await result.json()).items;
  });
  const before = (await readPipelines()).find(value => value.pipeline.title === '【系统测试】并行流程');
  assert.deepEqual(before.steps.map(step => step.state), ['awaiting_accept', 'awaiting_accept', 'waiting']);
  assert.deepEqual(before.steps[0].definition.capabilities, [{ capability_id: pinnedCapabilityId, version: '0.1.0' }]);
  assert.deepEqual(before.steps[0].capability_releases.map(value => [value.capability_id, value.version]), [[pinnedCapabilityId, '0.1.0']]);
  assert.deepEqual(before.steps[1].definition.capabilities, []);
  assert.deepEqual(before.steps[1].capability_releases, []);
  assert.equal(before.steps[2].definition.capabilities, null);
  const member = await browser.newContext();
  try {
    await member.addInitScript(() => sessionStorage.setItem('teamhub.session.v1', 'demo-chen'));
    const memberPage = await member.newPage();
    await memberPage.goto(`${base}/#mine`);
    const itemRow = memberPage.getByRole('row').filter({ hasText: '【系统测试】并行流程 · 分支 A' });
    await itemRow.getByText('待我接收', { exact: true }).waitFor();
    await itemRow.locator('.assignee').filter({ hasText: '陈悦（待接收）' }).waitFor();
    await memberPage.getByRole('tab', { name: '负责或待接收', exact: true }).click();
    await itemRow.getByText('待我接收', { exact: true }).waitFor();
  } finally {
    await member.close();
  }
  await dialog.getByRole('button', { name: '回退到此步骤' }).first().click();
  dialog = page.getByRole('dialog');
  await dialog.getByLabel('回退原因').fill('合成回退验证');
  await dialog.getByRole('button', { name: '确认回退' }).click();
  await page.getByText('步骤已回退，受影响的历史材料已保留。').waitFor();
  const after = (await readPipelines()).find(value => value.pipeline.id === before.pipeline.id);
  assert.notEqual(after.steps[0].item.id, before.steps[0].item.id);
  assert.equal(after.steps[1].item.id, before.steps[1].item.id);
  assert.equal(after.pipeline.generation, before.pipeline.generation + 1);

  // A legacy serial draft uses implicit previous-step dependencies. Reordering must preserve them.
  const legacyId = await page.evaluate(async () => {
    const response = await fetch('/api/v1/workflow-templates', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sessionStorage.getItem('teamhub.session.v1')}` },
      body: JSON.stringify({ operation_id: crypto.randomUUID(), name: '【系统测试】旧版串行模板', description: '', definition: {
        roles: [{ key: 'team', label: '团队', kind: 'team' }, { key: 'review', label: '验收', kind: 'reviewer' }],
        steps: ['a', 'b'].map(key => ({ key, name: `旧步骤 ${key}`, description: '', team_role: 'team', reviewer_role: 'review', acceptance_spec: ['完成'], required_artifact_kinds: ['document'], capabilities: null })),
      } }),
    });
    if (!response.ok) throw new Error('无法创建旧版模板测试数据。');
    return (await response.json()).id;
  });
  await dialog.getByRole('button', { name: '关闭对话框' }).click();
  await page.getByRole('button', { name: '流水线模板' }).click();
  const legacyCard = page.locator('.workflow-card').filter({ hasText: '【系统测试】旧版串行模板' });
  await legacyCard.getByRole('button', { name: '编辑草稿' }).click();
  dialog = page.getByRole('dialog');
  await dialog.locator('.builder-step-choice').last().click();
  await dialog.getByRole('button', { name: '上移当前步骤' }).click();
  await dialog.getByRole('button', { name: '保存草稿' }).click();
  await dialog.waitFor({ state: 'hidden' });
  const legacy = await page.evaluate(async id => {
    const response = await fetch(`/api/v1/workflow-templates/${id}`, { headers: { Authorization: `Bearer ${sessionStorage.getItem('teamhub.session.v1')}` } });
    if (!response.ok) throw new Error('无法读取旧版模板测试数据。');
    return response.json();
  }, legacyId);
  assert.deepEqual(legacy.draft.steps.map(step => [step.key, step.depends_on]), [['b', ['a']], ['a', []]]);

  await page.route('**/api/v1/workflow-templates/*/validate', async route => {
    expected503s++;
    await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: { message: '校验服务暂时不可用', code: 'temporary_failure' } }) });
  });
  await page.getByRole('button', { name: '新建模板' }).first().click();
  dialog = page.getByRole('dialog');
  await dialog.getByLabel('模板名称').fill('【系统测试】发布失败后保留草稿');
  await dialog.getByRole('button', { name: '保存并发布' }).click();
  await dialog.getByText('草稿已保存，但发布未完成：校验服务暂时不可用').waitFor();
  await dialog.getByRole('button', { name: '取消' }).click();
  await page.locator('.workflow-card').filter({ hasText: '【系统测试】发布失败后保留草稿' }).waitFor();
  await page.unroute('**/api/v1/workflow-templates/*/validate');

  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: '新建模板' }).first().click();
  dialog = page.getByRole('dialog');
  await dialog.getByLabel('指定固定版本').check();
  assert.equal(await dialog.locator('.builder-scroll').evaluate(element => element.scrollWidth <= element.clientWidth), true);
  assert.equal(await dialog.locator('.builder-footer').evaluate(element => Array.from(element.querySelectorAll('button')).every(button => {
    const rect = button.getBoundingClientRect();
    return button.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2));
  })), true);
  await page.screenshot({ path: path.join(dir, 'template-mobile.png'), fullPage: true });
  await dialog.getByRole('button', { name: '取消' }).click();

  // Open the wizard while its template request is still in flight.
  await page.route('**/api/v1/workflow-templates', async route => {
    await new Promise(resolve => setTimeout(resolve, 800));
    await route.continue();
  });
  await page.goto(`${base}/#pipelines`);
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.getByRole('button', { name: '创建流水线', exact: true }).first().click();
  dialog = page.getByRole('dialog');
  await dialog.getByRole('heading', { name: '选择流水线模板' }).waitFor();
  assert.equal(await dialog.locator('.wizard-version[aria-pressed="true"]').count(), 1);
  await dialog.getByRole('button', { name: /【系统测试】并行模板/ }).click();
  await dialog.getByRole('button', { name: '下一步' }).click();
  await dialog.getByLabel('任务名称').fill('移动端布局验证');
  await dialog.getByRole('button', { name: '下一步' }).click();
  assert.equal(await dialog.locator('.builder-scroll').evaluate(element => element.scrollWidth <= element.clientWidth), true);
  await page.screenshot({ path: path.join(dir, 'wizard-mobile.png'), fullPage: true });
  await dialog.getByRole('button', { name: '取消' }).click();
  const internalProject = await page.evaluate(async () => {
    const response = await fetch('/api/v1/projects', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sessionStorage.getItem('teamhub.session.v1')}` },
      body: JSON.stringify({ operation_id: crypto.randomUUID(), name: '【系统测试】组内项目', scope: 'internal' }),
    });
    if (!response.ok) throw new Error('无法创建组内项目测试数据。');
    return response.json();
  });
  await page.unroute('**/api/v1/workflow-templates');
  let failTemplateRequest = true;
  await page.route('**/api/v1/workflow-templates', async route => {
    if (!failTemplateRequest) return route.continue();
    failTemplateRequest = false;
    expected503s++;
    await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: { message: '模板暂时不可用', code: 'temporary_failure' } }) });
  });
  await page.reload();
  await page.getByRole('button', { name: '创建流水线', exact: true }).first().click();
  dialog = page.getByRole('dialog');
  await dialog.getByText('模板暂时不可用').waitFor();
  await dialog.getByRole('button', { name: '重试加载' }).click();
  await dialog.getByRole('heading', { name: '选择流水线模板' }).waitFor();
  await dialog.getByRole('button', { name: /【系统测试】并行模板/ }).click();
  await dialog.getByRole('button', { name: '下一步' }).click();
  await dialog.getByLabel('任务名称').fill('【系统测试】组内流程');
  await dialog.getByLabel('协作项目').selectOption(internalProject.id);
  await dialog.getByRole('button', { name: '下一步' }).click();
  assert.equal(await dialog.getByLabel('承接团队（团队）').inputValue(), 'team-trading');
  assert.equal(await dialog.getByLabel('承接团队（团队）').isDisabled(), true);
  await dialog.getByLabel('验收人（验收人）').selectOption('u-xu');
  await dialog.getByRole('button', { name: '创建流水线', exact: true }).click();
  await page.getByText('流水线草稿已创建，请核对后启动。').waitFor();
  dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: '关闭对话框' }).click();
  await page.evaluate(async ({ template_version_id, role_bindings }) => {
    const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${sessionStorage.getItem('teamhub.session.v1')}` };
    for (let index = 0; index < 20; index++) {
      const response = await fetch('/api/v1/pipelines', {
        method: 'POST', headers,
        body: JSON.stringify({ operation_id: crypto.randomUUID(), title: `分页验证 ${index}`,
          project_id: 'proj-interface', template_version_id, role_bindings }),
      });
      if (!response.ok) throw new Error('无法创建流水线分页测试数据。');
    }
  }, before.pipeline);
  await page.getByRole('button', { name: '刷新流水线' }).click();
  await page.getByText('显示 1–20 项，共 22 项').waitFor();
  assert.equal(await page.locator('.pipeline-card').count(), 20);
  const pager = page.getByRole('navigation', { name: '流水线分页' });
  await pager.getByRole('button', { name: '下一页' }).click();
  await page.getByText('显示 21–22 项，共 22 项').waitFor();
  assert.equal(await page.locator('.pipeline-card').count(), 2);
  assert.ok(pipelineReads.some(query => query.get('view') === 'summary' && query.get('offset') === '20'));
  await pager.getByRole('button', { name: '上一页' }).click();
  await page.getByText('显示 1–20 项，共 22 项').waitFor();
  const demoProcess = await promisify(execFile)(process.execPath, [
    path.join(root, 'examples', 'cross-team-rework.mjs'), '--url', base, '--python', python, '--output', path.join(dir, 'reports'),
  ], { cwd: root, windowsHide: true });
  const demo = JSON.parse(demoProcess.stdout);
  const qa = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  try {
    await qa.addInitScript(() => sessionStorage.setItem('teamhub.session.v1', 'demo-xu'));
    const qaPage = await qa.newPage();
    qaPage.on('pageerror', error => errors.push(error.message));
    qaPage.on('console', message => { if (['error', 'warning'].includes(message.type())) errors.push(message.text()); });
    await qaPage.goto(`${base}/#pipelines`);
    const card = qaPage.locator('.pipeline-card').filter({ hasText: demo.pipeline_title });
    await card.getByRole('button', { name: '查看详情' }).click();
    await qaPage.getByRole('button', { name: new RegExp(demo.item_number + ' · 打开事项') }).click();
    const detail = qaPage.getByRole('dialog');
    await detail.getByRole('tab', { name: '交付与验收' }).click();
    const deliveries = detail.locator('.delivery-entry');
    for (const [index, round] of demo.rounds.entries()) {
      const delivery = deliveries.filter({ has: qaPage.getByRole('heading', { name: new RegExp(`第 ${index + 1} 次交付`) }) });
      await delivery.getByRole('button', { name: /regression-report\.json/ }).waitFor();
      await delivery.locator('summary').click();
      const report = JSON.parse(await delivery.locator('.report-preview pre').innerText());
      assert.equal(report.attempt_id, round.attempt_id);
      if (index === 0) {
        await delivery.locator('.review-note').getByText(demo.feedback, { exact: true }).waitFor();
        assert.equal(report.reconnect_evidence, undefined);
      } else {
        await delivery.getByText('最新交付').waitFor();
        await delivery.locator('.review-note').getByText('验收通过', { exact: true }).waitFor();
        assert.ok(JSON.stringify(report.review_feedback).includes(demo.feedback));
        assert.ok(report.reconnect_evidence.length > 0);
      }
    }
    await qaPage.screenshot({ path: path.join(dir, 'rework-reports.png') });
    await qaPage.setViewportSize({ width: 390, height: 844 });
    assert.equal(await qaPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  } finally {
    await qa.close();
  }
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ result: 'passed', parallel_template: true, pipeline_creation: true, rollback: true,
    independent_branch_preserved: true, legacy_reorder_preserved: true, async_template_selection: true,
    internal_project: true, template_load_retry: true, draft_preserved_on_publish_error: true,
    fixed_capabilities: true, empty_capabilities: true, team_toolset_default: true,
    personal_pending_step: true, pipeline_summary_paging: true, delayed_template_fetch: true, rework_reports_read_by_qa: true,
    browser_errors: errors.length, evidence: dir }));
} finally {
  await browser?.close();
  hub.kill();
}
