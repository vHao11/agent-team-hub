import { useEffect, useState } from 'react';
import { Download, FileText } from 'lucide-react';
import { downloadArtifact, readUploadedArtifact } from '../api';
import type { Artifact } from '../types';
import { ErrorBanner } from './ui';

const previewBytes = 64 * 1024;

export function DeliveryAttachment({ artifact }: { artifact: Artifact }) {
  const uploaded = artifact.url.startsWith('artifact://');
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState<{ text: string; clipped: boolean } | null>(null);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setError(null);
    setPreview(null);
    async function load() {
      const blob = await readUploadedArtifact(artifact.url, controller.signal);
      const text = await blob.slice(0, previewBytes).text();
      if (!controller.signal.aborted) setPreview({ text, clipped: blob.size > previewBytes });
    }
    load().catch(reason => { if (!controller.signal.aborted) setError(reason); });
    return () => controller.abort();
  }, [open, artifact.url]);

  return <>
    <button onClick={() => downloadArtifact(artifact.url, artifact.label).catch(setError)}>
      <FileText size={17} /><span>{artifact.label}<small>{uploaded ? '已上传附件' : artifact.url}</small></span><Download size={16} />
    </button>
    {uploaded && /\.json$/i.test(artifact.label) && <details className="report-preview" onToggle={event => setOpen(event.currentTarget.open)}>
      <summary>打开报告内容</summary>
      {open && (preview ? <>
        <pre>{preview.text}</pre>
        {preview.clipped && <p>已显示前 64 KiB，可下载附件查看全文。</p>}
      </> : !error && <p role="status">正在读取报告…</p>)}
    </details>}
    <ErrorBanner error={error} />
  </>;
}
