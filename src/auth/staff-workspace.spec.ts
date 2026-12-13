import { staffWorkspaceAllows } from './staff-workspace';

describe('staff workspace route policy', () => {
  it('uses route templates and handles the API prefix', () => {
    expect(staffWorkspaceAllows('GET', '/api/products')).toBe(true);
    expect(staffWorkspaceAllows('HEAD', '/api/action-items/:actionItemId/assigned-detail')).toBe(true);
    expect(staffWorkspaceAllows('POST', '/api/action-items/:taskId/submit-review')).toBe(true);
    expect(staffWorkspaceAllows('PATCH', '/api/private-chats/:chatId/read')).toBe(true);
  });
  it('does not allow management endpoints, even with similarly named routes', () => {
    expect(staffWorkspaceAllows('GET', '/api/products/:productId/requirements')).toBe(false);
    expect(staffWorkspaceAllows('POST', '/api/products/:productId/releases')).toBe(false);
    expect(staffWorkspaceAllows('PATCH', '/api/action-items/:taskId/review')).toBe(false);
    expect(staffWorkspaceAllows('GET', '/api/products/:productId/conversations/export')).toBe(false);
  });
});
