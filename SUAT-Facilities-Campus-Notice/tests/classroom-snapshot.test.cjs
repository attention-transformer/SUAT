const assert = require('node:assert/strict');
const test = require('node:test');
require('../schedule.js');

const schedule = globalThis.CampusSchedule;
const today = '2026-12-11';
const data = {
  rooms: [{ campus: '主校区', building: '示意楼', room: '101' }],
  coverage: [{ campus: '主校区', building: '示意楼', from: today, to: today }],
  slots: [{ campus: '主校区', building: '示意楼', room: '102', date: today, start: 3, end: 4 }],
};
const query = { campus: '主校区', building: '示意楼', date: today, start: 3, end: 4 };

test('publication dates gate coverage and reject future or unknown dates', () => {
  assert.equal(schedule.snapshotState('', today), 'undated');
  assert.equal(schedule.snapshotState('2026-02-30', today), 'undated');
  assert.equal(schedule.snapshotState('2026-12-12', today), 'undated');
  assert.equal(schedule.snapshotState('2026-12-04', today), 'fresh');
  assert.equal(schedule.snapshotState('2026-12-03', today), 'stale');
});

test('disabling coverage preserves historical timetable matches without implying a vacancy', () => {
  assert.deepEqual(schedule.queryRooms(data, { ...query, allowCoverage: false }).map(room => room.status),
    ['unknown', 'occupied']);
  assert.deepEqual(schedule.queryRooms(data, query).map(room => room.status), ['unlisted', 'occupied']);
});
