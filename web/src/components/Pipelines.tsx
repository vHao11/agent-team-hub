import { useState } from 'react';
import type { FormEvent } from 'react';
import { ArrowRight, FilePlus2, GitBranch, Plus, RefreshCw } from 'lucide-react';
import { write } from '../api';
import { useApi } from '../hooks';
import type { Bootstrap, PipelinePage, PipelineStepView, PipelineView, WorkflowVersion } from '../types';
import { Dialog, EmptyState, ErrorBanner, Field, Loading, PageHeader } from './ui';
import { CreatePipeline } from './CreatePipeline';

const pipelineLabels: Record<string, string> = { draft: '草稿', active: '进行中', paused: '已暂停', completed: '已完成', cancelled: '已取消' };
const stepLabels: Record<string, string> = { waiting: '未开始', awaiting_accept: '待接单', declined: '已拒收', accepted: '已接单', working: '处理中', awaiting_review: '待验收', completed: '已完成', cancelled: '已取消' };
const pageSize = 20;

export function Pipelines({ bootstrap, notify, onOpenItem, initialVersion, clearInitialVersion, revision, onManageTemplates }: { bootstrap: Bootstrap; notify: (message: string) => void; onOpenItem: (id: string) => void; initialVersion: WorkflowVersion | null; clearInitialVersion: () => void; revision: number; onManageTemplates: () => void }) {
  const [offset, setOffset] = useState(0);
  const requestPath = `/pipelines?view=summary&limit=${pageSize}&offset=${offset}`;
  const { data, error, loading, refresh, settledPath } = useApi<PipelinePage>(requestPath, revision);
  const busy = loading || settledPath !== requestPath;
  const [creating, setCreating] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const closeCreate = () => { setCreating(false); clearInitialVersion(); };
  return <div className="page">
    <PageHeader title="流水线任务" subtitle="查看跨组步骤、当前责任与验收进度。" action={<button className="button button-primary" onClick={() => setCreating(true)}><Plus size={17} />创建流水线</button>} />
    <ErrorBanner error={settledPath === requestPath ? error : null} onRetry={refresh} />
    {busy ? <Loading label="正在读取流水线…" /> : data?.items.length ? <div className="workflow-list">{data.items.map(view => <article className="workflow-card pipeline-card" key={view.pipeline.id}>
      <div className="workflow-card-header"><div><h2>{view.pipeline.title}</h2><p>{view.pipeline.description || '未填写目标说明'}</p><small>{view.template_version.name} · v{view.template_version.version} · {bootstrap.projects.find(project => project.id === view.pipeline.project_id)?.name || view.pipeline.project_id}</small></div><span className="subtle-badge">{pipelineLabels[view.pipeline.status]}</span></div>
      <div className="workflow-preview">{view.steps.map(step => <span key={step.id}><span className={step.state === 'completed' ? 'pipeline-step-done' : ''}>{step.name}<small> {stepLabels[step.state] || step.state}</small></span></span>)}</div>
      {view.pipeline.blocked_reason && <div className="warning-note">{view.pipeline.blocked_reason}</div>}
      <div className="workflow-actions"><button className="button button-small" onClick={() => setSelected(view.pipeline.id)}>查看详情</button></div>
    </article>)}</div> : !error && <EmptyState title="还没有流水线任务" text="选择已发布的模板，为每个角色绑定团队和验收人。" action={<button className="button" onClick={() => setCreating(true)}><FilePlus2 size={16} />创建流水线</button>} />}
    {data && !busy && data.total > 0 && <footer className="table-footer">
      <span>显示 {data.offset + 1}–{data.offset + data.items.length} 项，共 {data.total} 项</span>
      {data.total > data.limit && <nav className="pagination" aria-label="流水线分页">
        <button className="button button-small" disabled={data.offset === 0} onClick={() => setOffset(Math.max(0, data.offset - data.limit))}>上一页</button>
        <button className="button button-small" disabled={data.offset + data.limit >= data.total} onClick={() => setOffset(data.offset + data.limit)}>下一页</button>
      </nav>}
    </footer>}
    <button className="text-button workflow-refresh" onClick={refresh}><RefreshCw size={14} />刷新流水线</button>
    {(creating || initialVersion) && <CreatePipeline bootstrap={bootstrap} initialVersion={initialVersion} onClose={closeCreate} onManageTemplates={() => { closeCreate(); onManageTemplates(); }} onCreated={view => { closeCreate(); setOffset(0); refresh(); setSelected(view.pipeline.id); notify('流水线草稿已创建，请核对后启动。'); }} />}
    {selected && <PipelineDetail key={selected} id={selected} bootstrap={bootstrap} onClose={() => setSelected(null)} onOpenItem={id => { setSelected(null); onOpenItem(id); }} onChanged={refresh} notify={notify} />}
  </div>;
}


