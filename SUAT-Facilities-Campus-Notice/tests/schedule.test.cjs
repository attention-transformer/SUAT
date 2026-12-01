const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const script = path.join(__dirname, '..', 'schedule.js');
if (fs.existsSync(script)) require(script);

const csvHeader = 'kind,campus,building,room,date,start,end,from,to';

test('CSV import handles BOM, CRLF, quoted fields, and rooms found in schedule rows', () => {
  const csv = '\uFEFF' + [
    csvHeader,
    'room,主校区,天权2,"A,""203""",,,,,',
    'slot,主校区,天权2,206,2026-12-01,3,4,,',
    'coverage,主校区,天权2,,,,,2026-12-01,2026-12-04',
  ].join('\r\n') + '\r\n';

  assert.equal(typeof globalThis.CampusSchedule?.parseCsv, 'function');
  assert.deepEqual(globalThis.CampusSchedule.parseCsv(csv), {
    rooms: [
      { campus: '主校区', building: '天权2', room: '206' },
      { campus: '主校区', building: '天权2', room: 'A,"203"' },
    ],
    slots: [{ campus: '主校区', building: '天权2', room: '206', date: '2026-12-01', start: 3, end: 4 }],
    coverage: [{ campus: '主校区', building: '天权2', from: '2026-12-01', to: '2026-12-04' }],
  });
});

test('one shared period counts as occupied and absence requires explicit coverage', () => {
  const schedule = globalThis.CampusSchedule;
  const data = {
    rooms: [
      { campus: '主校区', building: 'A', room: '10' },
      { campus: '主校区', building: 'A', room: '2' },
      { campus: '主校区', building: 'B', room: '1' },
    ],
    slots: [
      { campus: '主校区', building: 'A', room: '2', date: '2026-12-01', start: 2, end: 3 },
      { campus: '主校区', building: 'A', room: '10', date: '2026-12-01', start: 1, end: 2 },
    ],
    coverage: [],
  };
  const query = { campus: '主校区', building: 'A', date: '2026-12-01', start: 3, end: 4 };

  assert.deepEqual(schedule.queryRooms(data, query), [
    { room: '2', status: 'occupied', slots: [data.slots[0]] },
    { room: '10', status: 'unknown', slots: [] },
  ]);
  data.coverage.push({ campus: '主校区', building: 'B', from: '2026-12-01', to: '2026-12-04' });
  assert.equal(schedule.queryRooms(data, query)[1].status, 'unknown');
  data.coverage.push({ campus: '主校区', building: 'A', from: '2026-12-01', to: '2026-12-04' });
  assert.equal(schedule.queryRooms(data, query)[1].status, 'unlisted');
});

test('a coverage date range does not imply that a weekend has a complete timetable', () => {
  const schedule = globalThis.CampusSchedule;
  const data = {
    rooms: [{ campus: '主校区', building: 'A', room: '2' }],
    slots: [],
    coverage: [{ campus: '主校区', building: 'A', from: '2026-12-01', to: '2026-12-07' }],
  };
  const query = { campus: '主校区', building: 'A', date: '2026-12-05', start: 1, end: 2 };
  assert.equal(schedule.queryRooms(data, query)[0].status, 'unknown');
  data.coverage.push({ campus: '主校区', building: 'A', from: '2026-12-05', to: '2026-12-05' });
  assert.equal(schedule.queryRooms(data, query)[0].status, 'unlisted');
});

test('CSV validation rejects a malformed record atomically, even after a valid record', () => {
  const schedule = globalThis.CampusSchedule;
  const validRow = 'room,主校区,A,2,,,,,';
  assert.throws(() => schedule.parseCsv(`${csvHeader}\n${validRow}\nslot,主校区,A,3,2026-02-30,1,2,,`), /日期/);
  assert.throws(() => schedule.parseCsv(`${csvHeader}\n${validRow}\nroom,主校区,A,"3,,,,,`), /引号/);
  assert.throws(() => schedule.parseCsv('campus,building,room\n主校区,A,3'), /表头/);
  assert.throws(() => schedule.parseCsv(`${csvHeader}\n${validRow}\nother,主校区,A,3,,,,,`), /kind/);
  assert.throws(() => schedule.parseCsv(`${csvHeader}\n${validRow}\nroom,主校区,A,3,`), /列/);
});

test('JSON import and queries reject invalid dates, noninteger periods, and reversed ranges', () => {
  const schedule = globalThis.CampusSchedule;
  const slot = { campus: '主校区', building: 'A', room: '2', date: '2026-12-01', start: 1, end: 12 };
  const filter = { campus: slot.campus, building: slot.building, date: slot.date, start: 1, end: 12 };
  assert.equal(schedule.normalizeData({ slots: [slot] }).slots[0].end, 12);
  assert.throws(() => schedule.normalizeData({ slots: [{ ...slot, start: Infinity }] }), /节次/);
  assert.throws(() => schedule.normalizeData({ slots: [{ ...slot, start: 2.5 }] }), /节次/);
  assert.throws(() => schedule.normalizeData({ slots: [{ ...slot, end: 13 }] }), /节次/);
  assert.throws(() => schedule.normalizeData({ slots: [{ ...slot, date: '2026-02-29' }] }), /日期/);
  assert.throws(() => schedule.queryRooms({ slots: [slot] }, { ...filter, start: 12, end: 1 }), /节次/);
  assert.throws(() => schedule.normalizeData({ coverage: [{ ...slot, from: '2026-12-02', to: '2026-12-01' }] }), /日期/);
});

test('duplicate schedule and room rows do not duplicate rooms or periods', () => {
  const schedule = globalThis.CampusSchedule;
  const room = { campus: '主校区', building: 'A', room: '2' };
  const slot = { ...room, date: '2026-12-01', start: 1, end: 2 };
  const result = schedule.normalizeData({ rooms: [room, { ...room, room: ' 2 ' }], slots: [slot, slot] });
  assert.deepEqual(result.rooms, [room]);
  assert.deepEqual(result.slots, [slot]);
});
