import { useState } from 'react';
import type { FormEvent } from 'react';
import { FolderKanban, LoaderCircle } from 'lucide-react';
import { write } from '../api';
import type { Bootstrap, Project } from '../types';
import { ErrorBanner, Field } from './ui';

export function ProjectAdministration({ bootstrap, onChanged, notify }: { bootstrap: Bootstrap; onChanged: () => void; notify: (message: string) => void }) {
  const [selected, setSelected] = useState('');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [scope, setScope] = useState<Project['scope']>('flexible');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  function selectProject(id: string) {
    const project = bootstrap.projects.find(entry => entry.id === id);
    setSelected(id); setName(project?.name || ''); setDescription(project?.description || ''); setScope(project?.scope || 'flexible'); setError(null);
  }
  async function submit(event: FormEvent) {
    event.preventDefault(); setBusy(true); setError(null);
    try {
      const project = await write<Project>(selected ? `/projects/${encodeURIComponent(selected)}` : '/projects',
        { name: name.trim(), description: description.trim(), scope }, selected ? 'PUT' : 'POST');
      selectProject(''); onChanged(); notify(`协作项目「${project.name}」已保存。`);
    } catch (reason) { setError(reason); } finally { setBusy(false); }
  }
  return <section className="settings-section"><div className="settings-section-heading"><FolderKanban size={20} /><div><h2>协作项目</h2><p>配置项目名称与协作类型，类型影响之后发起和重新指派的事项。</p></div><span className="subtle-badge">管理员</span></div>
    <ErrorBanner error={error} /><form onSubmit={submit}>
      <div className="form-grid"><Field label="选择项目"><select value={selected} onChange={event => selectProject(event.target.value)}><option value="">新建协作项目</option>{bootstrap.projects.map(project => <option key={project.id} value={project.id}>{project.name} · {project.scope === 'internal' ? '组内协作' : '自由协作'}</option>)}</select></Field>
      <Field label="项目类型" hint={scope === 'internal' ? '接收团队固定为发起人的团队。' : '可选择任意团队，包括自己组。'}><select value={scope} onChange={event => setScope(event.target.value as Project['scope'])}><option value="flexible">自由协作</option><option value="internal">组内协作</option></select></Field></div>
      <Field label="项目名称" required><input required maxLength={500} value={name} onChange={event => setName(event.target.value)} placeholder="例如：研发组内任务" /></Field>
      <Field label="项目说明"><input value={description} onChange={event => setDescription(event.target.value)} placeholder="可选，简要说明项目用途" /></Field>
      <button className="button button-primary button-small" disabled={busy || !name.trim()}>{busy && <LoaderCircle size={14} className="spin" />}{selected ? '保存项目设置' : '创建协作项目'}</button>
    </form>
  </section>;
}
