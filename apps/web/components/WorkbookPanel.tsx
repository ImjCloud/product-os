'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { apiDownload, apiUpload } from '@/lib/api';

type Counts = {
  requirements: { create: number; update: number; unchanged: number };
  actionPoints: { create: number; update: number; unchanged: number };
  comments: { create: number; unchanged: number };
};
type Preview = {
  previewHash: string;
  fingerprint: string;
  alreadyImported: boolean;
  counts: Counts;
  rows: { sheet: string; row: number; reference: string; title: string; operation: 'create' | 'update' | 'unchanged' }[];
  issues: { sheet: string; row: number; column: string; message: string }[];
};
type Result = { alreadyImported: boolean; counts: Counts; releaseDrafts?: { id: string; version: string }[] };

function CountTable({ counts }: { counts: Counts }) {
  return <div className="table-panel"><table><caption className="visually-hidden">Workbook changes</caption><thead><tr><th>Records</th><th>Create</th><th>Update</th><th>Unchanged</th></tr></thead><tbody>
    <tr><th scope="row">Requirements</th><td>{counts.requirements.create}</td><td>{counts.requirements.update}</td><td>{counts.requirements.unchanged}</td></tr>
    <tr><th scope="row">Action points</th><td>{counts.actionPoints.create}</td><td>{counts.actionPoints.update}</td><td>{counts.actionPoints.unchanged}</td></tr>
    <tr><th scope="row">Comments & feedback</th><td>{counts.comments.create}</td><td>—</td><td>{counts.comments.unchanged}</td></tr>
  </tbody></table></div>;
}

