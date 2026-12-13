import { inflateRawSync } from 'node:zlib';
import * as ExcelJS from 'exceljs';

export const MAX_FILE_BYTES = 5 * 1024 * 1024;
export const MAX_WORKBOOK_ROWS = 1000;
const MAX_EXPANDED_BYTES = 20 * 1024 * 1024;
const MAX_ENTRY_BYTES = 10 * 1024 * 1024;

export const HEADERS = {
  Requirements: ['Reference', 'Title', 'Problem', 'User story', 'Acceptance criteria', 'Owner', 'Priority', 'Status', 'Due date', 'Initiative ID', 'Reach', 'Impact', 'Confidence', 'Effort', 'Record ID', 'Updated at'],
  'Action Points': ['Reference', 'Requirement reference', 'Title', 'Description', 'Owner email', 'Priority', 'Status', 'Visibility', 'Start date', 'Due date', 'Follow-up date', 'Initiative ID', 'Record ID', 'Updated at'],
  'Comments & Feedback': ['Reference', 'Record type', 'Record reference', 'Type', 'Comment', 'Provided by', 'Comment date', 'Record ID'],
} as const;
export type WorkbookSheet = keyof typeof HEADERS;
// Keep the complete accepted format above for older workbooks and safe exports.
// New templates contain only these everyday development fields.
export const VISIBLE_HEADERS = {
  Requirements: ['Reference', 'Title', 'Problem', 'Acceptance criteria', 'Owner', 'Priority', 'Status', 'Due date'],
  'Action Points': ['Reference', 'Requirement reference', 'Title', 'Description', 'Owner email', 'Priority', 'Status', 'Start date', 'Due date', 'Visibility'],
  'Comments & Feedback': ['Reference', 'Record type', 'Record reference', 'Type', 'Comment'],
} as const satisfies Record<WorkbookSheet, readonly string[]>;
export type WorkbookIssue = { sheet: string; row: number; column: string; message: string };
export type WorkbookRow = { sheet: WorkbookSheet; row: number; values: Record<string, string | number> };
export type ParsedWorkbook = { rows: WorkbookRow[]; issues: WorkbookIssue[] };
export type WorkbookData = Partial<Record<WorkbookSheet, Array<Record<string, string | number | null | undefined>>>>;

const requiredHeaders: Record<WorkbookSheet, string[]> = {
  Requirements: ['Reference', 'Title'],
  'Action Points': ['Reference', 'Title'],
  'Comments & Feedback': ['Reference', 'Record type', 'Record reference', 'Comment'],
};
const dateHeaders = new Set(['Start date', 'Due date', 'Follow-up date', 'Comment date', 'Updated at']);
const lists: Partial<Record<WorkbookSheet, Record<string, string[]>>> = {
  Requirements: {
    Priority: ['LOW', 'MEDIUM', 'HIGH', 'URGENT'],
    Status: ['DISCOVERY', 'SCOPED', 'IN_BUILD', 'SHIPPED'],
  },
  'Action Points': {
    Priority: ['LOW', 'MEDIUM', 'HIGH', 'URGENT'],
    Status: ['TODO', 'IN_PROGRESS', 'BLOCKED', 'DONE'],
    Visibility: ['PRIVATE', 'SHARED'],
  },
  'Comments & Feedback': {
    'Record type': ['REQUIREMENT', 'ACTION_POINT'],
    Type: ['COMMENT', 'FEEDBACK', 'UPDATE', 'CLARIFICATION', 'CONCERN', 'DECISION'],
  },
};

