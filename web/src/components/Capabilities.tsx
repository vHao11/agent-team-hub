import { useState } from 'react';
import type { FormEvent } from 'react';
import { ArrowUpRight, Box, Code2, FileCode2, GitBranch, LoaderCircle, Package, Plus, RefreshCw, Search, Settings2, Terminal } from 'lucide-react';
import { ApiError, write } from '../api';
import { useApi, useDebounced } from '../hooks';
import type { Bootstrap, Capability, CapabilityKind, CapabilityList, CapabilityWithVersions, Release, Toolset, ToolsetItem } from '../types';
import { date, Dialog, EmptyState, ErrorBanner, Field, Loading, PageHeader } from './ui';
import { PublishRelease, ReleaseView } from './CapabilityPackage';

export const kinds: Record<CapabilityKind, string> = { skill: 'Skill', script: '脚本', mcp: 'MCP 服务', plugin: '插件', workflow: '工作流', app: '应用' };
const kindIcons = { skill: FileCode2, script: Terminal, mcp: Box, plugin: Package, workflow: GitBranch, app: Code2 };
export function Capabilities({ bootstrap, notify }: { bootstrap: Bootstrap; notify: (message: string) => void }) {
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState('');
  const [createOpen, setCreateOpen] = useState(false);
  const [selected, setSelected] = useState<{ id: string; publish: boolean } | null>(null);
  const q = useDebounced(query);
  const { data, error, loading, refresh } = useApi<CapabilityList>(`/capabilities?${new URLSearchParams({ q, kind })}`);
  return <div className="page"><PageHeader title="共享工具库" subtitle="把团队经验沉淀为可复用、可追溯的能力。" action={<button className="button button-primary" onClick={() => setCreateOpen(true)}><Plus size={18} />发布工具</button>} />
    <div className="catalog-intro"><div><Package size={20} /><span><strong>{data?.total ?? '—'}</strong> 项共享能力</span></div><p>按版本发布，由团队工具集统一选用。</p></div><div className="catalog-toolbar"><label className="search-input"><Search size={17} /><input value={query} onChange={event => setQuery(event.target.value)} placeholder="搜索工具名称、标签…" aria-label="搜索共享工具" /></label><div className="filter-chips" aria-label="工具类型筛选"><button className={!kind ? 'selected' : ''} onClick={() => setKind('')}>全部</button>{Object.entries(kinds).map(([key, label]) => <button key={key} className={kind === key ? 'selected' : ''} onClick={() => setKind(key)}>{label}</button>)}</div><button className="button refresh-button" onClick={refresh} aria-label="刷新工具库"><RefreshCw size={16} /></button></div><ErrorBanner error={error} onRetry={refresh} />{loading ? <Loading label="正在读取共享工具…" /> : data?.items.length ? <div className="capability-list">{data.items.map(capability => { const Icon = kindIcons[capability.kind] || Package; return <button className="capability-row" key={capability.id} onClick={() => setSelected({ id: capability.id, publish: false })}><span className={`capability-icon kind-${capability.kind}`}><Icon size={24} strokeWidth={1.5} /></span><span className="capability-main"><span className="capability-title">{capability.name}<span className="type-label">{kinds[capability.kind]}</span></span><span className="capability-description">{capability.description || '暂未填写工具描述。'}</span><span className="capability-tags">{capability.tags.map(tag => <span key={tag}>{tag}</span>)}</span></span><span className="capability-owner">{bootstrap.teams.find(team => team.id === capability.owner_team_id)?.name || capability.owner_team_id}</span><span className="version-label">{capability.latest_version ? `v${capability.latest_version}` : '尚未发布版本'}</span><ArrowUpRight size={18} className="muted" /></button>; })}</div> : !error && <EmptyState title={query || kind ? '没有匹配的共享工具' : '工具库等待第一份贡献'} text="发布可复用的 Skill、脚本、MCP 服务或工作流，让其他团队也能使用。" action={<button className="button" onClick={() => setCreateOpen(true)}><Plus size={16} />发布工具</button>} />}
    {createOpen && <CreateCapability onClose={() => setCreateOpen(false)} onCreated={capability => { setCreateOpen(false); refresh(); setSelected({ id: capability.id, publish: true }); notify('工具已登记，请选择实际文件并发布版本。'); }} />}
    {selected && <CapabilityDetail key={selected.id} id={selected.id} initialPublish={selected.publish} bootstrap={bootstrap} onClose={() => setSelected(null)} onChanged={refresh} notify={notify} />}
  </div>;
}
function CreateCapability({ onClose, onCreated }: { onClose: () => void; onCreated: (capability: Capability) => void }) {
  const [name, setName] = useState(''); const [slug, setSlug] = useState(''); const [description, setDescription] = useState(''); const [kind, setKind] = useState('skill'); const [tags, setTags] = useState(''); const [busy, setBusy] = useState(false); const [error, setError] = useState<unknown>(null);
  async function submit(event: FormEvent) { event.preventDefault(); setBusy(true); setError(null); try { onCreated(await write<Capability>('/capabilities', { name: name.trim(), slug, description: description.trim(), kind, tags: tags.split(/[,，]/).map(tag => tag.trim()).filter(Boolean) })); } catch (reason) { setError(reason); } finally { setBusy(false); } }
  return <Dialog title="登记共享工具" subtitle="先登记名称，接下来选择本机文件并发布版本；登记本身不会发布文件。" onClose={onClose}><form className="modal-form" onSubmit={submit}><ErrorBanner error={error} /><Field label="工具名称" required><input required value={name} onChange={event => setName(event.target.value)} placeholder="例如：接口变更检查" /></Field><Field label="唯一标识" required hint="使用小写字母、数字和连字符。"><input required pattern="[a-z0-9]+(?:-[a-z0-9]+)*" value={slug} onChange={event => setSlug(event.target.value)} placeholder="interface-change-check" /></Field><Field label="类型" required><select value={kind} onChange={event => setKind(event.target.value)}>{Object.entries(kinds).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></Field><Field label="用途说明" required><textarea required rows={3} value={description} onChange={event => setDescription(event.target.value)} placeholder="解决什么问题，适合谁使用？" /></Field><Field label="标签" hint="用逗号分隔。"><input value={tags} onChange={event => setTags(event.target.value)} placeholder="接口, 质量检查" /></Field><footer className="modal-actions"><button type="button" className="button" onClick={onClose}>取消</button><button className="button button-primary" disabled={busy}>{busy && <LoaderCircle size={16} className="spin" />}创建并选择文件</button></footer></form></Dialog>;
}
function CapabilityDetail({ id, initialPublish, bootstrap, onClose, onChanged, notify }: { id: string; initialPublish: boolean; bootstrap: Bootstrap; onClose: () => void; onChanged: () => void; notify: (message: string) => void }) {
  const path = `/capabilities/${encodeURIComponent(id)}`;
  const { data, error, loading, refresh } = useApi<CapabilityWithVersions>(`${path}?view=summary`);
  const [publishing, setPublishing] = useState(initialPublish);
  const [selectedVersion, setSelectedVersion] = useState<string | null>(null);
  const releasePath = selectedVersion ? `${path}/releases/${encodeURIComponent(selectedVersion)}` : null;
  const release = useApi<Release>(releasePath);
  const releaseLoading = release.loading || release.settledPath !== releasePath;
  return <Dialog title={data?.name || '工具详情'} subtitle={data ? `${kinds[data.kind]} · ${data.slug}` : undefined} onClose={onClose} wide>
    <div className="modal-content">
      <ErrorBanner error={error} onRetry={refresh} />
      {loading ? <Loading /> : data && <>
        <p className="pre-line capability-detail-description">{data.description}</p>
        <div className="capability-tags">{data.tags.map(tag => <span key={tag}>{tag}</span>)}</div>
        <div className="detail-section">
          <div className="section-title">
            <h3>版本记录</h3>
            {(bootstrap.me.team_id === data.owner_team_id || bootstrap.me.role === 'admin') &&
              <button className="button button-small" onClick={() => setPublishing(!publishing)}><Plus size={14} />发布新版本</button>}
          </div>
          <p className="field-hint">版本发布后不可修改。团队工具集锁定具体版本，不会自动升级。</p>
          {publishing && <PublishRelease capability={data} onCancel={() => setPublishing(false)}
            onPublished={() => { setPublishing(false); refresh(); onChanged(); notify('工具版本已发布。'); }} />}
          {data.releases.length ? <div className="release-list">{data.releases.map(entry => {
            const open = selectedVersion === entry.version;
            return <button key={entry.id} aria-expanded={open} className={open ? 'release-selected' : ''}
              onClick={() => setSelectedVersion(current => current === entry.version ? null : entry.version)}>
              <Package size={18} /><strong>v{entry.version}</strong>
              {entry.version === data.latest_version && <span className="subtle-badge">最新</span>}
              <time>{date(entry.created_at, true)}</time><span className="text-button">{open ? '收起清单' : '查看清单'}</span>
            </button>;
          })}</div> : <div className="inline-empty"><Package size={18} />尚无已发布版本</div>}
          {releasePath && (releaseLoading ? <Loading label="正在读取版本文件…" /> : <>
            <ErrorBanner error={release.error} onRetry={release.refresh} />
            {release.data && <ReleaseView key={release.data.id} capability={data} release={release.data} />}
          </>)}
        </div>
      </>}
    </div>
  </Dialog>;
}
export function TeamToolsets({ bootstrap, notify }: { bootstrap: Bootstrap; notify: (message: string) => void }) {
  const [team, setTeam] = useState(bootstrap.me.team_id);
  const [editing, setEditing] = useState(false);
  const { data, loading, error, refresh } = useApi<Toolset>(`/team-toolsets/${team}`);
  const capabilities = useApi<CapabilityList>('/capabilities');
  const canEdit = bootstrap.me.role === 'admin' || (['lead', 'team_lead'].includes(bootstrap.me.role) && team === bootstrap.me.team_id);
  return <div className="page"><PageHeader title="团队工具集" subtitle="为团队选择固定工具版本，让每次使用保持一致。" action={canEdit && data && <button className="button button-primary" onClick={() => setEditing(true)}><Settings2 size={17} />管理工具集</button>} /><div className="toolset-toolbar"><Field label="选择团队"><select value={team} onChange={event => { setTeam(event.target.value); setEditing(false); }}>{bootstrap.teams.map(entry => <option value={entry.id} key={entry.id}>{entry.name}</option>)}</select></Field><span className="subtle-badge">配置版本 {data?.version ?? '—'}</span><button className="button refresh-button" onClick={() => { refresh(); capabilities.refresh(); }} aria-label="刷新团队工具集"><RefreshCw size={16} /></button></div><ErrorBanner error={error || capabilities.error} onRetry={() => { refresh(); capabilities.refresh(); }} />{loading || capabilities.loading ? <Loading /> : data?.items.length ? <div className="toolset-list"><div className="toolset-list-header"><span>工具</span><span>锁定版本</span><span>类型</span></div>{data.items.map(entry => { const capability = capabilities.data?.items.find(item => item.id === entry.capability_id); return <div className="toolset-list-row" key={entry.capability_id}><div><Package size={22} /><span><strong>{capability?.name || entry.capability_id}</strong><small>{capability?.description}</small></span></div><span className="version-label">v{entry.version}</span><span className="type-label">{capability ? kinds[capability.kind] : '未知'}</span></div>; })}</div> : !error && <EmptyState title="团队尚未配置工具集" text={canEdit ? '从共享工具库选择具体版本，组成团队的默认工具集。' : '请联系团队负责人，从共享工具库选择工具及具体版本。'} action={canEdit && <button className="button" onClick={() => setEditing(true)}><Plus size={16} />配置工具集</button>} />}<div className="info-note toolset-note"><Package size={17} /><span>工具集保存具体版本，发布新版本不会改变现有配置。实际运行由对应 harness 适配器加载。</span></div>{editing && data && capabilities.data && <EditToolset data={data} capabilities={capabilities.data.items} onClose={() => setEditing(false)} onConflict={refresh} onSaved={() => { setEditing(false); refresh(); notify('团队工具集已更新。'); }} />}</div>;
}
function EditToolset({ data, capabilities, onClose, onSaved, onConflict }: { data: Toolset; capabilities: Capability[]; onClose: () => void; onSaved: () => void; onConflict: () => void }) {
  const [items, setItems] = useState<ToolsetItem[]>(data.items);
  const [chosen, setChosen] = useState(''); const [version, setVersion] = useState(''); const [error, setError] = useState<unknown>(null); const [busy, setBusy] = useState(false);
  const availablePath = chosen ? `/capabilities/${encodeURIComponent(chosen)}?view=summary` : null;
  const available = useApi<CapabilityWithVersions>(availablePath);
  const versionsLoading = !!availablePath && (available.loading || available.settledPath !== availablePath);
  const availableVersions = available.settledPath === availablePath ? available.data?.releases ?? [] : [];
  const selectedVersion = availableVersions.some(release => release.version === version);
  async function submit(event: FormEvent) { event.preventDefault(); setBusy(true); setError(null); try { await write(`/team-toolsets/${data.team_id}`, { expected_version: data.version, items }, 'PUT'); onSaved(); } catch (reason) { setError(reason); if (reason instanceof ApiError && reason.status === 409) onConflict(); } finally { setBusy(false); } }
  return <Dialog title="管理团队工具集" subtitle="选择工具的固定版本。保存后，新运行可使用这份配置。" onClose={onClose} wide>
    <form className="modal-form" onSubmit={submit}>
      <ErrorBanner error={error} />
      {!versionsLoading && availablePath && <ErrorBanner error={available.error} onRetry={available.refresh} />}
      <div className="form-grid">
        <Field label="工具"><select aria-label="工具" value={chosen} onChange={event => { setChosen(event.target.value); setVersion(''); }}>
          <option value="">选择已发布的工具</option>
          {capabilities.filter(capability => capability.latest_version).map(capability =>
            <option key={capability.id} value={capability.id}>{capability.name}</option>)}
        </select></Field>
        <Field label="版本"><select aria-label="版本" value={version} onChange={event => setVersion(event.target.value)} disabled={!chosen || versionsLoading || !!available.error}>
          <option value="">{versionsLoading ? '读取版本中…' : '选择版本'}</option>
          {availableVersions.map(release => <option key={release.id} value={release.version}>{release.version}</option>)}
        </select></Field>
      </div>
      <button type="button" className="button button-small" disabled={!selectedVersion || versionsLoading} onClick={() => {
        setItems(current => [...current.filter(item => item.capability_id !== chosen), { capability_id: chosen, version }]);
        setChosen('');
        setVersion('');
      }}><Plus size={14} />加入工具集</button>
      <div className="toolset-edit-list">{items.length ? items.map(entry => <div key={entry.capability_id}>
        <span>{capabilities.find(capability => capability.id === entry.capability_id)?.name || entry.capability_id}</span>
        <span className="version-label">v{entry.version}</span>
        <button type="button" className="text-button danger-text" onClick={() => setItems(current => current.filter(item => item.capability_id !== entry.capability_id))}>移除</button>
      </div>) : <p className="muted">当前配置为空。</p>}</div>
      <footer className="modal-actions">
        <button type="button" className="button" onClick={onClose}>取消</button>
        <button className="button button-primary" disabled={busy}>{busy && <LoaderCircle size={16} className="spin" />}保存工具集</button>
      </footer>
    </form>
  </Dialog>;
}
