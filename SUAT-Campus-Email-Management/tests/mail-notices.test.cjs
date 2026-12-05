'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { analyze, currentBody, isDueSoon, isOpen, isRegistrationUnavailable, calendarFile } = require('../src/mail-notices.js');

const fixture = { subject: '人工智能讲座报名通知', date: '2026-12-01T11:00:00+08:00' };

test('keeps a registration deadline separate from the activity time and location', () => {
  const notice = analyze({ ...fixture, body: '报名截止：12月8日 下午6点；活动时间：2026/12/10 19:30\n地点：教学楼 A101' });
  assert.equal(notice.deadline.iso, '2026-12-08T18:00:00+08:00');
  assert.equal(notice.deadline.dateOnly, false);
  assert.match(notice.deadline.evidence, /报名截止：12月8日 下午6点/);
  assert.equal(notice.event.iso, '2026-12-10T19:30:00+08:00');
  assert.equal(notice.location, '教学楼 A101');
});

test('reads dates before submission and honors an explicit ISO timezone', () => {
  const notice = analyze({ ...fixture, body: '请于12/08前提交申请。报告时间：2026-12-10T11:30:00Z。' });
  assert.deepEqual(notice.deadline, { iso: '2026-12-08', dateOnly: true, evidence: '请于12/08前提交申请' });
  assert.equal(Date.parse(notice.event.iso), Date.parse('2026-12-10T19:30:00+08:00'));
});

test('infers a nearby calendar year from the Shanghai mail date and avoids distant guesses', () => {
  const body = '活动时间：1月2日。';
  assert.equal(analyze({ body, date: '2026-12-31T16:30:00Z' }).event.iso, '2027-01-02');
  assert.equal(analyze({ body, date: '2026-04-01T08:00:00Z' }).event, null);
  assert.equal(analyze({ body }).event, null);
});

test('does not turn mentions, relative dates, invalid dates or conflicting dates into reminders', () => {
  for (const body of [
    '预计 12月8日有新的安排，敬请留意。',
    '报名截止：下周五。',
    '报名截止：2026-02-29。',
    '截止日期：12月8日，12月10日。',
    '报名截止：12月8日 35:00。',
  ]) {
    assert.equal(analyze({ ...fixture, body }).deadline, null, body);
  }
  assert.equal(analyze({ ...fixture, body: '活动时间：近日公布。报名截止：12月8日。' }).event, null);
});

test('recognizes a clock after a parenthetical weekday', () => {
  const notice = analyze({ ...fixture, body: '活动时间：12月8日（星期二）19:30。' });
  assert.equal(notice.event.iso, '2026-12-08T19:30:00+08:00');
});

test('does not confuse a scheduled end date with an event or a vague heading with a deadline', () => {
  assert.equal(analyze({ ...fixture, body: '报名时间：12月6日至12月8日。' }).deadline, null);
  assert.equal(analyze({ ...fixture, body: '详情将于12月8日公布。' }).event, null);
  assert.equal(analyze({ ...fixture, body: '原计划活动时间：12月8日。活动取消。' }).status, 'cancelled');
});

test('marks explicit registration and event statuses without guessing from a conditional phrase', () => {
  for (const [subject, status] of [
    ['讲座取消通知', 'cancelled'],
    ['图书馆讲座报名已满', 'full'],
    ['报名已截止', 'closed'],
    ['讲座改期通知', 'rescheduled'],
    ['现已开放报名', 'open'],
    ['图书馆讲座因故取消', 'cancelled'],
    ['讲座取消报名人数限制', ''],
    ['如因天气取消，将另行通知', ''],
  ]) assert.equal(analyze({ ...fixture, subject }).status, status, subject);
});

test('uses the explicit moved date and leaves the quoted original out', () => {
  const moved = analyze({ ...fixture, subject: '讲座改期通知', body: '活动时间：原定12月8日19:30，改为12月10日18:30。\n-----原始邮件-----\n活动已取消。' });
  assert.equal(moved.status, 'rescheduled');
  assert.equal(moved.event.iso, '2026-12-10T18:30:00+08:00');
  assert.equal(analyze({ ...fixture, subject: '讲座改期通知', body: '活动时间：原定12月8日，新的时间将另行通知。' }).event, null);
  assert.equal(analyze({ ...fixture, subject: '讲座改期通知', body: '活动时间：原定于12月8日，新的时间将另行通知。' }).event, null);
  assert.equal(analyze({ ...fixture, subject: '讲座改期通知', body: '活动时间调整为12月10日。活动时间调整为12月11日。' }).event, null);
});

test('exposes the unquoted body without altering its literal link text', () => {
  assert.equal(currentBody('报名表 https://forms.example/current\n-----Original Message-----\nhttps://forms.example/old'), '报名表 https://forms.example/current\n');
  assert.equal(currentBody('报名表 https://forms.example/current'), '报名表 https://forms.example/current');
});

test('a date-only deadline remains actionable until the end of its Shanghai calendar day', () => {
  const notice = analyze({ ...fixture, body: '报名截止：12月8日。' });
  assert.equal(isDueSoon(notice, new Date('2026-12-01T10:00:00Z')), false);
  assert.equal(isDueSoon(notice, new Date('2026-12-02T00:00:00Z')), true);
  assert.equal(isOpen(notice, new Date('2026-12-08T15:59:59.000Z')), true);
  assert.equal(isOpen(notice, new Date('2026-12-08T16:00:00.000Z')), false);
  assert.equal(isDueSoon(notice, new Date('2026-12-08T16:00:00.000Z')), false);
});

