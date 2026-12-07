import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { ArrowLeft, ArrowRight, Check, GitBranch } from 'lucide-react';
import { write } from '../api';
import { useApi } from '../hooks';
import type { Bootstrap, PipelineView, WorkflowVersion, WorkflowTemplateList } from '../types';
import { Dialog, ErrorBanner, Field, Loading } from './ui';
import { dependencySummary } from './workflowHelpers';
import { WorkflowPreview } from './WorkflowPreview';

type Priority = 'normal' | 'high' | 'urgent';
const wizardLabels = ['选择模板', '任务信息', '安排角色'];

export function CreatePipeline({ bootstrap, initialVersion, onClose, onCreated, onManageTemplates }: { bootstrap: Bootstrap; initialVersion: WorkflowVersion | null; onClose: () => void; onCreated: (value: PipelineView) => void; onManageTemplates: () => void }) {
  const { data, loading, error: loadError, refresh: onRetry } = useApi<WorkflowTemplateList>('/workflow-templates');
  const versions = data?.items.flatMap(template => template.versions) ?? [];
  const [versionId, setVersionId] = useState(initialVersion?.id || '');
  const effectiveVersionId = versionId || versions[0]?.id || '';
  const version = versions.find(entry => entry.id === effectiveVersionId) || (initialVersion?.id === effectiveVersionId ? initialVersion : undefined);
  const [stage, setStage] = useState(initialVersion ? 1 : 0);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [project, setProject] = useState(bootstrap.projects[0]?.id || '');
  const [priority, setPriority] = useState<Priority>('normal');
  const [due, setDue] = useState('');
  const [bindings, setBindings] = useState<Record<string, string>>({});
  const [assignees, setAssignees] = useState<Record<string, string>>({});
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  useEffect(() => { scrollRef.current?.scrollTo({ top: 0 }); }, [stage]);
  useEffect(() => { if (error) scrollRef.current?.scrollTo({ top: 0 }); }, [error]);
  const selectedProject = bootstrap.projects.find(entry => entry.id === project);
  const internal = selectedProject?.scope === 'internal';
  function bindingsFor(values: Record<string, string>, projectId: string) {
    return bootstrap.projects.find(entry => entry.id === projectId)?.scope === 'internal'
      ? { ...values, ...Object.fromEntries((version?.definition.roles || []).filter(role => role.kind === 'team').map(role => [role.key, bootstrap.me.team_id])) }
      : values;
  }
  const effectiveBindings = bindingsFor(bindings, project);
  function validAssignees(values: Record<string, string>, nextBindings: Record<string, string>) {
    return Object.fromEntries(Object.entries(values).filter(([key, id]) => {
      const step = version?.definition.steps.find(entry => entry.key === key);
      const user = bootstrap.users.find(entry => entry.id === id);
      return !!step && !!user && user.team_id === nextBindings[step.team_role] && user.id !== nextBindings[step.reviewer_role];
    }));
  }
  function changeVersion(id: string) {
    if (id !== effectiveVersionId) { setVersionId(id); setBindings({}); setAssignees({}); }
    setError(null);
  }
  function changeProject(id: string) {
    setProject(id);
    setError(null);
    setAssignees(current => validAssignees(current, bindingsFor(bindings, id)));
  }
  function changeBinding(key: string, value: string) {
    const next = { ...bindings, [key]: value };
    setBindings(next);
    setError(null);
    setAssignees(current => validAssignees(current, bindingsFor(next, project)));
  }
  function next() {
    setError(null);
    if (stage === 0 && !version) { setError(new Error('请选择已发布的模板。')); return; }
    if (stage === 1 && (!title.trim() || !project)) { setError(new Error('请填写任务名称并选择协作项目。')); return; }
    setStage(current => Math.min(current + 1, 2));
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (stage < 2) { next(); return; }
    setError(null);
    if (!version || !title.trim() || !project) { setStage(!version ? 0 : 1); setError(new Error('请先完成模板和任务信息。')); return; }
    const missingRole = version.definition.roles.find(role => !effectiveBindings[role.key]);
    if (missingRole) { setError(new Error(`请选择${missingRole.label}（${missingRole.kind === 'team' ? '团队' : '验收人'}）。`)); return; }
    setBusy(true);
    try {
      const chosenAssignees = validAssignees(assignees, effectiveBindings);
      onCreated(await write<PipelineView>('/pipelines', { title: title.trim(), description: description.trim(), project_id: project,
        template_version_id: version.id, role_bindings: effectiveBindings, assignees: chosenAssignees, priority,
        due_at: due ? new Date(`${due}T18:00:00`).toISOString() : null }));
    } catch (reason) { setError(reason); } finally { setBusy(false); }
  }
  return <Dialog title="创建流水线任务" subtitle="从已发布模板出发，安排这次任务的团队、验收人和步骤。" onClose={onClose} wide>
    <form className="pipeline-wizard builder-form" onSubmit={submit} noValidate>
      <div className="builder-scroll" ref={scrollRef}>
        {loading ? <Loading label="正在读取模板…" /> : loadError ? <><ErrorBanner error={loadError} /><button type="button" className="button button-small" onClick={onRetry}>重试加载</button></> : !versions.length && !initialVersion ? <div className="wizard-empty"><GitBranch size={25} /><h3>还没有已发布的模板</h3><p>先创建并发布模板，之后就可以在这里安排流水线任务。</p><button type="button" className="button button-primary" onClick={onManageTemplates}>前往流水线模板</button></div> : <>
          <nav className="wizard-progress" aria-label="创建进度">{wizardLabels.map((label, index) => <button type="button" key={label} className={`wizard-progress-item ${index === stage ? 'is-current' : ''} ${index < stage ? 'is-complete' : ''}`} aria-current={index === stage ? 'step' : undefined} disabled={index > stage || busy} onClick={() => { setStage(index); setError(null); }}><span>{index < stage ? <Check size={14} /> : index + 1}</span>{label}</button>)}</nav>
          <ErrorBanner error={error} />
          <div className="wizard-layout"><div className="wizard-main">
            {stage === 0 && <section><div className="wizard-section-heading"><h3>选择流水线模板</h3><p>选择一个已发布版本，创建后流程规则保持不变。</p></div><div className="wizard-version-list">{versions.map(entry => <button type="button" key={entry.id} className={`wizard-version ${entry.id === effectiveVersionId ? 'is-selected' : ''}`} aria-pressed={entry.id === effectiveVersionId} onClick={() => changeVersion(entry.id)}><span className="wizard-version-icon"><GitBranch size={17} /></span><span><strong>{entry.definition.name} <small>v{entry.version}</small></strong><span>{entry.definition.description || '暂无模板说明'}</span><small>{entry.definition.steps.length} 个步骤 · {entry.definition.roles.length} 个角色</small></span><span className="wizard-version-check">{entry.id === effectiveVersionId && <Check size={15} />}</span></button>)}</div></section>}
            {stage === 1 && <section><div className="wizard-section-heading"><h3>填写任务信息</h3><p>说明这次要完成的目标，方便参与团队理解背景。</p></div><Field label="任务名称" required><input maxLength={500} value={title} onChange={event => { setTitle(event.target.value); setError(null); }} placeholder="例如：接口版本兼容改造" /></Field>
              <Field label="目标与背景"><textarea rows={4} value={description} onChange={event => setDescription(event.target.value)} placeholder="说明需要完成什么，以及接手人需要了解的背景" /></Field>
              <div className="form-grid"><Field label="协作项目" required><select value={project} onChange={event => changeProject(event.target.value)}><option value="">请选择项目</option>{bootstrap.projects.map(entry => <option key={entry.id} value={entry.id}>{entry.name} · {entry.scope === 'internal' ? '组内协作' : '自由协作'}</option>)}</select></Field><Field label="优先级"><select value={priority} onChange={event => setPriority(event.target.value as Priority)}><option value="normal">普通</option><option value="high">较高</option><option value="urgent">紧急</option></select></Field></div>
              <Field label="约定交付日期"><input type="date" value={due} onChange={event => setDue(event.target.value)} /></Field>
            </section>}
            {stage === 2 && version && <section><div className="wizard-section-heading"><h3>绑定流程角色</h3><p>为模板角色选择具体团队和验收人。接收团队确认接单前，责任仍在发起团队。</p></div>
              {internal && <div className="info-note">组内协作项目的承接团队固定为当前团队。</div>}
              <div className="form-grid">{version.definition.roles.map(role => <Field key={role.key} label={`${role.label}（${role.kind === 'team' ? '团队' : '验收人'}）`} required><select disabled={internal && role.kind === 'team'} value={effectiveBindings[role.key] || ''} onChange={event => changeBinding(role.key, event.target.value)}><option value="">请选择</option>{role.kind === 'team' ? bootstrap.teams.map(team => <option key={team.id} value={team.id}>{team.name}</option>) : bootstrap.users.map(user => <option key={user.id} value={user.id}>{user.name} · {bootstrap.teams.find(team => team.id === user.team_id)?.name}</option>)}</select></Field>)}</div>
              <div className="wizard-section-heading wizard-step-heading"><h3>步骤处理人 <span>可选</span></h3><p>可提前指定团队成员；留空则由承接团队接单时安排。处理人与验收人须为不同账号。</p></div>
              <div className="wizard-assignees">{version.definition.steps.map((step, index) => <div className="wizard-assignee" key={step.key}><span className="flow-number">{index + 1}</span><div className="wizard-assignee-copy"><strong>{step.name}</strong><small>{dependencySummary(version.definition.steps, index)}</small></div><Field label={`${step.name}处理人（可选）`}><select value={assignees[step.key] || ''} disabled={!effectiveBindings[step.team_role]} onChange={event => setAssignees(current => ({ ...current, [step.key]: event.target.value }))}><option value="">{effectiveBindings[step.team_role] ? '接单时指定' : '请先选择承接团队'}</option>{bootstrap.users.filter(user => user.team_id === effectiveBindings[step.team_role] && user.id !== effectiveBindings[step.reviewer_role]).map(user => <option key={user.id} value={user.id}>{user.name}</option>)}</select></Field></div>)}</div>
            </section>}
          </div><aside className="wizard-summary"><div className="wizard-summary-heading"><GitBranch size={17} /><h3>本次流水线</h3></div><dl><div><dt>模板版本</dt><dd>{version ? `${version.definition.name} · v${version.version}` : '尚未选择'}</dd></div><div><dt>协作项目</dt><dd>{selectedProject?.name || '尚未选择'}</dd></div>{title.trim() && <div><dt>任务名称</dt><dd>{title.trim()}</dd></div>}</dl>{version && <WorkflowPreview steps={version.definition.steps} />}</aside></div>
        </>}
      </div>
      <footer className="builder-footer wizard-footer"><div>{stage > 0 && !loading && !loadError && (versions.length > 0 || initialVersion) && <button type="button" className="button" disabled={busy} onClick={() => { setStage(stage - 1); setError(null); }}><ArrowLeft size={15} />上一步</button>}</div><div><button type="button" className="button" disabled={busy} onClick={onClose}>取消</button>{!loading && !loadError && (versions.length > 0 || initialVersion) && <button type="submit" className="button button-primary" disabled={busy}>{busy ? '正在创建…' : stage === 2 ? '创建流水线' : <>下一步<ArrowRight size={15} /></>}</button>}</div></footer>
    </form>
  </Dialog>;
}
