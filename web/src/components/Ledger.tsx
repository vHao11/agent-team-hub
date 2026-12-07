import { useEffect, useState } from 'react';
import { ArrowRight, Clock3, Plus, RefreshCw, Search, ShieldAlert } from 'lucide-react';
import { useApi, useDebounced } from '../hooks';
import type { Bootstrap, ItemList, ListedWorkItem, Page, Status, View } from '../types';
import { Avatar, date, EmptyState, ErrorBanner, Loading, PageHeader, priorityLabels, StatusBadge, statusLabels } from './ui';

const personalTabs: { view: View; name: string }[] = [
  { view: 'personal', name: '负责、待接收与验收' }, { view: 'mine', name: '负责或待接收' },
  { view: 'review', name: '待我验收' }, { view: 'requested', name: '我发起的' },
];
const inboxTabs: { view: View; name: string }[] = [
  { view: 'inbox_pending', name: '全部待接收' }, { view: 'inbox_new', name: '新请求' },
  { view: 'inbox_transfer', name: '待接收转交' },
];
const pageSize = 20;

export function Ledger({ page, bootstrap, revision, onSelect, onCreate }: { page: Page; bootstrap: Bootstrap; revision: number; onSelect: (id: string) => void; onCreate: () => void }) {
  const [view, setView] = useState<View>(page === 'mine' ? 'personal' : page === 'inbox' ? 'inbox_pending' : 'all');
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('');
  const [team, setTeam] = useState('');
  const [offset, setOffset] = useState(0);
  const q = useDebounced(query);
  const params = new URLSearchParams({ view, limit: String(pageSize), offset: String(offset), include_summary: 'true', include_pending_assignee: 'true', ...(q ? { q } : {}), ...(status ? { status } : {}), ...(team ? { team_id: team } : {}) });
  const requestPath = `/work-items?${params}`;
  const { data, loading, error, refresh, settledPath } = useApi<ItemList>(requestPath, revision);
  const busy = loading || settledPath !== requestPath || q !== query;

  // A completed action may remove the final item from the current page.
  useEffect(() => {
    if (!busy && data && offset > 0 && offset >= data.total) setOffset(Math.max(0, Math.ceil(data.total / pageSize) - 1) * pageSize);
  }, [data, busy, offset]);

  const currentTeam = bootstrap.teams.find(entry => entry.id === bootstrap.me.team_id)?.name || bootstrap.me.team_id;
  const title = page === 'mine' ? '我的工作' : page === 'inbox' ? '团队收件箱' : '跨组台账';
  const subtitle = page === 'mine' ? `${bootstrap.me.name}的负责、待接收事项与待验收交付。` : page === 'inbox' ? `等待${currentTeam}接收的协作请求与转交。` : '查询工作空间内跨团队协作的责任、进展与交付。';
  const teamName = (id: string) => bootstrap.teams.find(entry => entry.id === id)?.name || id;
  const userName = (id: string | null) => bootstrap.users.find(entry => entry.id === id)?.name || '待分配';
  const tabs = page === 'mine' ? personalTabs : page === 'inbox' ? inboxTabs : [];
  const statuses = (Object.keys(statusLabels) as Status[]).filter(value => {
    if (view === 'review') return value === 'review';
    if (view === 'inbox_new') return value === 'open';
    if (view === 'inbox_transfer') return value === 'accepted' || value === 'active';
    if (view === 'inbox_pending') return value === 'open' || value === 'accepted' || value === 'active';
    return true;
  });
  const summary = data?.summary;
  const stats = page === 'mine'
    ? [{ label: '当前结果', value: data?.total }, { label: '负责或待接收', value: summary?.mine }, { label: '待我验收', value: summary?.my_review }, { label: '已完成', value: summary?.done }]
    : page === 'inbox'
      ? [{ label: '待接收结果', value: data?.total }, { label: '新请求', value: summary?.new_requests }, { label: '待接收转交', value: summary?.transfers }, { label: '紧急', value: summary?.urgent }]
      : [{ label: '当前结果', value: data?.total }, { label: '处理中', value: summary?.active }, { label: '待验收', value: summary?.review }, { label: '未结束的阻塞', value: summary?.blocked, warning: Boolean(summary?.blocked) }];
  const hasFilters = Boolean(query || status || team);
  const emptyTitle = hasFilters ? '没有找到匹配事项' : page === 'inbox' ? (view === 'inbox_new' ? '暂无新请求' : view === 'inbox_transfer' ? '暂无待接收转交' : '团队收件箱已清空') : page === 'mine' ? (view === 'review' ? '暂无待我验收的事项' : view === 'requested' ? '暂无我发起的事项' : view === 'mine' ? '暂无负责或待接收的事项' : '暂无负责、待接收或待验收的事项') : '当前没有事项';
  const emptyText = hasFilters ? '调整搜索关键词或筛选条件后再试。' : page === 'inbox' ? '发给本团队的请求或转交会出现在这里。' : page === 'mine' ? (view === 'requested' ? '你发起的协作事项会出现在这里。' : view === 'review' ? '需要你验收的交付会出现在这里。' : view === 'mine' ? '分配给你的事项会出现在这里。' : '分配给你的事项和需要你验收的交付会出现在这里。') : '发起协作事项后，可在这里追踪跨团队进展。';

  function renderItem(item: ListedWorkItem) {
    const overdue = item.due_at && new Date(item.due_at).getTime() < Date.now() && !['done', 'cancelled'].includes(item.status);
    const pending = item.pending_target_team_id && ['open', 'accepted', 'active'].includes(item.status);
    const pendingAssignee = item.pending_assignee_id === undefined ? (item.requested_assignee_id ?? null) : item.pending_assignee_id;
    const displayedAssignee = item.assignee_id || pendingAssignee;
    const assignee = <span className="assignee">{displayedAssignee ? <Avatar name={userName(displayedAssignee)} small /> : <span className="avatar avatar-small avatar-unassigned">—</span>}{userName(displayedAssignee)}{pendingAssignee && '（待接收）'}</span>;
    const owner = <><span className="team-cell">{teamName(item.owner_team_id)}</span>{page !== 'ledger' && assignee}{item.pending_target_team_id && page !== 'inbox' && <span className="pending-team"><ArrowRight size={11} />{pending ? `${teamName(item.pending_target_team_id)}待接收` : `原接收目标：${teamName(item.pending_target_team_id)}`}</span>}</>;
    const due = <span className={overdue ? 'overdue' : 'date-text'}>{overdue && <Clock3 size={12} />}{date(item.due_at)}</span>;
    return <tr key={item.id} onClick={() => onSelect(item.id)}>
      <td className="item-title-cell"><button className="item-title" onClick={event => { event.stopPropagation(); onSelect(item.id); }}>{item.title}</button><div className="item-meta"><span>{item.number}</span>{item.priority !== 'normal' && <span className={`priority priority-${item.priority}`}>{priorityLabels[item.priority]}</span>}{item.blocked_reason && <span className="blocked-inline"><ShieldAlert size={12} />存在阻塞</span>}</div></td>
      {page === 'inbox' ? <><td data-label="类型"><span className="role-tag">{item.status === 'open' ? '新请求' : '转交'}</span></td><td data-label="状态"><StatusBadge status={item.status} declined={!item.pending_target_team_id} /></td><td data-label="当前责任">{owner}</td></> : <><td data-label="状态"><StatusBadge status={item.status} declined={!item.pending_target_team_id} /></td>{page === 'mine' ? <><td data-label="与我关系"><div className="role-tags">{pendingAssignee === bootstrap.me.id && <span className="role-tag">待我接收</span>}{item.assignee_id === bootstrap.me.id && <span className="role-tag">我负责</span>}{item.reviewer_id === bootstrap.me.id && item.status === 'review' && <span className="role-tag role-tag-review">待我验收</span>}{item.requester_id === bootstrap.me.id && <span className="role-tag role-tag-muted">我发起</span>}</div></td><td data-label="负责团队">{owner}</td></> : <><td data-label="负责团队">{owner}</td><td data-label="负责人">{assignee}</td></>}</>}
      <td data-label="约定交付">{due}</td><td data-label="最近更新" className="muted date-text">{date(item.updated_at, true)}</td>
    </tr>;
  }

  return <div className={`page ledger-page ledger-page-${page}`}><PageHeader title={title} subtitle={subtitle} action={<button className="button button-primary" onClick={onCreate}><Plus size={18} />发起事项</button>} />
    <section className="stats-strip" aria-label={`${title}统计`} aria-busy={busy}>{stats.map(stat => <div key={stat.label}><span>{stat.label}</span><strong className={'warning' in stat && stat.warning ? 'stat-warning' : ''}>{busy ? '—' : stat.value ?? '—'}</strong></div>)}</section>
    <p className="ledger-scope">统计与当前分类、搜索和筛选结果一致，包含所有分页。{page === 'mine' ? '指定给你的待接收事项也会显示在这里；接收前责任仍在发起团队。' : page === 'inbox' ? '接收前责任仍在当前负责团队；事项也可能出现在负责人的工作和跨组台账中。' : '同一事项也可能因个人职责或团队待接收而出现在其他页面。'}</p>
    {tabs.length > 0 && <div className="tabs ledger-tabs" role="tablist" aria-label={`${title}分类`}>{tabs.map(tab => <button key={tab.view} role="tab" aria-selected={view === tab.view} className={view === tab.view ? 'tab-active' : ''} onClick={() => { setView(tab.view); setStatus(''); setOffset(0); }}>{tab.name}</button>)}</div>}
    <div className="table-toolbar"><label className="search-input"><Search size={17} /><input value={query} onChange={event => { setQuery(event.target.value); setOffset(0); }} placeholder="搜索事项编号、标题…" aria-label="搜索事项" /></label><select aria-label="筛选事项状态" value={status} onChange={event => { setStatus(event.target.value); setOffset(0); }}><option value="">全部状态</option>{statuses.map(key => <option key={key} value={key}>{statusLabels[key]}</option>)}</select>{page !== 'inbox' && <select aria-label="筛选责任或接收团队" value={team} onChange={event => { setTeam(event.target.value); setOffset(0); }}><option value="">全部责任/接收团队</option>{bootstrap.teams.map(entry => <option key={entry.id} value={entry.id}>{entry.name}</option>)}</select>}<button className="button refresh-button" onClick={refresh} aria-label="刷新事项"><RefreshCw size={16} className={busy ? 'spin' : ''} /><span>刷新</span></button></div>
    <ErrorBanner error={busy ? null : error} onRetry={refresh} />
    <div className="ledger-table-wrap">{busy ? <Loading label="正在读取事项…" /> : data?.items.length ? <table className="ledger-table"><thead><tr><th>事项</th>{page === 'inbox' ? <><th>类型</th><th>状态</th><th>当前责任</th></> : <><th>状态</th>{page === 'mine' ? <><th>与我关系</th><th>负责团队</th></> : <><th>负责团队</th><th>负责人</th></>}</>}<th>约定交付</th><th>最近更新</th></tr></thead><tbody>{data.items.map(renderItem)}</tbody></table> : !error && <EmptyState title={emptyTitle} text={emptyText} action={hasFilters ? <button className="button" onClick={() => { setQuery(''); setStatus(''); setTeam(''); setOffset(0); }}>清除筛选</button> : page === 'ledger' ? <button className="button" onClick={onCreate}><Plus size={16} />发起事项</button> : undefined} />}</div>
    {data && !busy && <footer className="table-footer"><span>{data.total ? `显示 ${offset + 1}–${Math.min(offset + data.items.length, data.total)} 项，共 ${data.total} 项` : '共 0 项'}</span>{data.total > pageSize && <div className="pagination"><button className="button button-small" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - pageSize))}>上一页</button><button className="button button-small" disabled={offset + pageSize >= data.total} onClick={() => setOffset(offset + pageSize)}>下一页</button></div>}<span className="table-hint">点击事项查看进展与操作</span></footer>}
  </div>;
}