function PipelineDetail({ id, bootstrap, onClose, onOpenItem, onChanged, notify }: { id: string; bootstrap: Bootstrap; onClose: () => void; onOpenItem: (id: string) => void; onChanged: () => void; notify: (message: string) => void }) {
  const { data, error, loading, refresh, setData } = useApi<PipelineView>(`/pipelines/${id}`);
  const [busy, setBusy] = useState('');
  const [actionError, setActionError] = useState<unknown>(null);
  const [reassign, setReassign] = useState<PipelineStepView | null>(null);
  const [rollback, setRollback] = useState<PipelineStepView | null>(null);
  const labels: Record<string, string> = { start: '启动流水线', pause: '暂停', resume: '恢复', cancel: '取消流水线' };
  async function control(action: string) {
    if (!data) return;
    setBusy(action); setActionError(null);
    try { const result = await write<PipelineView>(`/pipelines/${id}/${action}`, { expected_version: data.pipeline.version }); setData(result); onChanged(); notify(`${labels[action]}成功。`); }
    catch (reason) { setActionError(reason); refresh(); } finally { setBusy(''); }
  }
  const teamName = (teamId: string) => bootstrap.teams.find(team => team.id === teamId)?.name || teamId;
  const userName = (userId: string) => bootstrap.users.find(user => user.id === userId)?.name || userId;
  return <>{!reassign && !rollback && <Dialog title={data?.pipeline.title || '流水线详情'} subtitle={data ? `${data.template_version.definition.name} · v${data.template_version.version}` : undefined} onClose={onClose} wide><div className="modal-content">
    <ErrorBanner error={error || actionError} onRetry={refresh} />{loading ? <Loading /> : data && <>
      <div className="pipeline-summary"><span className="subtle-badge">{pipelineLabels[data.pipeline.status]}</span><span>流程版本 {data.pipeline.version}</span><span>{bootstrap.projects.find(project => project.id === data.pipeline.project_id)?.name}</span></div>
      {data.pipeline.description && <p className="pre-line pipeline-description">{data.pipeline.description}</p>}
      {data.pipeline.blocked_reason && <div className="warning-note">{data.pipeline.blocked_reason}</div>}
      <div className="workflow-actions pipeline-controls">{data.allowed_actions.map(action => <button key={action} className={`button button-small ${action === 'start' ? 'button-primary' : ''} ${action === 'cancel' ? 'danger-text' : ''}`} disabled={!!busy} onClick={() => void control(action)}>{labels[action]}</button>)}<button className="button button-small" onClick={refresh}><RefreshCw size={14} />刷新</button></div>
      <div className="pipeline-steps">{data.steps.map((step, index) => <article className={`pipeline-step ${step.state === 'completed' ? 'pipeline-step-complete' : ''}`} key={step.id}>
        <div className="pipeline-step-index">{index + 1}</div><div className="pipeline-step-body"><div className="pipeline-step-heading"><strong>{step.definition.name}</strong><span className="subtle-badge">{stepLabels[step.state] || step.state}</span></div><p>承接团队：{teamName(step.item?.pending_target_team_id || step.item?.owner_team_id || step.target_team_id)} · 验收人：{userName(step.reviewer_id)}{step.attempt && ` · 第 ${step.attempt.ordinal} 轮`}</p><p>必需材料：{step.definition.required_artifact_kinds.join('、')}</p>
        {step.item && <div className="workflow-actions"><button className="text-button" onClick={() => onOpenItem(step.item!.id)}>{step.item.number} · 打开事项 <ArrowRight size={14} /></button>{step.state === 'declined' && data.allowed_actions.includes('cancel') && <button className="text-button" onClick={() => setReassign(step)}>重新指派团队</button>}{data.can_rollback && <button className="text-button" onClick={() => setRollback(step)}>回退到此步骤</button>}</div>}
        {step.attempt?.input_snapshot.upstream_deliveries.map(source => <button className="text-button" key={source.delivery_id} onClick={() => onOpenItem(source.work_item_id)}>查看上一步交付：{source.summary}</button>)}
        </div></article>)}</div>
      <div className="info-note pipeline-footnote"><GitBranch size={16} />执行成功不会自动验收；每一步由指定账号核对当前交付。</div>
    </>}</div></Dialog>}{reassign && data && <ReassignStep pipeline={data} step={reassign} bootstrap={bootstrap} onClose={() => setReassign(null)} onSaved={value => { setReassign(null); setData(value); onChanged(); notify('已向新团队发起接单请求。'); }} />}{rollback && data && <RollbackStep pipeline={data} step={rollback} onClose={() => setRollback(null)} onSaved={value => { setRollback(null); setData(value); onChanged(); notify('步骤已回退，受影响的历史材料已保留。'); }} />}</>;
}

