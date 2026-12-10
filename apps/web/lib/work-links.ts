export type WorkTab = 'Action items' | 'Approvals' | 'Notifications' | 'Personal Tracking' | 'Requirements' | 'Releases' | 'Feedback' | 'Initiative command' | 'Analysis registers' | 'Delivery analysis' | 'Evidence Centre' | 'UAT management' | 'Conversations' | 'Deployment operations';
export type WorkRecordKind = 'decisions' | 'risks' | 'dependencies' | 'stakeholders' | 'issues' | 'change-requests' | 'process-analyses' | 'test-cases' | 'benefits';
export type WorkTarget = { entityType: string; entityId: string; productId: string; trackerId?: string };
export type OpenWork = (tab: WorkTab, recordId?: string, productId?: string, trackerId?: string, recordKind?: WorkRecordKind) => void;

const destinations: Record<string, WorkTab> = {
  ActionItem: 'Action items', ApprovalRequest: 'Approvals', PersonalActionItem: 'Personal Tracking',
  PersonalTracker: 'Personal Tracking', Requirement: 'Requirements', Release: 'Releases',
  Feedback: 'Feedback', Initiative: 'Initiative command', Conversation: 'Conversations',
  Decision: 'Analysis registers', Risk: 'Analysis registers', Dependency: 'Analysis registers',
  Stakeholder: 'Analysis registers', Issue: 'Analysis registers', ChangeRequest: 'Analysis registers',
  ProcessAnalysis: 'Delivery analysis', TestCase: 'Delivery analysis', BenefitMeasure: 'Delivery analysis',
  EvidenceItem: 'Evidence Centre', UatCycle: 'UAT management', Deployment: 'Deployment operations', TestExecution: 'Delivery analysis',
};
const kinds: Record<string, WorkRecordKind> = {
  Decision: 'decisions', Risk: 'risks', Dependency: 'dependencies', Stakeholder: 'stakeholders',
  Issue: 'issues', ChangeRequest: 'change-requests', ProcessAnalysis: 'process-analyses',
  TestCase: 'test-cases', TestExecution: 'test-cases', BenefitMeasure: 'benefits',
};
const recordTypes: Record<string, string> = {
  INITIATIVE: 'Initiative', REQUIREMENT: 'Requirement', ACTION_ITEM: 'ActionItem', RELEASE: 'Release',
  DECISION: 'Decision', RISK: 'Risk', DEPENDENCY: 'Dependency', STAKEHOLDER: 'Stakeholder',
  ISSUE: 'Issue', CHANGE_REQUEST: 'ChangeRequest', PROCESS_ANALYSIS: 'ProcessAnalysis',
  TEST_CASE: 'TestCase', TEST_EXECUTION: 'TestExecution', DEPLOYMENT: 'Deployment', BENEFIT: 'BenefitMeasure', EVIDENCE: 'EvidenceItem', UAT_CYCLE: 'UatCycle',
};

export const workTabForEntity = (entityType: string): WorkTab | undefined => Object.hasOwn(destinations, entityType) ? destinations[entityType] : undefined;
export const workKindForEntity = (entityType: string): WorkRecordKind | undefined => Object.hasOwn(kinds, entityType) ? kinds[entityType] : undefined;
export const workEntityForRecordType = (recordType: string): string | undefined => Object.hasOwn(recordTypes, recordType) ? recordTypes[recordType] : undefined;

export function focusWorkRecord(id: string) {
  const element = document.getElementById(id);
  if (!element) return false;
  element.scrollIntoView({ block: 'center' });
  element.focus({ preventScroll: true });
  return true;
}
