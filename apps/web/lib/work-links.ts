export type WorkTab = 'Overview' | 'Action items' | 'Approvals' | 'Notifications' | 'Personal Tracking' | 'Requirements' | 'Releases' | 'Feedback' | 'Project documents' | 'Initiative command' | 'Analysis registers' | 'Delivery analysis' | 'Evidence Centre' | 'UAT management' | 'Conversations' | 'Deployment operations';
export type WorkRecordKind = 'decisions' | 'risks' | 'dependencies' | 'stakeholders' | 'issues' | 'change-requests' | 'process-analyses' | 'test-cases' | 'benefits';
export type WorkTarget = { entityType: string; entityId: string; productId: string; trackerId?: string };
export type OpenWork = (tab: WorkTab, recordId?: string, productId?: string, trackerId?: string, recordKind?: WorkRecordKind) => void;

const destinations: Record<string, { tab: WorkTab; kind?: WorkRecordKind; recordType?: string }> = {
  Product: { tab: 'Overview' },
  ProjectDocument: { tab: 'Project documents' },
  ActionItem: { tab: 'Action items', recordType: 'ACTION_ITEM' },
  ApprovalRequest: { tab: 'Approvals' },
  PersonalActionItem: { tab: 'Personal Tracking' },
  PersonalTracker: { tab: 'Personal Tracking' },
  Requirement: { tab: 'Requirements', recordType: 'REQUIREMENT' },
  Release: { tab: 'Releases', recordType: 'RELEASE' },
  Feedback: { tab: 'Feedback' },
  Initiative: { tab: 'Initiative command', recordType: 'INITIATIVE' },
  Conversation: { tab: 'Conversations' },
  Decision: { tab: 'Analysis registers', kind: 'decisions', recordType: 'DECISION' },
  Risk: { tab: 'Analysis registers', kind: 'risks', recordType: 'RISK' },
  Dependency: { tab: 'Analysis registers', kind: 'dependencies', recordType: 'DEPENDENCY' },
  Stakeholder: { tab: 'Analysis registers', kind: 'stakeholders', recordType: 'STAKEHOLDER' },
  Issue: { tab: 'Analysis registers', kind: 'issues', recordType: 'ISSUE' },
  ChangeRequest: { tab: 'Analysis registers', kind: 'change-requests', recordType: 'CHANGE_REQUEST' },
  ProcessAnalysis: { tab: 'Delivery analysis', kind: 'process-analyses', recordType: 'PROCESS_ANALYSIS' },
  TestCase: { tab: 'Delivery analysis', kind: 'test-cases', recordType: 'TEST_CASE' },
  BenefitMeasure: { tab: 'Delivery analysis', kind: 'benefits', recordType: 'BENEFIT' },
  EvidenceItem: { tab: 'Evidence Centre', recordType: 'EVIDENCE' },
  UatCycle: { tab: 'UAT management', recordType: 'UAT_CYCLE' },
  Deployment: { tab: 'Deployment operations', recordType: 'DEPLOYMENT' },
  TestExecution: { tab: 'Delivery analysis', kind: 'test-cases', recordType: 'TEST_EXECUTION' },
};
const recordTypes: Record<string, string> = {};
for (const [entityType, destination] of Object.entries(destinations)) {
  if (destination.recordType) recordTypes[destination.recordType] = entityType;
}

export const workTabForEntity = (entityType: string): WorkTab | undefined => Object.hasOwn(destinations, entityType) ? destinations[entityType].tab : undefined;
export const workKindForEntity = (entityType: string): WorkRecordKind | undefined => Object.hasOwn(destinations, entityType) ? destinations[entityType].kind : undefined;
export const workEntityForRecordType = (recordType: string): string | undefined => Object.hasOwn(recordTypes, recordType) ? recordTypes[recordType] : undefined;

export function focusWorkRecord(id: string) {
  const element = document.getElementById(id);
  if (!element) return false;
  element.scrollIntoView({ block: 'center' });
  element.focus({ preventScroll: true });
  return true;
}
