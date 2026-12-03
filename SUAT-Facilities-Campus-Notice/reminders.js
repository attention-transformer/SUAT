(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const schedule = globalThis.CampusSchedule;
  const clock = schedule?.classroomClockSource;
  const reader = globalThis.CampusXlsxReader;
  const academic = globalThis.CampusAcademicExport;
  const calendar = globalThis.CampusCalendar;
  const form = $('reminder-import');
  const file = $('reminder-file');
  const week = $('reminder-week');
  const load = $('reminder-load');
  const search = $('reminder-search');
  const classes = $('reminder-classes');
  const download = $('reminder-download');
  const timePanel = $('reminder-times');
  const selected = new Set();
  const timeInputs = new Map();
  let courses = [];
  let sourceWeek = '';
  let sourceSummary = null;

  function text(tag, value) {
    const element = document.createElement(tag);
    element.textContent = value;
    return element;
  }

  function setError(message = '') {
    const error = $('reminder-error');
    error.textContent = message;
    error.hidden = !message;
  }

  function renderClasses() {
    const query = search.value.normalize('NFKC').trim().toLowerCase();
    const matches = courses.filter(({ id, title, section }) =>
      selected.has(id) || (title + ' ' + section).normalize('NFKC').toLowerCase().includes(query));
    const fragment = document.createDocumentFragment();
    for (const course of matches) {
      const label = text('label', '');
      label.className = 'reminder-class';
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.checked = selected.has(course.id);
      checkbox.value = course.id;
      const description = text('span', '');
      description.append(text('strong', course.title), text('small', course.section));
      label.append(checkbox, description);
      fragment.append(label);
    }
    classes.replaceChildren(fragment);
    const skipped = sourceSummary
      ? sourceSummary.blankRows + sourceSummary.missingCourseRows
      : 0;
    $('reminder-count').textContent = [
      '找到 ' + matches.length + ' 个可选教学班',
      skipped ? skipped + ' 条缺少排课或教学班资料' : '',
      sourceSummary?.unparsedSegments ? sourceSummary.unparsedSegments + ' 段排课无法识别' : '',
      sourceSummary?.excludedSlots ? '补调课另行通知，已省略常规推算' : '',
      !matches.length && query ? '请换一个课程名或班级代码' : '',
    ].filter(Boolean).join(' · ');
  }

  function needsManualTime(slot) {
    return !(clock && sourceWeek === clock.weekOne && slot.campus === clock.campus
      && slot.date >= clock.weekOne && slot.date <= clock.lastDate);
  }

  function timeKey(slot, edge) {
    return JSON.stringify([slot.campus, slot[edge], edge]);
  }

  function renderTimeFields(slots) {
    const required = new Map();
    for (const slot of slots.filter(needsManualTime)) {
      for (const edge of ['start', 'end']) {
        required.set(timeKey(slot, edge), { campus: slot.campus, period: slot[edge], edge });
      }
    }
    for (const [key, control] of timeInputs) {
      if (!required.has(key)) {
        control.label.remove();
        timeInputs.delete(key);
      }
    }
    timePanel.hidden = !required.size;
    for (const [key, { campus, period, edge }] of required) {
      if (timeInputs.has(key)) continue;
      const label = text('label', (campus || '校区未注明') + ' · 第 ' + period + ' 节' + (edge === 'start' ? '开始' : '结束'));
      label.className = 'field';
      const input = document.createElement('input');
      input.type = 'time';
      label.append(input);
      timePanel.append(label);
      timeInputs.set(key, { input, label });
    }
  }

  function upcomingEvents() {
    const now = new Date();
    const date = schedule.classroomClockWindow(now, 1).date;
    const chosen = courses.filter(({ id }) => selected.has(id));
    const slots = chosen.flatMap((course) => course.slots
      .filter((slot) => slot.date >= date).map((slot) => ({ course, slot })));
    renderTimeFields(slots.map(({ slot }) => slot));
    let missing = false;
    let invalid = false;
    const events = [];
    for (const { course, slot } of slots) {
      const times = needsManualTime(slot)
        ? [timeInputs.get(timeKey(slot, 'start'))?.input.value, timeInputs.get(timeKey(slot, 'end'))?.input.value]
        : [schedule.getClassroomPeriod(slot.start).start, schedule.getClassroomPeriod(slot.end).end];
      const [start, end] = times;
      if (!start || !end) {
        missing = true;
        continue;
      }
      if (end <= start) {
        invalid = true;
        continue;
      }
      if (Date.parse(slot.date + 'T' + start + ':00+08:00') <= now.valueOf()) continue;
      const room = [slot.building === '其他教学场地' ? '' : slot.building, slot.room].filter(Boolean).join('-');
      const location = [slot.campus, room].filter(Boolean).join(' ');
      events.push({ id: course.id, title: course.title, date: slot.date, start, end, location });
    }
    events.sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start));
    const note = missing
      ? '请按教务课表补齐下方所需的节次时间。'
      : invalid ? '有课程的结束时间早于或等于开始时间，请核对。' : '';
    return { events, note };
  }

  function renderPreview() {
    const { events, note } = upcomingEvents();
    const preview = $('reminder-preview');
    preview.replaceChildren(...events.slice(0, 8).map(({ title, date, start, location }) =>
      text('li', date + ' ' + start + ' · ' + title + (location ? ' · ' + location : ''))));
    preview.hidden = !events.length;
    $('reminder-selected').textContent = selected.size
      ? '已选 ' + selected.size + ' 个教学班。已选课程会保留在搜索结果里。'
      : '按你的个人课表核对教学班代码，再勾选。';
    $('reminder-preview-status').textContent = note || (events.length
      ? '将导出 ' + events.length + ' 节尚未开始的课（北京时间）。' + (events.length > 8 ? ' 下方预览最近 8 节。' : '')
      : selected.size ? '已选教学班没有尚未开始的课。' : '');
    download.disabled = !events.length || Boolean(note);
    return events;
  }

  week.value = clock?.weekOne || '';
  search.addEventListener('input', renderClasses);
  classes.addEventListener('change', (event) => {
    const checkbox = event.target;
    if (checkbox.type !== 'checkbox') return;
    if (checkbox.checked) selected.add(checkbox.value);
    else selected.delete(checkbox.value);
    renderPreview();
  });
  timePanel.addEventListener('input', renderPreview);

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const workbook = file.files[0];
    if (!workbook || load.disabled) return;
    const startOfTerm = week.value;
    load.disabled = true;
    file.disabled = true;
    week.disabled = true;
    setError();
    try {
      if (!reader || !academic || !calendar || !schedule) throw new Error('导入工具未载入，请刷新后重试。');
      if (!/\.xlsx$/i.test(workbook.name)) throw new Error('请选择教务系统导出的 .xlsx 文件。');
      if (workbook.size > 25 * 1024 * 1024) throw new Error('Excel 文件超过 25 MB，请分开导出。');
      const rows = await reader.readRows(await workbook.arrayBuffer());
      const parsed = academic.parseCourses(rows, {
        weekOne: startOfTerm, lastDate: startOfTerm === clock?.weekOne ? clock.lastDate : undefined,
      });
      if (!parsed.courses.length) throw new Error('没有找到带有效排课的教学班，请核对导出字段和学期起始日。');
      courses = parsed.courses;
      sourceWeek = startOfTerm;
      sourceSummary = parsed.summary;
      selected.clear();
      timeInputs.clear();
      timePanel.replaceChildren(text('p', '以下校区或学期的作息时间需按教务课表填写。'));
      search.value = '';
      $('reminder-selection').hidden = false;
      renderClasses();
      renderPreview();
      search.focus();
    } catch (error) {
      setError(error.message);
    } finally {
      file.disabled = false;
      week.disabled = false;
      load.disabled = false;
    }
  });

  download.addEventListener('click', () => {
    const events = renderPreview();
    if (download.disabled) return;
    try {
      const content = calendar.createCalendar(events);
      const url = URL.createObjectURL(new Blob([content], { type: 'text/calendar;charset=utf-8' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = '我的上课提醒.ics';
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30_000);
      $('reminder-preview-status').textContent = '已生成 ' + events.length + ' 节课的日历文件。导入日历后，检查提醒是否为提前 10 分钟。';
    } catch (error) {
      $('reminder-preview-status').textContent = error.message;
    }
  });
})();
