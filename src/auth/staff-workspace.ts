// STAFF is a business role, independent of the organisation's base write role.
// Keep project and admin APIs unavailable unless needed for the assigned-work workspace.
const routes: Record<string, RegExp> = {
  GET: /^(?:staff\/work-done|products|products\/:productId\/(?:my-work|conversations(?:\/members)?)|action-items\/:actionItemId\/(?:assigned-detail|submission-file\/:reviewId|supporting-materials(?:\/:materialId\/download)?)|conversations\/:id(?:\/messages)?|notifications(?:\/inbox|\/task-updates|\/:notificationId\/target)?|private-opportunities(?:\/:id)?|private-chats(?:\/people|\/:chatId)?)$/,
  POST: /^(?:action-items\/:taskId\/(?:escalate-blocker|resolve-blocker|submit-review)|products\/:productId\/conversations|conversations\/:id\/messages|notifications\/read-all|private-chats(?:\/:chatId\/messages)?)$/,
  PATCH: /^(?:action-items\/:actionItemId|conversations\/:id(?:\/read|\/follow)?|notifications\/:notificationId\/(?:read|acknowledge)|private-chats\/:chatId\/(?:read|follow))$/,
};
export function staffWorkspaceAllows(method: string | undefined, route: string): boolean {
  if (!method) return false;
  return (routes[method === 'HEAD' ? 'GET' : method]?.test(route.replace(/^\/?(?:api\/)?|\/$/g, '')) ?? false);
}
