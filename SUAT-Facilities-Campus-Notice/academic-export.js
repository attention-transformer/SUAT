(() => {
  'use strict';

  const scheduleHeader = '日期时间地点人员';
  const campusHeader = '授课校区';
  const weekdays = '一二三四五六日';
  const dayMs = 86_400_000;
  const weekItem = /^(\d{1,2})(?:~(\d{1,2}))?(?:\(([单双])\))?$/;
  const timetableItem = /^(?:#\d+\s+)?(?:第\s*)?([\d~～\-,、()单双\s]+?)周\s+(?:星期|周)([一二三四五六日天])\s+(\d{1,2})(?:\s*[~～\-]\s*(\d{1,2}))?节\s*(.*)$/;
  const campusPattern = /^[\p{L}\p{N}]{1,24}校区$/u;
  const numberedRoom = /^([\p{L}\p{N}]+)\s*-\s*((?:[A-Za-z]?\d|机房\d)[\p{L}\p{N}()]{0,40})(?=\s|$)/u;
  const namedVenue = /^[\p{L}\p{N}]{1,30}(?:报告厅|多功能厅|演讲厅|礼堂|人厅|馆|场|池)$/u;

  function normalizeText(value) {
    return typeof value === 'string' ? value.normalize('NFKC').trim() : '';
  }

  function getDate(value, label) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
      throw new Error(label + '应为有效的 YYYY-MM-DD 日期。');
    }
    const date = new Date(value + 'T00:00:00Z');
    if (!Number.isFinite(date.valueOf()) || date.toISOString().slice(0, 10) !== value) {
      throw new Error(label + '应为有效的 YYYY-MM-DD 日期。');
    }
    return date;
  }

  function expandWeeks(value) {
    const weeks = new Set();
    for (const piece of value.replace(/\s+/g, '').replace(/[～-]/g, '~').split(/[,、]/)) {
      const item = weekItem.exec(piece);
      if (!item) return null;
      const first = Number(item[1]);
      const last = Number(item[2] || item[1]);
      if (first < 1 || last < first || last > 53) return null;
      const parity = item[3] && (item[3] === '单' ? 1 : 0);
      for (let week = first; week <= last; week += 1) {
        if (parity === undefined || week % 2 === parity) weeks.add(week);
      }
    }
    return weeks.size ? weeks : null;
  }

  function matchLocation(text, campusFromColumn) {
    const firstWord = text.split(/\s+/, 1)[0];
    if (campusPattern.test(firstWord)) {
      const venue = text.slice(firstWord.length).trim();
      const numbered = numberedRoom.exec(venue);
      if (numbered) return { campus: firstWord, building: numbered[1], room: numbered[2] };
      const room = venue.split(/\s+/, 1)[0];
      if (namedVenue.test(room)) return { campus: firstWord, building: '其他教学场地', room };
      return null;
    }
    const numbered = numberedRoom.exec(text);
    if (numbered && campusPattern.test(campusFromColumn)) {
      return { campus: campusFromColumn, building: numbered[1], room: numbered[2] };
    }
    return null;
  }

  function readExport(rows, { weekOne, lastDate, excludedDates = [] } = {}, includeCourses = false) {
    if (!Array.isArray(rows) || !Array.isArray(rows[0])) throw new Error('Excel 未找到表头。');
    const header = rows[0].map(normalizeText);
    const scheduleColumn = header.indexOf(scheduleHeader);
    const campusColumn = header.indexOf(campusHeader);
    const titleColumn = header.indexOf('课程名称');
    const courseCodeColumn = header.indexOf('课程代码');
    const sectionCodeColumn = header.indexOf('教学班代码');
    const sectionNameColumn = header.indexOf('教学班名称');
    if (scheduleColumn === -1) {
      throw new Error('Excel 缺少「日期时间地点人员」列，请使用教务系统「全校开课查询」的导出原文件。');
    }
    if (includeCourses && (titleColumn === -1 || (sectionCodeColumn === -1 && sectionNameColumn === -1))) {
      throw new Error('要筛选个人课程，请在教务导出时勾选「课程名称」和「教学班代码」或「教学班名称」。');
    }
    const monday = getDate(weekOne, '学期第一周的周一');
    if (monday.getUTCDay() !== 1) throw new Error('学期第一周的起始日期必须是周一。');
    if (lastDate !== undefined && getDate(lastDate, '学期截止日期') < monday) {
      throw new Error('学期截止日期不能早于开学周一。');
    }
    if (!Array.isArray(excludedDates)) throw new Error('排除日期应为日期列表。');
    const exclusions = new Set(excludedDates.map(date => getDate(date, '排除日期').toISOString().slice(0, 10)));
    const summary = {
      sourceRows: 0, blankRows: 0, scheduleSegments: 0, segmentsWithoutRoom: 0, unparsedSegments: 0,
      excludedSlots: 0, slotCount: 0, roomCount: 0,
    };
    if (includeCourses) Object.assign(summary, { missingCourseRows: 0, conflictingSlots: 0, courseCount: 0 });

    const schedules = new Map();
    const slots = [];
    let expanded = 0;
    for (const row of rows.slice(1)) {
      if (!Array.isArray(row)) continue;
      summary.sourceRows += 1;
      const timetable = normalizeText(row[scheduleColumn]);
      if (!timetable) {
        summary.blankRows += 1;
        continue;
      }

      let byTime;
      if (includeCourses) {
        const title = normalizeText(row[titleColumn]);
        const code = normalizeText(row[sectionCodeColumn]);
        const name = normalizeText(row[sectionNameColumn]);
        if (!title || (!code && !name)) {
          summary.missingCourseRows += 1;
          continue;
        }
        const courseCode = normalizeText(row[courseCodeColumn]);
        const id = JSON.stringify([title, courseCode, code || name]);
        const section = [name, code !== name ? code : ''].filter(Boolean).join(' · ');
        if (!schedules.has(id)) schedules.set(id, { id, title, section, byTime: new Map() });
        const course = schedules.get(id);
        if (section.length > course.section.length) course.section = section;
        byTime = course.byTime;
      }

      const campus = normalizeText(row[campusColumn]);
      const sections = timetable.split(/[;\r\n]+/).map(section => section.trim()).filter(Boolean);
      for (const section of sections) {
        summary.scheduleSegments += 1;
        const item = timetableItem.exec(section);
        const weeks = item && expandWeeks(item[1]);
        const start = Number(item?.[3]);
        const end = Number(item?.[4] || item?.[3]);
        if (!weeks || start < 1 || end < start || end > 12) {
          summary.unparsedSegments += 1;
          continue;
        }
        let place = matchLocation(item[5], campus);
        if (!place) {
          summary.segmentsWithoutRoom += 1;
          if (!includeCourses) continue;
          const explicitCampus = item[5].split(/\s+/, 1)[0];
          const knownCampus = [explicitCampus, campus].find(value => campusPattern.test(value));
          place = { campus: knownCampus || '', building: '', room: '' };
        }
        const day = weekdays.indexOf(item[2] === '天' ? '日' : item[2]);
        for (const week of weeks) {
          const date = new Date(monday.valueOf() + ((week - 1) * 7 + day) * dayMs).toISOString().slice(0, 10);
          if ((lastDate && date > lastDate) || exclusions.has(date)) {
            summary.excludedSlots += 1;
            continue;
          }
          expanded += 1;
          if (expanded > 100_000) throw new Error('Excel 展开的排课超过 10 万条，请按学期或类别分开导出。');
          const slot = { ...place, date, start, end };
          if (!byTime) {
            slots.push(slot);
            continue;
          }
          const timeKey = JSON.stringify([date, start, end]);
          if (!byTime.has(timeKey)) byTime.set(timeKey, new Map());
          byTime.get(timeKey).set(JSON.stringify(place), slot);
        }
      }
    }
    return { slots, schedules, summary };
  }

  function parse(rows, options) {
    const { slots, summary } = readExport(rows, options);
    const data = globalThis.CampusSchedule.normalizeData({ rooms: [], slots, coverage: [] });
    summary.slotCount = data.slots.length;
    summary.roomCount = data.rooms.length;
    return { data, summary };
  }

  function parseCourses(rows, options) {
    const { schedules, summary } = readExport(rows, options, true);
    const courses = [];
    for (const { id, title, section, byTime } of schedules.values()) {
      if (byTime.size === 0) continue;
      const slots = [];
      for (const alternatives of byTime.values()) {
        const places = [...alternatives.values()];
        const knownRooms = places.filter(({ room }) => room);
        const campuses = new Set(places.map(({ campus }) => campus).filter(Boolean));
        if (knownRooms.length > 1 || campuses.size > 1) {
          summary.conflictingSlots += 1;
          slots.push({ ...places[0], campus: campuses.size === 1 ? campuses.values().next().value : '', building: '', room: '' });
        } else {
          slots.push(knownRooms[0] || places.find(({ campus }) => campus) || places[0]);
        }
      }
      slots.sort((a, b) => a.date.localeCompare(b.date) || a.start - b.start || a.end - b.end);
      summary.slotCount += slots.length;
      courses.push({ id, title, section, slots });
    }
    summary.courseCount = courses.length;
    return { courses, summary };
  }

  const academicExport = Object.freeze({ parse, parseCourses });
  if (typeof module !== 'undefined' && module.exports) module.exports = academicExport;
  else globalThis.CampusAcademicExport = academicExport;
})();
