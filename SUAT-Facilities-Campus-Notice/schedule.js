(() => {
  'use strict';

  const csvColumns = ['kind', 'campus', 'building', 'room', 'date', 'start', 'end', 'from', 'to'];
  const names = new Intl.Collator('zh-CN', { numeric: true });

  function requiredName(value, label) {
    if (typeof value !== 'string' || !value.trim()) throw new Error(`缺少${label}`);
    return value.trim();
  }

  function calendarDate(value) {
    const label = '日期须为有效的 YYYY-MM-DD';
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error(label);
    const day = new Date(`${value}T00:00:00Z`);
    if (!Number.isFinite(day.valueOf()) || day.toISOString().slice(0, 10) !== value) throw new Error(label);
    return value;
  }

  function period(value) {
    const number = typeof value === 'string' && /^\d{1,2}$/.test(value) ? Number(value) : value;
    if (!Number.isInteger(number) || number < 1 || number > 12) throw new Error('节次须为 1–12 的整数');
    return number;
  }

  function place(record) {
    return {
      campus: requiredName(record?.campus, '校区'),
      building: requiredName(record?.building, '楼栋'),
    };
  }

  function roomRecord(record) {
    return { ...place(record), room: requiredName(record?.room, '房间号') };
  }

  function periods(record) {
    const start = period(record.start);
    const end = period(record.end);
    if (start > end) throw new Error('开始节次不能晚于结束节次');
    return { start, end };
  }

  function slotRecord(record) {
    return { ...roomRecord(record), date: calendarDate(record.date), ...periods(record) };
  }

  function coverageRecord(record) {
    const location = place(record);
    const from = calendarDate(record.from);
    const to = calendarDate(record.to);
    if (from > to) throw new Error('覆盖开始日期不能晚于结束日期');
    return { ...location, from, to };
  }

  function checkedRows(data, field, label, read) {
    if (data[field] === undefined) return [];
    if (!Array.isArray(data[field])) throw new Error(`${label}必须是记录列表`);
    return data[field].map((value, index) => {
      try {
        return read(value);
      } catch (error) {
        throw new Error(`${label}第 ${index + 1} 条：${error.message}`);
      }
    });
  }

  function distinct(records) {
    return [...new Map(records.map(record => [JSON.stringify(record), record])).values()];
  }

  function compare(a, b) {
    return names.compare(a, b) || (a < b ? -1 : Number(a > b));
  }

  function comparePlace(a, b) {
    return compare(a.campus, b.campus) || compare(a.building, b.building);
  }

  function compareRoom(a, b) {
    return comparePlace(a, b) || compare(a.room, b.room);
  }

  function normalizeData(data) {
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('排课文件应包含数据对象');
    if (!['rooms', 'slots', 'coverage'].some(field => Object.hasOwn(data, field))) {
      throw new Error('排课文件应包含 rooms、slots 或 coverage 字段');
    }

    const rooms = checkedRows(data, 'rooms', '房间', roomRecord);
    const slots = distinct(checkedRows(data, 'slots', '排课', slotRecord));
    const coverage = distinct(checkedRows(data, 'coverage', '覆盖范围', coverageRecord));

    return {
      rooms: distinct([...rooms, ...slots.map(roomRecord)]).sort(compareRoom),
      slots: slots.sort((a, b) => compareRoom(a, b) || compare(a.date, b.date) || a.start - b.start || a.end - b.end),
      coverage: coverage.sort((a, b) => comparePlace(a, b) || compare(a.from, b.from) || compare(a.to, b.to)),
    };
  }

  function tokenizedCsv(text) {
    if (typeof text !== 'string') throw new Error('CSV 内容必须是文本');
    const input = text.replace(/^\uFEFF/, '');
    const rows = [];
    let row = [];
    let value = '';
    let inQuotes = false;
    let closedQuote = false;

    function endField() {
      row.push(value);
      value = '';
      closedQuote = false;
    }

    for (let index = 0; index < input.length; index += 1) {
      const character = input[index];
      if (inQuotes) {
        if (character !== '"') {
          value += character;
        } else if (input[index + 1] === '"') {
          value += '"';
          index += 1;
        } else {
          inQuotes = false;
          closedQuote = true;
        }
        continue;
      }

      if (character === ',' || character === '\r' || character === '\n') {
        endField();
        if (character !== ',') {
          rows.push(row);
          row = [];
          if (character === '\r' && input[index + 1] === '\n') index += 1;
        }
      } else if (closedQuote) {
        throw new Error(`CSV 第 ${rows.length + 1} 条记录的引号之后应为分隔符`);
      } else if (character === '"') {
        if (value) throw new Error(`CSV 第 ${rows.length + 1} 条记录的引号位置无效`);
        inQuotes = true;
      } else {
        value += character;
      }
    }

    if (inQuotes) throw new Error(`CSV 第 ${rows.length + 1} 条记录的引号未闭合`);
    if (row.length || value || closedQuote) {
      endField();
      rows.push(row);
    }
    return rows;
  }

  function parseCsv(text) {
    const [header, ...rows] = tokenizedCsv(text);
    if (!header || header.length !== csvColumns.length || !csvColumns.every((field, index) => field === header[index])) {
      throw new Error(`CSV 表头应为 ${csvColumns.join(',')}`);
    }

    const data = { rooms: [], slots: [], coverage: [] };
    const fieldsByKind = new Map([['room', 'rooms'], ['slot', 'slots'], ['coverage', 'coverage']]);
    rows.forEach((values, index) => {
      if (values.every(value => !value.trim())) return;
      const recordNumber = index + 2;
      if (values.length !== csvColumns.length) throw new Error(`CSV 第 ${recordNumber} 条记录应有 ${csvColumns.length} 列`);
      const [kind, campus, building, room, date, start, end, from, to] = values.map(value => value.trim());
      const field = fieldsByKind.get(kind);
      if (!field) throw new Error(`CSV 第 ${recordNumber} 条记录的 kind 应为 room、slot 或 coverage`);
      data[field].push({ campus, building, room, date, start, end, from, to });
    });
    return normalizeData(data);
  }

  function queryRooms(data, options) {
    const { campus, building } = place(options);
    const date = calendarDate(options.date);
    const { start, end } = periods(options);
    const normalized = normalizeData(data);
    const samePlace = entry => entry.campus === campus && entry.building === building;
    const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
    const weekend = weekday === 0 || weekday === 6;
    const complete = normalized.coverage.some(entry => samePlace(entry) && entry.from <= date && date <= entry.to
      && (!weekend || (entry.from === date && entry.to === date)));

    const matches = new Map();
    for (const slot of normalized.slots) {
      if (samePlace(slot) && slot.date === date && slot.start <= end && start <= slot.end) {
        if (!matches.has(slot.room)) matches.set(slot.room, []);
        matches.get(slot.room).push(slot);
      }
    }

    return normalized.rooms.filter(samePlace).map(({ room }) => {
      const slots = matches.get(room) || [];
      const status = slots.length ? 'occupied' : complete ? 'unlisted' : 'unknown';
      return { room, status, slots };
    });
  }

  globalThis.CampusSchedule = Object.freeze({ parseCsv, normalizeData, queryRooms });
})();
