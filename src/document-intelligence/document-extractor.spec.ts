import { deflateRawSync, deflateSync } from 'node:zlib';
import { extractDocument } from './document-extractor';

function officeArchive(name: string, content: Buffer, reportedSize = content.length): Buffer {
  const path = Buffer.from(name), compressed = deflateRawSync(content);
  const local = Buffer.alloc(30), central = Buffer.alloc(46), end = Buffer.alloc(22);
  local.writeUInt32LE(0x04034b50); local.writeUInt16LE(8, 8); local.writeUInt32LE(compressed.length, 18); local.writeUInt32LE(reportedSize, 22); local.writeUInt16LE(path.length, 26);
  central.writeUInt32LE(0x02014b50); central.writeUInt16LE(8, 10); central.writeUInt32LE(compressed.length, 20); central.writeUInt32LE(reportedSize, 24); central.writeUInt16LE(path.length, 28);
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10); end.writeUInt32LE(central.length + path.length, 12); end.writeUInt32LE(local.length + path.length + compressed.length, 16);
  return Buffer.concat([local, path, compressed, central, path, end]);
}

describe('document extraction resource limits', () => {
  it('preserves normal Word, workbook, text and selectable-PDF extraction', () => {
    const word = officeArchive('word/document.xml', Buffer.from('<w:document><w:p><w:t>A requirement to preserve</w:t></w:p></w:document>'));
    expect(extractDocument('notes.docx', word).text).toBe('A requirement to preserve');
    const excel = officeArchive('xl/worksheets/sheet1.xml', Buffer.from('<worksheet><row r="1"><c r="A1" t="inlineStr"><is><t>A task to preserve</t></is></c></row></worksheet>'));
    expect(extractDocument('notes.xlsx', excel).text).toContain('A:A task to preserve');
    expect(extractDocument('notes.txt', Buffer.from('\uFEFFReadable text')).text).toBe('Readable text');
    expect(extractDocument('notes.pdf', Buffer.from('%PDF\nstream\n(Readable PDF) Tj\nendstream')).text).toBe('Readable PDF');
  });

  it('bounds actual Office decompression even when ZIP metadata lies', () => {
    const bomb = officeArchive('word/document.xml', Buffer.alloc(25000001, 32), 1);
    expect(() => extractDocument('notes.docx', bomb)).toThrow('oversized compressed');
    const mismatch = officeArchive('word/document.xml', Buffer.from('normal text'), 1);
    expect(() => extractDocument('notes.docx', mismatch)).toThrow('incorrect expanded ZIP size');
  });

  it('rejects damaged offsets, unsafe names and oversized compressed PDFs', () => {
    const damaged = officeArchive('word/document.xml', Buffer.from('normal text'));
    damaged.writeUInt32LE(0xffffffff, damaged.length - 6);
    expect(() => extractDocument('notes.docx', damaged)).toThrow('ZIP directory');
    expect(() => extractDocument('notes.docx', officeArchive('../word/document.xml', Buffer.from('bad')))).toThrow('unsafe');
    const pdf = Buffer.concat([Buffer.from('%PDF\n<< /Filter /FlateDecode >>\nstream\n'), deflateSync(Buffer.alloc(25000001, 32)), Buffer.from('\nendstream')]);
    expect(() => extractDocument('notes.pdf', pdf)).toThrow('oversized compressed');
  });
});