/** Inspect and actually bound decompression before ExcelJS allocates its workbook model. */
function checkArchive(buffer: Buffer): void {
  if (!buffer.length || buffer.length > MAX_FILE_BYTES) throw new Error('Choose an .xlsx file no larger than 5 MB.');
  let end = -1;
  for (let pos = buffer.length - 22; pos >= Math.max(0, buffer.length - 65557); pos--) {
    if (buffer.readUInt32LE(pos) === 0x06054b50 && pos + 22 + buffer.readUInt16LE(pos + 20) === buffer.length) { end = pos; break; }
  }
  if (end < 0) throw new Error('This is not a valid .xlsx archive. Save the workbook as Excel Workbook (.xlsx).');
  const count = buffer.readUInt16LE(end + 10);
  let offset = buffer.readUInt32LE(end + 16);
  if (buffer.readUInt16LE(end + 4) || buffer.readUInt16LE(end + 6) || buffer.readUInt16LE(end + 8) !== count || !count || count > 200 || offset + buffer.readUInt32LE(end + 12) !== end) {
    throw new Error('Unsupported or oversized workbook archive.');
  }
  const names = new Set<string>();
  let total = 0;
  let cells = 0;
  let namedCells = 0;
  for (let index = 0; index < count; index++) {
    if (offset + 46 > end || buffer.readUInt32LE(offset) !== 0x02014b50) throw new Error('The workbook archive directory is damaged.');
    const flags = buffer.readUInt16LE(offset + 8);
    const method = buffer.readUInt16LE(offset + 10);
    const compressed = buffer.readUInt32LE(offset + 20);
    const expanded = buffer.readUInt32LE(offset + 24);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const next = offset + 46 + nameLength + buffer.readUInt16LE(offset + 30) + buffer.readUInt16LE(offset + 32);
    const local = buffer.readUInt32LE(offset + 42);
    if (next > end || local + 30 > buffer.length || buffer.readUInt32LE(local) !== 0x04034b50) throw new Error('The workbook contains a damaged ZIP entry.');
    const name = buffer.subarray(offset + 46, offset + 46 + nameLength).toString('utf8');
    if (!name || name.includes('\\') || name.startsWith('/') || name.split('/').includes('..') || name.includes('\0') || names.has(name.toLowerCase())) throw new Error('The workbook contains an unsafe or duplicate archive path.');
    names.add(name.toLowerCase());
    if ((flags & 1) || buffer.readUInt16LE(local + 6) !== flags || buffer.readUInt16LE(local + 8) !== method || ![0, 8].includes(method)) throw new Error('Encrypted workbooks and unsupported ZIP formats cannot be imported.');
    if (/vba|macros?|activex|externallinks|embeddings/i.test(name)) throw new Error('Remove macros, embedded files and external links before importing.');
    if (expanded > MAX_ENTRY_BYTES || total + expanded > MAX_EXPANDED_BYTES) throw new Error('The workbook expands beyond the allowed size.');
    const localNameLength = buffer.readUInt16LE(local + 26);
    const start = local + 30 + localNameLength + buffer.readUInt16LE(local + 28);
    if (start + compressed > buffer.readUInt32LE(end + 16) || buffer.subarray(local + 30, local + 30 + localNameLength).toString('utf8') !== name) throw new Error('The workbook contains a truncated or inconsistent ZIP entry.');
    const bytes = buffer.subarray(start, start + compressed);
    const decoded = method === 0 ? bytes : inflateRawSync(bytes, { maxOutputLength: Math.min(MAX_ENTRY_BYTES, MAX_EXPANDED_BYTES - total) });
    if (decoded.length !== expanded) throw new Error('The workbook archive reports an incorrect expanded size.');
    total += decoded.length;
    if (/\.(xml|rels)$/i.test(name)) {
      const xml = decoded.toString('utf8');
      if (/<!DOCTYPE|<!ENTITY|TargetMode\s*=\s*['"]External['"]|macroEnabled|vbaProject/i.test(xml)) throw new Error('External links, entities and macro-enabled workbooks are not supported.');
      if (name === 'xl/workbook.xml') {
        for (const sheet of xml.matchAll(/<(?:\w+:)?sheet\b[^>]*\bsheetId\s*=\s*["']([^"']+)["']/g)) {
          if (!/^[1-9]\d{0,3}$/.test(sheet[1]) || Number(sheet[1]) > 5000) throw new Error('The workbook contains an unsupported sheet identifier.');
        }
        for (const defined of xml.matchAll(/<(?:\w+:)?definedName\b([^>]*)>([\s\S]*?)<\/(?:\w+:)?definedName>/g)) {
          const label = defined[1].match(/\bname\s*=\s*["']([^"']+)["']/)?.[1];
          if (!label || !/^[A-Za-z_][A-Za-z0-9_.]*$/.test(label) || ['__proto__', 'prototype', 'constructor'].includes(label)) throw new Error('Remove unsupported named ranges from the workbook.');
          if (label === '_xlnm.Print_Titles') continue;
          for (const text of defined[2].split(',')) {
            const range = text.trim().match(/^(?:'[^']+'|[^'!,<>&]+)!\$?([A-Z]+)\$?(\d+)(?::\$?([A-Z]+)\$?(\d+))?$/);
            if (!range) throw new Error('Remove unsupported named ranges from the workbook.');
            const column = (letters: string) => [...letters].reduce((value, letter) => value * 26 + letter.charCodeAt(0) - 64, 0);
            const left = column(range[1]), right = column(range[3] || range[1]);
            const top = Number(range[2]), bottom = Number(range[4] || range[2]);
            namedCells += (right - left + 1) * (bottom - top + 1);
            if (left < 1 || right > 702 || right < left || top < 1 || bottom > 5000 || bottom < top || namedCells > 50000) throw new Error('The workbook contains oversized named ranges.');
          }
        }
      }
      // Match ExcelJS's own worksheet-entry matcher, including unusual ZIP prefixes.
      if (/xl\/worksheets\/sheet\d+\.xml/i.test(name)) {
        if (/<(?:\w+:)?mergeCell\b/.test(xml)) throw new Error('Unmerge workbook cells before importing.');
        for (const col of xml.matchAll(/<(?:\w+:)?col\b([^>]*)>/g)) for (const limit of col[1].matchAll(/\b(?:min|max)\s*=\s*["']([^"']+)["']/g)) {
          if (!/^[1-9]\d{0,2}$/.test(limit[1]) || Number(limit[1]) > 702) throw new Error('Workbook column formatting must stay within A–ZZ.');
        }
        // ponytail: bounded batch imports; use a streaming importer if larger workbooks become necessary.
        const coordinates = new Set<string>();
        for (const match of xml.matchAll(/<(?:\w+:)?(c|row)\b[^>]*\br\s*=\s*["']([^"']+)["']/g)) {
          if (!/^(?:[A-Z]{1,2})?[1-9]\d{0,3}$/.test(match[2]) || Number(match[2].replace(/[A-Z]/g, '')) > 5000) throw new Error('Workbook rows must be within the first 5,000 rows and columns within A–ZZ.');
          const key = `${match[1]}:${match[2]}`;
          if (coordinates.has(key)) throw new Error('The workbook contains duplicate row or cell coordinates. Save it again from Excel.');
          coordinates.add(key);
          if (++cells > 50000) throw new Error('The workbook contains too many cells.');
        }
      }
    }
    offset = next;
  }
  if (offset !== end || !names.has('[content_types].xml') || !names.has('xl/workbook.xml')) throw new Error('The archive does not contain a complete Excel workbook.');
}

