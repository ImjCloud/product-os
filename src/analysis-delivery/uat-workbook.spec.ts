import * as ExcelJS from 'exceljs';
import type { Prisma } from '@prisma/client';
import { createUatWorkbook, planUatWorkbook, readUatWorkbook } from './uat-workbook';

const scope = { productId: 'project', organisationId: 'company' };
const req = { id: 'req1', externalRef: 'REQ-1', title: 'Show receipt' };
async function workbook(rows: string[][]) {
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(await createUatWorkbook([req]) as unknown as Parameters<ExcelJS.Xlsx['load']>[0]);
  rows.forEach((row, index) => { book.getWorksheet('UAT Tests')!.getRow(index + 2).values = row; });
  return readUatWorkbook(Buffer.from(await book.xlsx.writeBuffer()));
}
function client(existing: unknown[] = []) {
  return {
    requirement: { findMany: jest.fn().mockResolvedValue([req]) },
    testCase: { findMany: jest.fn().mockResolvedValue(existing) },
  } as unknown as Prisma.TransactionClient;
}
test('reads pass, fail and blank outcomes; scopes requirement links to the project', async () => {
  const parsed = await workbook([
    ['Receipt visible', 'REQ-1', 'One receipt', 'One shown', 'Pass', 'https://example.test/proof'],
    ['Duplicate hidden', '', 'No duplicate', 'A duplicate appeared', 'Fail'],
    ['Receipt number', '', 'Number is readable'],
  ]);
  const db = client();
  const plan = await planUatWorkbook(db, scope, 'cycle', parsed);
  expect(plan.issues).toEqual([]);
  expect(plan.planned.map(r => [r.status, r.requirementId])).toEqual([['PASSED', 'req1'], ['FAILED', null], ['NOT_RUN', null]]);
  expect(db.requirement.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ ...scope, retiredAt: null }) }));
});
test('reports row-level errors for duplicate names, invalid outcomes, missing references and credential URLs', async () => {
  const parsed = await workbook([
    ['Duplicate', '', 'A result'],
    ['duplicate', 'REQ-foreign', 'A result', '', 'Maybe', 'https://user:password@example.test'],
  ]);
  const plan = await planUatWorkbook(client(), scope, 'cycle', parsed);
  expect(plan.issues.map(r => [r.row, r.column])).toEqual([[3, 'Test name'], [3, 'Outcome'], [3, 'Requirement reference'], [3, 'Evidence link']]);
});
test('skips identical re-uploads and appends changed results using the same test identity', async () => {
  const before = await workbook([['Receipt visible', '', 'One receipt', 'Found one', 'Pass']]);
  const created = (await planUatWorkbook(client(), scope, 'cycle', before)).planned[0];
  const db = client([{ id: 'case', key: created.key, status: 'READY', expectedResult: 'One receipt', requirementId: null,
    executions: [{ id: 'exec', status: 'PASSED', actualResult: 'Found one', evidenceUrl: null }] }]);
  expect((await planUatWorkbook(db, scope, 'cycle', before)).planned[0].action).toBe('skip');
  const after = await workbook([['Receipt visible', '', 'One receipt', 'Duplicate appeared', 'Fail']]);
  expect((await planUatWorkbook(db, scope, 'cycle', after)).planned[0]).toMatchObject({ action: 'result', testCaseId: 'case' });
});