export default function WorkbookPanel({ productId, productName, organisationId, token, canWrite, onImported, onOpenRelease, openOnMount, onAutoOpened }: {
  openOnMount?: boolean; onAutoOpened?: () => void;
  productId: string; productName: string; organisationId: string; token: string; canWrite: boolean; onImported: () => Promise<void>; onOpenRelease: (id: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const requestVersion = useRef(0);
  const id = useId();
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const base = `/products/${productId}/workbook`;

  useEffect(() => {
    setFile(null); setPreview(null); setResult(null); setError(''); setBusy('');
    if (input.current) input.current.value = '';
    requestVersion.current++;
    return () => { requestVersion.current++; };
  }, [productId, organisationId, token]);

  useEffect(() => {
    if (openOnMount && dialog.current && !dialog.current.open) {
      dialog.current.showModal();
      onAutoOpened?.();
    }
  }, [openOnMount, onAutoOpened]);

  function chooseFile(next: File | null) {
    requestVersion.current++;
    setPreview(null); setResult(null); setError(''); setFile(null);
    if (!next) return;
    if (!next.name.toLowerCase().endsWith('.xlsx')) { setError('Choose an Excel .xlsx workbook.'); return; }
    if (next.size > 5 * 1024 * 1024) { setError('The workbook must be 5 MB or smaller.'); return; }
    setFile(next);
  }

  async function download(kind: 'template' | 'export') {
    if (busy) return;
    const version = ++requestVersion.current;
    setBusy(kind); setError('');
    try { await apiDownload(`${base}/${kind}`, organisationId, token, `product-os-${kind}.xlsx`); }
    catch (e) { if (version === requestVersion.current) setError(e instanceof Error ? e.message : 'The download failed. Please try again.'); }
    finally { if (version === requestVersion.current) setBusy(''); }
  }

  async function upload(commit: boolean) {
    if (!file || busy || !canWrite || (commit && (!preview || preview.issues.length || preview.alreadyImported))) return;
    const version = ++requestVersion.current;
    const form = new FormData(); form.append('file', file);
    if (commit) form.append('previewHash', preview!.previewHash);
    setBusy(commit ? 'commit' : 'preview'); setError(''); setResult(null);
    if (!commit) setPreview(null);
    try {
      if (!commit) {
        const next = await apiUpload<Preview>(`${base}/preview`, form, organisationId, token);
        if (version === requestVersion.current) setPreview(next);
      } else {
        const saved = await apiUpload<Result>(`${base}/commit`, form, organisationId, token);
        if (version !== requestVersion.current) return;
        setResult(saved); setPreview(null); setFile(null);
        if (input.current) input.current.value = '';
        try { await onImported(); }
        catch { if (version === requestVersion.current) setError('Your import was saved. Refresh the page to load the updated records.'); }
      }
    } catch (e) {
      if (version === requestVersion.current) {
        setError(e instanceof Error ? e.message : 'The workbook could not be processed. Please try again.');
        if (commit) setPreview(null);
      }
    } finally { if (version === requestVersion.current) setBusy(''); }
  }

  return <>
    <button type="button" className="secondary" onClick={() => dialog.current?.showModal()}>Import / export workbook</button>
    <dialog ref={dialog} className="workbook-dialog" aria-labelledby={`${id}-title`} onCancel={e => { if (busy) e.preventDefault(); }}>
      <div className="workbook-heading"><div><div className="eyebrow">REQUIREMENTS & ACTION POINTS</div><h2 id={`${id}-title`}>One workbook, connected work</h2></div><button type="button" className="secondary" disabled={!!busy} onClick={() => dialog.current?.close()} aria-label="Close workbook import">Close</button></div>
      <p className="muted">Start with a title and reference. Add the problem, acceptance criteria and an owner where useful, set task start and due dates, then link the action points needed to deliver the requirement. Records will be saved to <strong>{productName}</strong>.</p>
      <div className="row-actions"><button type="button" className="secondary" disabled={!!busy} onClick={() => download('template')}>{busy === 'template' ? 'Downloading…' : 'Download template'}</button><button type="button" className="secondary" disabled={!!busy} onClick={() => download('export')}>{busy === 'export' ? 'Exporting…' : 'Export current records'}</button></div>
      <p className="small-text muted">The requirements template has eight columns, including Problem. Action points include Start date and Due date. Comments and feedback are optional. To update existing work, export current records first; the workbook keeps update information automatically. Keep each row together when sorting or copying.</p>
      <p className="small-text muted">Completing all shared action points for a requirement also prepares its release draft. Review the readiness checks before releasing.</p>
      {canWrite ? <form className="workbook-upload" onSubmit={e => { e.preventDefault(); void upload(false); }}>
        <label htmlFor={`${id}-file`}>Completed workbook (.xlsx, up to 5 MB)<input ref={input} id={`${id}-file`} type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" disabled={!!busy} onChange={e => chooseFile(e.target.files?.[0] || null)} /></label>
        <button type="submit" className="primary" disabled={!file || !!busy}>{busy === 'preview' ? 'Checking workbook…' : 'Preview import'}</button>
      </form> : <p className="muted">Your role can download and export records. A workspace contributor can import changes.</p>}
      {error && <div className="alert error" role="alert">{error}</div>}
      {busy === 'commit' && <p role="status">Importing the reviewed changes…</p>}
      {preview && <section className="import-preview" aria-live="polite"><h3>Review your import</h3><CountTable counts={preview.counts} />
        {preview.alreadyImported && <div className="alert success" role="status">This workbook has already been imported. No duplicate records will be created.</div>}
        {preview.issues.length > 0 ? <><h4>Fix these {preview.issues.length} issues, then upload again</h4><div className="table-panel workbook-rows"><table><thead><tr><th>Sheet / row</th><th>Column</th><th>What to fix</th></tr></thead><tbody>{preview.issues.map((issue, index) => <tr key={index}><td>{issue.sheet}{issue.row ? ` · row ${issue.row}` : ''}</td><td>{issue.column || '—'}</td><td>{issue.message}</td></tr>)}</tbody></table></div><p className="muted small-text">Nothing has been imported.</p></> : !preview.alreadyImported && <p className="muted">Validation passed. Confirm to save these changes together.</p>}
        {preview.rows.length > 0 && <details><summary>Review {preview.rows.length} workbook rows</summary><div className="table-panel workbook-rows"><table><thead><tr><th>Sheet / row</th><th>Reference</th><th>Record</th><th>Change</th></tr></thead><tbody>{preview.rows.map((row, index) => <tr key={index}><td>{row.sheet} · {row.row}</td><td>{row.reference}</td><td>{row.title}</td><td>{row.operation}</td></tr>)}</tbody></table></div></details>}
        <div className="row-actions"><button type="button" className="primary" disabled={!!busy || !canWrite || !!preview.issues.length || preview.alreadyImported || !preview.rows.length} onClick={() => upload(true)}>Confirm import</button></div>
      </section>}
      {result && <section className="import-preview" role="status"><h3>{result.alreadyImported ? 'Already imported — no duplicates created' : 'Import complete'}</h3><CountTable counts={result.counts} /><p>Your requirements, linked action points and comments are available in this product.</p>{!!result.releaseDrafts?.length && <p>{result.releaseDrafts.length === 1 ? `Release ${result.releaseDrafts[0].version} is ready for review.` : `${result.releaseDrafts.length} release drafts are ready for review.`} Complete the readiness checks before releasing.</p>}<div className="row-actions"><button type="button" className="primary" onClick={() => dialog.current?.close()}>Return to workspace</button>{!!result.releaseDrafts?.length && <button type="button" className="secondary" onClick={() => { dialog.current?.close(); onOpenRelease(result.releaseDrafts![0].id); }}>Review release draft</button>}</div></section>}
    </dialog>
  </>;
}
