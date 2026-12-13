import * as ExcelJS from 'exceljs';
import { parseWorkbookSheets } from '../workbook/workbook-file';
import { z } from 'zod';

export const reference = z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/).transform(value => value.toUpperCase());
const text = (max: number) => z.string().trim().max(max);
export const opportunityFields = z.object({ title: text(180).min(1), client: text(180).optional(), notes: text(5000).optional() }).strict();
export const feedbackText = text(5000).min(1);
const headers = { Opportunities: ['Reference', 'Title', 'Client', 'Notes'], Feedback: ['Opportunity reference', 'Feedback reference', 'Feedback'] };
const required = { Opportunities: ['Reference', 'Title'], Feedback: headers.Feedback };

export async function privateOpportunityTemplate() {
  const book = new ExcelJS.Workbook();
  const guide = book.addWorksheet('Instructions');
  guide.columns = [{ header: 'How to use this workbook', width: 112 }];
  [
    'Import this from Private opportunities. No records are published to the executive pipeline.',
    'Use one reference for each opportunity, e.g. OPP-001. Title is required; Client and Notes are optional.',
    'Link feedback with the opportunity reference. Use a separate feedback reference for each note, e.g. FB-001.',
    'Keep both references unchanged to update previously imported records. New references add records.',
    'Feedback can also point to an existing opportunity using the reference shown in Product OS.',
    'New opportunities are private. Updates to existing opportunities keep their current viewers.',
  ].forEach(line => guide.addRow([line]));
  for (const [name, columns] of Object.entries(headers)) {
    const sheet = book.addWorksheet(name);
    sheet.columns = columns.map(header => ({ header, width: header === 'Notes' || header === 'Feedback' ? 60 : 26 }));
    sheet.views = [{ state: 'frozen', ySplit: 1 }];
    sheet.getRow(1).font = { bold: true };
  }
  guide.getRow(1).font = { bold: true };
  return Buffer.from(await book.xlsx.writeBuffer());
}

export async function readPrivateOpportunityWorkbook(buffer: Buffer) {
  const { rows, issues } = await parseWorkbookSheets(buffer, headers, required, 'Use the Opportunities or Feedback sheets from the private opportunity template.');
  const opportunities: (z.output<typeof opportunityFields> & { reference: string })[] = [];
  const feedback: { opportunityRef: string; reference: string; text: string; row: number }[] = [];
  const seen = new Set<string>();
  for (const { sheet, row, values } of rows.slice(0, 250)) {
    const read = (header: string) => values[header] === undefined ? undefined : String(values[header]);
    const invalid = (column: string, message: string) => issues.push({ sheet, row, column, message });
    if (sheet === 'Opportunities') {
      const ref = reference.safeParse(read('Reference'));
      const fields = opportunityFields.safeParse({ title: read('Title'), client: read('Client'), notes: read('Notes') });
      if (!ref.success) invalid('Reference', 'Enter a reference such as OPP-001.');
      if (!fields.success) invalid('Title / Client / Notes', 'Enter a title; use up to 180 characters for the title and client, and up to 5,000 for notes.');
      if (!ref.success || !fields.success) continue;
      const key = 'op:' + ref.data;
      if (seen.has(key)) invalid('Reference', 'This opportunity reference appears more than once.');
      else opportunities.push({ reference: ref.data, ...fields.data });
      seen.add(key);
    } else {
      const parent = reference.safeParse(read('Opportunity reference'));
      const ref = reference.safeParse(read('Feedback reference'));
      const copy = feedbackText.safeParse(read('Feedback'));
      if (!parent.success) invalid('Opportunity reference', 'Enter the reference of this opportunity.');
      if (!ref.success) invalid('Feedback reference', 'Enter a reference such as FB-001.');
      if (!copy.success) invalid('Feedback', 'Enter feedback of up to 5,000 characters.');
      if (!parent.success || !ref.success || !copy.success) continue;
      const key = 'fb:' + parent.data + ':' + ref.data;
      if (seen.has(key)) invalid('Feedback reference', 'This feedback reference appears more than once for this opportunity.');
      else feedback.push({ opportunityRef: parent.data, reference: ref.data, text: copy.data, row });
      seen.add(key);
    }
  }
  if (rows.length > 250) issues.push({ sheet: 'Workbook', row: 0, column: '', message: 'Import up to 250 populated rows per workbook.' });
  if (!rows.length && !issues.length) issues.push({ sheet: 'Workbook', row: 0, column: '', message: 'Add at least one opportunity or feedback row.' });
  return { opportunities, feedback, issues };
}
