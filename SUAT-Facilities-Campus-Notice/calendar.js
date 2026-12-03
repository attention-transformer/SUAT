(() => {
  'use strict';

  const lineBreak = '\r\n';
  const encoder = new TextEncoder();
  const validTime = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

  function utcTimestamp(date) {
    return date.toISOString().replace(/[-:]|\.\d{3}/g, '');
  }

  function localTimestamp(date, time) {
    return new Date(date + 'T' + time + ':00+08:00');
  }

  function escapeText(value) {
    return value
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
      .replace(/[\\;,]/g, '\\$&')
      .replace(/\r\n|\r|\n/g, '\\n');
  }

  function foldLine(line) {
    if (encoder.encode(line).length <= 75) return line;

    let folded = '';
    let length = 0;
    for (const character of line) {
      const size = encoder.encode(character).length;
      if (length + size > 75) {
        folded += lineBreak + ' ';
        length = 1;
      }
      folded += character;
      length += size;
    }
    return folded;
  }

  function createCalendar(events, { now = new Date() } = {}) {
    if (!Array.isArray(events) || !events.length) throw new Error('请先选择要提醒的课程。');
    const stamp = utcTimestamp(now);
    const lines = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//SUAT Facilities Campus Notice//Class Reminders//ZH',
      'CALSCALE:GREGORIAN',
    ];
    const meetings = new Map();

    for (const { id, title, date, start, end, location = '' } of events) {
      if (typeof id !== 'string' || !id.trim() || typeof title !== 'string' || !title.trim()) {
        throw new Error('课程需要有效的名称和标识。');
      }
      const day = new Date(date + 'T00:00:00Z');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(day.valueOf()) || day.toISOString().slice(0, 10) !== date) {
        throw new Error('课程日期无效。');
      }
      if (typeof start !== 'string' || typeof end !== 'string' || start.length !== 5 || end.length !== 5
          || !validTime.test(start) || !validTime.test(end)) {
        throw new Error('课程时间必须为 HH:MM。');
      }
      if (end <= start) throw new Error('课程结束时间必须晚于开始时间。');

      const key = JSON.stringify([id, date, start]);
      const details = JSON.stringify([title, end, location]);
      if (meetings.has(key)) {
        if (meetings.get(key) !== details) throw new Error('同一课程在同一时段包含不同安排，请核对课表。');
        continue;
      }
      meetings.set(key, details);

      const uid = encodeURIComponent(key) + '@suat-campus-notice';
      const subject = escapeText(title);
      lines.push(
        'BEGIN:VEVENT',
        'UID:' + uid,
        'DTSTAMP:' + stamp,
        'DTSTART:' + utcTimestamp(localTimestamp(date, start)),
        'DTEND:' + utcTimestamp(localTimestamp(date, end)),
        'SUMMARY:' + subject,
      );
      if (location) lines.push('LOCATION:' + escapeText(location));
      lines.push(
        'BEGIN:VALARM',
        'TRIGGER:-PT10M',
        'ACTION:DISPLAY',
        'DESCRIPTION:' + subject,
        'END:VALARM',
        'END:VEVENT',
      );
    }
    lines.push('END:VCALENDAR', '');
    return lines.map(foldLine).join(lineBreak);
  }

  const calendar = Object.freeze({ createCalendar });
  if (typeof module === 'object' && module.exports) module.exports = calendar;
  else globalThis.CampusCalendar = calendar;
})();
