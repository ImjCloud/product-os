export type WorkTab = 'Action items' | 'Approvals' | 'Notifications' | 'Personal Tracking' | 'Requirements' | 'Releases' | 'Feedback' | 'Initiative command';
export type WorkTarget = { entityType: string; entityId: string; productId: string; trackerId?: string };
export type OpenWork = (tab: WorkTab, recordId?: string, productId?: string, trackerId?: string) => void;

const destinations: Record<string, WorkTab> = {
  ActionItem: 'Action items', ApprovalRequest: 'Approvals', PersonalActionItem: 'Personal Tracking',
  PersonalTracker: 'Personal Tracking', Requirement: 'Requirements', Release: 'Releases',
  Feedback: 'Feedback', Initiative: 'Initiative command',
};

export const workTabForEntity = (entityType: string): WorkTab | undefined => destinations[entityType];
