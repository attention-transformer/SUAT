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
  const dialog = $('import-dialog');
  const importForm = $('import-form');
  const importError = $('import-error');

  const statusLabels = {
    occupied: '有排课',
    unlisted: '未查询到排课',
    unknown: '数据不足',
  };
  const statusOrder = { unlisted: 0, occupied: 1, unknown: 2 };
  const typeLabels = { meeting: '书院会议室', discussion: '图书馆讨论间', study: '自习空间' };
  const roomSort = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' });
  const emptyData = { rooms: [], slots: [], coverage: [] };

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

  function todayInChina() {
    const parts = new Intl.DateTimeFormat('en-GB', {
      year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'Asia/Shanghai',
    }).formatToParts(new Date());
    const pick = (key) => parts.find((part) => part.type === key).value;
    return `${pick('year')}-${pick('month')}-${pick('day')}`;
  }

  const emptyDataLabel = '导入本地课表后，按日期与节次查询。';
  let data = emptyData;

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

  function showQuery(message = '') {
    results.replaceChildren();
    resultTable.hidden = true;
    if (data.rooms.length === 0 || !schedule) {
      feedback.textContent = message || '可以先下载示例，或从下方设施目录进入官方预约。';
      return;
    }

    const filters = {
      campus: campusSelect.value,
      date: dateInput.value,
      start: Number(startSelect.value),
      end: Number(endSelect.value),
    };
    const buildings = buildingSelect.value === '*' ? buildingNames() : [buildingSelect.value];
    let found;
    try {
      found = buildings.flatMap((building) => schedule.queryRooms(data, { ...filters, building })
        .map((room) => ({ ...room, building })));
    } catch (error) {
      feedback.textContent = error.message;
      return;
    }
    found.sort((a, b) => statusOrder[a.status] - statusOrder[b.status]
      || roomSort.compare(a.building, b.building) || roomSort.compare(a.room, b.room));

    const fragment = document.createDocumentFragment();
    for (const record of found) {
      const tr = element('tr');
      const name = element('th', record.room);
      name.scope = 'row';
      if (buildings.length > 1) name.append(element('div', record.building, 'room-building'));
      const status = element('td');
      status.append(element('span', statusLabels[record.status], `tag tag-${record.status}`));
      const periods = [...new Set(record.slots.map(({ start, end }) => (
        start === end ? `第 ${start} 节` : `第 ${start}–${end} 节`
      )))].join('、');
      tr.append(name, status, element('td', periods || '—'));
      fragment.append(tr);
    }
    results.replaceChildren(fragment);
    resultTable.hidden = found.length === 0;
    const scope = buildingSelect.value === '*' ? '所有楼栋' : buildingSelect.value;
    const periodText = filters.start === filters.end ? `第 ${filters.start} 节` : `第 ${filters.start}–${filters.end} 节`;
    const known = found.filter(({ status }) => status === 'occupied').length;
    const countText = `${filters.date} · ${scope} · ${periodText} · ${found.length} 处场地，${known} 处查到排课。`;
    feedback.textContent = message ? `${message} ${countText}` : countText;
  }

  function setData(nextData, message, label) {
    data = nextData;
    $('schedule-source').textContent = label;
    $('reset-schedule').hidden = data === emptyData;
    syncQueryInputs();
    showQuery(message);
  }

  dateInput.value = todayInChina();
  const periodOptions = Array.from({ length: 12 }, (_, i) => [String(i + 1), `第 ${i + 1} 节`]);
  replaceOptions(startSelect, periodOptions, '3');
  replaceOptions(endSelect, periodOptions, '4');
  $('query-form').addEventListener('submit', (event) => {
    event.preventDefault();
    showQuery();
  });
  startSelect.addEventListener('change', validatePeriods);
  endSelect.addEventListener('change', validatePeriods);
  campusSelect.addEventListener('change', syncBuildings);

  $('open-import').disabled = !schedule;
  $('open-import').addEventListener('click', () => {
    importForm.reset();
    importError.hidden = true;
    dialog.showModal();
  });
  importForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const file = $('import-file').files[0];
    if (!file) return;
    const submit = $('import-submit');
    submit.disabled = true;
    importError.hidden = true;
    try {
      const content = await file.text();
      let imported;
      if (/\.csv$/i.test(file.name)) imported = schedule.parseCsv(content);
      else if (/\.json$/i.test(file.name)) imported = schedule.normalizeData(JSON.parse(content.replace(/^\uFEFF/, '')));
      else throw new Error('请选择 CSV 或 JSON 文件。');
      if (imported.rooms.length === 0) throw new Error('文件没有可查询的房间。');
      if (!dialog.open) return;
      setData(imported, '已导入本地文件。', `本地导入 · ${imported.rooms.length} 间教室`);
      dialog.close();
    } catch (error) {
      importError.textContent = error instanceof SyntaxError ? 'JSON 格式有误，请检查后重试。' : error.message;
      importError.hidden = false;
    } finally {
      submit.disabled = false;
    }
  });
  $('reset-schedule').addEventListener('click', () => {
    setData(emptyData, '已清除导入的课表。', emptyDataLabel);
    dialog.close();
  });
  setData(emptyData, '', emptyDataLabel);

  const category = $('category');
  const directoryCampus = $('directory-campus');
  const campuses = uniqueSorted(catalog.spaces.map((space) => space.campus));
  replaceOptions(directoryCampus, [['all', '所有校区'], ...campuses.map((campus) => [campus, campus])], 'all');
  if (catalog.verifiedOn) $('facility-source').textContent = `公开设施说明和预约入口 · ${catalog.verifiedOn} 核对`;

  function renderDirectory() {
    const filtered = catalog.spaces.filter((space) => (category.value === 'all' || space.type === category.value)
      && (directoryCampus.value === 'all' || space.campus === directoryCampus.value));
    const fragment = document.createDocumentFragment();
    for (const space of filtered) {
      const card = element('article', undefined, 'facility-card');
      card.dataset.type = space.type;
      const heading = element('header');
      heading.append(element('span', typeLabels[space.type], 'facility-type'), element('h3', space.name));
      const site = element('p', [space.campus, space.building].filter(Boolean).join(' · '), 'facility-location');
      const description = element('p', space.description, 'facility-description');
      const actions = element('div', undefined, 'facility-actions');
      if (space.bookingUrl) actions.append(externalLink(space.bookingUrl, '进入预约系统', 'button primary'));
      actions.append(externalLink(space.sourceUrl, space.sourceLabel || '查看官方说明'));
      card.append(heading, site, description, actions);
      fragment.append(card);
    }
    $('facility-results').replaceChildren(fragment);
    $('facility-feedback').textContent = filtered.length ? `${filtered.length} 处设施` : '当前筛选下没有已核实的设施。';
  }

  category.addEventListener('change', renderDirectory);
  directoryCampus.addEventListener('change', renderDirectory);
  renderDirectory();
})();
