import { useState } from 'react';
import { CheckCircle2, Copy, FilePlus2, Plus, RefreshCw } from 'lucide-react';
import { api, write } from '../api';
import { useApi } from '../hooks';
import type { Bootstrap, WorkflowTemplate, WorkflowTemplateList, WorkflowValidation, WorkflowVersion } from '../types';
import { EmptyState, ErrorBanner, Loading, PageHeader } from './ui';
import { WorkflowEditor } from './WorkflowEditor';

export function Workflows({ bootstrap, notify, onCreatePipeline }: { bootstrap: Bootstrap; notify: (message: string) => void; onCreatePipeline: (version: WorkflowVersion) => void }) {
  const { data, error, loading, refresh } = useApi<WorkflowTemplateList>('/workflow-templates');
  const [editing, setEditing] = useState<WorkflowTemplate | 'new' | null>(null);
  const [busy, setBusy] = useState('');
  const [actionError, setActionError] = useState<unknown>(null);
  const [validation, setValidation] = useState<{ id: string; errors: string[] } | null>(null);
  const canManage = (item: WorkflowTemplate) => bootstrap.me.role === 'admin' || (bootstrap.me.role === 'lead' && item.owner_team_id === bootstrap.me.team_id);
  async function action(template: WorkflowTemplate, actionName: 'validate' | 'publish' | 'clone') {
    setBusy(template.id); setActionError(null); setValidation(null);
    try {
      if (actionName === 'validate') {
        const result = await api<WorkflowValidation>(`/workflow-templates/${template.id}/validate`, { method: 'POST' });
        setValidation({ id: template.id, errors: result.errors });
        if (result.valid) notify('模板校验通过，可以发布。');
      } else {
        await write(`/workflow-templates/${template.id}/${actionName}`, actionName === 'publish' ? { expected_revision: template.draft_revision } : {});
        refresh(); notify(actionName === 'publish' ? '模板版本已发布。' : '已从最新版本复制草稿。');
      }
    } catch (reason) { setActionError(reason); } finally { setBusy(''); }
  }
  return <div className="page">
    <PageHeader title="流水线模板" subtitle="配置工作步骤、依赖关系、跨组角色和验收要求。发布后，新任务固定使用选定版本。" action={['lead', 'admin'].includes(bootstrap.me.role) ? <button className="button button-primary" onClick={() => setEditing('new')}><Plus size={17} />新建模板</button> : undefined} />
    <div className="info-note workflow-intro">没有前置步骤的工作可以并行开始；所有前置步骤验收通过后，后续步骤才会激活。</div>
    <ErrorBanner error={error || actionError} onRetry={refresh} />
    {loading ? <Loading label="正在读取模板…" /> : data?.items.length ? <div className="workflow-list">{data.items.map(template => <article className="workflow-card" key={template.id}>
      <div className="workflow-card-header"><div><h2>{template.name}</h2><p>{template.description || '未填写说明'}</p><small>{bootstrap.teams.find(team => team.id === template.owner_team_id)?.name || template.owner_team_id} · {template.versions.length} 个发布版本{template.draft ? ` · 草稿修订 ${template.draft_revision}` : ''}</small></div><span className="subtle-badge">{template.draft ? '草稿' : '已发布'}</span></div>
      {template.draft && <div className="workflow-preview">{template.draft.steps.map(step => <span key={step.key}>{step.name || '未命名步骤'}</span>)}</div>}
      {validation?.id === template.id && (validation.errors.length ? <div className="warning-note">{validation.errors.join('；')}</div> : <div className="info-note"><CheckCircle2 size={16} />草稿校验通过。</div>)}
      <div className="workflow-actions">{canManage(template) && template.draft && <><button className="button button-small" disabled={!!busy} onClick={() => setEditing(template)}>编辑草稿</button><button className="button button-small" disabled={!!busy} onClick={() => void action(template, 'validate')}>校验</button><button className="button button-primary button-small" disabled={!!busy} onClick={() => void action(template, 'publish')}>发布版本</button></>}{canManage(template) && !template.draft && template.versions.length > 0 && <button className="button button-small" disabled={!!busy} onClick={() => void action(template, 'clone')}><Copy size={14} />复制为新草稿</button>}</div>
      {template.versions.length > 0 && <details className="workflow-versions"><summary>已发布版本</summary>{template.versions.map(version => <div className="workflow-version" key={version.id}><div><strong>v{version.version} · {version.definition.name}</strong><small>{version.definition.steps.map(step => step.name).join(' · ')}</small></div><button className="text-button" onClick={() => onCreatePipeline(version)}>按此创建流水线</button></div>)}</details>}
    </article>)}</div> : !error && <EmptyState title="还没有流水线模板" text="先创建步骤和角色，校验并发布后就可以创建流水线任务。" action={['lead', 'admin'].includes(bootstrap.me.role) ? <button className="button" onClick={() => setEditing('new')}><FilePlus2 size={16} />新建模板</button> : undefined} />}
    <button className="text-button workflow-refresh" onClick={refresh}><RefreshCw size={14} />刷新模板</button>
    {editing && <WorkflowEditor key={editing === 'new' ? 'new' : editing.id} template={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onDraftSaved={refresh} onSaved={mode => { setEditing(null); refresh(); notify(mode === 'publish' ? '模板已发布，可以创建流水线。' : '模板草稿已保存，可以继续编辑或发布。'); }} />}
  </div>;
}
