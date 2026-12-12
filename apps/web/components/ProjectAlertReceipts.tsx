'use client';

import { useEffect, useState } from 'react';
import { api } from '@/lib/api';

type Receipt = { id: string; title: string; recipientName: string; createdAt: string; acknowledgedAt: string | null; emailStatus: string | null };
const emailLabel: Record<string, string> = { SENT: 'Accepted by email provider', FAILED: 'Email failed', PENDING: 'Email queued', PROCESSING: 'Email queued', SKIPPED: 'Email not sent' };

export default function ProjectAlertReceipts({ organisationId, productId, token, revision }: {
  organisationId: string; productId: string; token: string; revision: number;
}) {
  const [open, setOpen] = useState(false), [refresh, setRefresh] = useState(0);
  const [rows, setRows] = useState<Receipt[] | null>(null), [error, setError] = useState('');
  useEffect(() => {
    if (!open) return;
    const abort = new AbortController();
    setError('');
    api<Receipt[]>(`/notifications/projects/${encodeURIComponent(productId)}/acknowledgements`, { signal: abort.signal }, organisationId, token)
      .then(result => { if (!abort.signal.aborted) setRows(result); })
      .catch(cause => { if (!abort.signal.aborted) setError(cause instanceof Error ? cause.message : 'Could not load alert acknowledgements.'); });
    return () => abort.abort();
  }, [open, refresh, revision, organisationId, productId, token]);
  return <details className="panel" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>Project alert acknowledgements</summary>
    <p className="muted">Check the 25 most recent critical alerts. Email acceptance does not mean someone read it.</p>
    <button type="button" className="secondary small" onClick={() => setRefresh(count => count + 1)}>Refresh acknowledgements</button>
    {error ? <p className="alert error" role="alert">{error}</p> : !rows ? <p role="status">Loading acknowledgements…</p> :
      rows.length ? <div className="table-scroll"><table>
        <thead><tr><th>Alert</th><th>Team member</th><th>Acknowledgement</th><th>Email</th></tr></thead>
        <tbody>{rows.map(row => <tr key={row.id}>
          <td>{row.title}<small>{new Date(row.createdAt).toLocaleString()}</small></td>
          <td>{row.recipientName}</td><td>{row.acknowledgedAt ? 'Acknowledged' : 'Waiting'}</td>
          <td>{row.emailStatus ? emailLabel[row.emailStatus] ?? 'No email status' : 'No email recorded'}</td>
        </tr>)}</tbody>
      </table></div> : <p className="muted">No critical project alerts yet.</p>}
  </details>;
}
