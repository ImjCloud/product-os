'use client';
import { useEffect, useState } from 'react';
import { api, json } from '@/lib/api';

type Profile = { contactName: string; email: string; phone: string; website: string; relationshipStartedAt: string | null; notes: string };
const blank: Profile = { contactName: '', email: '', phone: '', website: '', relationshipStartedAt: null, notes: '' };

export default function ClientProfilePanel({ organisationId, organisationName, token, showContactActions = false }: { organisationId: string; organisationName: string; token: string; showContactActions?: boolean }) {
  const [data, setData] = useState<Profile>(blank);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true); setError(''); setNotice(''); setData(blank);
    api<Profile | null>(`/organisations/${organisationId}/client-profile`, { signal: controller.signal }, organisationId, token)
      .then(result => { if (!controller.signal.aborted) setData(result ? { ...result, relationshipStartedAt: result.relationshipStartedAt ? result.relationshipStartedAt.slice(0,10) : null } : blank); })
      .catch(error => { if (!controller.signal.aborted) setError(error instanceof Error ? error.message : 'Could not load client profile.'); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [organisationId, token]);

  const update = (key: keyof Profile, value: string) => setData(current => ({ ...current, [key]: value }));
  async function save(event: React.FormEvent) {
    event.preventDefault(); if (saving) return;
    setSaving(true); setError(''); setNotice('');
    try {
      await api(`/organisations/${organisationId}/client-profile`, json('PATCH', {
        ...data, relationshipStartedAt: data.relationshipStartedAt || null,
      }), organisationId, token);
      setNotice('Client contact details saved.');
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not save client details.'); }
    finally { setSaving(false); }
  }
  const contactEmail = data.email.trim();
  const draftAddress = /^[^\s@]+@[^\s@]+$/.test(contactEmail)
    ? `mailto:${encodeURIComponent(contactEmail).replace('%40', '@')}?subject=${encodeURIComponent(`Project update: ${organisationName}`)}`
    : '';
  return <section className="workspace-section">
    <div className="toolbar"><div><div className="eyebrow">CLIENT / RELATIONSHIP</div><h2>Client record</h2><p>{organisationName} · Contact information maintained by Business Analysts and executives.</p></div>{showContactActions && draftAddress && <a className="secondary" href={draftAddress}>Draft email</a>}</div>
    {error && <p role="alert" className="alert error">{error}</p>}
    {notice && <p role="status" className="alert success">{notice}</p>}
    {loading ? <p className="panel" role="status">Loading client record…</p> :
      <form className="panel form-panel" onSubmit={save}>
        <div className="panel-head"><div><h3>Client contact</h3><p>Add only the information you have; nothing here is mandatory.</p></div></div>
        <div className="form-grid">
          <label>Contact person<input maxLength={180} value={data.contactName} onChange={event => update('contactName', event.target.value)} /></label>
          <label>Email<input type="email" maxLength={254} value={data.email} onChange={event => update('email', event.target.value)} /></label>
          <label>Phone<input maxLength={40} value={data.phone} onChange={event => update('phone', event.target.value)} /></label>
          <label>Website<input type="url" maxLength={500} value={data.website} onChange={event => update('website', event.target.value)} placeholder="https://example.com" /></label>
          <label>Relationship since<input type="date" value={data.relationshipStartedAt || ''} onChange={event => update('relationshipStartedAt', event.target.value)} /></label>
        </div>
        <details className="project-more"><summary>Internal relationship notes (optional)</summary>
          <label>Notes<textarea maxLength={5000} value={data.notes} onChange={event => update('notes', event.target.value)} /></label>
        </details>
        <button className="primary" disabled={saving}>{saving ? 'Saving…' : 'Save client record'}</button>
      </form>}
  </section>;
}
