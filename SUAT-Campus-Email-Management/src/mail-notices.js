(function () {
  'use strict';

  const day = 24 * 60 * 60 * 1000;
  const shanghaiDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' });
  const quoted = /^\s*(?:[-—]{2,}\s*(?:原始邮件|转发邮件|Original Message|Forwarded message)\s*[-—]{2,}|在.{0,100}写道\s*[:：])/imu;
  const locationLabel = /(?:^|[,，])\s*(?:活动地点|举办地点|报告地点|讲座地点|会议地点|地点|会场|地址)\s*:\s*([^,，]{1,100})/u;
  const locationUnknown = /^(?:待定|另行通知|详见|见附件|请见|以.{0,16}为准)/u;
  const deadlineLabel = /(?:报名|注册|登记|申请|申报|投稿|征稿|提交|填报|缴费|确认|截止|补交|缴交|递交|签署|打卡|投票|反馈|预约|选课|退课|报名及缴费)*(?:截止(?:日期|时间)?|最迟|最后期限|截至|截止至)/u;
  const eventLabel = /(?:活动|讲座|报告|举办|会议|考试|课程|上课|比赛|面试|宣讲|入场|签到|开幕|直播|研讨会|论坛|开始|举行)(?:时间|日期)|(?:活动|讲座|报告会?|会议|比赛|课程|考试|宣讲会|研讨会|论坛)(?:将|改期)?(?:改为|延期至|调整[为至])/u;
  const registrationStartLabel = /(?:报名|注册|登记|预约)(?:将)?(?:开始|开放|开启)(?:时间|日期)?/u;
  const fieldLabels = new RegExp(
    `(?<registrationStart>${registrationStartLabel.source})|(?<event>${eventLabel.source})|(?<deadline>${deadlineLabel.source})`,
    'gu'
  );
  const registrationDeadline = /(?:报名|注册|登记|预约)\s*(?:截止|截至|最后期限|最迟)|(?:之前|以前|前)\s*(?:完成|在线|进行|及时|扫码|提交|网上|确认){0,3}\s*(?:报名|注册|登记|预约)/u;
  const newDate = /(?:改为|改至|更改为|变更为|调整为|调整至|延期至|推迟至|延至|更新为|提前至|现定于)\s*[:：]?\s*$/u;
  const oldDate = /(?:原定|原计划|原为|原活动日期|原时间|原报名截止)\s*[:：为在于]?\s*$/u;
  const dateSource = String.raw`(?<![\d\/-])(?<date>(?:\d{4}年\s*)?\d{1,2}月\s*\d{1,2}(?:日|(?![\d日]))|(?:\d{4}[-/]\d{1,2}[-/]\d{1,2}|\d{1,2}/\d{1,2})(?![\d\/-]))`;
  const weekdaySource = String.raw`(?:\s*\(\s*(?:周|星期)[一二三四五六日天]\s*\))?`;
  const clockSource = String.raw`(?:(?:T|\s)*(?<period>凌晨|早上|上午|中午|下午|晚上|晚间|晚)?\s*(?<hour>\d{1,2})(?::(?<minute>\d{2})(?::(?<second>\d{2}))?|[点时](?:(?<chMinute>\d{1,2})分?|(?<half>半))?)(?!\d)(?:\s*(?<zone>[zZ]|[+-]\d{2}:?\d{2}))?)?`;
  const dateToken = new RegExp(dateSource + weekdaySource + clockSource, 'gu');
  const unparsedTime = /^(?:T\d|\s*(?:(?:凌晨|早上|上午|中午|下午|晚上|晚间|晚)\s*)?\d{1,2}\s*[:点时])/u;
  const closedStatuses = new Set(['cancelled', 'full', 'closed']);
  const statusRules = [
    ['cancelled', /(?:活动|讲座|报告会?|会议|比赛|考试|课程|宣讲会|研讨会|论坛)(?:已|将|临时|确定|因故)?取消(?!报名|预约|资格|限制|费用)|取消(?:原定|通知|举办|举行)|不再(?:举办|举行)|^[【[]\s*取消\s*[】\]]/u],
    ['full', /(?:报名|名额|席位|人数)(?:人数|名额)?(?:已经|已)满(?:额|员)?|(?:报名|名额|席位)(?:已)?满(?:额|员)|名额报满/u],
    ['closed', /(?:报名|注册|登记|征稿|申报|投稿)(?:入口)?(?:已经|已)(?:截止|关闭|结束)|(?:关闭|结束)报名|报名停止/u],
    ['rescheduled', /(?:讲座|活动|报告|会议|考试|课程|时间|地点|报名截止).{0,8}(?:改期|延期|推迟|调整为|变更为|改为|延至)|(?:改期|延期|推迟|更期|时间调整|地点变更|时间变更)(?:公告|通知)|^[【[]\s*(?:改期|延期)\s*[】\]]/u],
    ['open', /(?:现已|已经|已|正式)(?:开放|开始|开启|恢复)报名|报名(?:现已|已经|已|正在)(?:开放|开始|开启)|(?:欢迎|现可)报名|报名进行中/u],
  ];

  const string = value => typeof value === 'string' ? value : '';
  const pad = value => String(value).padStart(2, '0');

  function validDate(year, month, date) {
    if (year < 1000 || year > 9999 || month < 1 || month > 12 || date < 1 || date > 31) return false;
    return new Date(Date.UTC(year, month - 1, date)).getUTCDate() === date;
  }

  function inferYear(month, date, sentAt) {
    if (!Number.isFinite(sentAt)) return null;
    const parts = Object.fromEntries(shanghaiDate.formatToParts(sentAt).map(({ type, value }) => [type, Number(value)]));
    const reference = Date.UTC(parts.year, parts.month - 1, parts.day);
    // A nearby past deadline can be an update. A distant month/day needs an explicit year.
    return [parts.year, parts.year + 1, parts.year - 1].find(year => {
      if (!validDate(year, month, date)) return false;
      const distance = (Date.UTC(year, month - 1, date) - reference) / day;
      return distance >= -31 && distance <= 183;
    }) ?? null;
  }

  function parsedDate(token, suffix, sentAt) {
    const values = token.date.match(/\d+/g).map(Number);
    const [month, date] = values.slice(-2);
    const year = values.length === 3 ? values[0] : inferYear(month, date, sentAt);
    if (!validDate(year, month, date)) return null;
    const civilDate = `${year}-${pad(month)}-${pad(date)}`;
    if (!token.hour) return unparsedTime.test(suffix) ? null : { iso: civilDate, dateOnly: true };

    let hour = Number(token.hour);
    const minute = token.half ? 30 : Number(token.minute ?? token.chMinute ?? 0);
    const second = Number(token.second ?? 0);
    if (minute > 59 || second > 59 || hour > 24 || (hour === 24 && (minute || second))) return null;
    if (token.period) {
      if (hour > 12 || hour < 1) return null;
      if (/^(?:下午|晚上|晚间|晚)$/u.test(token.period) || (token.period === '中午' && hour < 6)) hour = hour % 12 + 12;
      else if (token.period !== '中午') hour %= 12;
    }
    const zone = token.zone?.toUpperCase().replace(/^([+-]\d{2})(\d{2})$/, '$1:$2') || '+08:00';
    if (zone !== 'Z' && !/^[+-](?:(?:0\d|1[0-3]):[0-5]\d|14:00)$/.test(zone)) return null;
    if (hour === 24) {
      const nextDay = new Date(Date.UTC(year, month - 1, date + 1)).toISOString().slice(0, 10);
      return { iso: `${nextDay}T00:00:00${zone}`, dateOnly: false };
    }
    return { iso: `${civilDate}T${pad(hour)}:${pad(minute)}:${pad(second)}${zone}`, dateOnly: false };
  }

  function hasNoticeLabel(prefix, lowerBound) {
    const lastLabel = [...prefix.slice(lowerBound).matchAll(fieldLabels)].at(-1);
    return lastLabel ? Object.keys(lastLabel.groups).find(field => lastLabel.groups[field]) : '';
  }

  function datesIn(clause, original, sentAt, candidates) {
    const dates = [...clause.matchAll(dateToken)];
    let previousKind = '';
    for (let index = 0; index < dates.length; index++) {
      const match = dates[index];
      const begin = match.index;
      const end = begin + match[0].length;
      const lowerBound = index ? dates[index - 1].index + dates[index - 1][0].length : 0;
      const prefix = clause.slice(0, begin);
      const between = prefix.slice(lowerBound).slice(-85);
      const suffix = clause.slice(end, dates[index + 1]?.index ?? clause.length);
      const updated = newDate.test(between);
      const dateIsOld = oldDate.test(between) || /(?:^|[,，])\s*原计划[^,，]{0,20}(?:时间|日期)\s*:\s*$/u.test(between);
      let kind = hasNoticeLabel(prefix, Math.max(lowerBound, begin - 85));
      if (!kind && /^\s*(?:之前|以前|前)\s*(?:完成|在线|进行|及时|登录|扫码|通过|提交|报名|登记|注册|退课|选课|填报|交|反馈|截止|$)/u.test(suffix)) kind = 'deadline';
      if (!kind && /(?:将于|拟于|定于)\s*(?:北京时间)?\s*$/u.test(between) && /^.{0,24}(?:举行|举办|召开|开课|开讲|开幕)/u.test(suffix)) kind = 'event';
      if (!kind && /^(?:\s*[,，、与和或至到\-–—]+\s*)$/u.test(between)) kind = previousKind;
      if (!kind && updated) kind = previousKind;
      previousKind = kind;
      if (!kind || dateIsOld) continue;
      const date = parsedDate(match.groups, suffix, sentAt);
      if (!date) continue;
      const evidence = original.slice(Math.max(0, begin - 85), Math.min(original.length, end + 80)).trim();
      candidates[kind].push({ ...date, evidence, updated });
    }
  }

  function mostSpecific(candidates) {
    const revised = candidates.filter(date => date.updated);
    const choices = revised.length ? revised : candidates;
    if (!choices.length || choices.some(date => date.iso !== choices[0].iso)) return null;
    const { iso, dateOnly, evidence } = choices[0];
    return { iso, dateOnly, evidence };
  }

  function currentBody(body) {
    return string(body).split(quoted, 1)[0];
  }

  function analyze(row = {}) {
    const subject = string(row.subject).trim();
    const mainBody = currentBody(row.body);
    const sentAt = Date.parse(row.date);
    const candidates = { deadline: [], event: [], registrationStart: [] };
    const foundStatuses = new Set();
    let location = '';
    for (const original of `${subject}\n${mainBody}`.split(/[\r\n。；;！？!?]+/u)) {
      const clause = original.normalize('NFKC').trim();
      datesIn(clause, original.trim(), sentAt, candidates);
      if (!/如(?:果|遇|因)|若|一旦|视情况|可能/u.test(clause)) {
        for (const [status, pattern] of statusRules) if (pattern.test(clause)) foundStatuses.add(status);
      }
      const locationMatch = clause.match(locationLabel)?.[1].trim();
      if (!location && locationMatch && !locationUnknown.test(locationMatch)) location = locationMatch;
    }
    return {
      deadline: mostSpecific(candidates.deadline),
      event: mostSpecific(candidates.event),
      registrationStart: mostSpecific(candidates.registrationStart),
      status: statusRules.find(([status]) => foundStatuses.has(status))?.[0] || '',
      location,
    };
  }

  function dateTime(date, closeOfDay = false) {
    const iso = string(date?.iso);
    const pattern = date?.dateOnly ? /^(\d{4})-(\d{2})-(\d{2})$/ : /^(\d{4})-(\d{2})-(\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:Z|[+-](?:(?:0\d|1[0-3]):[0-5]\d|14:00))$/;
    const dateMatch = iso.match(pattern);
    if (!dateMatch || !validDate(...dateMatch.slice(1).map(Number))) return NaN;
    return Date.parse(date.dateOnly ? `${iso}T00:00:00+08:00` : iso) + (date.dateOnly && closeOfDay ? day : 0);
  }

  function isDueSoon(notice, now = new Date()) {
    if (closedStatuses.has(notice?.status)) return false;
    const remaining = dateTime(notice?.deadline, true) - now.getTime();
    return remaining > 0 && remaining <= 7 * day;
  }

  function isOpen(notice, now = new Date()) {
    if (isRegistrationUnavailable(notice, now)) return false;
    return notice?.status === 'open' || Number.isFinite(dateTime(notice?.registrationStart))
      || registrationDeadline.test(string(notice?.deadline?.evidence).normalize('NFKC'));
  }

  function isRegistrationUnavailable(notice, now = new Date()) {
    const time = now.getTime();
    return closedStatuses.has(notice?.status)
      || dateTime(notice?.registrationStart) > time
      || dateTime(notice?.deadline, true) <= time
      || dateTime(notice?.event, true) <= time;
  }

  function calendarText(value) {
    return string(value).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/gu, '')
      .replace(/\\/g, '\\\\').replace(/\r\n?|\n/g, '\\n').replace(/[;,]/g, '\\$&');
  }

  function foldLine(value) {
    const encoder = new TextEncoder();
    let length = 0;
    let output = '';
    for (const character of value) {
      const bytes = encoder.encode(character).length;
      if (length + bytes > 75) {
        output += '\r\n ';
        length = 1;
      }
      output += character;
      length += bytes;
    }
    return output;
  }

  function formatUtc(time) {
    return new Date(time).toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  }

  function calendarFile(row, notice, field, now = new Date()) {
    if (field !== 'deadline' && field !== 'event') return '';
    if (notice?.status === 'cancelled' || (field === 'deadline' && closedStatuses.has(notice?.status))) return '';
    const date = notice?.[field];
    const time = dateTime(date);
    if (!Number.isFinite(time) || !Number.isFinite(now.getTime())) return '';
    const subject = string(row?.subject).trim() || '校园通知';
    const summary = `${field === 'deadline' ? '截止 · ' : ''}${subject}`;
    const key = [row?.messageId, subject, row?.date, field].filter(Boolean).join('\n');
    let hash = 2166136261;
    for (const character of key) hash = Math.imul(hash ^ character.codePointAt(0), 16777619);
    const uid = `${(hash >>> 0).toString(36)}-${field}@suat-campus-notices`;
    const start = date.dateOnly ? `DTSTART;VALUE=DATE:${date.iso.replace(/-/g, '')}` : `DTSTART:${formatUtc(time)}`;
    const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//SUAT//Campus Mail Notices//ZH', 'BEGIN:VEVENT',
      `UID:${uid}`, `DTSTAMP:${formatUtc(now.getTime())}`, start, `SUMMARY:${calendarText(summary)}`];
    if (field === 'event' && notice.location) lines.push(`LOCATION:${calendarText(notice.location)}`);
    if (date.evidence) lines.push(`DESCRIPTION:${calendarText(date.evidence)}`);
    if (!date.dateOnly) lines.push('BEGIN:VALARM', `TRIGGER:${field === 'deadline' ? '-PT30M' : '-PT10M'}`, 'ACTION:DISPLAY', `DESCRIPTION:${calendarText(summary)}`, 'END:VALARM');
    lines.push('END:VEVENT', 'END:VCALENDAR', '');
    return lines.map(foldLine).join('\r\n');
  }

  const api = Object.freeze({ analyze, currentBody, isDueSoon, isOpen, isRegistrationUnavailable, calendarFile });
  globalThis.CampusNotices = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
