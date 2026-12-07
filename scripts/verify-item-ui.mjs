import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const python = process.env.TEAMHUB_TEST_PYTHON || (process.platform === 'win32' ? path.join(root, '.venv', 'Scripts', 'python.exe') : 'python');
const entry = process.env.TEAMHUB_PLAYWRIGHT_ENTRY || path.join(root, 'web', 'node_modules', 'playwright', 'index.mjs');
const chrome = process.env.TEAMHUB_CHROME;
const evidence = await fs.mkdtemp(path.join(os.tmpdir(), 'teamhub-item-ui-'));
const port = await new Promise((resolve, reject) => {
  const listener = net.createServer();
  listener.once('error', reject);
  listener.listen(0, '127.0.0.1', () => { const value = listener.address().port; listener.close(() => resolve(value)); });
});
const origin = `http://127.0.0.1:${port}`;
const allowed = new Set(['path', 'home', 'userprofile', 'systemroot', 'windir', 'comspec', 'pathext', 'temp', 'tmp', 'tmpdir', 'lang']);
const childEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => allowed.has(key.toLowerCase())));
const serverCode = `
import sys, threading, uvicorn
from teamhub.app import create_app
server = uvicorn.Server(uvicorn.Config(create_app(sys.argv[1], demo=True), host='127.0.0.1', port=int(sys.argv[2]), log_level='warning'))
def wait_for_stop():
    sys.stdin.buffer.read(1)
    server.should_exit = True
threading.Thread(target=wait_for_stop, daemon=True).start()
server.run()
`;
const hub = spawn(python, ['-u', '-c', serverCode, path.join(evidence, 'hub'), String(port)], {
  cwd: root, env: { ...childEnv, PYTHONPATH: path.join(root, 'server'), PYTHONUTF8: '1' }, windowsHide: true,
  stdio: ['pipe', 'ignore', 'pipe'],
});
let serverErrors = '';
hub.stderr.on('data', chunk => { serverErrors += chunk.toString(); });
const title = `截图粘贴验证 ${Date.now()}`;
const errors = [];
let browser;
let releaseFirst;
let releaseFailed;
let releaseSuccess;
let firstSeen;
const firstRequest = new Promise(resolve => { firstSeen = resolve; });
const holdFirst = new Promise(resolve => { releaseFirst = resolve; });
let uploads = 0;
async function within(promise, label) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${label}超时`)), 10000); })]);
  } finally { clearTimeout(timer); }
}
try {
  for (let index = 0; index < 100; index += 1) {
    if (hub.exitCode !== null) throw new Error(`隔离服务启动失败：${serverErrors}`);
    try { if ((await fetch(`${origin}/api/v1/health`)).ok) break; } catch { /* 等待服务启动。 */ }
    if (index === 99) throw new Error(`隔离服务健康检查超时：${serverErrors}`);
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  const { chromium } = await import(pathToFileURL(entry).href);
  browser = await chromium.launch({ headless: true, ...(chrome ? { executablePath: chrome } : {}) });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (['error', 'warning'].includes(message.type())) errors.push(message.text()); });
  await page.goto(origin, { waitUntil: 'networkidle' });
  assert.match(await page.title(), /Team Hub/);
  assert.equal(await page.getByRole('heading', { name: '跨组台账' }).count(), 1);
  assert.equal(await page.locator('vite-error-overlay').count(), 0);
  const testScreenshot = await page.screenshot();
  const screenshotBase64 = testScreenshot.toString('base64');
  await page.getByRole('button', { name: '发起事项' }).click();
  const create = page.getByRole('dialog', { name: '发起协作事项' });
  await create.getByLabel('事项标题', { exact: false }).fill(title);
  await create.getByLabel('验收标准', { exact: false }).fill('核对截图原材料');
  await create.getByLabel('指定执行人', { exact: false }).selectOption('u-chen');
  const description = create.getByLabel('背景与目标', { exact: false });
  await description.fill('这是验证截图粘贴的原始说明。');
  await description.focus();
  await page.evaluate(async () => navigator.clipboard.writeText(' 文字粘贴正常'));
  await page.keyboard.press('Control+End');
  await page.keyboard.press('Control+V');
  assert.equal(await description.inputValue(), '这是验证截图粘贴的原始说明。 文字粘贴正常');
  await page.evaluate(async base64 => {
    const binary = atob(base64);
    const data = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) data[index] = binary.charCodeAt(index);
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': new Blob([data], { type: 'image/png' }) })]);
    window.testPasteEvents = [];
    document.addEventListener('paste', event => {
      const images = Array.from(event.clipboardData?.items || []).filter(item => item.kind === 'file' && item.type.startsWith('image/'));
      if (images.length) window.testPasteEvents.push({ trusted: event.isTrusted, count: images.length });
    }, true);
  }, screenshotBase64);
  await page.route('**/api/v1/artifacts', async route => {
    uploads += 1;
    if (uploads === 1) { firstSeen(); await holdFirst; }
    await route.continue();
  });
  await description.focus();
  await page.keyboard.press('Control+V');
  await within(firstRequest, '首次截图上传');
  await create.getByText('正在上传…').waitFor();
  await create.getByRole('status').filter({ hasText: '正在上传截图或附件' }).waitFor();
  await page.keyboard.press('Control+V');
  await page.waitForFunction(() => document.querySelectorAll('.artifact-row').length === 1, null, { timeout: 10000 });
  assert.equal(await create.getByRole('button', { name: '发起事项' }).isDisabled(), true);
  releaseFirst();
  await page.waitForFunction(() => document.querySelectorAll('.artifact-row').length === 2, null, { timeout: 15000 });
  await create.getByRole('status').filter({ hasText: '已添加 2 份原材料' }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.testPasteEvents), [{ trusted: true, count: 1 }, { trusted: true, count: 1 }]);
  assert.equal(await description.inputValue(), '这是验证截图粘贴的原始说明。 文字粘贴正常');
  await page.screenshot({ path: `${evidence}/paste-form.png` });
  await create.getByRole('button', { name: '发起事项' }).click();
  const detail = page.getByRole('dialog', { name: title });
  await detail.locator('.attachment-list button').first().waitFor();
  assert.equal(await detail.locator('.attachment-list button').count(), 2);
  assert.equal(await detail.locator('.status').innerText(), '待接单');
  const listResponse = await context.request.get(`${origin}/api/v1/work-items`, { params: { q: title }, headers: { Authorization: 'Bearer demo-lin' } });
  const item = (await listResponse.json()).items.find(entry => entry.title === title);
  assert.equal(item.input_artifacts.length, 2);
  const artifactResponse = await context.request.get(`${origin}/api/v1/artifacts/${item.input_artifacts[0].url.slice(11)}`, { headers: { Authorization: 'Bearer demo-lin' } });
  const uploadedScreenshot = await artifactResponse.body();
  assert.equal(uploadedScreenshot.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.ok(uploadedScreenshot.length > 100);
  const pixelsMatch = await page.evaluate(async ({ original, uploaded }) => {
    async function pixels(base64) {
      const bytes = Uint8Array.from(atob(base64), char => char.charCodeAt(0));
      const image = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
      const canvas = new OffscreenCanvas(image.width, image.height);
      const context = canvas.getContext('2d');
      context.drawImage(image, 0, 0);
      return { width: image.width, height: image.height, data: context.getImageData(0, 0, image.width, image.height).data };
    }
    const left = await pixels(original), right = await pixels(uploaded);
    if (left.width !== right.width || left.height !== right.height || left.data.length !== right.data.length) return false;
    return left.data.every((value, index) => value === right.data[index]);
  }, { original: screenshotBase64, uploaded: uploadedScreenshot.toString('base64') });
  assert.equal(pixelsMatch, true);
  const downloaded = page.waitForEvent('download');
  await detail.locator('.attachment-list button').first().click();
  const download = await downloaded;
  assert.deepEqual(await fs.readFile(await download.path()), uploadedScreenshot);
  await page.evaluate(() => sessionStorage.setItem('teamhub.session.v1', 'demo-chen'));
  await page.goto(`${origin}/#mine`, { waitUntil: 'networkidle' });
  await page.reload({ waitUntil: 'networkidle' });
  await page.getByRole('button', { name: title }).click();
  const memberDetail = page.getByRole('dialog', { name: title });
  await memberDetail.getByRole('button', { name: '退回请求' }).click();
  const decline = page.getByRole('dialog', { name: '退回协作请求' });
  await decline.getByLabel('原因说明', { exact: false }).fill('请补充完整的原始截图');
  await decline.getByRole('button', { name: '退回协作请求' }).click();
  await memberDetail.getByText('请补充完整的原始截图').waitFor();
  assert.equal(await memberDetail.locator('.status').innerText(), '已退回');
  assert.equal(await memberDetail.getByRole('heading', { name: '退回原因' }).count(), 1);
  await page.screenshot({ path: `${evidence}/declined-detail.png` });
  await page.evaluate(() => sessionStorage.setItem('teamhub.session.v1', 'demo-lin'));
  await page.goto(`${origin}/#ledger`, { waitUntil: 'networkidle' });
  await page.reload({ waitUntil: 'networkidle' });
  const row = page.getByRole('row').filter({ hasText: title });
  assert.equal(await row.locator('.status').innerText(), '已退回');
  await row.getByRole('button', { name: title }).click();
  const requesterDetail = page.getByRole('dialog', { name: title });
  await requesterDetail.getByRole('button', { name: '重新指派' }).waitFor();

  const dependentTitle = `${title} 的后续事项`;
  const createDependent = await context.request.post(`${origin}/api/v1/work-items`, { headers: { Authorization: 'Bearer demo-lin' }, data: {
    operation_id: crypto.randomUUID(), title: dependentTitle, project_id: 'proj-interface', target_team_id: 'team-clearing', acceptance_spec: ['完成后续事项'],
  }});
  assert.equal(createDependent.ok(), true);
  const dependent = await createDependent.json();
  const addDependency = await context.request.post(`${origin}/api/v1/work-items/${dependent.id}/dependencies`, { headers: { Authorization: 'Bearer demo-lin' }, data: {
    operation_id: crypto.randomUUID(), expected_version: dependent.version, depends_on_id: item.id,
  }});
  assert.equal(addDependency.ok(), true);
  await requesterDetail.getByRole('button', { name: '关闭事项详情' }).click();
  await page.reload({ waitUntil: 'networkidle' });
  await page.getByRole('button', { name: dependentTitle }).click();
  const dependentDetail = page.getByRole('dialog', { name: dependentTitle });
  await dependentDetail.locator('.dependencies-list').waitFor();
  assert.equal(await dependentDetail.locator('.dependencies-list .status').innerText(), '已退回');

  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.screenshot({ path: `${evidence}/declined-mobile.png` });
  await page.setViewportSize({ width: 1440, height: 900 });
  await dependentDetail.locator('.dependencies-list button').click();
  const returnedDetail = page.getByRole('dialog', { name: title });
  await returnedDetail.getByRole('button', { name: '重新指派' }).click();
  const reassign = page.getByRole('dialog', { name: '重新指派' });
  await reassign.getByLabel('指定执行人', { exact: false }).selectOption('u-chen');
  await reassign.getByRole('button', { name: '重新指派' }).click();
  await returnedDetail.getByText('待接单', { exact: true }).waitFor();
  assert.equal(await returnedDetail.getByRole('heading', { name: '退回原因' }).count(), 0);
  await returnedDetail.getByRole('tab', { name: '活动记录' }).click();
  await returnedDetail.getByText('请补充完整的原始截图').waitFor();

  // One failed upload must not enable submission while another paste is still in flight.
  const failurePage = await context.newPage();
  failurePage.on('pageerror', error => errors.push(error.message));
  failurePage.on('console', message => {
    if (['error', 'warning'].includes(message.type()) && !message.text().includes('413')) errors.push(message.text());
  });
  await failurePage.goto(origin, { waitUntil: 'networkidle' });
  await failurePage.getByRole('button', { name: '发起事项' }).click();
  const failureForm = failurePage.getByRole('dialog', { name: '发起协作事项' });
  await failureForm.getByLabel('事项标题', { exact: false }).fill('截图上传失败验证');
  await failureForm.getByLabel('验收标准', { exact: false }).fill('确认上传状态');
  const failureDescription = failureForm.getByLabel('背景与目标', { exact: false });
  let firstStarted, secondStarted;
  const firstFailureRequest = new Promise(resolve => { firstStarted = resolve; });
  const secondSuccessRequest = new Promise(resolve => { secondStarted = resolve; });
  const failGate = new Promise(resolve => { releaseFailed = resolve; });
  const successGate = new Promise(resolve => { releaseSuccess = resolve; });
  let failureUploads = 0;
  await failurePage.route('**/api/v1/artifacts', async route => {
    failureUploads += 1;
    if (failureUploads === 1) {
      firstStarted(); await failGate;
      await route.fulfill({ status: 413, contentType: 'application/json', body: JSON.stringify({ error: { message: '测试附件上传失败' } }) });
    } else {
      secondStarted(); await successGate; await route.continue();
    }
  });
  await failurePage.evaluate(async base64 => {
    const bytes = Uint8Array.from(atob(base64), char => char.charCodeAt(0));
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': new Blob([bytes], { type: 'image/png' }) })]);
  }, screenshotBase64);
  await failureDescription.focus();
  await failurePage.keyboard.press('Control+V');
  await within(firstFailureRequest, '失败截图上传');
  await failurePage.keyboard.press('Control+V');
  await within(secondSuccessRequest, '并发截图上传');
  releaseFailed();
  await failureForm.getByRole('alert').getByText('测试附件上传失败').waitFor();
  assert.equal(await failureForm.getByRole('button', { name: '发起事项' }).isDisabled(), true);
  await failureForm.getByRole('status').filter({ hasText: '正在上传截图或附件' }).waitFor();
  releaseSuccess();
  await failureForm.getByRole('status').filter({ hasText: '已添加 1 份原材料' }).waitFor();
  assert.equal(await failureForm.getByRole('button', { name: '发起事项' }).isEnabled(), true);
  assert.equal(await failureForm.locator('.artifact-row').count(), 1);
  assert.equal(failureUploads, 2);
  await failurePage.close();
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ result: 'passed', uploads, clipboard_events_trusted: true, screenshot_pixels_match: true, screenshot_download_matches_upload: true,
    concurrent_failure_handled: true, decline_list_detail_dependency: true, reassign_available: true, console_errors: errors, viewports: ['1440x900', '390x844'], evidence }));
} finally {
  releaseFirst?.();
  releaseFailed?.();
  releaseSuccess?.();
  await browser?.close();
  if (hub.exitCode === null) {
    hub.stdin.end();
    await new Promise(resolve => {
      const timer = setTimeout(() => { hub.kill(); resolve(); }, 8000);
      hub.once('close', () => { clearTimeout(timer); resolve(); });
    });
  }
}
