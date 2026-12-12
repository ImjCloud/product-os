import { Prisma } from '@prisma/client';
import { assertTaskDependency } from './task-dependency';

describe('Shared task dependency', () => {
  const scope = { organisationId: 'org-a', productId: 'project-a' };
  const data = { dependsOnTaskId: 'upstream', visibility: 'SHARED' };
  const findMany = jest.fn();
  const tx = { actionItem: { findMany } } as unknown as Prisma.TransactionClient;

  beforeEach(() => findMany.mockReset());

  it('accepts an acyclic link to another shared task in the same project', async () => {
    findMany.mockResolvedValue([{ id: 'upstream', dependsOnTaskId: 'earlier' }]);
    await expect(assertTaskDependency(tx, scope, data, 'current')).resolves.toBeUndefined();
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ ...scope, visibility: 'SHARED' }),
    }));
  });

  it('rejects a private source and an unavailable target', async () => {
    await expect(assertTaskDependency(tx, scope, { ...data, visibility: 'PRIVATE' }, 'current')).rejects.toThrow(/only for shared tasks/);
    expect(findMany).not.toHaveBeenCalled();
    findMany.mockResolvedValue([]);
    await expect(assertTaskDependency(tx, scope, data, 'current')).rejects.toThrow(/same project/);
  });

  it('rejects self-links and loops via another task', async () => {
    findMany.mockResolvedValue([{ id: 'upstream', dependsOnTaskId: 'current' }]);
    await expect(assertTaskDependency(tx, scope, data, 'upstream')).rejects.toThrow(/task loop/);
    await expect(assertTaskDependency(tx, scope, data, 'current')).rejects.toThrow(/task loop/);
  });
});
