'use client';

import type { ReleaseCheck } from '@/lib/types';

type CheckChange = { completed?: boolean; evidence?: string | null };

function evidenceUrl(value: string) {
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) ? url.href : null;
  } catch { return null; }
}

export default function ReleaseChecklist({ checks, canEdit, busy, onSave }: {
  checks: ReleaseCheck[];
  canEdit: boolean;
  busy: boolean;
  onSave: (id: string, change: CheckChange) => Promise<unknown>;
}) {
  return <div className="snapshot-list">{checks.map(check => {
    const url = check.evidence ? evidenceUrl(check.evidence) : null;
    return <div key={check.id} className="stack">
      <label className="check-row"><input type="checkbox" disabled={!canEdit || busy} checked={check.completed}
        onChange={event => void onSave(check.id, { completed: event.target.checked })} />{check.label}</label>
      {check.completed && <small className="muted">{check.verifiedAt
        ? <>{check.verifiedByName ? `Verified by ${check.verifiedByName}` : 'Verified'} on <time dateTime={check.verifiedAt}>{new Date(check.verifiedAt).toLocaleString()}</time></>
        : 'Verifier and date were not recorded for this check.'}</small>}
      {check.evidence && <small className="muted" style={{ overflowWrap: 'anywhere' }}>Evidence: {url
        ? <a href={url} target="_blank" rel="noopener noreferrer">{check.evidence}</a>
        : check.evidence}</small>}
      {canEdit && <details>
        <summary aria-label={`${check.evidence ? 'Edit' : 'Add'} evidence for ${check.label}`}>{check.evidence ? 'Edit evidence' : 'Add evidence'}</summary>
        <form className="stack" onSubmit={event => {
          event.preventDefault();
          const evidence = String(new FormData(event.currentTarget).get('evidence') || '').trim();
          void onSave(check.id, { evidence: evidence || null, ...(check.completed ? { completed: true } : {}) });
        }}>
          <label>Evidence for {check.label}<textarea name="evidence" key={check.evidence || ''} defaultValue={check.evidence || ''}
            maxLength={600} placeholder="Optional link or reference, e.g. UAT summary or ticket QA-123" disabled={busy}/></label>
          <div><button type="submit" className="secondary small" disabled={busy}>{check.completed ? 'Save and verify' : 'Save evidence'}</button></div>
        </form>
      </details>}
    </div>;
  })}</div>;
}
