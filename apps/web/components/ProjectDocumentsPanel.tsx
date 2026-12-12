'use client';

import { Fragment, useEffect, useState } from 'react';
import { api, apiUpload, apiDownload } from '@/lib/api';

type Version = { id: string; fileName: string; fileSize: number; uploadedByName: string | null; createdAt: string; version: number };
type Document = Version & { title: string; documentType: string; versionId: string; canUploadVersion: boolean };
const extensions = '.pdf,.docx,.xlsx,.png,.jpg,.jpeg';
const types = ['NDA','SDD','PDD','AGREEMENT','REQUIREMENTS','OTHER'] as const;
const label = (type: string) => ({ NDA: 'NDA', SDD: 'Solution design (SDD)', PDD: 'Process design (PDD)', AGREEMENT: 'Agreement', REQUIREMENTS: 'Requirements', OTHER: 'Other' } as Record<string,string>)[type] || type;
const size = (bytes: number) => bytes < 1024 * 1024 ? `${Math.ceil(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;

export default function ProjectDocumentsPanel({ productId, organisationId, token, focusDocumentId, readOnly = false }: { productId: string; organisationId: string; token: string; focusDocumentId?: string; readOnly?: boolean }) {
  const [rows, setRows] = useState<Document[]>([]);
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState<string>('OTHER');
  const [file, setFile] = useState<File | null>(null);
  const [historyId, setHistoryId] = useState('');
  const [versions, setVersions] = useState<Version[] | null>(null);
  const [versioning, setVersioning] = useState('');
  const [versionFile, setVersionFile] = useState<File | null>(null);
  const [revision, setRevision] = useState(0);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const scope = `${organisationId}:${productId}:${token}`;

  useEffect(() => {
    const controller = new AbortController();
    setRows([]); setLoading(true); setError('');
    api<Document[]>(`/products/${productId}/documents`, { signal: controller.signal }, organisationId, token)
      .then(items => { if (!controller.signal.aborted) setRows(items); })
      .catch(cause => { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'Could not load project documents.'); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [scope, organisationId, productId, token, revision]);

  useEffect(() => {
    setVersions(null);
    if (!historyId) return;
    const controller = new AbortController();
    api<Version[]>(`/products/${productId}/documents/${historyId}/versions`, { signal: controller.signal }, organisationId, token)
      .then(items => { if (!controller.signal.aborted) setVersions(items); })
      .catch(cause => {
        if (!controller.signal.aborted) {
          setVersions([]);
          setError(cause instanceof Error ? cause.message : 'Could not load version history.');
        }
      });
    return () => controller.abort();
  }, [productId, organisationId, token, historyId, revision]);

  useEffect(() => {
    if (!focusDocumentId || !rows.some(row => row.id === focusDocumentId)) return;
    const element = document.getElementById(`project-document-${focusDocumentId}`);
    element?.focus();
  }, [focusDocumentId, rows]);

  function download(id: string, name: string) {
    return apiDownload(`/products/${productId}/documents/${id}/download`, organisationId, token, name)
      .catch(cause => setError(cause instanceof Error ? cause.message : 'Download failed.'));
  }

  async function uploadVersion(event: React.FormEvent, id: string) {
    event.preventDefault();
    if (!versionFile || busy) return;
    if (versionFile.size > 4 * 1024 * 1024) { setError('Files must be no larger than 4 MB.'); return; }
    setBusy(true); setError(''); setNotice('');
    try {
      const body = new FormData();
      body.append('file', versionFile);
      const version = await apiUpload<Version>(`/products/${productId}/documents/${id}/versions`, body, organisationId, token);
      setNotice(`Version ${version.version} saved as current. Earlier copies are still in Version history.`);
      setVersioning(''); setVersionFile(null); setHistoryId(id);
      setRevision(value => value + 1);
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not save the new version.'); }
    finally { setBusy(false); }
  }

  async function upload(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!file || !title.trim() || busy) return;
    if (file.size > 4 * 1024 * 1024) { setError('Files must be no larger than 4 MB.'); return; }
    setBusy(true); setError(''); setNotice('');
    try {
      const data = new FormData();
      data.append('file', file); data.append('title', title.trim()); data.append('documentType', category);
      await apiUpload(`/products/${productId}/documents/upload`, data, organisationId, token);
      setTitle(''); setFile(null); setCategory('OTHER');
      setNotice('Document saved to this project.');
      setRevision(value => value + 1);
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not save the document.'); }
    finally { setBusy(false); }
  }

  return <section className="workspace-section">
    <div className="toolbar">
      <div><div className="eyebrow">PROJECT / INITIATION & EVIDENCE</div><h2>Project documents</h2><p>Keep signed NDAs, design documents and agreements with the project they support.</p></div>
      <button type="button" className="secondary" onClick={() => setRevision(value => value + 1)} disabled={busy}>Refresh</button>
    </div>
    {error && <p className="alert error" role="alert">{error}</p>}
    {notice && <p className="alert success" role="status">{notice}</p>}
    {!readOnly && <form className="panel form-panel" onSubmit={upload}>
      <div className="panel-head"><div><h3>Add a document</h3><p>PDF, DOCX, XLSX, PNG or JPEG, up to 4 MB. Files are downloaded as attachments.</p></div></div>
      <div className="form-grid">
        <label>Document title<input maxLength={180} required value={title} onChange={event => setTitle(event.target.value)} placeholder="e.g. Signed NDA" /></label>
        <label>Category<select value={category} onChange={event => setCategory(event.target.value)}>{types.map(type => <option key={type} value={type}>{label(type)}</option>)}</select></label>
        <label className="span-2">File<input key={revision} type="file" accept={extensions} onChange={event => setFile(event.target.files?.[0] || null)} /></label>
      </div>
      <button type="submit" className="primary" disabled={busy || !file || !title.trim()}>{busy ? 'Saving…' : 'Save document'}</button>
    </form>}
    <section className="panel">
      <div className="panel-head"><div><h3>Documents ({rows.length})</h3><p>Only authorised project participants can open these files.</p></div></div>
      {loading ? <p className="muted" role="status">Loading documents…</p> :
        <div className="table-wrap"><table><thead><tr><th>Document</th><th>Category</th><th>Uploaded</th><th></th></tr></thead><tbody>
          {rows.map(item => <Fragment key={item.id}>
            <tr id={`project-document-${item.id}`} tabIndex={-1}>
              <td><b>{item.title}</b><small>Version {item.version} · Current</small><small>{item.fileName} · {size(item.fileSize)}</small></td>
              <td>{label(item.documentType)}</td>
              <td>{new Date(item.createdAt).toLocaleDateString()}<small>{item.uploadedByName || 'Uploader unavailable'}</small></td>
              <td><div className="row-actions">
                <button type="button" className="secondary small" onClick={() => download(item.versionId, item.fileName)}>Download</button>
                <button type="button" className="text-button" aria-expanded={historyId === item.id} onClick={() => setHistoryId(historyId === item.id ? '' : item.id)}>Version history</button>
                {!readOnly && item.canUploadVersion && <button type="button" className="text-button" aria-expanded={versioning === item.id} disabled={busy} onClick={() => {
                  setVersionFile(null); setVersioning(versioning === item.id ? '' : item.id);
                }}>Upload new version</button>}
              </div></td>
            </tr>
            {versioning === item.id && <tr><td colSpan={4}>
              <form className="stack" onSubmit={event => uploadVersion(event, item.id)}>
                <p>Upload a revised copy of <b>{item.title}</b>. It becomes the current version. Earlier copies are kept.</p>
                <label>Version file<input type="file" accept={extensions} onChange={event => setVersionFile(event.target.files?.[0] || null)} /></label>
                <div className="row-actions">
                  <button type="submit" className="primary" disabled={busy || !versionFile}>Save new version</button>
                  <button type="button" className="secondary" disabled={busy} onClick={() => { setVersioning(''); setVersionFile(null); }}>Cancel</button>
                </div>
              </form>
            </td></tr>}
            {historyId === item.id && <tr><td colSpan={4}>
              <div aria-label={`Version history for ${item.title}`} className="compact-list">
                {!versions && <p role="status">Loading version history…</p>}
                {versions?.map(version => <div className="compact-item" key={version.id}>
                  <div><b>Version {version.version}{version.id === item.versionId ? ' · Current' : ''}</b>
                    <small>{version.fileName} · {new Date(version.createdAt).toLocaleDateString()} · {version.uploadedByName || 'Uploader unavailable'}</small></div>
                  <button type="button" className="secondary small" onClick={() => download(version.id, version.fileName)}>Download version {version.version}</button>
                </div>)}
              </div>
            </td></tr>}
          </Fragment>)}
          {!rows.length && <tr><td colSpan={4}><p className="empty-line">No project documents uploaded yet.</p></td></tr>}
        </tbody></table></div>}
    </section>
  </section>;
}