function RollbackStep({ pipeline, step, onClose, onSaved }: { pipeline: PipelineView; step: PipelineStepView; onClose: () => void; onSaved: (value: PipelineView) => void }) {
  const [reason, setReason] = useState(''); const [error, setError] = useState<unknown>(null); const [busy, setBusy] = useState(false);
  async function submit(event: FormEvent) { event.preventDefault(); setBusy(true); setError(null); try { onSaved(await write<PipelineView>(`/pipelines/${pipeline.pipeline.id}/steps/${encodeURIComponent(step.step_key)}/rollback`, { expected_version: pipeline.pipeline.version, reason: reason.trim() })); } catch (cause) { setError(cause); } finally { setBusy(false); } }
  return <Dialog title="回退流水线步骤" subtitle={step.definition.name} onClose={onClose}><form className="modal-form" onSubmit={submit}><ErrorBanner error={error} /><div className="info-note">该步骤和依赖它的后续步骤将重新执行，历史交付会保留。受影响的 Agent 执行须先确认结束。</div><Field label="回退原因" required><textarea required rows={3} value={reason} onChange={event => setReason(event.target.value)} /></Field><footer className="modal-actions"><button type="button" className="button" onClick={onClose} disabled={busy}>取消</button><button className="button button-primary" disabled={busy}>确认回退</button></footer></form></Dialog>;
}

function ReassignStep({ pipeline, step, bootstrap, onClose, onSaved }: { pipeline: PipelineView; step: PipelineStepView; bootstrap: Bootstrap; onClose: () => void; onSaved: (value: PipelineView) => void }) {
  const internal = bootstrap.projects.find(project => project.id === pipeline.pipeline.project_id)?.scope === 'internal';
  const [team, setTeam] = useState(internal ? pipeline.pipeline.requesting_team_id : bootstrap.teams.find(entry => entry.id !== step.target_team_id)?.id || '');
  const [reason, setReason] = useState(''); const [error, setError] = useState<unknown>(null); const [busy, setBusy] = useState(false);
  async function submit(event: FormEvent) { event.preventDefault(); setBusy(true); setError(null); try { onSaved(await write<PipelineView>(`/pipelines/${pipeline.pipeline.id}/steps/${step.step_key}/reassign`, { expected_version: pipeline.pipeline.version, target_team_id: team, reason: reason.trim() })); } catch (cause) { setError(cause); } finally { setBusy(false); } }
  return <Dialog title="重新指派团队" subtitle={step.definition.name} onClose={onClose}><form className="modal-form" onSubmit={submit}><ErrorBanner error={error} /><Field label="接收团队" required hint={internal ? '组内协作固定为发起人的团队。' : undefined}><select required disabled={internal} value={team} onChange={event => setTeam(event.target.value)}>{bootstrap.teams.map(entry => <option value={entry.id} key={entry.id}>{entry.name}</option>)}</select></Field><Field label="调整原因" required><textarea required rows={3} value={reason} onChange={event => setReason(event.target.value)} /></Field><footer className="modal-actions"><button type="button" className="button" onClick={onClose}>取消</button><button className="button button-primary" disabled={busy}>发起接单请求</button></footer></form></Dialog>;
}
