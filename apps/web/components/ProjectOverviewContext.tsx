'use client';

import { useEffect, useState } from 'react';
import { api } from '@/lib/api';

type Document = { id: string; title: string; version: number; createdAt: string };
type Decision = { id: string; title: string; decidedAt: string | null };
type Load<T> = T[] | 'error' | null;

export default function ProjectOverviewContext({
  productId, organisationId, token, showDocuments, openDocument, openDecision,
}: {
  productId: string; organisationId: string; token: string; showDocuments: boolean;
  openDocument: (id: string) => void; openDecision: (id: string) => void;
}) {
  const [documents, setDocuments] = useState<Load<Document>>(null);
  const [decisions, setDecisions] = useState<Load<Decision>>(null);

  useEffect(() => {
    const controller = new AbortController();
    const options = { signal: controller.signal };
    setDocuments(null);
    setDecisions(null);
    if (showDocuments) {
      api<Document[]>(`/products/${productId}/documents`, options, organisationId, token)
        .then(rows => { if (!controller.signal.aborted) setDocuments(
          [...rows].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 3),
        ); })
        .catch(() => { if (!controller.signal.aborted) setDocuments('error'); });
    }
    api<Decision[]>(`/products/${productId}/analysis/decision-highlights`, options, organisationId, token)
      .then(rows => { if (!controller.signal.aborted) setDecisions(rows); })
      .catch(() => { if (!controller.signal.aborted) setDecisions('error'); });
    return () => controller.abort();
  }, [productId, organisationId, token, showDocuments]);

  return <section className="panel" aria-label="Project reference">
    <div className="panel-head"><div><h3>Project reference</h3><p>Current files and decisions already recorded for this project.</p></div></div>
    <div className="content-grid">
      {showDocuments && <div>
        <h4>Current documents</h4>
        {Array.isArray(documents) ? <div className="compact-list">
          {documents.map(item => <div key={item.id} className="compact-item"><div className="work-item-copy">
            <button className="text-button" type="button" onClick={() => openDocument(item.id)}>{item.title}</button>
            <small>Version {item.version} · {new Date(item.createdAt).toLocaleDateString()}</small>
          </div></div>)}
          {!documents.length && <p className="muted">No project documents yet.</p>}
        </div> : <p className="muted">{documents === 'error' ? 'Documents could not be loaded.' : 'Loading current documents…'}</p>}
        <button className="text-button" type="button" onClick={() => openDocument('')}>View all project documents</button>
      </div>}
      <div>
        <h4>Approved decisions</h4>
        {Array.isArray(decisions) ? <div className="compact-list">
          {decisions.map(item => <div key={item.id} className="compact-item"><div className="work-item-copy">
            <button className="text-button" type="button" onClick={() => openDecision(item.id)}>{item.title}</button>
            {item.decidedAt && <small>{new Date(item.decidedAt).toLocaleDateString()}</small>}
          </div></div>)}
          {!decisions.length && <p className="muted">No approved decisions yet.</p>}
        </div> : <p className="muted">{decisions === 'error' ? 'Decisions could not be loaded.' : 'Loading approved decisions…'}</p>}
        <button className="text-button" type="button" onClick={() => openDecision('')}>Open decisions register</button>
      </div>
    </div>
  </section>;
}
