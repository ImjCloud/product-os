import * as ExcelJS from 'exceljs';
import { deflateRawSync } from 'node:zlib';
import { HEADERS, MAX_FILE_BYTES, parseWorkbook, writeWorkbook } from './workbook-file';

async function bytes(workbook: ExcelJS.Workbook): Promise<Buffer> {
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

function singleEntryZip(name: string, content: Buffer, reportedSize = content.length): Buffer {
  const path = Buffer.from(name);
  const compressed = deflateRawSync(content);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50); local.writeUInt16LE(8, 8);
  local.writeUInt32LE(compressed.length, 18); local.writeUInt32LE(reportedSize, 22); local.writeUInt16LE(path.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50); central.writeUInt16LE(8, 10);
  central.writeUInt32LE(compressed.length, 20); central.writeUInt32LE(reportedSize, 24); central.writeUInt16LE(path.length, 28);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length + path.length, 12); end.writeUInt32LE(local.length + path.length + compressed.length, 16);
  return Buffer.concat([local, path, compressed, central, path, end]);
}

describe('combined workbook file', () => {
  it('downloads four sheets with dropdowns and no example records to accidentally import', async () => {
    const buffer = await writeWorkbook();
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer as unknown as Parameters<ExcelJS.Xlsx['load']>[0]);
    expect(workbook.worksheets.map(sheet => sheet.name)).toEqual(['Instructions', ...Object.keys(HEADERS)]);
    expect(workbook.getWorksheet('Action Points')!.getCell('H2').dataValidation.formulae).toEqual(['"PRIVATE,SHARED"']);
    expect(await parseWorkbook(buffer)).toEqual({ rows: [], issues: [] });
  });

  it('round-trips linked rows, multiline Unicode and formula-like text as literal strings', async () => {
    const buffer = await writeWorkbook({
      Requirements: [{ Reference: 'REQ-001', Title: 'Password recovery', Problem: 'First line\n"Quoted" café ✓', 'Due date': '2026-12-15' }],
      'Action Points': [{ Reference: 'TASK-001', Title: '=HYPERLINK("https://example.com")', 'Requirement reference': 'REQ-001', Status: 'TODO' }],
      'Comments & Feedback': [{ Reference: 'NOTE-001', 'Record type': 'ACTION_POINT', 'Record reference': 'TASK-001', Comment: '+Keep this literal' }],
    });
    const parsed = await parseWorkbook(buffer);
    expect(parsed.issues).toEqual([]);
    expect(parsed.rows).toHaveLength(3);
    expect(parsed.rows[0].values.Problem).toBe('First line\n"Quoted" café ✓');
    expect(parsed.rows[1].values.Title).toBe('=HYPERLINK("https://example.com")');
    expect(parsed.rows[2].values.Comment).toBe('+Keep this literal');
  });

  it('maps reordered columns by header and supports native Excel dates, rich text and optional sheets', async () => {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Action Points');
    sheet.addRow(['Title', 'Due date', 'Reference', 'Updated at', 'Description']);
    sheet.addRow(['Task title', new Date('2026-12-15T00:00:00.000Z'), 'TASK-01', new Date('2026-12-09T10:11:12.000Z'), { richText: [{ text: 'Rich ' }, { text: 'text' }] }]);
    const parsed = await parseWorkbook(await bytes(workbook));
    expect(parsed.issues).toEqual([]);
    expect(parsed.rows[0]).toEqual({ sheet: 'Action Points', row: 2, values: { Title: 'Task title', 'Due date': '2026-12-15', Reference: 'TASK-01', 'Updated at': '2026-12-09T10:11:12.000Z', Description: 'Rich text' } });
  });

  it('distinguishes clearing an existing column from omitting an optional column', async () => {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Requirements');
    sheet.addRow(['Reference', 'Title', 'Owner']);
    sheet.addRow(['REQ-01', 'Requirement title']);
    const values = (await parseWorkbook(await bytes(workbook))).rows[0].values;
    expect(values.Owner).toBe('');
    expect(Object.prototype.hasOwnProperty.call(values, 'Problem')).toBe(false);
  });

  it('reports formula and error cells at their actual sheet, row and column', async () => {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Requirements');
    sheet.addRow(['Reference', 'Title', 'Problem']);
    sheet.addRow(['REQ-01', { formula: '1+1', result: 2 }, { error: '#VALUE!' }]);
    const parsed = await parseWorkbook(await bytes(workbook));
    expect(parsed.issues).toEqual(expect.arrayContaining([
      expect.objectContaining({ sheet: 'Requirements', row: 2, column: 'Title', message: expect.stringContaining('Formulas') }),
      expect.objectContaining({ sheet: 'Requirements', row: 2, column: 'Problem', message: expect.stringContaining('Formulas') }),
    ]));
  });

  it('refuses hyperlinks and merged cells rather than losing or activating their content', async () => {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Requirements');
    sheet.addRow(['Reference', 'Title']);
    sheet.addRow(['REQ-01', { text: 'Click here', hyperlink: 'https://example.com' }]);
    expect((await parseWorkbook(await bytes(workbook))).issues[0].message).toContain('External links');
    sheet.getCell('B2').value = 'Task title';
    sheet.mergeCells('B2:C2');
    expect((await parseWorkbook(await bytes(workbook))).issues[0].message).toContain('Unmerge');
  });

  it('reports unknown or duplicate headers, missing required headers and unknown data sheets', async () => {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Requirements');
    sheet.addRow(['Reference', 'Reference', 'Unrecognised']);
    sheet.addRow(['REQ-01', 'REQ-02', 'Must not be lost']);
    workbook.addWorksheet('Unexpected').addRow(['Must not be lost']);
    const issues = (await parseWorkbook(await bytes(workbook))).issues;
    expect(issues.some(issue => issue.message.includes('more than once'))).toBe(true);
    expect(issues.some(issue => issue.message.includes('Unknown column'))).toBe(true);
    expect(issues.some(issue => issue.column === 'Title' && issue.message.includes('Missing'))).toBe(true);
    expect(issues.some(issue => issue.sheet === 'Unexpected')).toBe(true);
  });

  it('enforces the total data-row limit even when rows are split across sheets', async () => {
    const workbook = new ExcelJS.Workbook();
    const requirements = workbook.addWorksheet('Requirements');
    const tasks = workbook.addWorksheet('Action Points');
    requirements.addRow(['Reference', 'Title']); tasks.addRow(['Reference', 'Title']);
    for (let i = 0; i < 501; i++) requirements.addRow([`REQ-${i}`, 'A requirement']);
    for (let i = 0; i < 500; i++) tasks.addRow([`TASK-${i}`, 'A task']);
    expect((await parseWorkbook(await bytes(workbook))).issues).toContainEqual(expect.objectContaining({ sheet: 'Workbook', message: expect.stringContaining('1000') }));
  });

  it('rejects invalid archives, excessive compressed input, macros, traversal and dishonest ZIP sizes', async () => {
    for (const buffer of [Buffer.from('not an xlsx'), Buffer.alloc(MAX_FILE_BYTES + 1), singleEntryZip('../bad.xml', Buffer.from('bad')), singleEntryZip('xl/vbaProject.bin', Buffer.from('bad')), singleEntryZip('xl/worksheets/sheet1.xml', Buffer.alloc(10 * 1024 * 1024 + 1), 1)]) {
      const parsed = await parseWorkbook(buffer);
      expect(parsed.rows).toEqual([]);
      expect(parsed.issues).toHaveLength(1);
    }
  });

  it('rejects extreme sparse row coordinates before ExcelJS constructs them', async () => {
    const archive = singleEntryZip('xl/worksheets/sheet1.xml', Buffer.from('<worksheet><sheetData><row r="99999999"><c r="A99999999"/></row></sheetData></worksheet>'));
    expect((await parseWorkbook(archive)).issues[0].message).toContain('5,000');
  });

  it('bounds formatting and named ranges before they can allocate huge cell collections', async () => {
    const column = singleEntryZip('xl/worksheets/sheet1.xml', Buffer.from('<worksheet><cols><col min="1" max="99999999"/></cols></worksheet>'));
    expect((await parseWorkbook(column)).issues[0].message).toContain('column formatting');
    const named = singleEntryZip('xl/workbook.xml', Buffer.from('<workbook><definedNames><definedName name="Huge">Requirements!$A$1:$Z$999999</definedName></definedNames></workbook>'));
    expect((await parseWorkbook(named)).issues[0].message).toContain('oversized named ranges');
    const encoded = singleEntryZip('xl/workbook.xml', Buffer.from('<workbook><definedNames><definedName name="Huge">Requirements!$A$1:$Z$&#57;99999</definedName></definedNames></workbook>'));
    expect((await parseWorkbook(encoded)).issues[0].message).toContain('unsupported named ranges');
    const sheetId = singleEntryZip('xl/workbook.xml', Buffer.from('<workbook><sheets><sheet name="Requirements" sheetId="999999999"/></sheets></workbook>'));
    expect((await parseWorkbook(sheetId)).issues[0].message).toContain('sheet identifier');
    const duplicate = singleEntryZip('xl/worksheets/sheet1.xml', Buffer.from('<worksheet><sheetData><row r="1"><c r="A1"/><c r="A1"/></row></sheetData></worksheet>'));
    expect((await parseWorkbook(duplicate)).issues[0].message).toContain('duplicate row or cell');
  });
});
