type RequirementQualityInput = {
  title: string;
  acceptance: string;
  owner?: string | null;
  problem?: string | null;
  userStory?: string | null;
};

export type RequirementQualityCheck = { code: string; severity: 'HIGH' | 'MEDIUM' | 'LOW'; message: string };

/** Review development essentials without making optional background or initiative links mandatory. */
export function assessRequirementQuality(row: RequirementQualityInput) {
  const checks: RequirementQualityCheck[] = [];
  const title = row.title.trim();
  const problem = row.problem?.trim() || '';
  const story = row.userStory?.trim() || '';
  const acceptance = row.acceptance.trim();
  if (title.length < 8) checks.push({ code: 'TITLE_TOO_SHORT', severity: 'MEDIUM', message: 'Use a specific title that describes the capability or outcome.' });
  if (problem && problem.length < 20) checks.push({ code: 'PROBLEM_UNCLEAR', severity: 'MEDIUM', message: 'Clarify the optional problem statement or leave it blank.' });
  if (story && !/\b(as a|as an|when |the user|customer|administrator|operator|system must)\b/i.test(story)) checks.push({ code: 'STORY_CONTEXT', severity: 'LOW', message: 'Clarify who needs the supplied user story and the outcome they expect.' });
  if (!acceptance || acceptance.length < 15) checks.push({ code: 'NO_ACCEPTANCE_CRITERIA', severity: 'HIGH', message: 'Add observable acceptance criteria before implementation.' });
  else if (/\b(user friendly|fast|easy|intuitive|seamless|etc\.?|and so on|as needed)\b/i.test(acceptance)) checks.push({ code: 'VAGUE_ACCEPTANCE', severity: 'MEDIUM', message: 'Replace subjective wording with observable conditions or measurable thresholds.' });
  if (!row.owner?.trim()) checks.push({ code: 'NO_OWNER', severity: 'LOW', message: 'Assign an accountable requirement owner.' });
  const qualityScore = Math.max(0, 100 - checks.reduce((sum, item) => sum + (item.severity === 'HIGH' ? 25 : item.severity === 'MEDIUM' ? 12 : 5), 0));
  return { qualityScore, checks };
}
