import { useRef, useState } from 'react';
import type { ClipboardEvent, FormEvent } from 'react';
import { ArrowRight, LoaderCircle, Plus, Upload, X } from 'lucide-react';
import { api, write } from '../api';
import type { Artifact, Bootstrap, UploadedArtifact, WorkItem } from '../types';
import { Dialog, ErrorBanner, Field } from './ui';

export function CreateItem({ bootstrap, onClose, onCreated }: { bootstrap: Bootstrap; onClose: () => void; onCreated: (item: WorkItem) => void }) {
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [target, setTarget] = useState(bootstrap.teams.find(team => team.id !== bootstrap.me.team_id)?.id || bootstrap.me.team_id);
  const [project, setProject] = useState(bootstrap.projects[0]?.id || '');
  const [assignee, setAssignee] = useState('');
  const [reviewer, setReviewer] = useState(bootstrap.me.id);
  const [priority, setPriority] = useState('normal');
  const [due, setDue] = useState('');
  const [acceptance, setAcceptance] = useState('');
  const [artifacts, setArtifacts] = useState<Artifact[]>([]);
  const artifactsRef = useRef<Artifact[]>([]);
  const pendingUploads = useRef(0);
  const [linkName, setLinkName] = useState('');
  const [linkUrl, setLinkUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const internal = bootstrap.projects.find(value => value.id === project)?.scope === 'internal';
  const targetTeam = internal ? bootstrap.me.team_id : target;

  function addArtifact(artifact: Artifact) {
    artifactsRef.current = [...artifactsRef.current, artifact];
    setArtifacts(artifactsRef.current);
  }
  function removeArtifact(index: number) {
    artifactsRef.current = artifactsRef.current.filter((_, current) => current !== index);
    setArtifacts(artifactsRef.current);
  }

  function parseLink(): Artifact {
    let url: URL;
    try { url = new URL(linkUrl.trim()); } catch { throw new Error('请输入有效的材料链接。'); }
    if (!['https:', 'http:'].includes(url.protocol)) throw new Error('材料链接仅支持 HTTP 或 HTTPS。');
    return { label: linkName.trim() || url.host, url: url.href, kind: 'link' };
  }
  function addLink() {
    try {
      if (artifactsRef.current.length + pendingUploads.current >= 100) throw new Error('最多添加 100 份原材料。');
      const link = parseLink();
      addArtifact(link);
      setLinkName(''); setLinkUrl(''); setError(null);
    } catch (reason) { setError(reason); }
  }
  async function uploadFiles(files: File[]) {
    if (!files.length) return;
    if (artifactsRef.current.length + pendingUploads.current + files.length > 100) { setError(new Error('最多添加 100 份原材料。')); return; }
    pendingUploads.current += files.length;
    let remaining = files.length;
    setUploading(true); setError(null);
    try {
      for (const file of files) {
        if (file.size > 20 * 1024 * 1024) throw new Error(`附件「${file.name}」超过 20 MiB。`);
        const form = new FormData(); form.set('file', file, file.name || '截图.png');
        const artifact = await api<UploadedArtifact>('/artifacts', { method: 'POST', body: form });
        pendingUploads.current -= 1; remaining -= 1;
        addArtifact({ ...artifact, kind: 'document' });
      }
    } catch (reason) { setError(reason); } finally {
      pendingUploads.current -= remaining;
      setUploading(pendingUploads.current > 0);
    }
  }
  function paste(event: ClipboardEvent<HTMLFormElement>) {
    const images = Array.from(event.clipboardData.items)
      .filter(item => item.kind === 'file' && item.type.startsWith('image/'))
      .map(item => item.getAsFile()).filter((file): file is File => !!file);
    if (images.length) {
      event.preventDefault();
      if (busy) { setError(new Error('事项正在发起，请等待操作完成。')); return; }
      void uploadFiles(images);
    }
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || pendingUploads.current > 0) return;
    setError(null); setBusy(true);
    try {
      if (linkName.trim() && !linkUrl.trim()) throw new Error('请填写材料链接，或清空链接名称。');
      const inputArtifacts = linkUrl.trim() ? [...artifacts, parseLink()] : artifacts;
      if (inputArtifacts.length > 100) throw new Error('最多添加 100 份原材料。');
      const item = await write<WorkItem>('/work-items', {
        title: title.trim(), description: description.trim(), target_team_id: targetTeam, project_id: project,
        assignee_id: assignee || null, reviewer_id: reviewer, priority,
        due_at: due ? new Date(`${due}T18:00:00`).toISOString() : null,
        acceptance_spec: acceptance.split('\n').map(value => value.trim()).filter(Boolean),
        input_artifacts: inputArtifacts.map(({ label, url, kind }) => ({ label, url, kind: kind || 'document' })),
      });
      onCreated(item);
    } catch (reason) { setError(reason); } finally { setBusy(false); }
  }
  return <Dialog title="发起协作事项" subtitle="先约定目标与验收标准，再开始协作。" onClose={onClose} wide><form onSubmit={submit} onPaste={paste} className="modal-form">
    <ErrorBanner error={error} />
    <Field label="事项标题" required><input required maxLength={200} placeholder="例如：清算回报字段兼容改造" value={title} onChange={event => setTitle(event.target.value)} autoFocus /></Field>
    <Field label="背景与目标" hint="可在表单中直接粘贴截图，截图会添加到下方原材料。"><textarea rows={3} placeholder="描述协作背景、期望结果与必要上下文…" value={description} onChange={event => setDescription(event.target.value)} /></Field>
    {(uploading || artifacts.length > 0) && <p className="paste-status" role="status">{uploading ? '正在上传截图或附件，请稍候。' : `已添加 ${artifacts.length} 份原材料，可在下方查看或移除。`}</p>}
    <div className="form-grid">
      <Field label="协作项目" required><select value={project} required onChange={event => { setProject(event.target.value); setAssignee(''); }}>{bootstrap.projects.map(value => <option key={value.id} value={value.id}>{value.name} · {value.scope === 'internal' ? '组内协作' : '自由协作'}</option>)}</select></Field>
      <Field label="接收团队" required hint={internal ? '组内协作自动选择当前团队。' : undefined}><select value={targetTeam} required disabled={internal} onChange={event => { setTarget(event.target.value); setAssignee(''); }}>{bootstrap.teams.map(value => <option key={value.id} value={value.id}>{value.name}</option>)}</select></Field>
      <Field label="指定执行人" hint="不指定时由接收团队接单并分配。"><select value={assignee} onChange={event => setAssignee(event.target.value)}><option value="">接单时分配</option>{bootstrap.users.filter(value => value.team_id === targetTeam).map(value => <option key={value.id} value={value.id}>{value.name}</option>)}</select></Field>
      <Field label="验收人" required><select value={reviewer} required onChange={event => setReviewer(event.target.value)}>{bootstrap.users.map(value => <option key={value.id} value={value.id}>{value.name} · {bootstrap.teams.find(team => team.id === value.team_id)?.name}</option>)}</select></Field>
      <Field label="约定交付日期"><input type="date" value={due} onChange={event => setDue(event.target.value)} /></Field>
      <Field label="优先级"><select value={priority} onChange={event => setPriority(event.target.value)}><option value="normal">普通</option><option value="high">较高</option><option value="urgent">紧急</option></select></Field>
    </div>
    <Field label="验收标准" required hint="每行一条。后续交付和验收将对应这一版本的标准。"><textarea required rows={3} placeholder={'接口字段与最新协议一致\n通过双方确认的联调用例'} value={acceptance} onChange={event => setAcceptance(event.target.value)} /></Field>
    <div className="section-label">原材料 <small>支持附件、截图和链接，每个附件最大 20 MiB</small></div>
    <div className="artifact-builder">
      <div className="form-grid"><Field label="链接名称（可选）"><input maxLength={500} value={linkName} onChange={event => setLinkName(event.target.value)} placeholder="例如：需求文档" /></Field><Field label="材料链接"><input maxLength={8000} value={linkUrl} onChange={event => setLinkUrl(event.target.value)} placeholder="https://…" /></Field></div>
      <div className="artifact-actions"><button type="button" className="button button-small" onClick={addLink} disabled={!linkUrl.trim() || uploading}><Plus size={14} />添加链接</button><label className={`button button-small upload-button ${uploading ? 'disabled' : ''}`}><Upload size={14} />{uploading ? '正在上传…' : '上传附件'}<input type="file" multiple disabled={uploading || busy} onChange={event => { void uploadFiles(Array.from(event.target.files || [])); event.target.value = ''; }} /></label></div>
      {artifacts.map((artifact, index) => <div className="artifact-row" key={`${artifact.url}-${index}`}><span>{artifact.label}</span><small>{artifact.url.startsWith('artifact:') ? '已上传附件' : artifact.url}</small><button type="button" className="icon-button" onClick={() => removeArtifact(index)} aria-label={`移除${artifact.label}`}><X size={15} /></button></div>)}
    </div>
    <div className="info-note"><ArrowRight size={16} />{assignee ? '指定执行人接收前，事项由你的团队负责。' : '接收团队接单前，事项由你的团队负责。'}</div>
    <footer className="modal-actions"><button type="button" className="button" onClick={onClose} disabled={busy || uploading}>取消</button><button className="button button-primary" disabled={busy || uploading || !title.trim() || !acceptance.trim() || !project}>{busy && <LoaderCircle className="spin" size={16} />}{busy ? '正在发起…' : '发起事项'}</button></footer>
  </form></Dialog>;
}
