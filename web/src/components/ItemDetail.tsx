import { useEffect, useRef, useState } from 'react';
import { ArrowRight, Check, CheckCheck, ChevronRight, CircleDot, Clipboard, Clock3, Download, FileText, GitBranch, Link2, MessageSquareText, MoreHorizontal, Play, Plus, RefreshCw, Send, ShieldAlert, Square, X } from 'lucide-react';
import { downloadArtifact } from '../api';
import { useApi } from '../hooks';
import type { Bootstrap, ItemDetail as ItemDetailType, Run } from '../types';
import { Avatar, date, EmptyState, ErrorBanner, Loading, priorityLabels, StatusBadge } from './ui';
import { ItemAction } from './ItemAction';
import { DeliveryAttachment } from './DeliveryAttachment';
import type { ActionName } from './ItemAction';

const runLabels: Record<string, string> = { queued: '已登记', starting: '启动中', running: '运行中', waiting_input: '等待输入', succeeded: '执行成功', failed: '执行失败', cancel_requested: '等待取消确认', cancelled: '已取消', unknown: '状态未知' };
const eventLabels: Record<string, string> = { 'work_item.accept': '接收了事项', 'work_item.decline': '退回了协作请求', 'work_item.start': '开始处理', 'work_item.spec': '更新了验收标准', 'work_item.dependencies': '添加了前置依赖', 'work_item.transfer_requests': '发起了团队转交', 'work_item.accept_transfer': '接收了转交', 'work_item.cancel': '取消了事项', 'delivery.submitted': '提交了交付', 'delivery.approve': '验收通过', 'delivery.request_changes': '要求修改交付', 'binding.linked': '关联了本地待办', 'run.queued': '登记了外部执行', 'run.starting': '回报执行启动中', 'run.running': '回报执行运行中', 'run.waiting_input': '回报执行等待输入', 'run.succeeded': '回报执行成功', 'run.failed': '回报执行失败', 'run.cancel_requested': '请求取消执行', 'run.cancelled': '确认执行已取消', 'run.unknown': '记录执行状态未知', 'work_item.created': '发起了事项', 'work_item.accepted': '接收了事项', 'work_item.started': '开始处理', 'work_item.progress': '更新了进展', 'work_item.delivered': '提交了交付', 'work_item.completed': '验收通过', 'work_item.cancelled': '取消了事项', 'work_item.transferred': '转交了事项', 'run.created': '登记了外部执行', 'run.updated': '更新了执行状态', 'delivery.created': '提交了交付', 'review.created': '记录了验收结论', 'binding.created': '关联了本地待办' };
eventLabels['work_item.reassign'] = '重新指派了事项';
export function ItemDetail({ id, bootstrap, onClose, onChanged, notify, onSelect }: { id: string; bootstrap: Bootstrap; onClose: () => void; onChanged: () => void; notify: (message: string) => void; onSelect: (id: string) => void }) {
  const { data: detail, error, loading, refresh } = useApi<ItemDetailType>(`/work-items/${id}`);
  const [tab, setTab] = useState('overview');
  const drawerRef = useRef<HTMLElement>(null);
  const [action, setAction] = useState<ActionName | null>(null);
  const [selectedRun, setSelectedRun] = useState<Run | undefined>();
  const [moreOpen, setMoreOpen] = useState(false);
  const [downloadError, setDownloadError] = useState<unknown>(null);
  useEffect(() => { setTab('overview'); setAction(null); setMoreOpen(false); }, [id]);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement;
    if (!action) drawerRef.current?.focus();
    function handleEscape(event: KeyboardEvent) {
      if (action) return;
      if (event.key === 'Escape') onClose();
      if (event.key === 'Tab') {
        const elements = Array.from(drawerRef.current?.querySelectorAll<HTMLElement>('button:not(:disabled),a[href],input:not(:disabled),select:not(:disabled),textarea:not(:disabled)') || []);
        const first = elements[0], last = elements[elements.length - 1];
        if (event.shiftKey && (document.activeElement === first || document.activeElement === drawerRef.current)) { event.preventDefault(); last?.focus(); }
        if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
      }
    }
    document.addEventListener('keydown', handleEscape);
    const overflow = document.body.style.overflow; document.body.style.overflow = 'hidden';
    return () => { document.removeEventListener('keydown', handleEscape); document.body.style.overflow = overflow; previous?.focus(); };
  }, [onClose, action]);
  const teamName = (teamId: string) => bootstrap.teams.find(team => team.id === teamId)?.name || teamId;
  const userName = (userId?: string | null) => bootstrap.users.find(user => user.id === userId)?.name || (userId || '待分配');
  const item = detail?.item;
  const inputArtifacts = item?.input_artifacts ?? [];
  const pipeline = detail?.pipeline_context;
  const pendingAssignee = item?.requested_assignee_id ?? (
    item?.status === 'open' && item.pending_target_team_id && pipeline?.current && ['active', 'paused'].includes(pipeline.pipeline_status)
      ? pipeline.requested_assignee_id : null
  );
  const displayedAssignee = item?.assignee_id || pendingAssignee;
  const can = (...actions: string[]) => !!detail?.allowed_actions.some(action => actions.includes(action));
  const openAction = (next: ActionName, run?: Run) => { setSelectedRun(run); setMoreOpen(false); setAction(next); };
  const afterSave = (message: string) => { setAction(null); refresh(); onChanged(); notify(message); };
  const moreActions: { action: ActionName; label: string; allowed: boolean }[] = [
    { action: 'transfer-requests', label: '转交给其他团队', allowed: can('transfer-requests') },
    { action: 'spec', label: '更新验收标准', allowed: can('spec') },
    { action: 'dependencies', label: '添加依赖事项', allowed: can('dependencies') },
    { action: 'cancel', label: '取消事项', allowed: can('cancel') },
  ];
  return <><div className="drawer-backdrop" onMouseDown={event => { if (event.target === event.currentTarget && !action) onClose(); }}><aside className="detail-drawer" ref={drawerRef} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="detail-title"><header className="drawer-top"><span><FileText size={16} />事项详情{item && <span className="drawer-number">{item.number}</span>}</span><div><button className="icon-button" onClick={refresh} aria-label="刷新事项详情"><RefreshCw size={17} className={loading ? 'spin' : ''} /></button><button className="icon-button" onClick={onClose} aria-label="关闭事项详情"><X size={20} /></button></div></header><ErrorBanner error={error} onRetry={refresh} />{loading ? <Loading label="正在读取事项详情…" /> : detail && item && <>
      <div className="detail-heading"><div className="detail-status-row"><StatusBadge status={item.status} declined={!item.pending_target_team_id} /><span className={`priority priority-${item.priority}`}>{priorityLabels[item.priority]}优先级</span><span className="detail-version">版本 {item.version}</span></div><h2 id="detail-title">{item.title}</h2><div className="detail-summary"><span>{teamName(item.requesting_team_id)}</span><ArrowRight size={13} /><span>{teamName(item.owner_team_id)}</span><span className="detail-separator">·</span><span>{bootstrap.projects.find(project => project.id === item.project_id)?.name || item.project_id}</span></div><div className="detail-actions">
        {can('accept') && <button className="button button-primary" onClick={() => openAction('accept')}><Check size={16} />接单</button>}
        {can('decline') && <button className="button" onClick={() => openAction('decline')}>退回请求</button>}
        {can('reassign') && <button className="button button-primary" onClick={() => openAction('reassign')}>重新指派</button>}
        {can('accept-transfer') && <button className="button button-primary" onClick={() => openAction('accept-transfer')}><Check size={16} />接收转交</button>}
        {can('start') && <button className="button button-primary" onClick={() => openAction('start')}><Play size={15} />开始处理</button>}
        {can('progress') && <button className="button" onClick={() => openAction('progress')}><MessageSquareText size={16} />记录进展</button>}
        {can('deliveries', 'submit', 'submit_delivery') && <button className="button button-primary" onClick={() => openAction('deliveries')}><Send size={15} />提交交付</button>}
        {can('approve', 'reviews', 'review') && item.status === 'review' && <><button className="button button-primary" onClick={() => openAction('approve')}><CheckCheck size={16} />验收通过</button><button className="button" onClick={() => openAction('request_changes')}>要求修改</button></>}
        {moreActions.some(entry => entry.allowed) && <div className="more-menu-wrap"><button className="button icon-button more-button" onClick={() => setMoreOpen(!moreOpen)} aria-label="更多事项操作" aria-expanded={moreOpen}><MoreHorizontal size={20} /></button>{moreOpen && <div className="dropdown-menu">{moreActions.filter(entry => entry.allowed).map(entry => <button key={entry.action} className={entry.action === 'cancel' ? 'danger-text' : ''} onClick={() => openAction(entry.action)}>{entry.label}</button>)}</div>}</div>}
      </div></div>
      <div className="tabs detail-tabs" role="tablist" aria-label="事项详情分类">{[['overview', '事项概览'], ['deliveries', '交付与验收'], ['runs', '执行与关联'], ['activity', '活动记录']].map(([key, label]) => <button key={key} role="tab" aria-selected={tab === key} className={tab === key ? 'tab-active' : ''} onClick={() => setTab(key)}>{label}{key === 'deliveries' && detail.deliveries.length > 0 && <span className="tab-count">{detail.deliveries.length}</span>}</button>)}</div>
      <div className="detail-body">
        {tab === 'overview' && <>
          {detail.pipeline_context && <div className="info-note"><GitBranch size={16} /><span>流水线步骤 {detail.pipeline_context.step_key} · 第 {detail.pipeline_context.ordinal} 轮。必需材料：{detail.pipeline_context.required_artifact_kinds.join('、')}。</span></div>}
          {detail.pipeline_context?.input_snapshot.upstream_deliveries.map(source => <div className="info-note" key={source.delivery_id}><ArrowRight size={16} /><span>上一步交付：{source.summary} <button className="text-button" onClick={() => onSelect(source.work_item_id)}>查看来源事项</button></span></div>)}
          {item.pending_target_team_id && <div className="info-note"><ArrowRight size={16} /><span>等待 <strong>{pendingAssignee ? `${userName(pendingAssignee)}（${teamName(item.pending_target_team_id)}）` : teamName(item.pending_target_team_id)}</strong> 接收。当前责任仍在 {teamName(item.owner_team_id)}。</span></div>}
          {item.blocked_reason && <div className="warning-note"><ShieldAlert size={18} /><div><strong>存在阻塞</strong><p>{item.blocked_reason}</p>{item.waiting_on && <small>等待：{item.waiting_on}</small>}</div></div>}
          <dl className="detail-properties"><div><dt>负责人</dt><dd>{displayedAssignee && <Avatar small name={userName(displayedAssignee)} />}{userName(displayedAssignee)}{pendingAssignee && '（待接收）'}</dd></div><div><dt>验收人</dt><dd><Avatar small name={userName(item.reviewer_id)} />{userName(item.reviewer_id)}</dd></div><div><dt>负责团队</dt><dd>{teamName(item.owner_team_id)}</dd></div><div><dt>约定交付</dt><dd><Clock3 size={14} />{date(item.due_at)}</dd></div></dl>
          <section className="detail-section"><h3>背景与目标</h3><p className="pre-line">{item.description || '暂未填写背景描述。'}</p></section>
          {inputArtifacts.length > 0 && <section className="detail-section"><h3>原材料</h3><ErrorBanner error={downloadError} /><div className="attachment-list">{inputArtifacts.map((artifact, index) => <button key={`${artifact.url}-${index}`} onClick={() => downloadArtifact(artifact.url, artifact.label).catch(setDownloadError)}>{artifact.url.startsWith('artifact:') ? <FileText size={17} /> : <Link2 size={17} />}<span>{artifact.label}<small>{artifact.url.startsWith('artifact:') ? '已上传附件' : artifact.url}</small></span><Download size={16} /></button>)}</div></section>}
          <section className="detail-section"><div className="section-title"><h3>验收标准</h3><span className="subtle-badge">v{item.spec_revision}</span>{can('spec') && <button className="text-button" onClick={() => openAction('spec')}>编辑标准</button>}</div><ol className="criteria-list">{item.acceptance_spec.map((entry, index) => <li key={index}><span>{String(index + 1).padStart(2, '0')}</span>{entry}</li>)}</ol></section>
          {item.next_action && <section className="detail-section"><h3>{item.status === 'open' && !item.pending_target_team_id ? '退回原因' : '下一步'}</h3><p className="next-action"><ArrowRight size={16} />{item.next_action}</p></section>}
          <section className="detail-section"><div className="section-title"><h3>依赖事项</h3>{can('dependencies') && <button className="text-button" onClick={() => openAction('dependencies')}><Plus size={13} />添加依赖</button>}</div>{detail.dependencies.length ? <div className="dependencies-list">{detail.dependencies.map(dependency => <button key={dependency.id} onClick={() => onSelect(dependency.id)}><GitBranch size={15} /><span><small>{dependency.number}</small>{dependency.title}</span><StatusBadge status={dependency.status} declined={!dependency.pending_target_team_id} /><ChevronRight size={15} /></button>)}</div> : <p className="muted">暂无前置依赖。</p>}</section>
          <section className="detail-section"><div className="section-title"><h3>最近进展</h3>{can('progress') && <button className="text-button" onClick={() => openAction('progress')}>记录进展</button>}</div>{detail.progress.length ? <div className="progress-list">{detail.progress.slice().sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, 5).map(progress => <article className="progress-entry" key={progress.id}><Avatar small name={userName(progress.author_id)} /><div><header><strong>{userName(progress.author_id)}</strong><time>{date(progress.created_at, true)}</time></header><p className="pre-line">{progress.summary}</p>{progress.next_action && <small>下一步：{progress.next_action}</small>}</div></article>)}</div> : <p className="muted">还没有进展记录。</p>}</section>
          <div className="detail-id"><span>事项 ID：{item.id}</span><button className="icon-button" onClick={() => navigator.clipboard.writeText(item.id).then(() => notify('事项 ID 已复制')).catch(() => notify(`事项 ID：${item.id}`))} aria-label="复制事项 ID"><Clipboard size={14} /></button></div>
        </>}
        {tab === 'deliveries' && <><ErrorBanner error={downloadError} />{detail.deliveries.length ? detail.deliveries.slice().sort((a, b) => b.sequence - a.sequence).map(delivery => <article className="delivery-entry" key={delivery.id}><header><span className="delivery-icon"><FileText size={20} /></span><div><h3>第 {delivery.sequence} 次交付{delivery.id === item.current_delivery_id && <span className="subtle-badge">最新交付</span>}</h3><p>{delivery.pipeline_attempt_id && pipeline && <>{delivery.pipeline_attempt_id === pipeline.attempt_id ? `第 ${pipeline.ordinal} 轮` : '历史轮次'} · </>}{userName(delivery.submitted_by)} · {date(delivery.created_at, true)} · 标准 v{delivery.spec_revision}</p></div></header><p className="pre-line">{delivery.summary}</p><div className="attachment-list">{delivery.artifacts.map((artifact, index) => <DeliveryAttachment key={`${artifact.url}-${index}`} artifact={artifact} />)}</div>{detail.reviews.filter(review => review.delivery_id === delivery.id).map(review => <div className={`review-note ${review.decision === 'approve' ? 'review-approved' : ''}`} key={review.id}><CheckCheck size={16} /><div><strong>{review.decision === 'approve' ? '验收通过' : '要求修改'}</strong><small>{userName(review.reviewer_id)} · {date(review.created_at, true)}</small>{review.reason && <p>{review.reason}</p>}</div></div>)}</article>) : <EmptyState title="还没有交付" text="处理完成后提交交付物，由约定的验收人确认结果。" action={can('deliveries', 'submit') && <button className="button button-primary" onClick={() => openAction('deliveries')}><Send size={15} />提交交付</button>} />}</>}
        {tab === 'runs' && <><div className="connection-notice"><span className="offline-dot" /><div><strong>原生 DSH / Superagent 桥接未连接</strong><p>可登记外部执行与本地待办关联；当前网页不会启动宿主中的 agent。</p></div></div><section className="detail-section"><div className="section-title"><h3>执行记录</h3>{can('runs', 'run') && <button className="text-button" onClick={() => openAction('runs')}><Plus size={14} />登记外部执行</button>}</div>{detail.runs.length ? detail.runs.slice().sort((a, b) => b.created_at.localeCompare(a.created_at)).map(run => <article className="run-entry" key={run.id}><header><span className="run-icon"><Play size={16} /></span><div><strong>{run.harness}</strong><small>{run.id}</small></div><span className={`run-status run-${run.status}`}>{runLabels[run.status] || run.status}</span></header><dl><div><dt>工作区</dt><dd>{run.workspace_ref}</dd></div><div><dt>客户端</dt><dd>{run.client_instance_id}</dd></div><div><dt>最近回报</dt><dd>{date(run.last_seen_at, true)}</dd></div></dl>{run.result_summary && <p className="run-summary pre-line">{run.result_summary}</p>}{bootstrap.me.id === run.requested_by && !['succeeded', 'failed', 'cancelled'].includes(run.status) && <footer><button className="button button-small" onClick={() => openAction('run-event', run)}>回报执行状态</button>{run.status !== 'cancel_requested' && <button className="text-button muted" onClick={() => openAction('run-cancel', run)}><Square size={12} />请求取消</button>}</footer>}</article>) : <div className="inline-empty"><Play size={19} /><span>尚未关联执行记录</span></div>}</section><section className="detail-section"><div className="section-title"><h3>本地待办关联</h3>{can('bindings', 'bind') && <button className="text-button" onClick={() => openAction('bindings')}><Link2 size={14} />添加关联</button>}</div>{detail.bindings.length ? detail.bindings.map(binding => <article className="binding-entry" key={binding.id}><Link2 size={18} /><div><strong>{binding.harness} · {binding.client_instance_id}</strong><p>{binding.workspace_ref}</p><small>待办 {binding.local_todo_id || '未填写'} · 会话 {binding.session_id || '未填写'}</small></div></article>) : <div className="inline-empty"><Link2 size={19} /><span>尚未关联本地待办</span></div>}</section></>}
        {tab === 'activity' && (detail.events.length ? <ol className="activity-list">{detail.events.slice().sort((a, b) => b.id - a.id).map(event => <li key={event.id}><span className="timeline-dot"><CircleDot size={14} /></span><div><p><strong>{userName(event.actor_id)}</strong> {eventLabels[event.type] || event.type}</p><time>{date(event.created_at, true)}</time>{typeof event.payload?.summary === 'string' && <p className="activity-summary">{event.payload.summary}</p>}</div></li>)}</ol> : <EmptyState title="暂无活动记录" text="接单、进展、交付与验收操作会记录在这里。" />)}
      </div>
    </>}</aside></div>{action && detail && <ItemAction key={`${action}-${selectedRun?.id || ''}`} action={action} detail={detail} bootstrap={bootstrap} run={selectedRun} onClose={() => setAction(null)} onSaved={afterSave} onConflict={() => { refresh(); onChanged(); }} />}</>;
}