test('registration availability does not contradict a full or expired notice', () => {
  const full = analyze({ ...fixture, subject: '讲座名额已满', body: '报名截止：12月8日。' });
  assert.equal(isOpen(full, new Date('2026-12-06T00:00:00Z')), false);
  assert.equal(isDueSoon(full, new Date('2026-12-06T00:00:00Z')), false);
  const open = analyze({ ...fixture, subject: '现已开放报名', body: '报名截止：12月8日 18:00。' });
  assert.equal(isOpen(open, new Date('2026-12-08T10:01:00Z')), false);
  assert.equal(isOpen(open, new Date('2026-12-08T10:00:00Z')), false);
  assert.equal(isOpen(analyze(fixture), new Date('2026-12-06T00:00:00Z')), false);
});

test('a generic submission deadline is actionable but is not a signup', () => {
  const now = new Date('2026-12-06T00:00:00Z');
  const submission = analyze({ ...fixture, subject: '课程材料通知', body: '请在12月8日 18:00前提交本周作业。' });
  const application = analyze({ ...fixture, subject: '学生项目申报', body: '申报截止：12月8日 18:00。' });
  const signup = analyze({ ...fixture, body: '请于12月8日 18:00前完成报名。' });
  assert.equal(isDueSoon(submission, now), true);
  assert.equal(isOpen(submission, now), false);
  assert.equal(isDueSoon(application, now), true);
  assert.equal(isOpen(application, now), false);
  assert.equal(isOpen(signup, now), true);
});

test('a future signup start prevents a notice from appearing open before that time', () => {
  const body = '报名开始时间：2026年12月8日 09:00\n报名截止：2026年12月10日 18:00';
  const notice = analyze({ ...fixture, body });
  assert.equal(notice.registrationStart?.iso, '2026-12-08T09:00:00+08:00');
  assert.equal(notice.event, null);
  assert.equal(isOpen(notice, new Date('2026-12-05T12:00:00+08:00')), false);
  assert.equal(isRegistrationUnavailable(notice, new Date('2026-12-08T08:59:59+08:00')), true);
  assert.equal(isRegistrationUnavailable(notice, new Date('2026-12-08T09:00:00+08:00')), false);
  assert.equal(isOpen(notice, new Date('2026-12-08T09:00:00+08:00')), true);
});

test('an explicit signup claim stops being actionable when the activity has started', () => {
  const notice = analyze({ ...fixture, body: '报名现已开放\n活动时间：2026年12月1日 14:00' });
  assert.equal(isOpen(notice, new Date('2026-12-01T13:59:59+08:00')), true);
  assert.equal(isOpen(notice, new Date('2026-12-01T14:00:00+08:00')), false);
  assert.equal(isRegistrationUnavailable(notice, new Date('2026-12-05T12:00:00+08:00')), true);
});

test('availability preserves date-only events on their local day and unknown links', () => {
  const notice = analyze({ ...fixture, body: '报名现已开放\n活动时间：2026年12月8日' });
  assert.equal(isRegistrationUnavailable(notice, new Date('2026-12-08T23:59:59+08:00')), false);
  assert.equal(isRegistrationUnavailable(notice, new Date('2026-12-09T00:00:00+08:00')), true);
  assert.equal(isRegistrationUnavailable(analyze(fixture), new Date('2026-12-05T12:00:00+08:00')), false);
  assert.equal(isRegistrationUnavailable(analyze({ subject: '活动取消' }), new Date('2026-12-05T12:00:00+08:00')), true);
  assert.equal(isRegistrationUnavailable(analyze({ body: '报名截止：2026-12-02' }), new Date('2026-12-05T12:00:00+08:00')), true);
});

test('exports a valid timed calendar entry with escaped values and UTF-8 line folding', () => {
  const row = { ...fixture, subject: '测试,一;二\\三\n测试' + '医学影像'.repeat(30) };
  const notice = analyze({ ...row, body: '活动时间：2026年12月10日 19:30。地点：A楼。' });
  const result = calendarFile(row, notice, 'event', new Date('2026-12-01T01:00:00Z'));
  assert.ok(result.split('\r\n').every(line => Buffer.byteLength(line) <= 75));
  const unfolded = result.replace(/\r\n /g, '');
  assert.match(unfolded, /^BEGIN:VCALENDAR\r\n/);
  assert.match(unfolded, /DTSTAMP:20261201T010000Z\r\n/);
  assert.match(unfolded, /DTSTART:20261210T113000Z\r\n/);
  assert.match(unfolded, /SUMMARY:测试\\,一\\;二\\\\三\\n测试/);
  assert.match(unfolded, /LOCATION:A楼\r\n/);
  assert.match(unfolded, /TRIGGER:-PT10M\r\n/);
  assert.match(unfolded, /END:VCALENDAR\r\n$/);
});

test('exports date-only entries without a fabricated time and declines invalid or cancelled entries', () => {
  const notice = analyze({ ...fixture, body: '报名截止：2026-12-08。活动时间：2026-12-10。' });
  const now = new Date('2026-12-01T01:00:00Z');
  const result = calendarFile(fixture, notice, 'deadline', now);
  assert.match(result, /DTSTART;VALUE=DATE:20261208\r\n/);
  assert.doesNotMatch(result, /BEGIN:VALARM/);
  assert.equal(calendarFile(fixture, notice, 'date', now), '');
  assert.equal(calendarFile(fixture, { ...notice, event: { iso: '2026-02-30', dateOnly: true } }, 'event', now), '');
  assert.equal(calendarFile(fixture, { ...notice, status: 'cancelled' }, 'event', now), '');
});
