'use client';

import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import ProjectManagerHandoff from './ProjectManagerHandoff';

type Member = { id: string; name: string; leadsProject: boolean; assigned: number; blocked: number; openTasks: { id: string; title: string; blocked: boolean }[] };

export default function ExecutiveProjectTeam({ organisationId, token, projectId, projectName, archived }: {
  organisationId: string; token: string; projectId: string; projectName: string; archived: boolean;
}) {
  const [members, setMembers] = useState<Member[] | null>(null);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setError('');
    api<Member[]>(`/organisations/${organisationId}/executive/projects/${projectId}/team`, { signal: controller.signal }, organisationId, token)
      .then(result => { if (!controller.signal.aborted) setMembers(result); })
      .catch(cause => { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'Could not load the project team.'); });
    return () => controller.abort();
  }, [organisationId, projectId, revision, token]);

  return <section className="workspace-section">
    <div className="toolbar"><div><div className="eyebrow">EXECUTIVE / DELIVERY</div><h2>Project team</h2><p>{projectName}{archived ? ' · Archived' : ''}</p></div></div>
    {!archived && <ProjectManagerHandoff organisationId={organisationId} projectId={projectId} token={token} canAssign confirmChange
      onAssigned={() => setRevision(value => value + 1)}/>}
    <section className="panel">
      <div className="panel-head"><div><h3>Recorded project participants</h3><p>The project lead and current members assigned to shared tasks. Private work is not included.</p></div></div>
      {error ? <p className="alert error" role="alert">{error}</p> : !members ? <p role="status">Loading project team…</p> : !members.length
        ? <p>No project lead or shared task assignees recorded yet.</p>
        : <div className="table-wrap"><table><thead><tr><th scope="col">Person</th><th scope="col">Responsibility</th><th scope="col">Assigned</th><th scope="col">Open</th><th scope="col">Blocked</th></tr></thead>
          <tbody>{members.map(person => <tr key={person.id}><th scope="row">{person.name}</th><td>{person.leadsProject ? 'Project manager' : 'Shared task assignee'}</td><td>{person.assigned}</td><td>{person.openTasks.length ? <details><summary>{person.openTasks.length} open</summary><ul>{person.openTasks.map(task => <li key={task.id}>{task.title}{task.blocked ? ' (blocked)' : ''}</li>)}</ul></details> : '0'}</td><td>{person.blocked}</td></tr>)}</tbody></table></div>}
    </section>
  </section>;
}
