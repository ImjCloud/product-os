export type User = { id:string; email:string; name?:string|null };
export type OrganisationMembership = { id:string; role:string; companySetupOnly?:boolean; approvalNoticeId?:string|null; businessRole?:string|null; organisation:{id:string;name:string;slug:string;isPersonal?:boolean} };
export type Product = { id:string; name:string; description?:string|null; projectManagerId?:string|null; leadAnalystId?:string|null; assistantAnalystId?:string|null; archivedAt?:string|null };
export type Feedback = { id:string; text:string; source:string; sentiment:string; severity:string; status:string; theme?:string|null; owner?:string|null; dueAt?:string|null; sourceUrl?:string|null; occurredAt:string; requirementId?:string|null; requirement?:{id:string;title:string;status:string;release?:{id:string;version:string;status:string}|null}|null };
export type Requirement = { id:string; retiredAt?:string|null; retirementReason?:string|null; title:string; problem:string; userStory:string; acceptance:string; status:string; owner?:string|null; priority?:string; dueAt?:string|null; externalRef?:string|null; reach:number; impact:number; confidence:number; effort:number; riceScore:number; releaseId?:string|null; release?:{id:string;version:string;status:string}|null; initiativeId?:string|null; initiative?:{id:string;name:string}|null };
export type ActionItem = { id:string; feedbackId?:string|null; dependsOnTaskId?:string|null; title:string; description:string; status:string; priority:string; visibility?:'PRIVATE'|'SHARED'; createdById?:string; externalRef?:string|null; startAt?:string|null; dueAt?:string|null; followUpAt?:string|null; requirementId?:string|null; requirement?:{id:string;title:string}|null; initiativeId?:string|null; initiative?:{id:string;name:string}|null; assigneeId?:string|null; assigneeLabel?:string|null; assignee?:{id?:string;name?:string|null;email:string}|null };
export type Release = { id:string; uatRequired?:boolean; uatReady?:boolean; uatCycleId?:string|null; version:string; status:string; targetDate?:string|null; decisionLog?:any; checks?:ReleaseCheck[] };
export type Metric = { id:string; name:string; unit?:string|null; baseline:number; target:number; actual:number; direction:string; progressPercent:number; releaseId?:string|null; reviewDate?:string|null };

export type ReleaseCheck = {
  id: string;
  label: string;
  completed: boolean;
  evidence?: string | null;
  verifiedByName?: string | null;
  verifiedAt?: string | null;
};
