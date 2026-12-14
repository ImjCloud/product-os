'use client';

import { useEffect, useState } from 'react';
import { api } from '@/lib/api';

type Retired = { id: string; title: string; retiredAt: string; retirementReason: string | null };

export default function RetiredRequirements({ productId, organisationId, token, revision, onOpen }: {
  productId: string; organisationId: string; token: string; revision: number; onOpen: (id: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [rows, setRows] = useState<Retired[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!expanded) return;
    let current = true;
    setRows(null); setError('');
    api<Retired[]>(`/products/${productId}/requirements?retired=true`, {}, organisationId, token)
      .then(items => { if (current) setRows(items); })
      .catch(cause => { if (current) setError(cause instanceof Error ? cause.message : 'Could not load retired requirements.'); });
    return () => { current = false; };
  }, [expanded, productId, organisationId, token, revision]);

  return <details className="panel" onToggle={event => setExpanded(event.currentTarget.open)}>
    <summary>Retired requirements</summary>
    {expanded && <div className="compact-list">
      {error ? <p role="alert">{error}</p> : !rows ? <p role="status">Loading retired requirements…</p>
        : !rows.length ? <p>No retired requirements.</p>
        : rows.map(row => <button key={row.id} type="button" className="compact-item linked-task" onClick={() => onOpen(row.id)}>
          <span><b>{row.title}</b><small>Retired {new Date(row.retiredAt).toLocaleDateString()} · {row.retirementReason}</small></span><span aria-hidden="true">→</span>
        </button>)}
    </div>}
  </details>;
}
