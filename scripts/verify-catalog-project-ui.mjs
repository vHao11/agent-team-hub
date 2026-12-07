/** Verify project administration and portable capability packages in an isolated demo workspace. */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const python = process.env.TEAMHUB_TEST_PYTHON || (process.platform === 'win32' ? path.join(root, '.venv', 'Scripts', 'python.exe') : 'python');
const entry = process.env.TEAMHUB_PLAYWRIGHT_ENTRY || path.join(root, 'web', 'node_modules', 'playwright', 'index.mjs');
const chrome = process.env.TEAMHUB_CHROME;
const evidence = await fs.mkdtemp(path.join(os.tmpdir(), 'teamhub-catalog-ui-'));
const port = await new Promise((resolve, reject) => {
  const listener = net.createServer(); listener.once('error', reject);
  listener.listen(0, '127.0.0.1', () => { const value = listener.address().port; listener.close(() => resolve(value)); });
});
const base = `http://127.0.0.1:${port}`;
const allowed = new Set(['path', 'home', 'userprofile', 'systemroot', 'windir', 'comspec', 'pathext', 'temp', 'tmp', 'tmpdir', 'lang']);
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => allowed.has(key.toLowerCase())));
const hub = spawn(python, ['-m', 'teamhub', 'serve', '--demo', '--host', '127.0.0.1', '--port', String(port), '--data-dir', path.join(evidence, 'hub')], {
  cwd: root, env: { ...env, PYTHONPATH: path.join(root, 'server'), PYTHONUTF8: '1' }, windowsHide: true, stdio: 'ignore',
});
let browser;
try {
  for (let index = 0; index < 100; index++) {
    if (hub.exitCode !== null) throw new Error('隔离服务启动失败。');
    try { if ((await fetch(`${base}/api/v1/health`)).ok) break; } catch { /* Wait for the isolated server. */ }
    if (index === 99) throw new Error('隔离服务健康检查超时。');
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  const { chromium } = await import(pathToFileURL(entry).href);
  browser = await chromium.launch({ headless: true, ...(chrome ? { executablePath: chrome } : {}) });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  const errors = [];
  const capabilityReads = [];
  page.on('request', request => {
    const url = new URL(request.url());
    if (request.method() === 'GET' && url.pathname.startsWith('/api/v1/capabilities/')) capabilityReads.push(url);
  });
  const releaseReads = () => capabilityReads.filter(url => /\/releases\/[^/]+$/.test(url.pathname));
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (['error', 'warning'].includes(message.type())) errors.push(message.text()); });
  await page.goto(`${base}/#connections`, { waitUntil: 'networkidle' });
  assert.match(await page.title(), /Team Hub/);
  assert.equal(await page.locator('vite-error-overlay').count(), 0);
  const projectSection = page.locator('section').filter({ has: page.getByRole('heading', { name: '协作项目' }) });
  await projectSection.getByLabel('项目名称', { exact: false }).fill('【系统测试】组内项目');
  await projectSection.getByLabel('项目类型', { exact: false }).selectOption('internal');
  await projectSection.getByRole('button', { name: '创建协作项目' }).click();
  await page.getByText('协作项目「【系统测试】组内项目」已保存。').waitFor();
  await projectSection.getByRole('option', { name: '【系统测试】组内项目 · 组内协作' }).waitFor({ state: 'attached' });
  const projectId = await projectSection.getByRole('option', { name: '【系统测试】组内项目 · 组内协作' }).getAttribute('value');
  await page.screenshot({ path: path.join(evidence, 'projects-desktop.png'), fullPage: true });

  await page.goto(`${base}/#ledger`, { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: '发起事项' }).click();
  let dialog = page.getByRole('dialog', { name: '发起协作事项' });
  await dialog.getByLabel('协作项目', { exact: false }).selectOption(projectId);
  assert.equal(await dialog.getByLabel(/^接收团队/).inputValue(), 'team-trading');
  assert.equal(await dialog.getByLabel(/^接收团队/).isDisabled(), true);
  await dialog.getByRole('button', { name: '取消' }).click();

  await page.goto(`${base}/#connections`, { waitUntil: 'networkidle' });
  await projectSection.getByLabel('选择项目', { exact: false }).selectOption(projectId);
  await projectSection.getByLabel('项目类型', { exact: false }).selectOption('flexible');
  await projectSection.getByRole('button', { name: '保存项目设置' }).click();
  await projectSection.getByRole('option', { name: '【系统测试】组内项目 · 自由协作' }).waitFor({ state: 'attached' });

  await page.goto(`${base}/#capabilities`, { waitUntil: 'networkidle' });
  await page.getByRole('heading', { name: '共享工具库' }).waitFor();
  await page.getByRole('button', { name: '发布工具' }).first().click();
  dialog = page.getByRole('dialog', { name: '登记共享工具' });
  await dialog.getByLabel('工具名称', { exact: false }).fill('【系统测试】可移植 Skill');
  await dialog.getByLabel('唯一标识', { exact: false }).fill('qa-portable-skill');
  await dialog.getByLabel('用途说明', { exact: false }).fill('验证共享能力包发布和下载。');
  await dialog.getByRole('button', { name: '创建并选择文件' }).click();
  dialog = page.getByRole('dialog', { name: '【系统测试】可移植 Skill' });
  const skill = '---\nname: qa-portable-skill\ndescription: Isolated package verification.\n---\n\n# 验证\n\n读取输入并给出结果。\n';
  await dialog.getByLabel('选择文件', { exact: true }).setInputFiles([
    { name: 'SKILL.md', mimeType: 'text/markdown', buffer: Buffer.from(skill) },
    { name: '.env', mimeType: 'text/plain', buffer: Buffer.from('EXCLUDED=synthetic') },
  ]);
  await dialog.getByText('未打包 1 项：').waitFor();
  await dialog.getByLabel('版本号', { exact: false }).fill('invalid');
  assert.equal(await dialog.getByLabel('版本号', { exact: false }).evaluate(input => input.validity.patternMismatch), true);
  await dialog.getByLabel('版本号', { exact: false }).fill('1.0.0');
  await dialog.getByRole('checkbox', { name: /我已检查文件/ }).check();
  const versionList = page.waitForResponse(response => {
    const url = new URL(response.url());
    return response.request().method() === 'GET' && /^\/api\/v1\/capabilities\/[^/]+$/.test(url.pathname)
      && url.searchParams.get('view') === 'summary';
  });
  await dialog.getByRole('button', { name: '发布不可变版本' }).click();
  await page.getByText('工具版本已发布。').waitFor();
  const published = await (await versionList).json();
  assert.equal(published.releases[0].version, '1.0.0');
  assert.equal(Object.hasOwn(published.releases[0], 'files'), false);
  assert.equal(releaseReads().length, 0);
  await dialog.getByRole('button', { name: /v1\.0\.0/ }).click();
  await dialog.getByText('版本文件 · v1.0.0').waitFor();
  assert.deepEqual(releaseReads().map(url => url.pathname), [`/api/v1/capabilities/${published.id}/releases/1.0.0`]);
  const downloadPromise = page.waitForEvent('download');
  await dialog.getByRole('button', { name: '下载文件包（ZIP）' }).click();
  const download = await downloadPromise;
  const verification = spawnSync(python, ['-c',
    'import base64,hashlib,sys,zipfile\nwith zipfile.ZipFile(sys.argv[1]) as z:\n assert set(z.namelist()) == {"SKILL.md", "TEAMHUB-SHA256SUMS.txt"}\n data=z.read("SKILL.md")\n assert data == base64.b64decode(sys.argv[2])\n assert hashlib.sha256(data).hexdigest() in z.read("TEAMHUB-SHA256SUMS.txt").decode()',
    await download.path(), Buffer.from(skill).toString('base64')], { encoding: 'utf8', windowsHide: true });
  assert.equal(verification.status, 0, verification.stderr);
  await page.screenshot({ path: path.join(evidence, 'capability-package-desktop.png'), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.screenshot({ path: path.join(evidence, 'capability-package-mobile.png'), fullPage: true });
  await dialog.getByRole('button', { name: '关闭对话框' }).click();
  await page.goto(`${base}/#toolsets`, { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: '管理工具集' }).click();
  const toolset = page.getByRole('dialog', { name: '管理团队工具集' });
  const [versionLookup] = await Promise.all([
    page.waitForResponse(response => {
      const url = new URL(response.url());
      return url.pathname === `/api/v1/capabilities/${published.id}` && url.searchParams.get('view') === 'summary';
    }),
    toolset.getByLabel('工具', { exact: true }).selectOption({ value: published.id }, { timeout: 10000 }),
  ]);
  await toolset.getByLabel('版本', { exact: true }).selectOption('1.0.0');
  assert.equal(Object.hasOwn((await versionLookup.json()).releases[0], 'files'), false);
  assert.equal(releaseReads().length, 1);
  await toolset.getByRole('button', { name: '取消', exact: true }).click();
  await page.evaluate(() => sessionStorage.setItem('teamhub.session.v1', 'demo-chen'));
  await page.goto(`${base}/#connections`, { waitUntil: 'networkidle' });
  await page.reload({ waitUntil: 'networkidle' });
  await page.getByText('陈悦', { exact: true }).first().waitFor();
  assert.equal(await page.getByRole('heading', { name: '协作项目' }).count(), 0);
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ result: 'passed', project_create_edit: true, internal_assignment: true, member_access: true,
    capability_publish_download: true, release_files_on_demand: true, summary_only_version_picker: true,
    excluded_files: true, zip_contents_verified: true, browser_errors: 0,
    viewports: ['1440x900', '390x844'], evidence }));
} finally {
  await browser?.close();
  hub.kill();
}
