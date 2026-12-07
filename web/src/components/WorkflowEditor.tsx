import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { ArrowDown, ArrowUp, GitBranch, Plus, Settings2, Trash2 } from 'lucide-react';
import { api, errorMessage, write } from '../api';
import type { WorkflowDefinition, WorkflowRole, WorkflowStepDefinition, WorkflowTemplate, WorkflowValidation } from '../types';
import { Dialog, ErrorBanner, Field } from './ui';
import { StepCapabilities } from './StepCapabilities';
import { createsDependencyCycle, dependenciesFor, dependencySummary, explicitDependencies } from './workflowHelpers';

const blankDefinition = (): WorkflowDefinition => ({
  roles: [{ key: 'owner_team', label: '承接团队', kind: 'team' }, { key: 'reviewer', label: '验收人', kind: 'reviewer' }],
  steps: [{ key: 'step_1', name: '处理事项', description: '', team_role: 'owner_team', reviewer_role: 'reviewer',
    acceptance_spec: ['交付满足约定'], required_artifact_kinds: ['document'], capabilities: null, depends_on: [] }],
});

type SaveMode = 'draft' | 'publish';

export function WorkflowEditor({ template, onClose, onSaved, onDraftSaved }: { template: WorkflowTemplate | null; onClose: () => void; onSaved: (mode: SaveMode) => void; onDraftSaved: () => void }) {
  const [savedTemplate, setSavedTemplate] = useState(template);
  const [name, setName] = useState(template?.name || '');
  const [description, setDescription] = useState(template?.description || '');
  const [definition, setDefinition] = useState<WorkflowDefinition>(() => template?.draft ? explicitDependencies(template.draft) : blankDefinition());
  const [selectedKey, setSelectedKey] = useState(() => template?.draft?.steps[0]?.key || 'step_1');
  const [showRoles, setShowRoles] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  useEffect(() => { if (error) scrollRef.current?.scrollTo({ top: 0 }); }, [error]);
  const selectedIndex = definition.steps.findIndex(step => step.key === selectedKey);
  const selected = definition.steps[selectedIndex];
  const roleInUse = (role: WorkflowRole) => definition.steps.some(step => role.kind === 'team' ? step.team_role === role.key : step.reviewer_role === role.key);
  const hasDependents = selected ? definition.steps.some(step => step.key !== selected.key && (step.depends_on || []).includes(selected.key)) : false;
  const patchRole = (key: string, patch: Partial<WorkflowRole>) => { setError(null); setDefinition(current => ({ ...current, roles: current.roles.map(role => role.key === key ? { ...role, ...patch } : role) })); };
  const patchStep = (key: string, patch: Partial<WorkflowStepDefinition>) => { setError(null); setDefinition(current => ({ ...current, steps: current.steps.map(step => step.key === key ? { ...step, ...patch } : step) })); };

  function addRole(kind: WorkflowRole['kind']) {
    setDefinition(current => ({ ...current, roles: [...current.roles, { key: `${kind}_${crypto.randomUUID().slice(0, 8)}`, label: kind === 'team' ? '新团队角色' : '新验收角色', kind }] }));
  }
  function addStep(parallel: boolean) {
    const key = `step_${crypto.randomUUID().slice(0, 8)}`;
    setDefinition(current => {
      const index = current.steps.findIndex(step => step.key === selectedKey);
      const source = current.steps[index];
      const dependsOn = source ? (parallel ? dependenciesFor(current.steps, index) : [source.key]) : [];
      return { ...current, steps: [...current.steps, { key, name: '', description: '',
        team_role: source?.team_role || current.roles.find(role => role.kind === 'team')?.key || '',
        reviewer_role: source?.reviewer_role || current.roles.find(role => role.kind === 'reviewer')?.key || '',
        acceptance_spec: [''], required_artifact_kinds: ['document'], capabilities: null, depends_on: [...dependsOn] }] };
    });
    setSelectedKey(key);
  }
  function moveStep(direction: number) {
    setDefinition(current => {
      const index = current.steps.findIndex(step => step.key === selectedKey);
      const next = index + direction;
      if (index < 0 || next < 0 || next >= current.steps.length) return current;
      const steps = [...current.steps]; [steps[index], steps[next]] = [steps[next], steps[index]];
      return { ...current, steps };
    });
  }
  function removeStep() {
    if (!selected || definition.steps.length === 1 || hasDependents) return;
    setDefinition(current => ({ ...current, steps: current.steps.filter(step => step.key !== selected.key) }));
    setSelectedKey(definition.steps[selectedIndex > 0 ? selectedIndex - 1 : 1].key);
  }
  async function save(mode: SaveMode) {
    setError(null);
    if (!name.trim()) { setError(new Error('请填写模板名称。')); return; }
    if (definition.roles.some(role => !role.label.trim())) { setShowRoles(true); setError(new Error('请填写所有角色名称。')); return; }
    const invalidIndex = definition.steps.findIndex(step => !step.name.trim() || !step.acceptance_spec.some(value => value.trim()) ||
      !step.required_artifact_kinds.some(value => value.trim()) || !definition.roles.some(role => role.key === step.team_role && role.kind === 'team') ||
      !definition.roles.some(role => role.key === step.reviewer_role && role.kind === 'reviewer') ||
      (step.depends_on || []).some(key => !definition.steps.some(candidate => candidate.key === key)) ||
      step.required_artifact_kinds.map(value => value.trim()).filter(Boolean).some((value, index, all) => all.indexOf(value) !== index));
    if (invalidIndex !== -1) {
      setSelectedKey(definition.steps[invalidIndex].key);
      setShowRoles(false);
      setError(new Error(`请检查步骤 ${invalidIndex + 1} 的名称、角色、前置步骤、验收标准和材料类型；材料类型不能重复。`));
      return;
    }
    const cyclicIndex = definition.steps.findIndex(step => (step.depends_on || []).some(parent => createsDependencyCycle(definition.steps, step.key, parent)));
    if (cyclicIndex !== -1) { setSelectedKey(definition.steps[cyclicIndex].key); setShowRoles(false); setError(new Error('步骤之间不能形成循环依赖，请调整前置步骤。')); return; }
    setBusy(true);
    let draftSaved = false;
    try {
      const normalized = { ...definition, roles: definition.roles.map(role => ({ ...role, label: role.label.trim() })), steps: definition.steps.map(step => ({ ...step,
        name: step.name.trim(), acceptance_spec: step.acceptance_spec.map(value => value.trim()).filter(Boolean),
        required_artifact_kinds: step.required_artifact_kinds.map(value => value.trim()).filter(Boolean) })) };
      const body = { name: name.trim(), description: description.trim(), definition: normalized };
      const saved = savedTemplate
        ? await write<WorkflowTemplate>(`/workflow-templates/${savedTemplate.id}`, { ...body, expected_revision: savedTemplate.draft_revision }, 'PUT')
        : await write<WorkflowTemplate>('/workflow-templates', body);
      setSavedTemplate(saved);
      draftSaved = true;
      if (mode === 'publish') {
        const result = await api<WorkflowValidation>(`/workflow-templates/${saved.id}/validate`, { method: 'POST' });
        if (!result.valid) throw new Error(result.errors.join('；'));
        await write(`/workflow-templates/${saved.id}/publish`, { expected_revision: saved.draft_revision });
      }
      onSaved(mode);
    } catch (reason) {
      if (mode === 'publish' && draftSaved) { onDraftSaved(); setError(new Error(`草稿已保存，但发布未完成：${errorMessage(reason)}`)); }
      else setError(reason);
    } finally { setBusy(false); }
  }
  function submit(event: FormEvent) { event.preventDefault(); void save('draft'); }

  return <Dialog title={template ? '编辑模板草稿' : '新建流水线模板'} subtitle="定义可复用的工作步骤、角色和交付要求。创建流水线时再安排具体团队和成员。" onClose={onClose} wide>
    <form className="workflow-builder builder-form" onSubmit={submit} noValidate>
      <div className="builder-scroll" ref={scrollRef}>
        <ErrorBanner error={error} />
        <div className="builder-basics"><Field label="模板名称" required><input maxLength={200} value={name} onChange={event => { setName(event.target.value); setError(null); }} placeholder="例如：跨组接口改造" /></Field>
          <Field label="模板说明"><textarea rows={1} value={description} onChange={event => { setDescription(event.target.value); setError(null); }} placeholder="简要说明这个流程适合什么工作" /></Field></div>
        <div className="builder-layout">
          <aside className="builder-rail" aria-label="工作步骤导航">
            <div className="builder-rail-heading"><div><h3>工作步骤</h3><span>{definition.steps.length} 个步骤</span></div><button type="button" className="builder-roles-toggle" onClick={() => setShowRoles(value => !value)} aria-expanded={showRoles}><Settings2 size={15} />角色设置</button></div>
            <div className="builder-step-list">{definition.steps.map((step, index) => <button type="button" className={`builder-step-choice ${step.key === selectedKey && !showRoles ? 'is-selected' : ''}`} key={step.key} onClick={() => { setSelectedKey(step.key); setShowRoles(false); }} aria-pressed={step.key === selectedKey && !showRoles}>
              <span className="flow-number">{index + 1}</span><span className="builder-step-copy"><strong>{step.name || '未命名步骤'}</strong><small>{dependencySummary(definition.steps, index)}</small></span>
            </button>)}</div>
            <div className="builder-add-actions"><button type="button" className="button" onClick={() => addStep(false)} disabled={definition.steps.length >= 30}><Plus size={15} />添加后续步骤</button><button type="button" className="button" onClick={() => addStep(true)} disabled={definition.steps.length >= 30}><GitBranch size={15} />添加并行步骤</button></div>
            <p className="builder-rail-hint">后续步骤等待当前步骤验收；并行步骤沿用当前步骤的前置条件。</p>
          </aside>
          {showRoles ? <section className="builder-detail builder-role-panel"><div className="builder-detail-heading"><div><h3>流程角色</h3><p>在模板中定义角色，创建流水线时再选择具体团队和成员。</p></div><button type="button" className="text-button" onClick={() => setShowRoles(false)}>返回步骤</button></div>
            <div className="builder-role-list">{definition.roles.map(role => <div className="workflow-role" key={role.key}><span className="subtle-badge">{role.kind === 'team' ? '团队' : '验收人'}</span><input aria-label={`${role.kind === 'team' ? '团队' : '验收'}角色名称`} maxLength={500} value={role.label} onChange={event => patchRole(role.key, { label: event.target.value })} /><button type="button" className="icon-button" aria-label={`删除角色${role.label}`} title={roleInUse(role) ? '该角色正被步骤使用，不能删除' : '删除角色'} disabled={roleInUse(role)} onClick={() => setDefinition(current => ({ ...current, roles: current.roles.filter(entry => entry.key !== role.key) }))}><Trash2 size={15} /></button></div>)}</div>
            <div className="workflow-actions"><button type="button" className="button button-small" disabled={definition.roles.length >= 40} onClick={() => addRole('team')}><Plus size={14} />添加团队角色</button><button type="button" className="button button-small" disabled={definition.roles.length >= 40} onClick={() => addRole('reviewer')}><Plus size={14} />添加验收角色</button></div><p className="field-hint role-delete-hint">正在使用的角色需要先从步骤中替换，才能删除。</p>
          </section> : selected && <section className="builder-detail workflow-step-editor" key={selected.key}>
            <div className="builder-detail-heading"><div><h3>步骤 {selectedIndex + 1}：{selected.name || '未命名步骤'}</h3><p>设置这一步的负责人、开始条件和交付要求。</p></div><div className="builder-step-tools"><button type="button" className="icon-button" disabled={selectedIndex === 0} aria-label="上移当前步骤" title="上移" onClick={() => moveStep(-1)}><ArrowUp size={16} /></button><button type="button" className="icon-button" disabled={selectedIndex === definition.steps.length - 1} aria-label="下移当前步骤" title="下移" onClick={() => moveStep(1)}><ArrowDown size={16} /></button><button type="button" className="icon-button danger-text" disabled={definition.steps.length === 1 || hasDependents} aria-label="删除当前步骤" title={hasDependents ? '请先移除其他步骤对此步骤的依赖' : '删除步骤'} onClick={removeStep}><Trash2 size={16} /></button></div></div>
            {hasDependents && <p className="builder-dependency-hint">此步骤被其他步骤依赖；删除前请先解除依赖。</p>}
            <Field label="步骤名称" required><input maxLength={500} value={selected.name} onChange={event => patchStep(selected.key, { name: event.target.value })} placeholder="例如：需求确认" /></Field>
            <div className="form-grid"><Field label="承接团队角色" required><select value={selected.team_role} onChange={event => patchStep(selected.key, { team_role: event.target.value })}><option value="">请选择</option>{definition.roles.filter(role => role.kind === 'team').map(role => <option value={role.key} key={role.key}>{role.label}</option>)}</select></Field><Field label="验收角色" required><select value={selected.reviewer_role} onChange={event => patchStep(selected.key, { reviewer_role: event.target.value })}><option value="">请选择</option>{definition.roles.filter(role => role.kind === 'reviewer').map(role => <option value={role.key} key={role.key}>{role.label}</option>)}</select></Field></div>
            <fieldset className="builder-dependencies"><legend>前置步骤</legend><p className="field-hint">全部选中步骤验收通过后开始；不选择则可直接开始。调整顺序不会改变依赖。</p><div className="dependency-options">{definition.steps.filter(step => step.key !== selected.key).map(candidate => {
              const parents = selected.depends_on || [];
              const checked = parents.includes(candidate.key);
              const cyclic = !checked && createsDependencyCycle(definition.steps, selected.key, candidate.key);
              return <label className={`dependency-option ${checked ? 'is-checked' : ''}`} key={candidate.key} title={cyclic ? '选择此步骤会形成循环依赖' : undefined}><input type="checkbox" checked={checked} disabled={cyclic} onChange={event => patchStep(selected.key, { depends_on: event.target.checked ? [...parents, candidate.key] : parents.filter(key => key !== candidate.key) })} />{candidate.name || '未命名步骤'}</label>;
            })}{(selected.depends_on || []).filter(key => !definition.steps.some(step => step.key === key)).map(key => <button type="button" className="dependency-option danger-text" key={key} onClick={() => patchStep(selected.key, { depends_on: (selected.depends_on || []).filter(parent => parent !== key) })}>移除不存在的前置步骤：{key}</button>)}{definition.steps.length === 1 && !(selected.depends_on || []).length && <span className="dependency-empty">这是第一个步骤，可直接开始。</span>}</div></fieldset>
            <Field label="步骤说明"><textarea rows={2} value={selected.description} onChange={event => patchStep(selected.key, { description: event.target.value })} placeholder="说明需要完成的工作" /></Field>
            <div className="form-grid"><Field label="验收标准" required hint="每行一条。"><textarea rows={3} value={selected.acceptance_spec.join('\n')} onChange={event => patchStep(selected.key, { acceptance_spec: event.target.value.split('\n') })} /></Field><Field label="必需材料类型" required hint="每行一种，例如 document、report。"><textarea rows={3} value={selected.required_artifact_kinds.join('\n')} onChange={event => patchStep(selected.key, { required_artifact_kinds: event.target.value.split('\n') })} /></Field></div>
            <StepCapabilities value={selected.capabilities} onChange={capabilities => patchStep(selected.key, { capabilities })} />
          </section>}
        </div>
      </div>
      <footer className="builder-footer"><span>发布后可用于创建流水线，已创建的任务使用固定版本。</span><div><button type="button" className="button" onClick={onClose} disabled={busy}>取消</button><button type="submit" className="button" disabled={busy}>{busy ? '正在保存…' : '保存草稿'}</button><button type="button" className="button button-primary" disabled={busy} onClick={() => void save('publish')}>保存并发布</button></div></footer>
    </form>
  </Dialog>;
}
