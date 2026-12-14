// Review rows must be in submission order. A return opens the next draft; a submission or approval does not.
export function numberTaskReviews(rows: readonly { id: string; status: string }[]) {
  const byReviewId = new Map<string, number>();
  let current = 1;
  for (const row of rows) {
    byReviewId.set(row.id, current);
    if (row.status === 'REJECTED') current++;
  }
  return { current, byReviewId };
}
