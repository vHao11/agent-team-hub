import { useMemo, useState } from 'react';
import type { ChangeEvent, FormEvent } from 'react';
import { Download, LoaderCircle } from 'lucide-react';
import { ApiError, getToken, write } from '../api';
import { inspectPackage, readBrowserFiles, readLocalPackage } from '../capabilityPackage';
import type { SelectedPackage } from '../capabilityPackage';
import type { Capability, Release } from '../types';
import { ErrorBanner, Field } from './ui';
import './CapabilityPackage.css';

export function PublishRelease({ capability, onCancel, onPublished }: { capability: Capability; onCancel: () => void; onPublished: () => void }) {
  const [version, setVersion] = useState('');
  const [entry, setEntry] = useState('');
  const [selection, setSelection] = useState<SelectedPackage | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [reviewed, setReviewed] = useState(false);
  const [busy, setBusy] = useState(false);
  const inspected = useMemo(() => {
    if (!selection) return { preview: null, error: null };
    try { return { preview: inspectPackage(capability.kind, selection.files), error: null }; }
    catch (reason) { return { preview: null, error: reason }; }
  }, [capability.kind, selection]);
  const preview = inspected.preview;
  const chosenEntry = preview?.entry || entry;
  const skillMismatch = preview?.skillName && preview.skillName !== capability.slug.replaceAll('/', '-');
  const versionMismatch = preview?.packageVersion && version && preview.packageVersion !== version;

  async function select(event: ChangeEvent<HTMLInputElement>, mode: 'files' | 'local') {
    const target = event.currentTarget; const list = target.files;
    if (!list?.length) return;
    setError(null); setReviewed(false); setSelection(null);
    try {
      const selected = mode === 'local' ? await readLocalPackage(list[0]) : await readBrowserFiles(list);
      setSelection(selected);
      try {
        const result = inspectPackage(capability.kind, selected.files);
        if (result.packageVersion) setVersion(result.packageVersion);
      } catch { /* Display the full file list and the inspection error together. */ }
    } catch (reason) { setError(reason); }
    finally { target.value = ''; }
  }
  async function submit(event: FormEvent) {
    event.preventDefault(); setError(null);
    if (!selection || !preview || !reviewed) { setError(new Error('请选择文件并确认检查清单。')); return; }
    if (skillMismatch) { setError(new Error(`SKILL.md name 为 ${preview.skillName}，应与工具标识 ${capability.slug.replaceAll('/', '-')} 一致。`)); return; }
    if (versionMismatch) { setError(new Error('版本号必须与 package.json 一致。')); return; }
    if (!chosenEntry || !selection.files[chosenEntry]?.trim()) { setError(new Error('请选择包内非空的入口文件。')); return; }
    setBusy(true);
    try {
      await write(`/capabilities/${encodeURIComponent(capability.id)}/releases`, {
        version, manifest: { schema_version: 1, kind: capability.kind, version, entry: chosenEntry, source_format: 'teamhub-files-v1' }, files: selection.files,
      });
      onPublished();
    } catch (reason) { setError(reason); }
    finally { setBusy(false); }
  }
  return <form className="publish-form package-form" onSubmit={submit}>
    <h4>选择浏览器所在电脑的文件</h4>
    <p>选择 Skill 或插件的目录，或选择文件。服务不会扫描服务器或 DSH 的已安装插件。仅支持 UTF-8 文本，最多 100 个文件、合计 2 MiB；空目录不会保留。</p>
    <div className="package-choose">
      <label className="button button-small">选择文件夹<input aria-label="选择文件夹" type="file" {...{ webkitdirectory: '' }} onChange={event => select(event, 'files')} /></label>
      <label className="button button-small">选择文件<input aria-label="选择文件" type="file" multiple onChange={event => select(event, 'files')} /></label>
      <label className="button button-small">导入本地打包文件<input aria-label="导入本地打包文件" type="file" accept=".json" onChange={event => select(event, 'local')} /></label>
    </div>
    <div className="warning-note package-warning">浏览器不提供符号链接信息，选择文件夹时可能读取链接目标；请检查来源和下方清单。需要拒绝链接时，在来源电脑运行：<code>python scripts/pack-capability.py &lt;目录&gt; --output &lt;目录外的新文件.teamhub.json&gt;</code>，再导入该文件。常见凭据、版本控制、依赖及缓存文件会排除，但无法识别所有敏感信息，请逐项检查。</div>
    <ErrorBanner error={error || inspected.error} />
    {selection && <>
      {selection.skipped.length > 0 && <div className="warning-note package-warning"><strong>未打包 {selection.skipped.length} 项：</strong><ul>{selection.skipped.map((path, index) => <li key={`${path}-${index}`}>{path}</li>)}</ul></div>}
      <div className="package-preview"><strong>文件预览 · {Object.keys(selection.files).length} 项</strong><ul>{Object.entries(selection.files).sort(([a], [b]) => a.localeCompare(b)).map(([path, content]) => <li key={path}><span>{path}</span><small>{new TextEncoder().encode(content).length} 字节</small></li>)}</ul></div>
      <div className="form-grid"><Field label="版本号" required hint={preview?.packageVersion ? '须与 package.json 的 version 一致。' : '使用语义化版本。'}><input required value={version} onChange={event => { setVersion(event.target.value); setReviewed(false); }} placeholder="1.0.0" pattern="[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.\-]+)?(?:\+[0-9A-Za-z.\-]+)?" /></Field>
        <Field label="入口文件" required><input required value={chosenEntry} readOnly={Boolean(preview?.entry)} onChange={event => { setEntry(event.target.value); setReviewed(false); }} placeholder="例如 main.py" /></Field></div>
      {preview && <div className="package-metadata"><strong>类型与依赖</strong><p>{capability.kind === 'skill' ? `Skill · name: ${preview.skillName}` : capability.kind === 'plugin' ? `Node/npm 插件 · ${preview.packageName} · v${preview.packageVersion}${preview.dshPatch ? ` · DSH bundle: ${preview.dshPatch}` : ' · 未声明 DSH bundle'}` : capability.kind}</p>
        {preview.dependencies.length > 0 && <p>声明的运行、开发、可选及宿主依赖：{preview.dependencies.join('；')}</p>}{preview.engines.length > 0 && <p>声明的宿主要求：{preview.engines.join('；')}</p>}
        {capability.kind === 'plugin' && <p>依赖未随包自动安装；file:、link: 或 workspace: 等本地依赖在另一台电脑可能不可用。版本声明仅供核对，Hub 不验证宿主兼容性或自动安装插件。</p>}
      </div>}
      {skillMismatch && <div className="warning-note package-warning">Skill name 应为 {capability.slug.replaceAll('/', '-')}，才能使用 Hub 的宿主安装命令。</div>}
      {versionMismatch && <div className="warning-note package-warning">版本与 package.json 不一致。</div>}
      <label className="package-review"><input type="checkbox" checked={reviewed} onChange={event => setReviewed(event.target.checked)} />我已检查文件和排除清单，确认没有凭据或无关内容。格式校验不代表代码安全或运行质量认证。</label>
    </>}
    <div className="modal-actions"><button type="button" className="button button-small" onClick={onCancel}>取消</button><button className="button button-primary button-small" disabled={busy || !selection || !preview || !reviewed || Boolean(skillMismatch || versionMismatch)}>{busy && <LoaderCircle size={14} className="spin" />}发布不可变版本</button></div>
  </form>;
}

