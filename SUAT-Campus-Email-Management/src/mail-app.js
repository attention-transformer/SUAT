(() => {
  'use strict';

  const $ = id => document.getElementById(id);
  const { classify, groups, subjects, typesFor } = CampusClassify;
  const { parseFiles, identity } = CampusImport;
  const seed = JSON.parse($('seed').textContent);
  const localPage = location.protocol === 'file:' || ['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname);
  const initialMessages = localPage ? (seed.demo ? [] : seed.messages) : (seed.demo ? seed.messages : []);
  const initialSize = initialMessages.length;
  const pageSize = 24;
  const reviewGroup = '其他与待确认';
  const state = { group: '', sender: '', type: '', discipline: '', mode: 'all', query: '', sort: 'new', page: 1, active: null };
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
  let rows = new Map(initialMessages.map(row => [identity(row), row]));
  let senderRules = Object.create(null);
  let catalog = [];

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
      const request = indexedDB.open('campus-mail-archive-v1', 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore('messages');
        request.result.createObjectStore('senders');
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
      request.onblocked = () => reject(new Error('档案已被另一窗口锁定'));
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

  function save(records, rule, insertOnly = false) {
    if (!db) return Promise.resolve(false);
    return new Promise((resolve, reject) => {
      const tx = db.transaction(['messages', 'senders'], 'readwrite');
      const store = tx.objectStore('messages');
      const committed = [];
      for (const [key, row] of records) {
        if (!insertOnly) {
          store.put(row, key);
          continue;
        }
        const lookup = store.getKey(key);
        lookup.onsuccess = () => {
          if (lookup.result !== undefined) return;
          store.add(row,key);
          committed.push([key,row]);
        };
      }
      if (rule) tx.objectStore('senders').put(rule, rule.key);
      tx.oncomplete = () => resolve(insertOnly ? committed : true);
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
      return { ...row, ...result, key, datetime, searchIndex: searchText([row.subject,row.senderName,row.senderEmail,row.body,row.folder,result.type,result.senderGroup,...result.disciplines,...(row.attachments || [])].join(' ')) };
    });
  }

  function showFilters() {
    const counts = new Map();
    for (const row of catalog) counts.set(row.senderGroup, (counts.get(row.senderGroup) || 0) + 1);
    const nav = $('groups');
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
    fillSelect($('mobile-group'), [['','所有发件人类别'], ...groups], state.group);
    $('catalog-heading').textContent = state.group || '全部邮件';
    $('current-section').textContent = state.group || '全部邮件';
    $('stat-all').textContent = number.format(catalog.length);
    $('stat-lecture').textContent = number.format(catalog.filter(row => row.type === '讲座').length);
    const added = catalog.length - initialSize;
    const coverage = localPage
      ? (!seed.demo && seed.note) || '导入校园邮箱的邮件，即可按发件人、内容和讲座学科浏览。'
      : '这里展示合成邮件。下载离线版，在自己的电脑上导入真实邮件。';
    $('coverage').textContent = [coverage, added > 0 ? `另在本机导入 ${number.format(added)} 封。` : '', storageWarning].filter(Boolean).join(' ');
  }

  function mailTags(row) {
    const tags = make('span','tags');
    tags.append(make('span',`tag${row.type === '讲座' ? ' lecture' : ''}`,row.type));
    for (const label of row.disciplines) tags.append(make('span',`tag ${label === '待确认' ? 'review' : 'subject'}`,label));
    if (row.images?.length) tags.append(make('span','tag image-tag',row.type === '讲座' ? '有海报' : '有图片'));
    return tags;
  }

  function mailItem(row) {
    const item = make('button','mail-row');
    item.type = 'button';
    item.dataset.key = row.key;
    const mark = make('span','sender-mark',[...displaySender(row)][0] || '?');
    mark.setAttribute('aria-hidden','true');
    mark.dataset.kind = {'图书馆':'library','校团委':'league','个人发件人':'person'}[row.senderGroup] || '';
    const content = make('span','mail-details');
    const meta = make('span','mail-meta');
    meta.append(make('span','mail-sender',displaySender(row)),mailTags(row));
    const snippet = row.body ? row.body.replace(/\s+/g, ' ').slice(0, 190) : '此邮件没有可显示的文本正文';
    content.append(meta,make('span','mail-title',row.subject || '（无主题）'),make('span','mail-snippet',snippet));
    const date = make('span','mail-time',formatDate(row.date,shortDate) || '日期未知');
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
    const visible = catalog.filter(row => (!state.group || row.senderGroup === state.group)
      && (!state.sender || row.senderKey === state.sender)
      && (!state.type || row.type === state.type)
      && (!state.discipline || row.disciplines.includes(state.discipline))
      && (state.mode !== 'lecture' || row.type === '讲座')
      && (state.mode !== 'other' || row.type !== '讲座')
      && (state.mode !== 'review' || row.needsReview)
      && words.every(word => row.searchIndex.includes(word)));
    const direction = state.sort === 'new' ? -1 : 1;
    visible.sort((a,b) => (Number.isFinite(b.datetime) - Number.isFinite(a.datetime)) || direction * ((a.datetime || 0) - (b.datetime || 0)) || a.subject.localeCompare(b.subject,'zh-CN'));
    const pages = Math.max(1,Math.ceil(visible.length / pageSize));
    state.page = Math.min(state.page,pages);
    const list = $('mail-list');
    $('result-count').textContent = `${number.format(visible.length)} 封邮件`;
    for (const btn of $('modes').querySelectorAll('button')) btn.setAttribute('aria-pressed',String(btn.dataset.mode === state.mode));
    list.setAttribute('aria-busy','false');
    if (visible.length) {
      const from = (state.page - 1) * pageSize;
      list.replaceChildren(...visible.slice(from,from + pageSize).map(mailItem));
    } else {
      const empty = make('div','empty');
      setIcon(empty,catalog.length ? 'search' : 'mail');
      const title = catalog.length ? '没有符合条件的邮件' : localPage ? '还没有导入邮件' : '这里没有示例邮件';
      const label = catalog.length ? '清除搜索和筛选' : '选择邮件文件';
      empty.append(make('h3','',title),make('p','',catalog.length ? '可以调整发件人、类型、学科或搜索词。' : '支持 EML、MBOX 和 JSON 批量导入。'));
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
    Object.assign(state,{group:'',sender:'',type:'',discipline:'',mode:'all',query:''});
    $('query').value = '';
    showFilters();renderResults(true);
  }

  function selectGroup(group) {
    Object.assign(state,{group,sender:'',type:'',discipline:'',mode:'all'});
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
    const original = $('reader-original');
    original.hidden = !/^mail-data\/originals\/[a-f\d]+\.eml$/.test(row.original || '');
    if (!original.hidden) {
      original.href = row.original;
      original.download = `${(row.subject || '邮件').replace(/[<>:"/\\|?*\u0000-\u001f]/g,' ').slice(0,90)}.eml`;
    } else original.removeAttribute('href');
    linkBody($('reader-body'),row.body || '此邮件没有可显示的文本正文。图片海报和附件请在学校邮箱原件中查看。');
    const gallery = $('reader-images');
    const pictures = (Array.isArray(row.images) ? row.images : []).filter(image => /^[a-f\d]+\.(?:png|jpe?g|webp|gif)$/.test(image.file));
    gallery.hidden = !pictures.length;
    gallery.replaceChildren(...pictures.map((picture,index) => {
      const figure = make('figure');
      const link = make('a');
      link.href = `mail-data/images/${picture.file}`;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      const image = make('img');
      image.alt = picture.name || `邮件图片 ${index + 1}`;
      image.loading = 'lazy';
      image.src = link.href;
      link.append(image);figure.append(link);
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

  async function importFiles(files) {
    if (!localPage || !files.length || $('import-files').disabled) return;
    const status = $('import-status');
    $('import-files').disabled = true;
    status.textContent = `正在读取 ${files.length} 个文件…`;
    try {
      const result = await parseFiles(files);
      const incoming = new Map();
      const known = new Set();
      const knownWithoutId = new Set();
      for (const row of rows.values()) {
        const fingerprint = identity({...row,messageId:''});
        known.add(fingerprint);
        if (!row.messageId) knownWithoutId.add(fingerprint);
      }
      for (const row of result.rows) {
        const key = identity(row);
        const fingerprint = identity({...row,messageId:''});
        const duplicatesAnUnidentifiedMail = (row.messageId ? knownWithoutId : known).has(fingerprint);
        if (!rows.has(key) && !incoming.has(key) && !duplicatesAnUnidentifiedMail) {
          incoming.set(key,row);
          known.add(fingerprint);
          if (!row.messageId) knownWithoutId.add(fingerprint);
        }
      }
      const persisted = incoming.size && db ? await save(incoming,null,true) : false;
      const imported = persisted || [...incoming];
      for (const [key,row] of imported) rows.set(key,row);
      rebuild();resetFilters();
      const skipped = result.rows.length - imported.length;
      const messages = [`新增 ${imported.length} 封，跳过 ${skipped} 封重复邮件。`];
      if (!persisted && imported.length) messages.push('此浏览器无法访问本地存储，关闭页面后本次导入会清除。');
      if (result.errors.length) messages.push(...result.errors.slice(0,4),...(result.errors.length > 4 ? [`另有 ${result.errors.length - 4} 个文件未成功读取。`] : []));
      status.textContent = messages.join('\n');
    } catch {
      status.textContent = '导入未保存。请确认浏览器本地存储可用，并重试。';
    } finally {
      $('import-files').disabled = false;
      $('import-files').value = '';
    }
  }

  $('groups').addEventListener('click',event => {
    const btn = event.target.closest('button[data-group]');
    if (btn) selectGroup(btn.dataset.group);
  });
  $('mobile-group').onchange = event => selectGroup(event.target.value);
  $('query').oninput = event => { state.query = event.target.value;renderResults(true); };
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
  $('drop-zone').ondragover = event => {event.preventDefault();$('drop-zone').classList.add('drag');};
  $('drop-zone').ondragleave = () => $('drop-zone').classList.remove('drag');
  $('drop-zone').ondrop = event => {event.preventDefault();$('drop-zone').classList.remove('drag');importFiles([...event.dataTransfer.files]);};
  for (const btn of document.querySelectorAll('[data-close]')) btn.onclick = () => $(btn.dataset.close).close();
  $('reader').addEventListener('close',() => $('reader-images').replaceChildren());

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
      const [saved,rules] = await Promise.all([readStore('messages'),readStore('senders')]);
      for (const row of saved) rows.set(identity(row),row);
      for (const rule of rules) senderRules[rule.key] = rule.group;
    } catch {
      db = null;
      storageWarning = '当前浏览器无法保存本机导入。';
    }
    rebuild();showFilters();renderResults();
    $('import-open').disabled = false;
  }

  start();
})();
