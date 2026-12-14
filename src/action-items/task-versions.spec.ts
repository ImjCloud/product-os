import { numberTaskReviews } from './task-versions';

describe('task review versions', () => {
  it('starts at version one before the first submission', () => {
    expect(numberTaskReviews([])).toEqual({current: 1, byReviewId: new Map()});
  });
  it('only increases when a manager returns work', () => {
    for (const status of ['PENDING', 'APPROVED']) {
      const result = numberTaskReviews([{id:'first',status:'REJECTED'},{id:'second',status:'REJECTED'},{id:'third',status}]);
      expect(result.current).toBe(3);
      expect([...result.byReviewId.values()]).toEqual([1,2,3]);
    }
  });
  it('opens the next version even before resubmission', () => {
    const result = numberTaskReviews([{id:'first',status:'REJECTED'}]);
    expect(result.current).toBe(2);
    expect(result.byReviewId.get('first')).toBe(1);
  });
});
