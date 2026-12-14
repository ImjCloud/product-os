'use client';

import { useEffect, useRef, useState } from 'react';
import { apiDownload, apiUpload } from '@/lib/api';

type Counts = { create: number; result: number; skip: number };
type Issue = { row: number; column: string; message: string };
export default function UatWorkbookDialog({ endpoint, cycle, organisationId, token, onClose, onImported }: {
  endpoint: string; cycle: string; organisationId: string; token: string; onClose: () => void; onImported: (counts: Counts) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const inFlight = useRef(false);
  const [busy, setBusy] = useState<'download' | 'import' | null>(null);
  const [error, setError] = useState('');
  const [issues, setIssues] = useState<Issue[]>([]);
  useEffect(() => { const elem = dialog.current; elem?.showModal(); return () => elem?.close(); }, []);
  const action = async (file?: File) => {
    if (inFlight.current) return;
    inFlight.current = true; setBusy(file ? 'import' : 'download'); setError(''); setIssues([]);
    try {
      if (!file) {
        await apiDownload(endpoint + '/template', organisationId, token, 'Product-OS-UAT-Template.xlsx');
        return;
      }
      const form = new FormData();
      form.append('file', file);
      const result = await apiUpload<{ counts: Counts; issues: Issue[] }>(endpoint + '/import', form, organisationId, token);
      if (result.issues.length) setIssues(result.issues);
      else onImported(result.counts);
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not finish this request.'); }
    finally { inFlight.current = false; setBusy(null); }
  };

  return <dialog ref={dialog} className="studio-dialog studio-dialog-wide" aria-labelledby="uat-excel-heading"
    onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
    <div className="stack">
      <header><p className="eyebrow">{cycle}</p><h2 id="uat-excel-heading">Import UAT tests from Excel</h2></header>
      <p>Choose your completed template to import it. Only the test name and expected result are required. Sign-off is separate.</p>
      <div className="row-actions"><button type="button" className="secondary" disabled={!!busy} onClick={() => void action()}>Download Excel template</button></div>
      <label>Upload and import Excel<input type="file" accept=".xlsx" disabled={!!busy}
        onChange={event => { const selected = event.currentTarget.files?.[0]; event.currentTarget.value = ''; if (selected) void action(selected); }} /></label>
      {busy === 'import' && <p role="status">Checking and importing your tests…</p>}
      {error && <p role="alert" className="alert error">{error}</p>}
      {issues.length > 0 && <div className="alert error" role="alert"><b>Nothing was imported. Fix these rows, then choose the corrected file.</b>
        <ul>{issues.map((issue, index) => <li key={index}>{issue.row ? `Row ${issue.row}` : 'Workbook'}{issue.column && ` · ${issue.column}`}: {issue.message}</li>)}</ul></div>}
      <div className="row-actions"><button className="secondary" type="button" disabled={!!busy} onClick={onClose}>Close</button></div>
    </div>
  </dialog>;
}