function cellValue(cell: ExcelJS.Cell, header: string): string | number | undefined {
  const value = cell.value;
  if (value === null || value === undefined || value === '') return undefined;
  if (value instanceof Date) {
    if (!dateHeaders.has(header) || !Number.isFinite(value.getTime())) throw new Error('Use a valid date only in a date column.');
    return header === 'Updated at' ? value.toISOString() : value.toISOString().slice(0, 10);
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('Enter a finite number.');
    return value;
  }
  if (typeof value === 'string') return value;
  if (typeof value === 'object' && 'richText' in value) return value.richText.map(part => part.text).join('');
  throw new Error('Use plain text, numbers or dates. Formulas, links, errors and boolean cells are not imported.');
}

export async function parseWorkbook(buffer: Buffer): Promise<ParsedWorkbook> {
  return parseWorkbookSheets(buffer, HEADERS, requiredHeaders, 'Include Requirements, Action Points or Comments & Feedback from the template.');
}

export async function parseWorkbookSheets<T extends string>(
  buffer: Buffer, allowed: Record<T, readonly string[]>, required: Record<T, readonly string[]>, missing: string,
): Promise<{ rows: Array<Omit<WorkbookRow, 'sheet'> & { sheet: T }>; issues: WorkbookIssue[] }> {
  const rows: Array<Omit<WorkbookRow, 'sheet'> & { sheet: T }> = [];
  const issues: WorkbookIssue[] = [];
  const workbook = new ExcelJS.Workbook();
  try {
    checkArchive(buffer);
    await workbook.xlsx.load(buffer as unknown as Parameters<ExcelJS.Xlsx['load']>[0], {
      ignoreNodes: ['dataValidations', 'conditionalFormatting', 'drawing', 'picture', 'tableParts', 'extLst'],
    });
  } catch (error) {
    return { rows, issues: [{ sheet: 'Workbook', row: 0, column: '', message: error instanceof Error ? error.message : 'The workbook could not be read.' }] };
  }
  let found = false;
  for (const sheet of workbook.worksheets) {
    if (sheet.name === 'Instructions') continue;
    if (!Object.prototype.hasOwnProperty.call(allowed, sheet.name)) {
      if (sheet.actualRowCount) issues.push({ sheet: sheet.name, row: 1, column: '', message: 'Unknown sheet. Use the downloaded template sheet names.' });
      continue;
    }
    found = true;
    const name = sheet.name as T;
    const headers = new Map<number, string>();
    const seen = new Set<string>();
    sheet.getRow(1).eachCell((cell, col) => {
      try {
        const header = String(cellValue(cell, '') ?? '').trim();
        if (!header) return;
        if (!allowed[name].includes(header)) throw new Error(`Unknown column "${header}". Use the downloaded template headers.`);
        if (seen.has(header)) throw new Error(`Column "${header}" appears more than once.`);
        headers.set(col, header); seen.add(header);
      } catch (error) { issues.push({ sheet: name, row: 1, column: cell.address, message: (error as Error).message }); }
    });
    for (const header of required[name]) if (!seen.has(header)) issues.push({ sheet: name, row: 1, column: header, message: `Missing required column "${header}".` });
    sheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1 || !row.hasValues) return;
      // Preserve explicit blanks so an exported optional value can be cleared;
      // a column omitted from the workbook remains absent from the patch.
      const values: Record<string, string | number> = Object.fromEntries([...headers.values()].map(header => [header, '']));
      let hasValue = false;
      row.eachCell((cell, col) => {
        try {
          const header = headers.get(col);
          const value = cellValue(cell, header || '');
          if (value === undefined || (typeof value === 'string' && !value.trim())) return;
          hasValue = true;
          if (!header) throw new Error('This populated column has no recognised header.');
          if (typeof value === 'string' && value.length > 20000) throw new Error('Cell text must contain no more than 20,000 characters.');
          values[header] = value;
        } catch (error) { hasValue = true; issues.push({ sheet: name, row: rowNumber, column: headers.get(col) || cell.address, message: (error as Error).message }); }
      });
      if (hasValue) rows.push({ sheet: name, row: rowNumber, values });
    });
  }
  if (!found) issues.push({ sheet: 'Workbook', row: 0, column: '', message: missing });
  if (rows.length > MAX_WORKBOOK_ROWS) issues.push({ sheet: 'Workbook', row: 0, column: '', message: `Import at most ${MAX_WORKBOOK_ROWS} populated rows across all data sheets at a time.` });
  return { rows, issues };
}

