import { createFeedbackSchema, createProductSchema, feedbackRequirementSchema, updateFeedbackSchema } from './products-feedback.schemas';
describe('Products & Feedback schemas', () => {
  it('rejects blank product names', () => expect(createProductSchema.safeParse({ name: ' ' }).success).toBe(false));
  it('accepts a valid product name', () => expect(createProductSchema.safeParse({ name: 'Customer Portal' }).success).toBe(true));
  it('rejects malformed URLs', () => expect(createFeedbackSchema.safeParse({ text: 'An issue', sourceUrl: 'bad' }).success).toBe(false));
  it.each(['javascript:alert(1)', 'data:text/html,hello', 'file:///tmp/note', 'mailto:person@example.test'])('rejects non-web source URL %s', sourceUrl => {
    expect(createFeedbackSchema.safeParse({ text: 'A source signal', sourceUrl }).success).toBe(false);
  });
  it.each(['https://example.test/feedback', 'http://example.test/feedback'])('accepts web source URL %s', sourceUrl => {
    expect(createFeedbackSchema.safeParse({ text: 'A source signal', sourceUrl }).success).toBe(true);
  });
  it('accepts corrected client request wording without changing delivery links', () => {
    expect(updateFeedbackSchema.parse({ text: '  Confirm the agreed handoff date.  ' })).toEqual({ text: 'Confirm the agreed handoff date.' });
    expect(updateFeedbackSchema.safeParse({ text: ' ' }).success).toBe(false);
  });
  it('rejects empty updates', () => expect(updateFeedbackSchema.safeParse({}).success).toBe(false));
  it('rejects unknown update fields', () => expect(updateFeedbackSchema.safeParse({ status: 'DONE', organisationId: 'x' }).success).toBe(false));
  it('accepts a trimmed requirement link or explicit unlink', () => {
    expect(updateFeedbackSchema.parse({ requirementId: ' requirement-1 ' })).toEqual({ requirementId: 'requirement-1' });
    expect(updateFeedbackSchema.parse({ requirementId: null })).toEqual({ requirementId: null });
  });
  it.each(['', ' ', 123, 'x'.repeat(201)])('rejects invalid requirement link %p', requirementId => {
    expect(updateFeedbackSchema.safeParse({ requirementId }).success).toBe(false);
  });
  it('reuses requirement validation for conversion and permits optional context', () => {
    expect(feedbackRequirementSchema.parse({ title: ' Clearer onboarding ', acceptance: 'User can complete setup', dueAt: null })).toEqual({ title: 'Clearer onboarding', acceptance: 'User can complete setup', dueAt: null });
    expect(feedbackRequirementSchema.safeParse({ title: 'x' }).success).toBe(false);
    expect(feedbackRequirementSchema.safeParse({ title: 'A valid title', dueAt: 'tomorrow' }).success).toBe(false);
    expect(feedbackRequirementSchema.safeParse({ title: 'A valid title', acceptance: 'x'.repeat(20001) }).success).toBe(false);
  });
  it.each(['organisationId', 'productId', 'status', 'releaseId', 'initiativeId', 'reach'])('does not accept %s during conversion', field => {
    expect(feedbackRequirementSchema.safeParse({ title: 'A valid title', [field]: 'value' }).success).toBe(false);
  });
});
