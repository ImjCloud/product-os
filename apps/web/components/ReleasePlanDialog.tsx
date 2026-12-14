'use client';

import { useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import type { Release } from '@/lib/types';

type Cycle = { id: string; name: string; status: string };
type Plan = { version: string; targetDate: string | null; uatRequired?: boolean; uatCycleId?: string | null };

export default function ReleasePlanDialog({ release, productId, organisationId, token, busy, saveError, onClose, onSave }: {
  release?: Release; productId: string; organisationId: string; token: string; busy: boolean; saveError: string;
  onClose: () => void; onSave: (plan: Plan) => Promise<void>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const editableUat = !release || release.status === 'PLANNING';
  const [required, setRequired] = useState(!!release?.uatRequired);
  const [cycles, setCycles] = useState<Cycle[] | null>(null);
  const [error, setError] = useState('');
  const [cycleId, setCycleId] = useState(release?.uatCycleId || '');
  useEffect(() => { const node = dialog.current; node?.showModal(); return () => node?.close(); }, []);
  useEffect(() => {
    if (!editableUat || !required) return;
    const controller = new AbortController();
    api<Cycle[]>(`/products/${productId}/delivery-analysis/uat-cycles`, { signal: controller.signal }, organisationId, token)
      .then(rows => { if (!controller.signal.aborted) setCycles(rows.filter(cycle => cycle.status !== 'CANCELLED')); })
      .catch(() => { if (!controller.signal.aborted) setError('Could not load UAT cycles. You can link one later.'); });
    return () => controller.abort();
  }, [editableUat, required, productId, organisationId, token]);

  return <dialog ref={dialog} className="studio-dialog studio-dialog-wide release-plan-dialog" aria-labelledby="release-plan-title" onCancel={e => {e.preventDefault();if(!busy) onClose();}}>
    <form className="stack" onSubmit={async e => {
      e.preventDefault();
      const fields = new FormData(e.currentTarget);
      const targetDate = String(fields.get('targetDate') || '');
      await onSave({ version: String(fields.get('version') || '').trim(), targetDate: targetDate ? new Date(targetDate).toISOString() : null,
        ...(editableUat ? { uatRequired: required, uatCycleId: required ? cycleId || null : null } : {}) });
    }}>
      <header className="release-plan-header">
        <p className="eyebrow">DELIVERY / RELEASE PLAN</p>
        <h2 id="release-plan-title">{release ? 'Edit release plan' : 'Plan a release'}</h2>
        <p>Prepare the delivery here. Saving a plan doesn’t sign off or ship anything.</p>
      </header>
      {saveError && <p className="alert error" role="alert">{saveError}</p>}
      <div className="form-grid release-plan-fields">
        <label>Release version<input name="version" defaultValue={release?.version} required maxLength={40} placeholder="e.g. 2.1.0" /></label>
        <label>Target date <small>(optional)</small><input type="date" name="targetDate" defaultValue={release?.targetDate?.slice(0,10)} /></label>
      </div>
      <section className="release-plan-uat">
        <h3>User acceptance testing</h3>
        {editableUat ? <><label className="release-uat-toggle"><input type="checkbox" checked={required} onChange={e => setRequired(e.target.checked)} /> Require UAT for this release</label>
        {required ? <label>Linked UAT cycle<select value={cycleId} onChange={e => setCycleId(e.target.value)}>
          <option value="">{cycles === null && !error ? 'Loading cycles…' : 'Link a cycle later'}</option>
          {cycleId && !cycles?.some(cycle => cycle.id === cycleId) && <option value={cycleId}>Current linked cycle</option>}
          {cycles?.map(cycle => <option key={cycle.id} value={cycle.id}>{cycle.name}</option>)}
        </select><small>{error || 'Sign-off waits until the linked cycle has passing results and is accepted.'}</small></label>
        : <p className="muted small-text">This release can proceed without a UAT cycle.</p>}</>
        : <p className="muted small-text">UAT settings are locked after planning.</p>}
      </section>
      <footer className="row-actions release-plan-footer">
        <button className="primary" disabled={busy}>{release ? 'Save release plan' : 'Create release draft'}</button>
        <button className="secondary" type="button" onClick={onClose} disabled={busy}>Cancel</button>
      </footer>
    </form>
  </dialog>;
}
