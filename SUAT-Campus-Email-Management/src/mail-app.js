(() => {
  'use strict';

  const $ = id => document.getElementById(id);
  const { classify, groups, subjects, topics, typesFor } = CampusClassify;
  const { parseFiles, identity, normalizeJson, normalizeLinks, normalizePosters } = CampusImport;
  const { analyze, currentBody, isDueSoon, isOpen, isRegistrationUnavailable, calendarFile } = CampusNotices;
  const seed = JSON.parse($('seed').textContent);
  const localPage = location.protocol === 'file:' || ['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname);
  const initialMessages = localPage ? (seed.demo ? [] : seed.messages) : (seed.demo ? seed.messages : []);
  const initialSize = initialMessages.length;
  const pageSize = 24;
  const reviewGroup = '其他与待确认';
  const state = { group: '', sender: '', type: '', discipline: '', topic: '', when: '', mode: 'all', query: '', sort: 'new', page: 1, active: null };
  const statusLabels = { cancelled: '已取消', rescheduled: '已改期', full: '名额已满', closed: '已截止', open: '报名中' };
  const demoNow = new Date('2026-12-05T09:00:00+08:00');
  const browseTime = () => localPage ? new Date() : demoNow;
  const icons = {
    mail: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m4 7 8 6 8-6"/>',
    inbox: '<path d="M4 4h16l2 10v5a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1v-5l2-10z"/><path d="M2 14h6l2 3h4l2-3h6"/>',
    academy: '<path d="m2 9 10-5 10 5-10 5-10-5zm4 3v5c3 3 9 3 12 0v-5m4-3v7"/>',
    library: '<path d="M2 5h6c2 0 4 1 4 3v13c0-2-2-3-4-3H2zm20 0h-6c-2 0-4 1-4 3v13c0-2 2-3 4-3h6z"/>',
    people: '<circle cx="9" cy="8" r="3"/><path d="M3 20v-2c0-3 2-4 6-4s6 1 6 4v2m1-15a3 3 0 0 1 0 6m1 3c3 0 4 2 4 4v2"/>',
    school: '<path d="M3 21h18M5 21V10l7-6 7 6v11M9 21v-6h6v6m-3-10h.01"/>',
    person: '<circle cx="12" cy="8" r="4"/><path d="M4 21v-2c0-4 4-5 8-5s8 1 8 5v2"/>',
    gear: '<path d="M10 3h4l1 3 3 1 3 3v4l-3 1-1 3-3 3h-4l-1-3-3-1-3-3v-4l3-1 1-3z"/><circle cx="12" cy="12" r="3"/>',
    folder: '<path d="M3 5h6l2 2h10v12H3z"/>',
    lock: '<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3m-4 4v3"/>',
    plus: '<path d="M4 12h16m-8-8v16"/>',
    search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/>',
    close: '<path d="m6 6 12 12M18 6 6 18"/>',
    upload: '<path d="M4 17v4h16v-4M12 16V3M7 8l5-5 5 5"/>',
  };
  const groupIcons = ['academy', 'library', 'people', 'school', 'person', 'gear', 'folder'];
  const dateOptions = { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' };
  const shortDate = new Intl.DateTimeFormat('zh-CN', dateOptions);
  const longDate = new Intl.DateTimeFormat('zh-CN', { ...dateOptions, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const number = new Intl.NumberFormat('zh-CN');
  const text = value => typeof value === 'string' ? value : '';
  const searchText = value => text(value).normalize('NFKC').toLocaleLowerCase('zh-CN');
  const displaySender = row => row.senderName || row.senderEmail || '未知发件人';

  let db;
  let storageWarning = '';
  let lastImport = '';
  let archiveBusy = false;
  let rows = new Map(initialMessages.map(row => [identity(row), row]));
  let senderRules = Object.create(null);
  let catalog = [];

  $('advanced-filters').open = !matchMedia('(max-width: 690px)').matches;

  function make(tag, className, content) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (content !== undefined) element.textContent = content;
    return element;
  }

  function setIcon(element, name) {
    const svg = make('span');
    svg.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${icons[name]}</svg>`;
    element.append(svg.firstElementChild);
  }

  for (const element of document.querySelectorAll('[data-icon]')) setIcon(element, element.dataset.icon);

  function option(value, label = value) {
    const el = make('option', '', label);
    el.value = value;
    return el;
  }

  function fillSelect(select, choices, current) {
    select.replaceChildren(...choices.map(choice => Array.isArray(choice) ? option(...choice) : option(choice)));
    select.value = current;
    if (select.selectedIndex < 0) select.selectedIndex = 0;
    return select.value;
  }

  function formatDate(date, formatter) {
    const value = Date.parse(date);
    return Number.isFinite(value) ? formatter.format(value) : '';
  }

  function getDatabase() {
    return new Promise((resolve, reject) => {
      let blocked = false;
      const request = indexedDB.open('campus-mail-archive-v1', 2);
      request.onupgradeneeded = event => {
        if (event.oldVersion < 1) {
          request.result.createObjectStore('messages');
          request.result.createObjectStore('senders');
        }
        request.result.createObjectStore('settings');
      };
      request.onsuccess = () => {
        const connection = request.result;
        if (blocked) {
          connection.close();
          return;
        }
        connection.onversionchange = () => {
          connection.close();
          db = null;
          storageWarning = '本机档案已更新，请刷新页面再保存。';
          showFilters();
        };
        resolve(connection);
      };
      request.onerror = () => reject(request.error);
      request.onblocked = () => {
        blocked = true;
        reject(new Error('档案已被另一窗口锁定'));
      };
    });
  }

  function readStore(name) {
    return new Promise((resolve, reject) => {
      if (!db) return resolve([]);
      const request = db.transaction(name).objectStore(name).getAll();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  function save(records, rule) {
    if (!db) return Promise.resolve(false);
    return new Promise((resolve, reject) => {
      const tx = db.transaction(['messages', 'senders'], 'readwrite');
      const store = tx.objectStore('messages');
      for (const [key, row] of records) store.put(row, key);
      if (rule) tx.objectStore('senders').put(rule, rule.key);
      tx.oncomplete = () => resolve(true);
      tx.onabort = () => reject(tx.error || new Error('本地保存未完成'));
    });
  }

  function saveBatch(records, rules, importedAt) {
    const items = [];
    const appliedRules = [];
    let recordedImport = importedAt;
    if (!db) {
      for (const [key, incoming] of records) {
        const old = rows.get(key);
        const row = combineMail(old, incoming);
        items.push({key, row, added: !old, changed: row !== old});
      }
      for (const rule of rules) if (!Object.hasOwn(senderRules, rule.key)) appliedRules.push(rule);
      return Promise.resolve({items, appliedRules, recordedImport, persisted: false});
    }
    return new Promise((resolve, reject) => {
      const tx = db.transaction(['messages', 'senders', 'settings'], 'readwrite');
      const mailbox = tx.objectStore('messages');
      const senders = tx.objectStore('senders');
      for (const [key, incoming] of records) {
        const lookup = mailbox.get(key);
        lookup.onsuccess = () => {
          const old = lookup.result || rows.get(key);
          const row = combineMail(old, incoming);
          if (row !== old) mailbox.put(row, key);
          items.push({key, row, added: !old, changed: row !== old});
        };
      }
      for (const rule of rules) {
        const lookup = senders.get(rule.key);
        lookup.onsuccess = () => {
          if (!lookup.result) senders.put(rule, rule.key);
          appliedRules.push(lookup.result || rule);
        };
      }
      if (importedAt) {
        const settings = tx.objectStore('settings');
        const lookup = settings.get('lastImport');
        lookup.onsuccess = () => {
          recordedImport = [lookup.result, importedAt].filter(Boolean).sort().at(-1);
          settings.put(recordedImport, 'lastImport');
        };
      }
      tx.oncomplete = () => resolve({items, appliedRules, recordedImport, persisted: true});
      tx.onabort = () => reject(tx.error || new Error('本地保存未完成'));
    });
  }

  function rebuild() {
    const inferred = new Map();
    for (const row of rows.values()) {
      const result = classify(row);
      if (!inferred.has(result.senderKey)) inferred.set(result.senderKey, new Map());
      const votes = inferred.get(result.senderKey);
      const group = result.senderGroup;
      if (group === reviewGroup) continue;
      const weight = group === '个人发件人' ? 1 : 20;
      votes.set(group, (votes.get(group) || 0) + weight);
    }
    const effective = Object.create(null);
    for (const [sender, votes] of inferred) {
      if (votes.size) effective[sender] = [...votes].sort((a, b) => b[1] - a[1])[0][0];
    }
    Object.assign(effective, senderRules);
    catalog = [...rows].map(([key, row]) => {
      const result = classify(row, effective);
      const override = row.userType;
      if (typesFor(result.senderGroup).includes(override)) {
        result.type = override;
        if (override !== '讲座') result.disciplines = [];
        else if (Array.isArray(row.userDisciplines) && row.userDisciplines.length) result.disciplines = row.userDisciplines;
        else if (!result.disciplines.length) result.disciplines = ['待确认'];
      }
      result.needsReview = result.senderGroup === reviewGroup || result.disciplines.includes('待确认');
      const datetime = Date.parse(row.date);
      const notice = analyze(row);
      return { ...row, ...result, key, datetime, notice, searchIndex: searchText([
        row.subject,row.senderName,row.senderEmail,row.body,row.folder,result.type,result.senderGroup,
        ...result.disciplines,...result.topics,...(row.attachments || []),
      ].join(' ')) };
    });
  }

  function showFilters() {
    const counts = new Map();
    for (const row of catalog) counts.set(row.senderGroup, (counts.get(row.senderGroup) || 0) + 1);
    const nav = $('groups');
    const focused = nav.contains(document.activeElement) ? document.activeElement.dataset.group : undefined;
    const makeNav = (name, value, icon, count) => {
      const btn = make('button', 'nav-item');
      btn.type = 'button';
      btn.dataset.group = value;
      btn.setAttribute('aria-pressed', String(state.group === value));
      setIcon(btn, icon);
      btn.append(make('span', '', name), make('span', 'count', number.format(count)));
      return btn;
    };
    nav.replaceChildren(makeNav('全部邮件', '', 'inbox', catalog.length), make('p','nav-label','按发件人分类'),
      ...groups.map((name, index) => makeNav(name, name, groupIcons[index], counts.get(name) || 0)));
    if (focused !== undefined) [...nav.querySelectorAll('button')].find(btn => btn.dataset.group === focused)?.focus({preventScroll:true});
    const scoped = state.group ? catalog.filter(row => row.senderGroup === state.group) : catalog;
    const senders = new Map();
    for (const row of scoped) {
      const current = senders.get(row.senderKey);
      if (current) {
        current.count++;
        if (!current.name && row.senderName) current.name = row.senderName;
      } else senders.set(row.senderKey, { name: row.senderName, email: row.senderEmail, count: 1 });
    }
    const senderChoices = [...senders].map(([key,{name,email,count}]) => [key, `${name && email && name !== email ? `${name} <${email}>` : name || email || '未知发件人'} · ${count}封`]);
    senderChoices.sort((a,b) => a[1].localeCompare(b[1], 'zh-CN'));
    state.sender = fillSelect($('sender'), [['','全部发件人'], ...senderChoices], state.sender);
    const types = new Set(state.group ? typesFor(state.group) : groups.flatMap(typesFor));
    state.type = fillSelect($('type'), [['','全部类型'], ...types], state.type);
    state.discipline = fillSelect($('discipline'), [['','全部学科'], ...subjects], state.discipline);
    state.topic = fillSelect($('topic'), [['','全部标签'], ...topics], state.topic);
    fillSelect($('mobile-group'), [['','所有发件人类别'], ...groups], state.group);
    $('catalog-heading').textContent = state.group || '全部邮件';
    $('current-section').textContent = state.group || '全部邮件';
    $('stat-all').textContent = number.format(catalog.length);
    $('stat-lecture').textContent = number.format(catalog.filter(row => row.type === '讲座').length);
    const added = catalog.length - initialSize;
    const coverage = localPage
      ? (!seed.demo && seed.note) || '从企业微信邮箱导入邮件，查看近期截止和活动安排。'
      : '通知为合成示例，日期以 2026 年 12 月 5 日为准。真实邮件在电脑上导入离线版。';
    $('coverage').textContent = [coverage, added > 0 ? `另在本机导入 ${number.format(added)} 封。` : '', storageWarning].filter(Boolean).join(' ');
    let newest = -Infinity;
    for (const row of catalog) if (Number.isFinite(row.datetime)) newest = Math.max(newest, row.datetime);
    const freshness = $('archive-meta');
    freshness.hidden = !localPage;
    freshness.textContent = localPage
      ? `上次导入 ${formatDate(lastImport,longDate) || '暂无记录'} · 最新邮件 ${newest === -Infinity ? '暂无记录' : longDate.format(newest)}`
      : '';
  }

  function mailTags(row) {
    const tags = make('span','tags');
    tags.append(make('span',`tag${row.type === '讲座' ? ' lecture' : ''}`,row.type));
    for (const label of row.disciplines) tags.append(make('span',`tag ${label === '待确认' ? 'review' : 'subject'}`,label));
    for (const label of row.topics) tags.append(make('span','tag topic',label));
    if (row.images?.length || row.posters?.length) tags.append(make('span','tag image-tag',row.type === '讲座' ? '有海报' : '有图片'));
    return tags;
  }

  function noticeDate(value) {
    if (!value) return '';
    return formatDate(value.dateOnly ? value.iso + 'T00:00:00+08:00' : value.iso, value.dateOnly ? shortDate : longDate);
  }

  function deadlineTime(notice) {
    const deadline = notice.deadline;
    if (!deadline) return Infinity;
    return Date.parse(deadline.dateOnly ? deadline.iso + 'T23:59:59.999+08:00' : deadline.iso);
  }

  function deadlineLabel(deadline) {
    return /报名|注册|登记|预约|signup|register/i.test(text(deadline?.evidence)) ? '报名截止' : '截止时间';
  }

  function noticeFacts(row, now, detailed = false) {
    const {deadline, registrationStart, event, location, status} = row.notice;
    const expired = deadlineTime(row.notice) <= now.valueOf();
    const startTime = registrationStart && Date.parse(registrationStart.dateOnly ? registrationStart.iso + 'T00:00:00+08:00' : registrationStart.iso);
    const statusName = status !== 'open' ? statusLabels[status] || '' : '';
    const displayStatus = statusName || (expired ? '已截止' : startTime > now.valueOf() ? '尚未开放' : isOpen(row.notice, now) ? '报名中' : '');
    const facts = [];
    if (displayStatus) {
      facts.push(make('span','notice-fact notice-status',displayStatus));
    }
    if (deadline) facts.push(make('span','notice-fact',deadlineLabel(deadline) + ' ' + noticeDate(deadline)));
    if (registrationStart && detailed) facts.push(make('span','notice-fact','报名开始 ' + noticeDate(registrationStart)));
    if (event && (!deadline || detailed)) facts.push(make('span','notice-fact','活动时间 ' + noticeDate(event)));
    if (location && detailed) facts.push(make('span','notice-fact','地点 ' + location));
    return facts;
  }

  function mailItem(row, words, now) {
    const item = make('button','mail-row');
    item.type = 'button';
    item.dataset.key = row.key;
    const mark = make('span','sender-mark',[...displaySender(row)][0] || '?');
    mark.setAttribute('aria-hidden','true');
    mark.dataset.kind = {'图书馆':'library','校团委':'league','个人发件人':'person'}[row.senderGroup] || '';
    const content = make('span','mail-details');
    const meta = make('span','mail-meta');
    meta.append(make('span','mail-sender',displaySender(row)),mailTags(row));
    const body = text(row.body).replace(/\s+/g, ' ');
    const normalizedBody = searchText(body);
    const matches = words.map(word => normalizedBody.indexOf(word)).filter(index => index >= 0);
    const start = normalizedBody.length === body.length && matches.length ? Math.max(0, Math.min(...matches) - 32) : 0;
    const snippet = body ? (start ? '…' : '') + body.slice(start, start + 190) : '此邮件没有可显示的文本正文';
    content.append(meta,make('span','mail-title',row.subject || '（无主题）'),make('span','mail-snippet',snippet));
    const facts = noticeFacts(row, now);
    if (facts.length) {
      const factRow = make('span','notice-facts');
      factRow.append(...facts);
      content.append(factRow);
    }
    const date = make('span','mail-time',formatDate(row.date,shortDate) || '日期未知');
    date.title = '发信日期';
    item.append(mark,content,date);
    return item;
  }

  function setMode(mode) {
    state.mode = mode;
    state.type = '';
    if (mode === 'other' || mode === 'all') state.discipline = '';
    $('type').value = state.type;
    $('discipline').value = state.discipline;
    renderResults(true);
  }

  function renderResults(reset = false) {
    if (reset) state.page = 1;
    const words = searchText(state.query).trim().split(/\s+/).filter(Boolean);
    const now = browseTime();
    const visible = catalog.filter(row => (!state.group || row.senderGroup === state.group)
      && (!state.sender || row.senderKey === state.sender)
      && (!state.type || row.type === state.type)
      && (!state.discipline || row.disciplines.includes(state.discipline))
      && (!state.topic || row.topics.includes(state.topic))
      && (state.mode !== 'lecture' || row.type === '讲座')
      && (state.mode !== 'other' || row.type !== '讲座')
      && (state.mode !== 'review' || row.needsReview)
      && (state.when !== 'due' || isDueSoon(row.notice, now))
      && (state.when !== 'open' || isOpen(row.notice, now))
      && words.every(word => row.searchIndex.includes(word)));
    const direction = state.sort === 'old' ? 1 : -1;
    const nextDeadline = ({notice}) => !isPastDeadline(notice, now) && !['cancelled','full','closed'].includes(notice.status)
      ? deadlineTime(notice) : Infinity;
    visible.sort((a,b) => (state.sort === 'deadline' && nextDeadline(a) - nextDeadline(b))
      || (Number.isFinite(b.datetime) - Number.isFinite(a.datetime))
      || direction * ((a.datetime || 0) - (b.datetime || 0))
      || text(a.subject).localeCompare(text(b.subject),'zh-CN'));
    const pages = Math.max(1,Math.ceil(visible.length / pageSize));
    state.page = Math.min(state.page,pages);
    const list = $('mail-list');
    $('result-count').textContent = `${number.format(visible.length)} 封邮件`;
    for (const btn of $('modes').querySelectorAll('button')) btn.setAttribute('aria-pressed',String(btn.dataset.mode === state.mode));
    for (const btn of $('notice-quick').querySelectorAll('button')) btn.setAttribute('aria-pressed',String(btn.dataset.when === state.when));
    const advancedCount = [state.group, state.sender, state.type, state.discipline, state.topic].filter(Boolean).length;
    $('advanced-summary').textContent = advancedCount ? '更多筛选（已选 ' + advancedCount + '）' : '更多筛选';
    list.setAttribute('aria-busy','false');
    if (visible.length) {
      const from = (state.page - 1) * pageSize;
      list.replaceChildren(...visible.slice(from,from + pageSize).map(row => mailItem(row, words, now)));
    } else {
      const empty = make('div','empty');
      setIcon(empty,catalog.length ? 'search' : 'mail');
      const title = catalog.length ? '没有符合条件的邮件' : localPage ? '还没有导入邮件' : '这里没有示例邮件';
      const label = catalog.length ? '清除搜索和筛选' : '选择邮件文件';
      empty.append(make('h3','',title),make('p','',catalog.length ? '可以调整报名时间、标签或搜索词。' : '支持 EML、MBOX 和 JSON 批量导入。'));
      const btn = make('button','button quiet',label);
      btn.type = 'button';
      btn.onclick = catalog.length ? resetFilters : openImport;
      if (catalog.length || localPage) empty.append(btn);
      list.replaceChildren(empty);
    }
    $('pagination').hidden = pages < 2;
    $('prev').disabled = state.page <= 1;
    $('next').disabled = state.page >= pages;
    $('page-count').textContent = `${state.page} / ${pages}`;
  }

  function resetFilters() {
    Object.assign(state,{group:'',sender:'',type:'',discipline:'',topic:'',when:'',mode:'all',query:''});
    $('query').value = '';
    showFilters();renderResults(true);
  }

  function selectGroup(group) {
    state.group = group;
    showFilters();renderResults(true);
  }

  function linkBody(container, body) {
    const nodes = [];
    let from = 0;
    for (const match of body.matchAll(/https?:\/\/[^\s<>"，。；）】》]+/gi)) {
      const href = match[0].replace(/[),.;]+$/u,'');
      if (!href) continue;
      nodes.push(document.createTextNode(body.slice(from,match.index)));
      const link = make('a','',href);
      link.href = href;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      nodes.push(link);
      from = match.index + href.length;
    }
    nodes.push(document.createTextNode(body.slice(from)));
    container.replaceChildren(...nodes);
  }

  function externalLink(label, href, className = '') {
    const link = make('a',className,label);
    link.href = href;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    return link;
  }

  function downloadFile(name, content, type) {
    const href = URL.createObjectURL(new Blob([content], {type}));
    const link = make('a');
    link.href = href;
    link.download = name;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(href), 1000);
  }

  function showNoticeActions(row) {
    const now = browseTime();
    const facts = $('reader-facts');
    facts.replaceChildren(...noticeFacts(row, now, true));
    facts.hidden = !facts.childElementCount;
    const {deadline, registrationStart, event} = row.notice;
    const evidence = $('reader-evidence');
    evidence.open = false;
    const lines = [registrationStart?.evidence, deadline?.evidence, event?.evidence].filter(Boolean);
    evidence.hidden = !lines.length;
    $('reader-evidence-text').replaceChildren(...[...new Set(lines)].map(line => make('p','',line)));
    const status = $('reader-action-status');
    status.hidden = true;
    status.textContent = '';

    const body = text(row.body);
    const unquotedBody = currentBody(body);
    const plainSignup = [...unquotedBody.matchAll(/(?:报名(?:链接|入口|表单)|注册(?:链接|入口))\s*[:：]?\s*(https?:\/\/[^\s<>，。；）】》]+)/gu)]
      .slice(0, 8).map(match => ({label:'报名链接',url:match[1].replace(/[),.;]+$/u,'')}));
    const links = normalizeLinks([...(row.links || []), ...plainSignup]);
    const unquotedLinks = body === unquotedBody ? links : normalizeLinks(plainSignup);
    const signup = unquotedLinks.find(link => /报名|注册|signup|register/i.test(link.label) && !/取消|退出|结果|名单|查看|规则/.test(link.label));
    const actions = $('reader-actions');
    actions.replaceChildren();
    if (signup && !isRegistrationUnavailable(row.notice, now)) {
      if (localPage) actions.append(externalLink('去报名',signup.url,'button primary'));
      else {
        const example = make('button','button primary','示例报名入口');
        example.type = 'button';
        example.onclick = () => {
          status.textContent = '这是演示通知，报名按钮仅供试用。';
          status.hidden = false;
        };
        actions.append(example);
      }
    }
    if (localPage) {
      for (const [field, label] of [['deadline',deadlineLabel(deadline)], ['event','活动时间']]) {
        const date = row.notice[field];
        const file = calendarFile(row,row.notice,field,now);
        if (!file) continue;
        const button = make('button','button quiet','添加' + label + '到日历');
        button.type = 'button';
        button.onclick = () => {
          const message = '请核对' + label + '（北京时间）' + noticeDate(date) + '\n' + (date.evidence || '');
          if (window.confirm(message)) downloadFile(label + '.ics', file, 'text/calendar;charset=utf-8');
        };
        actions.append(button);
      }
    }
    actions.hidden = !actions.childElementCount;
    const extra = $('reader-links');
    const extraLinks = localPage ? links.map(link => externalLink(link.label || link.url, link.url)) : [];
    extra.hidden = !extraLinks.length;
    extra.replaceChildren(...(extraLinks.length ? [make('strong','','邮件中的链接'),...extraLinks] : []));
  }

  function isPastDeadline(notice, now) {
    return deadlineTime(notice) <= now.valueOf();
  }

  function editTypeChanged() {
    $('edit-subjects').hidden = $('edit-type').value !== '讲座';
  }

  function showReader(key, reopen = false) {
    const row = catalog.find(entry => entry.key === key);
    if (!row) return;
    state.active = key;
    $('reader-subject').textContent = row.subject || '（无主题）';
    $('reader-tags').replaceChildren(make('span','tag',row.senderGroup),mailTags(row));
    $('reader-meta').textContent = [displaySender(row),row.senderName && row.senderName !== row.senderEmail ? row.senderEmail : '',formatDate(row.date,longDate) || '日期未知',row.folder].filter(Boolean).join(' · ');
    showNoticeActions(row);
    const original = $('reader-original');
    original.hidden = !/^mail-data\/originals\/[a-f\d]+\.eml$/.test(row.original || '');
    if (!original.hidden) {
      original.href = row.original;
      original.download = `${(row.subject || '邮件').replace(/[<>:"/\\|?*\u0000-\u001f]/g,' ').slice(0,90)}.eml`;
    } else original.removeAttribute('href');
    linkBody($('reader-body'),row.body || '此邮件没有可显示的文本正文。图片海报和附件请在学校邮箱原件中查看。');
    const gallery = $('reader-images');
    const pictures = (Array.isArray(row.images) ? row.images : [])
      .filter(image => /^[a-f\d]+\.(?:png|jpe?g|webp|gif)$/.test(image.file))
      .map(image => ({name:image.name,src:'mail-data/images/' + image.file,allowOpen:true}));
    if (localPage) pictures.push(...normalizePosters(row.posters).map(poster => ({
      name:poster.name, src:'data:' + poster.mime + ';base64,' + poster.base64,
    })));
    gallery.hidden = !pictures.length;
    gallery.replaceChildren(...pictures.map((picture,index) => {
      const figure = make('figure');
      const image = make('img');
      image.alt = picture.name || `邮件图片 ${index + 1}`;
      image.loading = 'lazy';
      image.src = picture.src;
      if (picture.allowOpen) {
        const link = externalLink('',picture.src);
        link.append(image);
        figure.append(link);
      } else figure.append(image);
      return figure;
    }));
    $('reader-attachments').hidden = !row.attachments?.length;
    $('reader-attachments').textContent = row.attachments?.length ? `附件名称 · ${row.attachments.join('、')}` : '';
    if (!localPage) {
      $('reader').showModal();
      $('reader').scrollTop = 0;
      return;
    }
    fillSelect($('edit-group'),groups,row.senderGroup);
    fillSelect($('edit-type'),typesFor(row.senderGroup),row.type);
    $('edit-subject-options').replaceChildren(...subjects.map(subject => {
      const label = make('label');
      const input = make('input');
      input.type = 'checkbox';
      input.value = subject;
      input.checked = row.disciplines.includes(subject);
      label.append(input,document.createTextNode(subject));
      return label;
    }));
    editTypeChanged();
    if (!reopen) {
      $('edit-details').open = false;
      $('edit-status').textContent = '';
      $('reader').showModal();
      $('reader').scrollTop = 0;
    }
  }

  function openImport() {
    if (!localPage) return;
    $('import-status').textContent = '';
    $('import-dialog').showModal();
  }

  function combineMail(old, incoming) {
    if (!old) return incoming;
    const extras = {};
    if (!old.links?.length && incoming.links?.length) extras.links = incoming.links;
    if (!old.posters?.length && !old.images?.length && incoming.posters?.length) extras.posters = incoming.posters;
    if (!old.userType && incoming.userType) {
      extras.userType = incoming.userType;
      extras.userDisciplines = incoming.userDisciplines;
    }
    return Object.keys(extras).length ? {...old, ...extras} : old;
  }

  function resolveBatch(incoming) {
    const batch = new Map();
    const known = new Map();
    const withoutId = new Map();
    const fingerprintOf = row => identity({...row, messageId:''});
    const remember = (row, key) => {
      const fingerprint = fingerprintOf(row);
      if (!known.has(fingerprint)) known.set(fingerprint, key);
      if (!row.messageId && !withoutId.has(fingerprint)) withoutId.set(fingerprint, key);
    };
    for (const [key,row] of rows) remember(row, key);
    for (const row of incoming) {
      const key = identity(row);
      const fingerprint = fingerprintOf(row);
      const target = rows.has(key) || batch.has(key) ? key
        : (row.messageId ? withoutId : known).get(fingerprint) || key;
      batch.set(target, combineMail(batch.get(target), row));
      remember(row, target);
    }
    return batch;
  }

  function applyBatch(result) {
    for (const item of result.items) rows.set(item.key, item.row);
    for (const rule of result.appliedRules) senderRules[rule.key] = rule.group;
    if (result.recordedImport > lastImport) lastImport = result.recordedImport;
    rebuild();showFilters();renderResults(true);
  }

  function setArchiveBusy(busy) {
    archiveBusy = busy;
    for (const id of ['import-files','import-folder','choose-folder','backup-archive','restore-archive','restore-file']) $(id).disabled = busy;
  }

  async function importFiles(files) {
    if (!localPage || !files.length || archiveBusy) return;
    const status = $('import-status');
    setArchiveBusy(true);
    status.textContent = `正在读取 ${files.length} 个文件…`;
    try {
      const result = await parseFiles(files);
      const batch = await saveBatch(resolveBatch(result.rows), [], result.rows.length ? new Date().toISOString() : '');
      applyBatch(batch);
      const added = batch.items.filter(item => item.added).length;
      const enriched = batch.items.filter(item => item.changed && !item.added).length;
      const skipped = result.rows.length - added - enriched;
      const messages = [`新增 ${added} 封，跳过 ${skipped} 封重复邮件。`];
      if (enriched) messages.push(`已为 ${enriched} 封旧邮件补充报名链接或海报。`);
      if (!batch.persisted && result.rows.length) messages.push('此浏览器无法访问本地存储，关闭页面后本次导入会清除。');
      if (result.errors.length) messages.push(...result.errors.slice(0,4),...(result.errors.length > 4 ? [`另有 ${result.errors.length - 4} 个文件未成功读取。`] : []));
      status.textContent = messages.join('\n');
    } catch {
      status.textContent = '导入未保存。请确认浏览器本地存储可用，并重试。';
    } finally {
      setArchiveBusy(false);
      $('import-files').value = '';
      $('import-folder').value = '';
    }
  }

  function exportArchive() {
    if (!localPage || archiveBusy) return;
    const archive = {
      format:'suat-campus-mail-archive', version:1, lastImport,
      messages:[...rows.values()].map(({original,images,...row}) => row),
      senders:Object.entries(senderRules).map(([key,group]) => ({key,group})),
    };
    downloadFile('SUAT-校园邮件档案备份.json',JSON.stringify(archive),'application/json;charset=utf-8');
    $('import-status').textContent = `已生成 ${archive.messages.length} 封邮件的本地备份。`;
  }

  function readBackup(input) {
    if (input?.format !== 'suat-campus-mail-archive' || input.version !== 1 ||
        !Array.isArray(input.messages) || !Array.isArray(input.senders)) {
      throw new Error('请选择从本工具下载的档案备份。');
    }
    const types = new Set(groups.flatMap(typesFor));
    const messages = input.messages.map(entry => {
      const row = normalizeJson(entry);
      if (!row) throw new Error('备份含无法读取的邮件。');
      if (types.has(entry.userType)) {
        row.userType = entry.userType;
        row.userDisciplines = Array.isArray(entry.userDisciplines) ? entry.userDisciplines.filter(value => subjects.includes(value)) : [];
      }
      return row;
    });
    const validRules = input.senders.filter(rule => typeof rule?.key === 'string' && rule.key.length <= 320 && groups.includes(rule.group));
    const senders = [...new Map(validRules.map(rule => [rule.key,{key:rule.key,group:rule.group}])).values()];
    const date = Date.parse(input.lastImport);
    return {messages, senders, importedAt:Number.isFinite(date) ? new Date(date).toISOString() : ''};
  }

  async function restoreArchive(file) {
    if (!localPage || !file || archiveBusy) return;
    const status = $('import-status');
    status.textContent = '正在读取档案备份…';
    setArchiveBusy(true);
    try {
      let data;
      try {
        data = readBackup(JSON.parse(await file.text()));
      } catch (error) {
        status.textContent = error instanceof SyntaxError ? '备份文件无法读取，请选择有效的 JSON 备份。' : error.message;
        return;
      }
      const batch = await saveBatch(resolveBatch(data.messages),data.senders,data.importedAt);
      applyBatch(batch);
      const added = batch.items.filter(item => item.added).length;
      const updated = batch.items.filter(item => item.changed && !item.added).length;
      status.textContent = `恢复完成。新增 ${added} 封，补充 ${updated} 封，保留本机已有的分类修正。` +
        (batch.persisted ? '' : ' 本次恢复仅在当前页面有效。');
    } catch {
      status.textContent = '档案恢复失败。请确认本机存储有足够空间后重试。';
    } finally {
      setArchiveBusy(false);
      $('restore-file').value = '';
    }
  }

  $('groups').addEventListener('click',event => {
    const btn = event.target.closest('button[data-group]');
    if (btn) selectGroup(btn.dataset.group);
  });
  $('mobile-group').onchange = event => selectGroup(event.target.value);
  $('query').oninput = event => { state.query = event.target.value;renderResults(true); };
  $('topic').onchange = event => { state.topic = event.target.value;renderResults(true); };
  $('sender').onchange = event => { state.sender = event.target.value;renderResults(true); };
  $('sort').onchange = event => { state.sort = event.target.value;renderResults(true); };
  $('type').onchange = event => {
    state.type = event.target.value;
    if (state.type) {
      state.mode = 'all';
      if (state.type !== '讲座') $('discipline').value = state.discipline = '';
    }
    renderResults(true);
  };
  $('discipline').onchange = event => {
    state.discipline = event.target.value;
    if (state.discipline && state.mode !== 'review') state.mode = 'lecture';
    if (state.discipline && state.type !== '讲座') $('type').value = state.type = '';
    renderResults(true);
  };
  for (const btn of document.querySelectorAll('button[data-mode]')) btn.onclick = () => setMode(btn.dataset.mode);
  for (const btn of $('notice-quick').querySelectorAll('button')) btn.onclick = () => {
    state.when = btn.dataset.when;
    if (state.when === 'due') $('sort').value = state.sort = 'deadline';
    renderResults(true);
  };
  $('prev').onclick = () => {state.page--;renderResults();$('catalog-heading').scrollIntoView({block:'start'});};
  $('next').onclick = () => {state.page++;renderResults();$('catalog-heading').scrollIntoView({block:'start'});};
  $('mail-list').onclick = event => {
    const item = event.target.closest('button[data-key]');
    if (item) showReader(item.dataset.key);
  };
  $('edit-group').onchange = event => {fillSelect($('edit-type'),typesFor(event.target.value),$('edit-type').value);editTypeChanged();};
  $('edit-type').onchange = editTypeChanged;
  $('editor-form').onsubmit = async event => {
    event.preventDefault();
    if (!localPage) return;
    const current = catalog.find(row => row.key === state.active);
    if (!current) return;
    const checks = [...$('edit-subject-options').querySelectorAll('input:checked')].map(input => input.value);
    const disciplines = checks.filter(value => value !== '待确认');
    const row = {...rows.get(current.key),userType:$('edit-type').value,userDisciplines:disciplines.length ? disciplines : ['待确认']};
    const group = $('edit-group').value;
    const rule = group === current.senderGroup ? null : {key:current.senderKey,group};
    try {
      const persisted = await save([[current.key,row]],rule);
      rows.set(current.key,row);
      if (rule) senderRules[rule.key] = rule.group;
      rebuild();showFilters();renderResults();showReader(current.key,true);
      $('edit-status').textContent = persisted ? '已保存' : '已在本页更新';
    } catch {
      $('edit-status').textContent = '本地保存失败，请重试。';
    }
  };
  $('import-open').onclick = openImport;
  $('import-files').onchange = event => importFiles([...event.target.files]);
  $('choose-folder').hidden = !('webkitdirectory' in $('import-folder'));
  $('choose-folder').onclick = () => $('import-folder').click();
  $('import-folder').onchange = event => {
    const files = [...event.target.files].filter(file => /\.(?:eml|mbox|json)$/i.test(file.name));
    if (files.length) importFiles(files);
    else $('import-status').textContent = '该文件夹里没有 EML、MBOX 或 JSON 文件。';
    event.target.value = '';
  };
  $('backup-archive').onclick = exportArchive;
  $('restore-archive').onclick = () => $('restore-file').click();
  $('restore-file').onchange = event => restoreArchive(event.target.files[0]);
  $('drop-zone').ondragover = event => {event.preventDefault();$('drop-zone').classList.add('drag');};
  $('drop-zone').ondragleave = () => $('drop-zone').classList.remove('drag');
  $('drop-zone').ondrop = event => {event.preventDefault();$('drop-zone').classList.remove('drag');importFiles([...event.dataTransfer.files]);};
  for (const btn of document.querySelectorAll('[data-close]')) btn.onclick = () => $(btn.dataset.close).close();
  $('reader').addEventListener('close',() => {
    $('reader-images').replaceChildren();
    if (document.activeElement === document.body) {
      const row = [...$('mail-list').querySelectorAll('button[data-key]')].find(button => button.dataset.key === state.active);
      (row || $('query')).focus({preventScroll:true});
    }
  });

  async function start() {
    if (!localPage) {
      $('scope').textContent = '公开示例';
      $('privacy-label').textContent = '仅展示合成邮件';
      $('download-local').hidden = !seed.demo;
      $('import-open').hidden = true;
      $('edit-details').hidden = true;
      rebuild();showFilters();renderResults();
      return;
    }
    try {
      db = await getDatabase();
      const [saved,rules,settings] = await Promise.all([readStore('messages'),readStore('senders'),readStore('settings')]);
      for (const row of saved) rows.set(identity(row),row);
      for (const rule of rules) senderRules[rule.key] = rule.group;
      lastImport = settings[0] || '';
    } catch {
      db = null;
      storageWarning = '当前无法保存本机导入。可以关闭其他档案窗口后刷新重试。';
    }
    rebuild();showFilters();renderResults();
    $('import-open').disabled = false;
  }

  start();
})();
