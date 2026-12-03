const test = require('node:test');
const assert = require('node:assert/strict');
require('../schedule.js');
const { parse, parseCourses } = require('../academic-export.js');

const weekOne = '2026-08-24';
const headings = ['课程名称', '授课校区', '日期时间地点人员'];

test('expands weekly recurrences, retains explicit weekend classes and removes duplicate room slots', () => {
  const { data, summary } = parse([
    headings,
    ['虚构课程', '主校区', '#1 1~5(单),6周 星期二 5~6节 主校区 天权2-0104 教师甲; 2~4(双)周 星期日 7节 主校区 天权1A-607(物理实验室) 教师乙'],
    ['另一虚构课程', '主校区', '1周 星期二 5~6节 主校区 天权2-0104 教师丙'],
  ], { weekOne });
  const roomA = data.slots.filter(({ room }) => room === '0104');
  const roomB = data.slots.filter(({ room }) => room === '607(物理实验室)');
  assert.deepEqual(roomA.map(({ date }) => date), ['2026-08-25', '2026-09-08', '2026-09-22', '2026-09-29']);
  assert.deepEqual(roomB.map(({ date }) => date), ['2026-09-06', '2026-09-20']);
  assert.deepEqual(roomA[0], { campus: '主校区', building: '天权2', room: '0104', date: '2026-08-25', start: 5, end: 6 });
  assert.deepEqual(roomB[0], { campus: '主校区', building: '天权1A', room: '607(物理实验室)', date: '2026-09-06', start: 7, end: 7 });
  assert.equal(summary.slotCount, 6);
  assert.deepEqual(data.coverage, []);
  assert.doesNotMatch(JSON.stringify(data), /教师|课程/);
});

test('counts missing or malformed schedules without inventing rooms or coverage', () => {
  const { data, summary } = parse([
    headings,
    ['虚构', '主校区', null],
    ['虚构', '主校区', '1周 星期二 3~4节 教师甲; 1周 星期三 13节 主校区 天权2-217 教师甲; ; 1周 星期一 9节 主校区 千人厅 教师丙'],
  ], { weekOne });
  assert.equal(summary.sourceRows, 2);
  assert.equal(summary.blankRows, 1);
  assert.equal(summary.scheduleSegments, 3);
  assert.equal(summary.segmentsWithoutRoom, 1);
  assert.equal(summary.unparsedSegments, 1);
  assert.deepEqual(data.rooms, [{ campus: '主校区', building: '其他教学场地', room: '千人厅' }]);
  assert.deepEqual(data.coverage, []);
});

test('treats campus data outside a timetable entry as optional and applies only caller-supplied date limits', () => {
  const rows = [
    ['日期时间地点人员'],
    ['1~3周 星期一 1节 主校区 玉衡2号楼C座-机房1 教师甲'],
  ];
  const { data, summary } = parse(rows, { weekOne, lastDate: '2026-08-31', excludedDates: ['2026-08-31'] });
  assert.deepEqual(data.slots, [{ campus: '主校区', building: '玉衡2号楼C座', room: '机房1', date: weekOne, start: 1, end: 1 }]);
  assert.equal(summary.excludedSlots, 2);
  assert.throws(() => parse(rows, { weekOne: '2026-08-25' }), /周一/);
  assert.throws(() => parse([['课程名称'], ['虚构课程']], { weekOne }), /日期时间地点人员/);
});

const courseHeadings = ['课程名称', '教学班名称', '教学班代码', '授课校区', '日期时间地点人员'];

test('identifies distinct teaching classes and expands selected class times without retaining teachers', () => {
  const first = ['虚构课程', '一班', 'CLASS-01', '主校区', '1~3(单)周 星期二 5~6节 主校区 天权2-0104 教师甲'];
  const other = ['虚构课程', '二班', 'CLASS-02', '西丽校区', '1周 星期五 3节 西丽校区 教学楼-204 教师乙'];
  const { courses, summary } = parseCourses([courseHeadings, first, other, first], { weekOne });
  assert.equal(courses.length, 2);
  assert.equal(summary.slotCount, 3);
  const [courseA, courseB] = courses;
  assert.notEqual(courseA.id, courseB.id);
  assert.equal(courseA.id, parseCourses([courseHeadings, first], { weekOne }).courses[0].id);
  assert.deepEqual(courseA.slots.map(({ date }) => date), ['2026-08-25', '2026-09-08']);
  assert.deepEqual(courseB.slots[0], {
    date: '2026-08-28', start: 3, end: 3, campus: '西丽校区', building: '教学楼', room: '204',
  });
  assert.doesNotMatch(JSON.stringify(courses), /教师/);
});

test('retains class times without a room and prefers a room for duplicate class times', () => {
  const { courses, summary } = parseCourses([
    courseHeadings,
    ['虚构课程', '一班', '', '主校区', '1周 星期三 7节 教师甲; 1周 星期三 7节 主校区 天权2-217 教师乙; 1周 星期日 5节 教师丙; 2周 星期二 15节 教师甲'],
    ['未识别', '', '', '', '1周 星期五 1节 主校区 天权2-217'],
  ], { weekOne });
  assert.deepEqual(courses[0].slots, [
    { date: '2026-08-26', start: 7, end: 7, campus: '主校区', building: '天权2', room: '217' },
    { date: '2026-08-30', start: 5, end: 5, campus: '主校区', building: '', room: '' },
  ]);
  assert.equal(summary.unparsedSegments, 1);
  assert.equal(summary.missingCourseRows, 1);
});

test('rejects a room-only export for reminders and leaves conflicting room assignments unresolved', () => {
  assert.throws(() => parseCourses([headings], { weekOne }), /教学班/);
  const { courses, summary } = parseCourses([
    courseHeadings,
    ['虚构课程', '一班', 'TEST', '', '1周 星期一 1节 主校区 天权2-201; 1周 星期一 1节 主校区 玉衡4-101'],
  ], { weekOne });
  assert.deepEqual(courses[0].slots, [{
    date: weekOne, start: 1, end: 1, campus: '主校区', building: '', room: '',
  }]);
  assert.equal(summary.conflictingSlots, 1);
});
