import { createHash } from 'node:crypto';
import * as ExcelJS from 'exceljs';
import type { Prisma, TestExecutionStatus } from '@prisma/client';
import { parseWorkbookSheets, type WorkbookIssue } from '../workbook/workbook-file';
import { recordReference } from '../workbook/workbook-plan';

const sheet = 'UAT Tests';
const headers = ['Test name', 'Requirement reference', 'Expected result', 'Actual result', 'Outcome', 'Evidence link'] as const;
const required = ['Test name', 'Expected result'] as const;
const outcomes = new Map<string, TestExecutionStatus>([
  ['', 'NOT_RUN'], ['NOT RUN', 'NOT_RUN'], ['NOT_RUN', 'NOT_RUN'],
  ['PASS', 'PASSED'], ['PASSED', 'PASSED'], ['FAIL', 'FAILED'], ['FAILED', 'FAILED'], ['BLOCKED', 'BLOCKED'],
]);
const uatHash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
export type UatScope = { organisationId: string; productId: string };
type Reference = { id: string; externalRef: string | null; title: string };

export async function createUatWorkbook(requirements: Reference[]) {
  const book = new ExcelJS.Workbook();
  const tests = book.addWorksheet(sheet, { views: [{ state: 'frozen', ySplit: 1 }] });
  tests.columns = headers.map((header, index) => ({ header, width: [30, 28, 48, 48, 18, 40][index], style: { numFmt: '@' } }));
  const guide = book.addWorksheet('Instructions');
  guide.columns = [{ header: 'UAT import guide', width: 34 }, { header: 'How to use it', width: 86 }];
  guide.addRows([
    ['Start here', 'Put one test per row. Test name and expected result are required.'],
    ['Pick a result', 'Leave Outcome blank for a test you have not run, or select Pass, Fail or Blocked.'],
    ['Reuse a test', 'Keep its name unchanged when importing a revised result. Unchanged results are skipped.'],
    ['Optional details', 'Copy a requirement reference below if applicable. Paste evidence as plain text, not an Excel hyperlink.'],
    ['Import', 'Upload to the intended cycle. Valid rows save together; if any row has an error, nothing saves. Import does not sign off the cycle or release.'],
    ['Requirement reference', 'Requirement'],
    ...requirements.map(r => [recordReference(r, 'REQ'), r.title]),
  ]);
  for (const tab of [tests, guide]) {
    const row = tab.getRow(1);
    row.height = 23;
    row.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    row.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF174A3C' } };
    row.alignment = { vertical: 'middle' };
  }
  for (let i = 2; i <= 201; i++) tests.getCell(`E${i}`).dataValidation = {
    type: 'list', allowBlank: true, formulae: ['"Pass,Fail,Blocked,Not run"'], showErrorMessage: true,
    errorTitle: 'Choose an outcome', error: 'Select Pass, Fail, Blocked or Not run, or leave blank.',
  };
  return Buffer.from(await book.xlsx.writeBuffer());
}

export async function readUatWorkbook(buffer: Buffer) {
  const { rows, issues } = await parseWorkbookSheets(buffer, { [sheet]: headers }, { [sheet]: required }, 'Use the UAT Tests sheet from the downloaded template.');
  if (rows.length > 200) issues.push({ sheet, row: 0, column: '', message: 'Import at most 200 tests at a time.' });
  if (!rows.length && !issues.length) issues.push({ sheet, row: 0, column: '', message: 'Add at least one test to your template.' });
  return { rows: rows.slice(0, 200), issues };
}

export async function planUatWorkbook(db: Prisma.TransactionClient, scope: UatScope, cycleId: string, input: Awaited<ReturnType<typeof readUatWorkbook>>) {
  const issues: WorkbookIssue[] = [...input.issues];
  const error = (row: number, column: string, message: string) => issues.push({ sheet, row, column, message });
  const refs = input.rows.map(r => String(r.values['Requirement reference'] ?? '').trim()).filter(Boolean);
  const found = refs.length ? await db.requirement.findMany({
    where: { ...scope, retiredAt: null, OR: [{ externalRef: { in: refs } }, { id: { in: refs.map(r => r.startsWith('REQ-') ? r.slice(4) : r) } }] },
    select: { id: true, externalRef: true, title: true },
  }) : [];
  const referenceMap = new Map<string, string | null>();
  for (const r of found) {
    const ref = recordReference(r, 'REQ');
    referenceMap.set(ref, referenceMap.has(ref) ? null : r.id);
  }
  const seen = new Set<string>();
  const rows = input.rows.flatMap(({ row, values }) => {
    const before = issues.length;
    const v = (key: typeof headers[number]) => String(values[key] ?? '').trim();
    const title = v('Test name'), expectedResult = v('Expected result'), actualResult = v('Actual result'), evidenceUrl = v('Evidence link') || null;
    const ref = v('Requirement reference'), requirementId = ref ? referenceMap.get(ref) : null;
    const status = outcomes.get(v('Outcome').toUpperCase());
    const key = 'UAT-XLSX-' + uatHash(JSON.stringify([cycleId, title.toLowerCase()])).slice(0, 32);
    if (title.length < 2 || title.length > 180) error(row, 'Test name', 'Enter a test name between 2 and 180 characters.');
    if (seen.has(key)) error(row, 'Test name', 'Use a different name for each test in this cycle.');
    seen.add(key);
    if (expectedResult.length < 2 || expectedResult.length > 5000) error(row, 'Expected result', 'Enter an expected result between 2 and 5,000 characters.');
    if (actualResult.length > 5000) error(row, 'Actual result', 'Use up to 5,000 characters.');
    if (!status) error(row, 'Outcome', 'Choose Pass, Fail or Blocked, or leave blank.');
    if (ref && !requirementId) error(row, 'Requirement reference', 'Use an unambiguous active requirement reference from this project.');
    if (evidenceUrl) {
      try {
        const url = new URL(evidenceUrl);
        if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || evidenceUrl.length > 1000) throw new Error();
      } catch { error(row, 'Evidence link', 'Enter a valid http or https link without credentials.'); }
    }
    return status && issues.length === before ? [{ row, key, title, expectedResult, actualResult, status, evidenceUrl, requirementId: requirementId || null, reference: ref }] : [];
  });
  const existing = rows.length ? await db.testCase.findMany({
    where: { ...scope, key: { in: rows.map(r => r.key) } },
    select: { id: true, key: true, status: true, expectedResult: true, requirementId: true, executions: {
      where: { ...scope, uatCycleId: cycleId }, orderBy: [{ executedAt: 'desc' }, { id: 'desc' }], take: 1,
      select: { status: true, actualResult: true, evidenceUrl: true },
    } },
  }) : [];
  const byKey = new Map(existing.map(r => [r.key, r]));
  const planned = rows.map(row => {
    const prior = byKey.get(row.key), latest = prior?.executions[0];
    if (prior && (prior.status === 'RETIRED' || prior.expectedResult !== row.expectedResult || prior.requirementId !== row.requirementId)) {
      error(row.row, 'Test name', 'This imported test is retired or its expected result or requirement changed. Use a new test name to preserve history.');
    }
    const action: 'create' | 'result' | 'skip' = !prior ? 'create' : latest && (row.status === 'NOT_RUN' && !row.actualResult && !row.evidenceUrl ||
      latest.status === row.status && latest.actualResult === row.actualResult && latest.evidenceUrl === row.evidenceUrl) ? 'skip' : 'result';
    return { ...row, action, testCaseId: prior?.id || null };
  });
  return { issues, planned };
}