export function ReleaseView({ capability, release }: { capability: Capability; release: Release }) {
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const entries = Object.entries(release.files || {});
  const hashes = release.manifest.file_sha256 && typeof release.manifest.file_sha256 === 'object' ? release.manifest.file_sha256 as Record<string, string> : {};
  let plugin: ReturnType<typeof inspectPackage> | null = null;
  if (capability.kind === 'plugin') { try { plugin = inspectPackage('plugin', release.files); } catch { /* historical release */ } }
  async function download() {
    setBusy(true); setError(null);
    try {
      const response = await fetch(`/api/v1/capabilities/${encodeURIComponent(capability.id)}/releases/${encodeURIComponent(release.version)}/download`, { headers: { Authorization: `Bearer ${getToken()}` } });
      if (!response.ok) { const body = await response.json().catch(() => null); throw new ApiError(response.status, body?.error?.message || '下载失败。'); }
      const url = URL.createObjectURL(await response.blob());
      const anchor = document.createElement('a'); anchor.href = url; anchor.download = `${capability.slug.replaceAll('/', '-')}-${release.version}.zip`; anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1500);
    } catch (reason) { setError(reason); }
    finally { setBusy(false); }
  }
  return <div className="release-manifest package-release"><h4>版本文件 · v{release.version}</h4><ErrorBanner error={error} />
    {entries.length ? <><p>下载 ZIP 包含以下实际文件及 TEAMHUB-SHA256SUMS.txt 校验清单。校验和用于核对内容，并非签名或安全认证。</p><button className="button button-small" type="button" onClick={download} disabled={busy}>{busy ? <LoaderCircle size={14} className="spin" /> : <Download size={14} />}下载文件包（ZIP）</button><ul>{entries.sort(([a], [b]) => a.localeCompare(b)).map(([path, content]) => <li key={path}><details><summary>{path} · {new TextEncoder().encode(content).length} 字节</summary>{hashes[path] && <small>SHA-256: {hashes[path]}</small>}<pre>{content}</pre></details></li>)}</ul></> : <p>这个历史版本没有实际文件，无法下载或安装。</p>}
    <details><summary>查看版本清单</summary><pre>{JSON.stringify(release.manifest, null, 2)}</pre></details>
    {capability.kind === 'skill' && <div className="package-use"><strong>安装与使用</strong><p>下载只是保存文件。使用本仓库 CLI，在本机配置 TEAMHUB_URL 和 TEAMHUB_TOKEN 后，将固定版本安装到已有项目；也可将下载包解压后手动检查。安装不会激活已打开的宿主会话，请按宿主规则重新发现。</p><code>node packages/cli/bin/teamhub.mjs tools install {capability.id} --version {release.version} --harness codex --workspace &lt;已有项目目录&gt;</code><p>也支持 claude-code、opencode。Skill 的 name 须与工具标识一致。</p></div>}
    {capability.kind === 'plugin' && <div className="package-use"><strong>安装与使用</strong><p>下载不会安装或激活插件。检查包内文件、依赖和宿主版本。Hub 不自动安装第三方插件，无法保证兼容性。</p>{plugin?.dshPatch && <p>此包声明了 DSH bundle。可在解压后的目录手动运行 npm pack --ignore-scripts，再在确认的本机 DSH profile 上使用 dsh plugin --profile &lt;profile&gt; add &lt;生成的tgz&gt;；需要 pnpm，依赖可能另行获取。profile 可能由其他工作台管理；安装后按宿主规则重启或启用。</p>}{plugin && <p>依赖：{plugin.dependencies.join('；') || '未声明'}。宿主要求：{plugin.engines.join('；') || '未声明'}。</p>}</div>}
  </div>;
}
