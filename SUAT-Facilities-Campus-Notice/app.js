(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const schedule = globalThis.CampusSchedule;
  const catalog = globalThis.CampusCatalog || { spaces: [] };
  const dateInput = $('date');
  const campusSelect = $('campus');
  const buildingSelect = $('building');
  const startSelect = $('start-period');
  const endSelect = $('end-period');
  const feedback = $('query-feedback');
  const results = $('room-results');
  const resultTable = $('result-table');
  const roomSearch = $('room-search');
  const statusSelect = $('schedule-status');
  const resultFilters = $('schedule-result-filters');
  const roomCount = $('room-count');
  const dayButtons = [$('schedule-today'), $('schedule-tomorrow')];
  const clockButtons = new Map([[$('schedule-now'), 1], [$('schedule-next-two-hours'), 120]]);
  const quickButtons = [...clockButtons.keys(), ...dayButtons];
  const quickQueryNote = $('quick-query-note');
  const dialog = $('import-dialog');
  const importForm = $('import-form');
  const importFile = $('import-file');
  const importWeek = $('import-week-one');
  const importSubmit = $('import-submit');
  const importError = $('import-error');

  const statusLabels = {
    occupied: '有排课',
    unlisted: '课表未排课',
    unknown: '数据不足',
  };
  const statusOrder = { unlisted: 0, unknown: 1, occupied: 2 };
  const roomSort = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' });
  const emptyData = { rooms: [], slots: [], coverage: [] };
  const clockSource = schedule?.classroomClockSource;
  const initialDataLabel = '导入本地课表后，按日期或节次查询。';
  const clockFirstDate = clockSource?.weekOne;
  const clockLastDate = clockSource?.lastDate;

  function element(tag, text, className) {
    const el = document.createElement(tag);
    if (text !== undefined) el.textContent = text;
    if (className) el.className = className;
    return el;
  }

  function externalLink(href, title, className) {
    const el = element('a', title, className);
    el.href = href;
    el.target = '_blank';
    el.rel = 'noopener noreferrer';
    return el;
  }

  function uniqueSorted(values) {
    return [...new Set(values)].sort(roomSort.compare);
  }

  function replaceOptions(select, choices, defaultValue) {
    const previousValue = select.value;
    select.replaceChildren(...choices.map(([value, label]) => new Option(label, value)));
    if (choices.some(([value]) => value === previousValue)) select.value = previousValue;
    else if (choices.some(([value]) => value === defaultValue)) select.value = defaultValue;
    select.disabled = choices.length === 0;
  }

  function dateInChina(dayOffset) {
    const day = new Date(Date.now() + dayOffset * 86_400_000);
    const parts = new Intl.DateTimeFormat('zh-CN', {
      year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'Asia/Shanghai',
    }).formatToParts(day);
    return ['year', 'month', 'day'].map((type) => parts.find((part) => part.type === type).value).join('-');
  }

  let data = emptyData;
  let foundRooms = [];
  let showBuilding = false;
  let showNextPeriod = false;
  let showLessonTimes = false;
  let activeClockButton = null;
  let academicImport = null;
  let importAttempt = 0;

  function buildingNames() {
    return uniqueSorted(data.rooms.filter((room) => room.campus === campusSelect.value)
      .map((room) => room.building));
  }

  function syncBuildings() {
    const buildings = buildingNames();
    const choices = buildings.map((building) => [building, building]);
    if (choices.length > 1) choices.unshift(['*', '所有楼栋']);
    replaceOptions(buildingSelect, choices, '*');
    $('query-button').disabled = !schedule || choices.length === 0;
    dayButtons.forEach((button) => { button.disabled = $('query-button').disabled; });
    syncClockButtons();
  }

  function syncQueryInputs() {
    const campuses = uniqueSorted(data.rooms.map((room) => room.campus));
    replaceOptions(campusSelect, campuses.map((campus) => [campus, campus]), '主校区');
    syncBuildings();
  }

  function validatePeriods() {
    endSelect.setCustomValidity(Number(endSelect.value) < Number(startSelect.value)
      ? '结束节次应等于或晚于起始节次。' : '');
  }

  function periodLabel({ start, end }) {
    return start === end ? `第 ${start} 节` : `第 ${start}–${end} 节`;
  }

  function canUseOfficialClock(date) {
    return Boolean(clockSource && data.rooms.length && campusSelect.value === clockSource.campus
      && (!academicImport || academicImport.weekOne === clockFirstDate)
      && date >= clockFirstDate && date <= clockLastDate);
  }

  function syncClockButtons() {
    const canUseClock = !$('query-button').disabled && canUseOfficialClock(dateInChina(0));
    for (const button of clockButtons.keys()) button.disabled = !canUseClock;
    quickQueryNote.hidden = canUseClock;
    quickQueryNote.textContent = data === emptyData
      ? '先导入课表。'
      : '按时钟查询仅适用于主校区 2026 年秋季的已核对日期，其余范围可按日期和节次查询。';
  }

  function formatClock(minutes) {
    return [Math.floor(minutes / 60), minutes % 60].map((value) => String(value).padStart(2, '0')).join(':');
  }

  function renderRoomResults() {
    const search = roomSearch.value.normalize('NFKC').trim().toLowerCase();
    const visibleRooms = foundRooms.filter((room) => (statusSelect.value === 'all' || statusSelect.value === room.status)
      && room.room.normalize('NFKC').toLowerCase().includes(search));
    const fragment = document.createDocumentFragment();
    for (const record of visibleRooms) {
      const tr = element('tr');
      const name = element('th', record.room);
      name.scope = 'row';
      if (showBuilding) name.append(element('div', record.building, 'room-building'));
      const status = element('td');
      status.append(element('span', statusLabels[record.status], `tag tag-${record.status}`));
      const periods = [...new Set(record.slots.map(periodLabel))].join('、');
      tr.append(name, status, element('td', periods || '—'));
      if (showNextPeriod) {
        const next = record.next
          ? [showLessonTimes && schedule.getClassroomPeriod(record.next.start).start, periodLabel(record.next)]
            .filter(Boolean).join(' · ')
          : '—';
        tr.append(element('td', next, 'next-period'));
      }
      fragment.append(tr);
    }
    results.replaceChildren(fragment);
    resultTable.hidden = visibleRooms.length === 0;
    resultFilters.hidden = foundRooms.length === 0;
    roomCount.hidden = foundRooms.length === 0 || visibleRooms.length === foundRooms.length;
    roomCount.textContent = visibleRooms.length
      ? `显示 ${visibleRooms.length} / ${foundRooms.length} 处场地。`
      : '没有符合当前房间号和排课状态的结果。';
  }

  function showQuery(message = '', clock = null) {
    foundRooms = [];
    const dateNote = $('date-note');
    dateNote.hidden = true;
    if (data.rooms.length === 0 || !schedule) {
      feedback.textContent = message || '导入自己的课表，或先下载示例体验。';
      renderRoomResults();
      return;
    }

    const filters = {
      campus: campusSelect.value,
      date: dateInput.value,
      start: Number(startSelect.value),
      end: Number(endSelect.value),
      clock,
    };
    if (clock && !periodsForClock(clock).length && dateNote.hidden) {
      dateNote.textContent = '这个时段没有常规单节课开始或进行。连堂及现场开放情况请结合下方排课结果与学校最新安排。';
      dateNote.hidden = false;
    }
    const buildings = buildingSelect.value === '*' ? buildingNames() : [buildingSelect.value];
    showBuilding = buildings.length > 1;
    showNextPeriod = Boolean(clock || filters.end < 12);
    showLessonTimes = canUseOfficialClock(filters.date);
    $('next-period-heading').hidden = !showNextPeriod;
    try {
      foundRooms = buildings.flatMap((building) => schedule.queryRooms(data, { ...filters, building, includeNext: true })
        .map((room) => ({ ...room, building })));
    } catch (error) {
      feedback.textContent = error.message;
      renderRoomResults();
      return;
    }
    foundRooms.sort((a, b) => statusOrder[a.status] - statusOrder[b.status]
      || roomSort.compare(a.building, b.building) || roomSort.compare(a.room, b.room));
    renderRoomResults();
    const scope = buildingSelect.value === '*' ? '所有楼栋' : buildingSelect.value;
    const counts = { unlisted: 0, occupied: 0, unknown: 0 };
    for (const room of foundRooms) counts[room.status] += 1;
    const known = `${counts.occupied} 处有排课 · ${counts.unlisted} 处课表未排课 · ${counts.unknown} 处数据不足`;
    let selectedTime = periodLabel(filters);
    if (clock) {
      const start = formatClock(clock.startMinute);
      selectedTime = clockButtons.get(activeClockButton) === 1
        ? `北京时间 ${start}` : `北京时间 ${start}–${formatClock(clock.endMinute)}`;
    }
    const countText = `${filters.date} · ${scope} · ${selectedTime} · ${known}`;
    feedback.textContent = message ? `${message} ${countText}` : countText;
  }

  function setData(nextData, message, label, importedAcademic = null) {
    data = nextData;
    academicImport = importedAcademic;
    const academicSummary = $('academic-import-summary');
    academicSummary.textContent = academicImport?.summary || '';
    academicSummary.hidden = !academicImport;
    $('schedule-source').textContent = label;
    $('reset-schedule').hidden = data === emptyData;
    syncQueryInputs();
    refreshQuery(message);
  }

  function updateQuickButtons(activeButton) {
    quickButtons.forEach((button) => button.setAttribute('aria-pressed', String(button === activeButton)));
  }

  function useAllDay(dayOffset) {
    activeClockButton = null;
    dateInput.value = dateInChina(dayOffset);
    startSelect.value = '1';
    endSelect.value = '12';
    validatePeriods();
    updateQuickButtons(dayButtons[dayOffset]);
  }

  function periodsForClock(clock) {
    return periodOptions.map(([index]) => index).filter((index) => {
      const period = schedule.getClassroomPeriod(index);
      return period.startMinute < clock.endMinute && clock.startMinute < period.endMinute;
    });
  }

  function refreshQuery(message = '') {
    if (!activeClockButton) {
      showQuery(message);
      return;
    }
    const clock = schedule.classroomClockWindow(new Date(), clockButtons.get(activeClockButton));
    if (!canUseOfficialClock(clock.date)) {
      useAllDay(0);
      showQuery(message);
      return;
    }
    const periods = periodsForClock(clock);
    dateInput.value = clock.date;
    startSelect.value = periods[0] || '1';
    endSelect.value = periods.at(-1) || '12';
    validatePeriods();
    updateQuickButtons(activeClockButton);
    showQuery(message, clock);
  }

  const periodOptions = Array.from({ length: 12 }, (_, i) => [String(i + 1), `第 ${i + 1} 节`]);
  replaceOptions(startSelect, periodOptions, '1');
  replaceOptions(endSelect, periodOptions, '12');
  useAllDay(0);
  dayButtons.forEach((button, dayOffset) => button.addEventListener('click', () => {
    useAllDay(dayOffset);
    showQuery();
  }));
  for (const button of clockButtons.keys()) {
    button.addEventListener('click', () => {
      activeClockButton = button;
      refreshQuery();
    });
  }
  $('query-form').addEventListener('submit', (event) => {
    event.preventDefault();
    activeClockButton = null;
    updateQuickButtons(null);
    showQuery();
  });
  [dateInput, startSelect, endSelect].forEach((input) => input.addEventListener('change', () => {
    activeClockButton = null;
    validatePeriods();
    updateQuickButtons(null);
  }));
  campusSelect.addEventListener('change', () => {
    syncBuildings();
    if ($('query-form').checkValidity()) refreshQuery();
  });
  buildingSelect.addEventListener('change', () => {
    if ($('query-form').checkValidity()) refreshQuery();
  });
  roomSearch.addEventListener('input', renderRoomResults);
  statusSelect.addEventListener('change', renderRoomResults);

  function isExcel(file) {
    return /\.xlsx$/i.test(file.name);
  }

  function updateImportFields() {
    const needsWeek = Array.from(importFile.files).some(isExcel);
    $('academic-week').hidden = !needsWeek;
    importWeek.disabled = !needsWeek;
    importWeek.required = needsWeek;
    importError.hidden = true;
  }

  async function readAcademicExport(files, weekOne) {
    const reader = globalThis.CampusXlsxReader;
    const converter = globalThis.CampusAcademicExport;
    if (!reader || !converter) throw new Error('Excel 导入工具未载入。请刷新页面后重试。');

    const counts = { sourceRows: 0, blankRows: 0, segmentsWithoutRoom: 0, unparsedSegments: 0, excludedSlots: 0 };
    const lastDate = weekOne === clockSource?.weekOne ? clockSource.lastDate : undefined;
    const timetables = [];
    for (const file of files) {
      const rows = await reader.readRows(await file.arrayBuffer());
      const parsed = converter.parse(rows, { weekOne, lastDate });
      timetables.push(parsed.data);
      for (const key of Object.keys(counts)) counts[key] += parsed.summary[key];
    }
    const timetable = schedule.normalizeData({
      rooms: timetables.flatMap(({ rooms }) => rooms),
      slots: timetables.flatMap(({ slots }) => slots),
      coverage: [],
    });
    const count = (value) => value.toLocaleString('zh-CN');
    const summary = [
      `第 1 教学周周一为 ${weekOne}`,
      `${files.length} 份 Excel，共 ${count(counts.sourceRows)} 条教学班记录`,
      `${count(timetable.slots.length)} 条去重后的排课`,
      counts.blankRows && `${count(counts.blankRows)} 条记录的排课栏为空`,
      counts.segmentsWithoutRoom && `${count(counts.segmentsWithoutRoom)} 段没有可识别的校内教室`,
      counts.unparsedSegments && `${count(counts.unparsedSegments)} 段安排无法识别`,
      counts.excludedSlots && `${lastDate} 后补调课另行通知，已省略常规推算`,
    ].filter(Boolean).join(' · ');
    return { timetable, weekOne, summary };
  }

  const importDrop = $('import-drop');
  importDrop.addEventListener('dragover', (event) => {
    if (!Array.from(event.dataTransfer.types).includes('Files')) return;
    event.preventDefault();
    if (!importSubmit.disabled) importDrop.classList.add('drag-active');
  });
  importDrop.addEventListener('dragleave', (event) => {
    if (!importDrop.contains(event.relatedTarget)) importDrop.classList.remove('drag-active');
  });
  importDrop.addEventListener('drop', (event) => {
    event.preventDefault();
    importDrop.classList.remove('drag-active');
    if (importSubmit.disabled || !event.dataTransfer.files.length) return;
    importFile.files = event.dataTransfer.files;
    updateImportFields();
  });
  importFile.addEventListener('change', updateImportFields);

  $('open-import').disabled = !schedule;
  $('open-import').addEventListener('click', () => {
    importAttempt += 1;
    importFile.disabled = false;
    importSubmit.disabled = false;
    importForm.reset();
    importWeek.value = academicImport?.weekOne || clockSource?.weekOne || '';
    updateImportFields();
    dialog.showModal();
  });
  importForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const files = Array.from(importFile.files);
    if (!files.length || importSubmit.disabled) return;
    const attempt = ++importAttempt;
    const weekOne = importWeek.value;
    importSubmit.disabled = true;
    importFile.disabled = true;
    importWeek.disabled = true;
    importError.hidden = true;
    try {
      const [file] = files;
      let imported, parsedAcademic;
      if (files.every(isExcel)) {
        parsedAcademic = await readAcademicExport(files, weekOne);
        imported = parsedAcademic.timetable;
      } else if (files.length > 1) {
        throw new Error('合并导入仅支持同一学期的教务 Excel。CSV 或 JSON 请单独选择。');
      } else if (/\.csv$/i.test(file.name)) {
        imported = schedule.parseCsv(await file.text());
      } else if (/\.json$/i.test(file.name)) {
        imported = schedule.normalizeData(JSON.parse((await file.text()).replace(/^\uFEFF/, '')));
      } else {
        throw new Error('请选择教务 Excel（.xlsx）、CSV 或 JSON 文件。');
      }
      if (imported.rooms.length === 0) throw new Error('文件没有可查询的房间。');
      if (!dialog.open || attempt !== importAttempt) return;
      const label = parsedAcademic ? '教务 Excel（本地）' : '本地导入';
      setData(imported, '已导入本地文件。', `${label} · ${imported.rooms.length} 处教室及教学场地`, parsedAcademic);
      dialog.close();
    } catch (error) {
      if (!dialog.open || attempt !== importAttempt) return;
      importError.textContent = error instanceof SyntaxError ? 'JSON 格式有误，请检查后重试。' : error.message;
      importError.hidden = false;
    } finally {
      if (attempt === importAttempt) {
        importFile.disabled = false;
        importSubmit.disabled = false;
        importWeek.disabled = $('academic-week').hidden;
      }
    }
  });
  $('reset-schedule').addEventListener('click', () => {
    importAttempt += 1;
    setData(emptyData, '已清除导入的课表。', initialDataLabel);
    dialog.close();
  });
  if (clockSource) {
    const source = element('p');
    source.append(`主校区 ${clockFirstDate} 至 ${clockLastDate} 的快捷查询使用北京时间。节次于 ${clockSource.verifiedOn} 核对，查询只使用你导入的课表。 `,
      externalLink('https://jw.suat-sz.edu.cn/', '教务系统 · 我的课表'));
    $('schedule-details').append(source);
    $('schedule-notes').hidden = false;
  }
  setData(emptyData, '', initialDataLabel);

  const directory = globalThis.CampusDirectory;
  const directoryForm = $('facility-query');
  const directoryControls = {
    category: $('category'), campus: $('directory-campus'), college: $('directory-college'),
    purpose: $('directory-purpose'), people: $('directory-people'), date: $('directory-date'),
    time: $('directory-time'),
  };
  const typeLabels = {
    meeting: '书院会议室', multipurpose: '多功能厅／房', lecture: '演讲厅', activity: '活动室',
    discussion: '图书馆讨论间', study: '自习空间',
  };
  const bookingLabels = {
    online: '官方网页预约', wechat: '微信小程序预约', unconfirmed: '预约方式待确认',
    planned: '改造公示 · 开放待核实', 'walk-in': '现场使用',
  };
  const bookingOrder = { online: 0, wechat: 0, 'walk-in': 1, unconfirmed: 2, planned: 3 };
  const copyDialog = $('facility-copy-dialog');
  const copyField = $('facility-copy-text');
  const copyStatus = $('facility-copy-status');
  const campuses = uniqueSorted(catalog.spaces.map((space) => space.campus));
  replaceOptions(directoryControls.campus, [['all', '所有校区'], ...campuses.map((campus) => [campus, campus])], 'all');
  if (catalog.verifiedOn) $('facility-source').textContent = `场地来源、预约入口和使用限制 · 最近核对 ${catalog.verifiedOn}`;

  function directoryCriteria() {
    const fields = Object.entries(directoryControls).map(([name, input]) => [name, input.value]);
    return directory.readQuery(new URLSearchParams(fields));
  }

  function openCopyDialog(title, note, value, editable = false) {
    $('facility-copy-title').textContent = title;
    $('facility-copy-note').textContent = note;
    copyStatus.textContent = '';
    copyField.value = value;
    copyField.readOnly = !editable;
    copyDialog.showModal();
    copyField.focus();
    if (!editable) copyField.select();
  }

  function shareDirectory() {
    if (!directoryForm.reportValidity()) return;
    const criteria = directoryCriteria();
    if (location.protocol === 'https:' || (location.protocol === 'http:'
      && !['localhost', '127.0.0.1', '[::1]'].includes(location.hostname))) {
      openCopyDialog('分享查询条件', '对方打开链接会看到相同的查询条件。', directory.shareUrl(location.href, criteria));
      return;
    }
    const selections = ['category', 'campus', 'college', 'purpose']
      .filter((key) => criteria[key] !== 'all')
      .map((key) => directoryControls[key].selectedOptions[0].textContent);
    const parts = [
      ...selections, criteria.people && `${criteria.people} 人`,
      [criteria.date, criteria.time].filter(Boolean).join(' '),
    ].filter(Boolean);
    openCopyDialog('分享查询条件', '这是本机预览。复制查询条件给同学，公开部署后可以分享带筛选条件的网址。',
      `深理工场地查询 · ${parts.join(' · ') || '全部场地'}`);
  }

  function renderDirectory() {
    const criteria = directoryCriteria();
    const filtered = directory.filterSpaces(catalog.spaces, criteria).sort((a, b) => (
      (bookingOrder[a.status] ?? 2) - (bookingOrder[b.status] ?? 2)
    ));
    const fragment = document.createDocumentFragment();
    for (const space of filtered) {
      const card = element('article', undefined, 'facility-card');
      card.dataset.type = space.type;
      const status = space.status || (space.bookingUrl ? 'online' : 'unconfirmed');
      card.dataset.status = status;
      const heading = element('header');
      heading.append(element('span', typeLabels[space.type], 'facility-type'), element('h3', space.name));
      const site = element('p', [...new Set([space.campus, space.college, space.building].filter(Boolean))].join(' · '),
        'facility-location');
      const meta = element('p', [bookingLabels[status], space.capacity ? `可容纳 ${space.capacity} 人` : '容量待确认']
        .filter(Boolean).join(' · '), 'facility-meta');
      const description = element('p', space.description, 'facility-description');
      if (space.bookingNote) description.append(element('span', space.bookingNote, 'facility-booking-note'));
      if (space.wechatPath) description.append(element('span', space.wechatPath, 'facility-booking-note'));
      const actions = element('div', undefined, 'facility-actions');
      if (space.bookingUrl) {
        actions.append(externalLink(space.bookingUrl, space.bookingLabel || '查看官方预约', 'button primary'));
      } else if (space.wechatPath) {
        const howToBook = element('button', '复制微信预约路径', 'button secondary');
        howToBook.type = 'button';
        howToBook.addEventListener('click', () => openCopyDialog('微信预约路径',
          '请在微信按下方步骤打开场地，并查看可选时段。', space.wechatPath));
        actions.append(howToBook);
      }
      const sources = element('div', undefined, 'facility-source-links');
      if (space.sourceUrl) sources.append(externalLink(space.sourceUrl, space.sourceLabel || '查看官方说明'));
      const checkedOn = space.verifiedOn || catalog.verifiedOn;
      if (checkedOn) sources.append(element('span', [space.verificationLabel, `${checkedOn} 核对`].filter(Boolean).join(' · ')));
      const report = element('button', '信息有误', 'facility-report');
      report.type = 'button';
      report.setAttribute('aria-label', `反馈${space.name}的信息`);
      report.addEventListener('click', () => openCopyDialog('反馈场地信息',
        '补充正确内容后，复制给项目维护者。这个页面没有自动发送反馈。',
        [`场地：${space.name}`, space.campus && `校区：${space.campus}`, '需要更正的内容：', '可核对的来源或发现时间：']
          .filter(Boolean).join('\n'), true));
      sources.append(report);
      card.append(heading, site, meta, description, actions, sources);
      fragment.append(card);
    }
    $('facility-results').replaceChildren(fragment);
    const empty = criteria.people
      ? '没有已知容量符合条件的场地。清除人数条件可查看容量待确认的场地。'
      : '当前筛选没有匹配场地，可以调整书院、类型或用途。';
    $('facility-feedback').textContent = filtered.length ? `找到 ${filtered.length} 处场地` : empty;
  }

  const savedCriteria = directory.readQuery(location.search);
  for (const [key, input] of Object.entries(directoryControls)) {
    const value = savedCriteria[key];
    if (input.tagName !== 'SELECT' || [...input.options].some((option) => option.value === value)) {
      input.value = value ?? '';
    }
  }
  directoryForm.addEventListener('submit', (event) => event.preventDefault());
  directoryForm.addEventListener('input', renderDirectory);
  directoryForm.addEventListener('reset', () => {
    const url = new URL(location.href);
    for (const key of Object.keys(directoryControls)) {
      if (url.searchParams.has(key)) url.searchParams.delete(key);
    }
    if (url.href !== location.href) history.replaceState(history.state, '', url);
    requestAnimationFrame(renderDirectory);
  });
  $('facility-share').addEventListener('click', shareDirectory);
  $('facility-copy-button').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(copyField.value);
      copyStatus.textContent = '已复制。';
    } catch {
      copyField.focus();
      copyField.select();
      copyStatus.textContent = '请按 Ctrl+C，或长按选中的文字进行复制。';
    }
  });
  renderDirectory();
})();
