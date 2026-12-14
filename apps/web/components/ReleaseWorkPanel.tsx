'use client';

import { useEffect, useId, useState } from 'react';
import { api } from '@/lib/api';

type Page = { page: number; pageSize: number; total: number };
type Work = {
  release: { id: string; version: string; status: string };
  delivery: { requirements: number; total: number; completed: number; outstanding: number; blocked: number };
  requirements: { id: string; title: string; status: string; owner: string | null; dueAt: string | null; actionPoints: { total: number; completed: number } }[];
  actionPoints: { id: string; title: string; status: string; priority: string; startAt: string | null; dueAt: string | null; requirementId: string | null; assigneeLabel?: string | null; assignee?: { id: string; name: string | null; email: string } | null }[];
  pagination: { requirements: Page; actionPoints: Page };
};
const label = (value: string) => value === 'TODO' ? 'Pending' : value.replaceAll('_', ' ').toLowerCase();
const date = (value: string | null) => value ? new Date(value).toLocaleDateString(undefined, { timeZone: 'UTC' }) : 'Not set';

function Pages({ name, value, onPage }: { name: string; value: Page; onPage: (page: number) => void }) {
  const pages = Math.max(1, Math.ceil(value.total / value.pageSize));
  if (pages === 1 && value.page === 1) return null;
  return <nav className="release-work-pages" aria-label={`${name} pages`}>
    <button type="button" className="secondary" aria-label={`Previous ${name}`} disabled={value.page <= 1} onClick={() => onPage(value.page - 1)}>Previous</button>
    <span className="small-text">Page {value.page} of {pages}</span>
    <button type="button" className="secondary" aria-label={`Next ${name}`} disabled={value.page >= pages} onClick={() => onPage(value.page + 1)}>Next</button>
  </nav>;
}

export default function ReleaseWorkPanel({ releaseId, organisationId, token, revision, onOpenRequirement, onOpenTask }: {
  releaseId: string; organisationId: string; token: string; revision: number;
  onOpenRequirement: (id: string) => void; onOpenTask: (id: string) => void;
}) {
  const id = useId();
  const [expanded, setExpanded] = useState(false);
  const [requirementPage, setRequirementPage] = useState(1);
  const [actionPage, setActionPage] = useState(1);
  const [retry, setRetry] = useState(0);
  const [snapshot, setSnapshot] = useState<{ key: string; data?: Work; error?: string } | null>(null);
  // A response from another organisation, account, revision or page is never rendered.
  const key = `${organisationId}:${token}:${releaseId}:${revision}:${requirementPage}:${actionPage}:${retry}`;
  const data = snapshot?.key === key ? snapshot.data : undefined;
  const error = snapshot?.key === key ? snapshot.error : undefined;

  useEffect(() => { setExpanded(false); setRequirementPage(1); setActionPage(1); setSnapshot(null); }, [releaseId, organisationId, token]);
  useEffect(() => {
    if (!expanded) return;
    const controller = new AbortController();
    api<Work>(`/releases/${releaseId}/work?requirementPage=${requirementPage}&actionPage=${actionPage}`, { signal: controller.signal }, organisationId, token)
      .then(value => { if (!controller.signal.aborted) setSnapshot({ key, data: value }); })
      .catch(error => { if (!controller.signal.aborted) setSnapshot({ key, error: error instanceof Error ? error.message : 'Could not load the linked work.' }); });
    return () => controller.abort();
  }, [expanded, key, releaseId, organisationId, token, requirementPage, actionPage]);
  useEffect(() => {
    if (!data) return;
    setRequirementPage(page => Math.min(page, Math.max(1, Math.ceil(data.pagination.requirements.total / data.pagination.requirements.pageSize))));
    setActionPage(page => Math.min(page, Math.max(1, Math.ceil(data.pagination.actionPoints.total / data.pagination.actionPoints.pageSize))));
  }, [data]);

  return <section className="release-work">
    <button type="button" className="secondary" aria-expanded={expanded} aria-controls={id} onClick={() => { if (!expanded) setSnapshot(null); setExpanded(value => !value); }}>{expanded ? 'Hide linked work' : 'View linked work'}</button>
    {expanded && <div id={id} className="release-work-content">
      {!data && !error && <p role="status">Loading linked work…</p>}
      {error && <div className="alert error" role="alert"><span>{error}</span><button type="button" className="secondary" onClick={() => setRetry(value => value + 1)}>Try again</button></div>}
      {data && <>
        <h4>Delivery work</h4>
        <p className="small-text" role="status"><strong>{data.delivery.completed} of {data.delivery.total}</strong> shared action points complete · {data.delivery.requirements} requirements</p>
        {data.delivery.total > 0 && <progress max={data.delivery.total} value={data.delivery.completed} aria-label={`${data.delivery.completed} of ${data.delivery.total} shared action points complete`} />}
        {data.delivery.outstanding > 0 ? <p className="release-work-warning">{data.delivery.outstanding} shared action {data.delivery.outstanding === 1 ? 'point needs' : 'points need'} completion before this release can be marked ready or released.{data.delivery.blocked > 0 && ` ${data.delivery.blocked} blocked.`}</p> : <p className="muted small-text">{data.delivery.total ? 'All linked shared action points are complete. Review the release checklist before releasing.' : 'No shared action points are linked. Review the release checklist before releasing.'}</p>}
        <h4>Requirements</h4>
        <div className="compact-list release-work-list" aria-label="Linked requirements">{data.requirements.map(requirement => <button type="button" className="compact-item linked-task" key={requirement.id} onClick={() => onOpenRequirement(requirement.id)}>
          <div><b>{requirement.title}</b><small>{label(requirement.status)} · {requirement.owner || 'Unassigned'} · Due {date(requirement.dueAt)}</small><small>{requirement.actionPoints.completed} of {requirement.actionPoints.total} shared action points complete</small></div><span aria-hidden="true">→</span>
        </button>)}</div>
        {!data.requirements.length && <p className="muted small-text">{data.pagination.requirements.total ? 'No requirements on this page.' : 'Choose a release in a requirement’s details to connect its delivery work.'}</p>}
        <Pages name="requirements" value={data.pagination.requirements} onPage={setRequirementPage} />
        <h4>Shared action points</h4>
        <div className="compact-list release-work-list" aria-label="Linked shared action points">{data.actionPoints.map(task => <button type="button" className="compact-item linked-task" key={task.id} onClick={() => onOpenTask(task.id)}>
          <span className={`priority-dot ${task.priority.toLowerCase()}`} /><div><b>{task.title}</b><small>{label(task.status)} · {task.assignee?.name || task.assignee?.email || task.assigneeLabel || 'Unassigned'}</small><small>Start {date(task.startAt)} · Due {date(task.dueAt)}</small></div><span aria-hidden="true">→</span>
        </button>)}</div>
        {!data.actionPoints.length && <p className="muted small-text">{data.pagination.actionPoints.total ? 'No action points on this page.' : 'Shared action points linked to this release or its requirements will appear here.'}</p>}
        <Pages name="action points" value={data.pagination.actionPoints} onPage={setActionPage} />
      </>}
    </div>}
  </section>;
}