/** No data produces a clean template; supplying data preserves export fields out of view. */
export async function writeWorkbook(data?: WorkbookData): Promise<Buffer> {
  const isExport = data !== undefined;
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Product OS';
  const instructions = workbook.addWorksheet('Instructions');
  instructions.columns = [{ header: 'Step / field', key: 'field', width: 30 }, { header: 'How to use this workbook', key: 'help', width: 115 }];
  const guidance = [
    ['1. Describe the work', 'Requirements describe what to build. Problem explains why it is needed; Acceptance criteria describe how to know it works. Action Points are the tasks needed to deliver it. Fill only the sheets you need. Reference and Title are required for each requirement or task.'],
    ['2. Connect the tasks', 'Use unique references such as REQ-001 and TASK-001. Put REQ-001 in a task’s Requirement reference to link it. Leave that field blank for a standalone task. Keep references unchanged when updating.'],
    ['3. Add optional feedback', 'Use Comments & Feedback for notes on either a requirement or a task. Enter a unique note Reference, Record type (REQUIREMENT or ACTION_POINT), Record reference and Comment. Choose FEEDBACK if needed; blank Type means COMMENT. Add a new row for a correction; existing notes cannot be overwritten.'],
    ['4. Preview and import', 'Upload the .xlsx file in the selected product and review the preview. Correct any row errors, then confirm. The complete batch succeeds or no records are changed. Examples below are not imported.'],
    ['Owners and visibility', 'Owner is a label on a requirement. Owner email on a task must match a current organisation member. Tasks default to PRIVATE, visible only to their creator. Choose SHARED to make a task visible to the team or assign another member. Leave Owner email blank for an unassigned task.'],
    ['Dates and defaults', 'Use Excel dates or YYYY-MM-DD, for example 2026-12-15. Priority defaults to MEDIUM; new requirements start in DISCOVERY and tasks in TODO. Optional details and dates can stay blank. A task’s Start date must be on or before its Due date. Use the dropdowns for other values.'],
    ['Updating existing work', 'Choose Export current records, edit the visible cells and upload it. Exports keep matching and version details in hidden columns automatically: leave those columns intact. If a record changed since export, export again. Use a fresh template for new work. Older templates are still accepted.'],
    ['Keeping existing details', 'Exports retain other saved details out of view. Clearing optional text or a date removes that value; blank dropdowns keep the current value or use defaults. Removing a column preserves its existing values. Missing records are never deleted. Existing comments and attribution are preserved.'],
    ['File limits', 'Save as .xlsx, up to 5 MB and 1,000 populated rows across all data sheets. Keep sheet names and headers. Use plain text, numbers and dates; no formulas, hyperlinks, macros, merged cells or external connections.'],
    ['Requirement example', 'Reference: REQ-001 | Title: Customers can reset their password | Problem: Customers get locked out | Acceptance criteria: A valid reset link allows a new password | Owner: Product lead | Status: SCOPED'],
    ['Task example', 'Reference: TASK-001 | Requirement reference: REQ-001 | Title: Build reset-password form | Owner email: existing.member@example.com | Start date: 2026-12-10 | Due date: 2026-12-15 | Visibility: SHARED'],
    ['Comment example', 'Reference: NOTE-001 | Record type: ACTION_POINT | Record reference: TASK-001 | Type: FEEDBACK | Comment: Add a clear success message'],
  ];
  guidance.forEach(([field, help]) => instructions.addRow({ field, help }));
  instructions.eachRow(row => { row.alignment = { vertical: 'top', wrapText: true }; if (row.number > 1) row.height = 45; });
  for (const name of Object.keys(HEADERS) as WorkbookSheet[]) {
    const sheet = workbook.addWorksheet(name);
    const visible: readonly string[] = VISIBLE_HEADERS[name];
    const headers = [...visible, ...(isExport ? HEADERS[name].filter(header => !visible.includes(header)) : [])];
    sheet.columns = headers.map(header => ({ header, key: header, hidden: !visible.includes(header), width: ['Problem', 'User story', 'Acceptance criteria', 'Description', 'Comment'].includes(header) ? 55 : header === 'Title' ? 42 : 24 }));
    sheet.views = [{ state: 'frozen', ySplit: 1 }];
    // Include hidden fields in the filter range so sorting keeps them with their record.
    sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: (data?.[name]?.length || 0) + 1, column: headers.length } };
    sheet.columns.forEach(column => { column.alignment = { vertical: 'top', wrapText: true }; column.numFmt = '@'; });
    for (const entry of data?.[name] || []) {
      // ExcelJS string values stay string cells, including text beginning =, +, - or @.
      sheet.addRow(headers.map(header => entry[header] ?? null));
    }
    for (const [header, options] of Object.entries(lists[name] || {})) {
      const column = headers.indexOf(header) + 1;
      for (let row = 2; row <= MAX_WORKBOOK_ROWS + 1; row++) sheet.getCell(row, column).dataValidation = {
        type: 'list', allowBlank: true, formulae: [`"${options.join(',')}"`],
        showErrorMessage: true, errorStyle: 'stop', errorTitle: 'Choose a listed value', error: 'Use the dropdown or leave this optional field blank.',
      };
    }
    sheet.getRow(1).height = 30;
  }
  for (const sheet of workbook.worksheets) {
    sheet.getRow(1).eachCell(cell => {
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF19344C' } };
      cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
      cell.alignment = { vertical: 'middle', wrapText: true };
      if (sheet.name !== 'Instructions' && requiredHeaders[sheet.name as WorkbookSheet].includes(String(cell.value))) cell.note = 'Required column. See Instructions for guidance.';
      else if (sheet.getColumn(cell.col).hidden) cell.note = 'Preserved export detail. Leave hidden columns unchanged when editing the visible fields.';
    });
  }
  return Buffer.from(await workbook.xlsx.writeBuffer());
}
