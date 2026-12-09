import { assessRequirementQuality } from './requirement-quality';

const essentials = { title: 'Customers can reset their password', acceptance: 'An unused reset link lets the customer choose a new password.', owner: 'Product lead' };

describe('requirement quality', () => {
  it('accepts the simplified workbook essentials without background, a user story or an initiative', () => {
    expect(assessRequirementQuality(essentials)).toEqual({ qualityScore: 100, checks: [] });
    const unlinked = { ...essentials, problem: '  ', userStory: '', initiativeId: null };
    expect(assessRequirementQuality(unlinked)).toEqual({ qualityScore: 100, checks: [] });
  });

  it('still identifies vague optional context when it was supplied', () => {
    const result = assessRequirementQuality({ ...essentials, problem: 'Make it better', userStory: 'Improve the experience' });
    expect(result.checks.map(check => check.code)).toEqual(['PROBLEM_UNCLEAR', 'STORY_CONTEXT']);
    expect(result.qualityScore).toBe(83);
    expect(assessRequirementQuality({ ...essentials, problem: 'Customers cannot access their accounts after forgetting a password.', userStory: 'As a customer I need to restore access to my account.' }).checks).toEqual([]);
  });

  it('retains actionable warnings for title, acceptance criteria and an accountable owner', () => {
    const result = assessRequirementQuality({ title: 'Reset', acceptance: 'Works', owner: ' ' });
    expect(result.checks.map(check => check.code)).toEqual(['TITLE_TOO_SHORT', 'NO_ACCEPTANCE_CRITERIA', 'NO_OWNER']);
    expect(result.qualityScore).toBe(58);
    expect(result.checks.find(check => check.code === 'NO_ACCEPTANCE_CRITERIA')?.severity).toBe('HIGH');
  });

  it('keeps the measurable-acceptance warning even when optional background is absent', () => {
    const result = assessRequirementQuality({ ...essentials, acceptance: 'The reset form should be easy and intuitive.' });
    expect(result.checks).toEqual([expect.objectContaining({ code: 'VAGUE_ACCEPTANCE', severity: 'MEDIUM' })]);
  });
});
