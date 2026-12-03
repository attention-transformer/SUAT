const assert = require('node:assert/strict');
const test = require('node:test');
const { deflateRawSync, crc32 } = require('node:zlib');

function zip(files, compressed = true) {
  const entries = [];
  const directory = [];
  let offset = 0;
  for (const [path, value] of Object.entries(files)) {
    const name = Buffer.from(path);
    const plain = Buffer.from(value);
    const data = compressed ? deflateRawSync(plain) : plain;
    const entry = Buffer.alloc(30);
    const record = Buffer.alloc(46);
    entry.writeUInt32LE(0x04034b50);
    record.writeUInt32LE(0x02014b50);
    entry.writeUInt16LE(20, 4);
    record.writeUInt16LE(20, 6);
    entry.writeUInt16LE(compressed ? 8 : 0, 8);
    record.writeUInt16LE(compressed ? 8 : 0, 10);
    entry.writeUInt32LE(crc32(plain), 14);
    record.writeUInt32LE(crc32(plain), 16);
    entry.writeUInt32LE(data.length, 18);
    record.writeUInt32LE(data.length, 20);
    entry.writeUInt32LE(plain.length, 22);
    record.writeUInt32LE(plain.length, 24);
    entry.writeUInt16LE(name.length, 26);
    record.writeUInt16LE(name.length, 28);
    record.writeUInt32LE(offset, 42);
    offset += entry.length + name.length + data.length;
    entries.push(entry, name, data);
    directory.push(record, name);
  }
  const centralDirectory = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(entries.length / 3, 8);
  end.writeUInt16LE(entries.length / 3, 10);
  end.writeUInt32LE(centralDirectory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...entries, centralDirectory, end]);
}

function workbook(sheet, otherFiles = {}, compressed = true) {
  return zip({
    'xl/workbook.xml': '<workbook xmlns:r="relationships"><sheets><sheet r:id="rId3"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId3" Target="worksheets/sheet3.xml" Type="relationships/worksheet"/><Relationship Id="rId4" Target="sharedStrings.xml" Type="relationships/sharedStrings"/></Relationships>',
    'xl/worksheets/sheet3.xml': sheet,
    ...otherFiles,
  }, compressed);
}

test('reads actual populated cells when the reported dimension is too small', async () => {
  const { readRows } = require('../xlsx-reader.js');
  const input = workbook('<worksheet><dimension ref="A1"/><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>日期时间地点人员</t></is></c><c r="C1" t="inlineStr"><is><t>授课校区</t></is></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>示例&amp;排课</t></is></c><c r="C2" t="inlineStr"><is><t>示例校区</t></is></c></row></sheetData></worksheet>');
  assert.deepEqual(await readRows(input), [['日期时间地点人员', null, '授课校区'], ['示例&排课', null, '示例校区']]);
});

test('reads a stored worksheet using shared rich strings without reading formulas', async () => {
  const { readRows } = require('../xlsx-reader.js');
  const input = workbook('<worksheet><sheetData><row><c t="s"><v>0</v></c><c><f>4+6</f><v>10</v></c><c><v>20</v></c></row></sheetData></worksheet>', {
    'xl/sharedStrings.xml': '<sst><si><r><t>教务</t></r><r><t>导出</t></r><rPh><t>忽略注音</t></rPh></si></sst>',
  }, false);
  assert.deepEqual(await readRows(input), [['教务导出', null, '20']]);
});

test('rejects XML document declarations, corrupted archives and non-spreadsheets', async () => {
  const { readRows } = require('../xlsx-reader.js');
  await assert.rejects(readRows(workbook('<!DOCTYPE worksheet><worksheet><sheetData/></worksheet>')), /XML/);
  const incomplete = workbook('<worksheet><sheetData/></worksheet>').subarray(0, 100);
  await assert.rejects(readRows(incomplete), /Excel/);
  await assert.rejects(readRows(Buffer.from('a CSV, not XLSX')), /Excel/);
});

test('rejects changed worksheet bytes even when its XML remains valid', async () => {
  const { readRows } = require('../xlsx-reader.js');
  const input = workbook('<worksheet><sheetData><row><c><v>20</v></c></row></sheetData></worksheet>', {}, false);
  const index = input.indexOf('<v>20</v>');
  input[index + 3] = '9'.charCodeAt(0);
  await assert.rejects(readRows(input), /Excel/);
});
