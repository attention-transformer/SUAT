const assert = require('node:assert/strict');
const test = require('node:test');
const { createCalendar } = require('../calendar.js');

const now = new Date('2026-12-03T05:00:00Z');
const lesson = {
  id: 'S101-A',
  title: '示例课',
  date: '2026-12-04',
  start: '08:30',
  end: '10:00',
  location: '主校区 示例楼 101',
};

test('generates a Beijing classroom event with a ten-minute display alarm', () => {
  const content = createCalendar([lesson], { now });
  assert.match(content, /^BEGIN:VCALENDAR\r\n/);
  assert.match(content, /\r\nDTSTAMP:20261203T050000Z\r\n/);
  assert.match(content, /\r\nDTSTART:20261204T003000Z\r\nDTEND:20261204T020000Z\r\n/);
  assert.match(content, /\r\nSUMMARY:示例课\r\nLOCATION:主校区 示例楼 101\r\n/);
  assert.match(content, /\r\nBEGIN:VALARM\r\nTRIGGER:-PT10M\r\nACTION:DISPLAY\r\nDESCRIPTION:示例课\r\nEND:VALARM\r\n/);
  assert.ok(content.endsWith('END:VCALENDAR\r\n'));
  assert.ok(!content.replaceAll('\r\n', '').includes('\n'));
});

test('escapes calendar text and folds each long line within 75 UTF-8 bytes', () => {
  const title = '示例课'.repeat(30) + '📝,A;B\\C\r\nBEGIN:VEVENT';
  const content = createCalendar([{ ...lesson, title }], { now });
  const unfolded = content.replace(/\r\n /g, '');
  assert.equal(content.split('\r\n').filter((line) => line === 'BEGIN:VEVENT').length, 1);
  assert.match(unfolded, /📝\\,A\\;B\\\\C\\nBEGIN:VEVENT/);
  assert.ok(content.split('\r\n').every((line) => Buffer.byteLength(line, 'utf8') <= 75));
  assert.ok(!content.includes('\ufffd'));
});

test('deduplicates a class meeting while retaining different class IDs and dates', () => {
  const classes = [lesson, { ...lesson }, { ...lesson, id: 'S101-B' }, { ...lesson, date: '2026-12-05' }];
  const first = createCalendar(classes, { now });
  const second = createCalendar(classes, { now: new Date('2026-12-04T05:00:00Z') });
  const uids = (content) => content.match(/^UID:[^\r\n]*$/gm);
  assert.equal(new Set(uids(first)).size, 3);
  assert.equal(uids(first).length, 3);
  assert.deepEqual(uids(first), uids(second));
});

test('rejects dates and times without a real ordered class period', () => {
  assert.throws(() => createCalendar([{ ...lesson, date: '2026-02-30' }], { now }), /日期/);
  assert.throws(() => createCalendar([{ ...lesson, start: '24:00' }], { now }), /时间/);
  assert.throws(() => createCalendar([{ ...lesson, end: '08:30' }], { now }), /结束时间/);
});

test('uses the corresponding previous UTC day for an early Beijing class', () => {
  const content = createCalendar([{ ...lesson, start: '07:30', end: '08:10' }], { now });
  assert.match(content, /\r\nDTSTART:20261203T233000Z\r\nDTEND:20261204T001000Z\r\n/);
});

test('surfaces conflicting records for the same class meeting', () => {
  assert.throws(() => createCalendar([lesson, { ...lesson, location: '另外的教室' }], { now }), /不同安排/);
});