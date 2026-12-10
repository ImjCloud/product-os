import type { Requirement } from '@/lib/types';

const statuses = { DISCOVERY: 'Discovery', SCOPED: 'Scoped', IN_BUILD: 'In build', SHIPPED: 'Shipped' };
const priorities = { LOW: 'Low', MEDIUM: 'Medium', HIGH: 'High', URGENT: 'Urgent' };

/** The same essentials and optional detail fields are used for creating and editing. */
export default function RequirementFields({ requirement, initiatives }: {
  requirement?: Requirement;
  initiatives: { id: string; name: string }[];
}) {
  return <>
    <label className="span-2">Title<input name="title" required minLength={3} maxLength={180} defaultValue={requirement?.title || ''} placeholder="What needs to be delivered?" /></label>
    <label className="span-2">Problem<textarea name="problem" maxLength={10000} defaultValue={requirement?.problem || ''} placeholder="What problem are we solving?" /></label>
    <label className="span-2">Acceptance criteria<textarea name="acceptance" maxLength={20000} defaultValue={requirement?.acceptance || ''} placeholder="How will you check that this is complete?" /></label>
    <details className="span-2">
      <summary>Planning details (optional)</summary>
      <div className="form-grid">
    <label>Owner<input name="owner" maxLength={160} defaultValue={requirement?.owner || ''} /></label>
    <label>Priority<select name="priority" defaultValue={requirement?.priority || 'MEDIUM'}>{Object.entries(priorities).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
    <label>Status<select name="status" defaultValue={requirement?.status || 'DISCOVERY'}>{Object.entries(statuses).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
    <label>Due date<input name="dueAt" type="date" defaultValue={requirement?.dueAt?.slice(0, 10) || ''} /></label>
      </div>
    </details>
    <details className="span-2">
      <summary>Advanced context and scoring (optional)</summary>
      <div className="form-grid">
        <label className="span-2">User story<textarea name="userStory" maxLength={10000} defaultValue={requirement?.userStory || ''} placeholder="As a… I want… so that…" /></label>
        <label>Initiative<select name="initiativeId" defaultValue={requirement?.initiativeId || ''}><option value="">Not linked</option>{initiatives.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
        <label>Reach<input name="reach" type="number" min="0" max="1000000" defaultValue={requirement?.reach ?? 100} /></label>
        <label>Impact<input name="impact" type="number" min="0" max="10" step="any" defaultValue={requirement?.impact ?? 1} /></label>
        <label>Confidence (%)<input name="confidence" type="number" min="0" max="100" step="any" defaultValue={requirement?.confidence ?? 50} /></label>
        <label>Effort<input name="effort" type="number" min="0.000001" max="100000" step="any" defaultValue={requirement?.effort ?? 2} /></label>
      </div>
    </details>
  </>;
}
