(() => {
  'use strict';

  const encoder = new TextEncoder();
  const utf8 = new TextDecoder();
  const headerWord = /=\?([^?\s]+)\?([bq])\?([^?]*)\?=/gi;

  function toBinary(bytes) {
    const chunks = [];
    for (let start = 0; start < bytes.length; start += 16384) {
      chunks.push(String.fromCharCode(...bytes.subarray(start, start + 16384)));
    }
    return chunks.join('');
  }

  function binaryInput(source) {
    if (typeof source === 'string') return toBinary(encoder.encode(source));
    if (source instanceof ArrayBuffer) return toBinary(new Uint8Array(source));
    if (ArrayBuffer.isView(source)) {
      return toBinary(new Uint8Array(source.buffer, source.byteOffset, source.byteLength));
    }
    throw new Error('邮件内容无法读取');
  }

  function decode(bytes, charset) {
    const label = (charset || '').trim().replace(/^['"]|['"]$/g, '');
    try {
      if (label) return new TextDecoder(label, { fatal: true }).decode(bytes);
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      try {
        return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      } catch {
        return utf8.decode(bytes);
      }
    }
  }

  function binaryBytes(binary) {
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
    return bytes;
  }

  function decodeTransfer(binary, encoding) {
    if (encoding === 'base64') {
      try {
        return binaryBytes(atob(binary.replace(/\s/g, '')));
      } catch {
        return new Uint8Array();
      }
    }
    if (encoding === 'quoted-printable') {
      binary = binary.replace(/=[ \t]*(?:\r\n|\r|\n)/g, '').replace(/=([a-f\d]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
    }
    return binaryBytes(binary);
  }

  function decodeHeader(binary = '') {
    return decode(binaryBytes(binary)).replace(
      /(=\?[^?\s]+\?[bq]\?[^?]*\?=)[ \t]+(?==\?[^?\s]+\?[bq]\?)/gi,
      '$1',
    ).replace(headerWord, (word, charset, encoding, data) => {
      const kind = encoding.toLowerCase() === 'b' ? 'base64' : 'quoted-printable';
      const bytes = decodeTransfer(kind === 'base64' ? data : data.replace(/_/g, ' '), kind);
      return bytes.length ? decode(bytes, charset) : word;
    }).trim();
  }

  function partOf(binary) {
    const separator = /\r\n\r\n|\n\n|\r\r/.exec(binary);
    const head = separator ? binary.slice(0, separator.index) : binary;
    const body = separator ? binary.slice(separator.index + separator[0].length) : '';
    const headers = new Map();
    for (const line of head.replace(/\r\n?/g, '\n').replace(/\n[ \t]+/g, ' ').split('\n')) {
      const field = line.match(/^([a-z\d!#$%&'*+.^_`|~-]+):[ \t]*(.*)$/i);
      if (field && !headers.has(field[1].toLowerCase())) headers.set(field[1].toLowerCase(), field[2]);
    }
    return { headers, body };
  }

  function parameterField(raw = '') {
    const value = raw.split(';', 1)[0].trim().toLowerCase();
    const parameters = new Map();
    const fields = raw.matchAll(/;\s*([^=; \t]+)\s*=\s*(?:"((?:\\.|[^"\\])*)"|([^;]*))/g);
    for (const [, name, quoted, unquoted] of fields) {
      parameters.set(name.toLowerCase(), quoted === undefined ? (unquoted || '').trim() : quoted.replace(/\\(.)/g, '$1'));
    }
    return { value, parameters };
  }

  function getParameter(parameters, name) {
    const sections = [];
    for (let index = 0; parameters.has(`${name}*${index}`) || parameters.has(`${name}*${index}*`); index++) {
      const marked = `${name}*${index}*`;
      sections.push(parameters.has(marked) ? [parameters.get(marked), true] : [parameters.get(`${name}*${index}`), false]);
    }
    if (!sections.length && parameters.has(`${name}*`)) sections.push([parameters.get(`${name}*`), true]);
    if (!sections.length) return decodeHeader(parameters.get(name));

    let charset = '';
    if (sections[0][1]) {
      const initial = sections[0][0].match(/^([^']*)'[^']*'(.*)$/);
      if (initial) [, charset, sections[0][0]] = initial;
    }
    const binary = sections.map(([data, encoded]) => encoded ?
      data.replace(/%([a-f\d]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16))) : data).join('');
    return decode(binaryBytes(binary), charset).trim();
  }

  function multipartParts(body, boundary) {
    const escaped = boundary.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const delimiters = new RegExp(`^--${escaped}(--)?[ \\t]*(?:\\r\\n|\\r|\\n|$)`, 'gm');
    const parts = [];
    let start = -1;
    for (const delimiter of body.matchAll(delimiters)) {
      if (start >= 0) parts.push(body.slice(start, delimiter.index).replace(/(?:\r\n|\n|\r)$/, ''));
      if (delimiter[1]) return parts;
      start = delimiter.index + delimiter[0].length;
    }
    if (start >= 0 && start < body.length) parts.push(body.slice(start));
    return parts;
  }

  function decodeEntities(value) {
    const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', hellip: '…', middot: '·', bull: '•', times: '×', ensp: ' ', emsp: ' ', thinsp: ' ' };
    return value.replace(/&(#(?:x[a-f\d]+|\d+)|[a-z]+);/gi, (entity, code) => {
      if (!code.startsWith('#')) return Object.hasOwn(named, code.toLowerCase()) ? named[code.toLowerCase()] : entity;
      const hex = code[1].toLowerCase() === 'x';
      const point = parseInt(code.slice(hex ? 2 : 1), hex ? 16 : 10);
      return point > 0 && point <= 0x10ffff && (point < 0xd800 || point > 0xdfff) ? String.fromCodePoint(point) : '\uFFFD';
    });
  }

  function textFromHtml(html) {
    // Work on strings so mail markup never creates page nodes or requests its resources.
    const stripped = html
      .replace(/<!--[\s\S]*?(?:-->|$)/g, '')
      .replace(/<\s*(script|style|head|iframe|object|svg|template)\b(?:"[^"]*"|'[^']*'|[^'">])*?>[\s\S]*?(?:<\s*\/\s*\1\s*>|$)/gi, '')
      .replace(/[\r\n\t]+/g, ' ')
      .replace(/<(\/)?([a-z][\w:-]*)\b((?:"[^"]*"|'[^']*'|[^'">])*)>/gi, (_, closing, rawTag, attributes) => {
        const tag = rawTag.toLowerCase();
        if (tag === 'img' && !closing) {
          const caption = attributes.match(/(?:^|\s)alt\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
          return caption ? (caption[1] ?? caption[2] ?? caption[3]) : '';
        }
        if (/^(address|article|aside|blockquote|br|div|footer|h[1-6]|header|hr|li|main|p|pre|section|table|tr|ul|ol)$/.test(tag)) return '\n';
        return /^(td|th)$/.test(tag) ? ' ' : '';
      })
      .replace(/<![^>]*>/g, '');
    return decodeEntities(stripped).replace(/[ \t]+/g, ' ').replace(/[ \t]*\n[ \t]*/g, '\n').replace(/\n{2,}/g, '\n').trim();
  }

  function readPart(part, depth = 0) {
    const { headers, body } = part;
    const type = parameterField(headers.get('content-type'));
    const disposition = parameterField(headers.get('content-disposition'));
    const name = getParameter(disposition.parameters, 'filename') || getParameter(type.parameters, 'name');
    if (name || disposition.value === 'attachment') return { text: '', plain: false, attachments: [name || '未命名附件'] };
    if (depth >= 24) return { text: '', plain: false, attachments: [] };

    const mime = type.value || 'text/plain';
    const boundary = type.parameters.get('boundary');
    if (mime.startsWith('multipart/') && boundary) {
      const parts = multipartParts(body, boundary).map(partOf);
      const items = parts.map(child => readPart(child, depth + 1));
      const attachments = items.flatMap(item => item.attachments);
      if (mime === 'multipart/alternative') {
        const selected = items.findLast(item => item.plain && item.text) || items.findLast(item => item.text);
        return { text: selected?.text || '', plain: selected?.plain || false, attachments };
      }
      if (mime === 'multipart/related') {
        const start = type.parameters.get('start');
        const index = start ? parts.findIndex(part => part.headers.get('content-id')?.trim() === start) : 0;
        const selected = items[Math.max(0, index)];
        return { text: selected?.text || '', plain: selected?.plain || false, attachments };
      }
      return { text: items.map(item => item.text).filter(Boolean).join('\n\n'), plain: items.some(item => item.plain), attachments };
    }

    if (mime === 'text/plain' || mime === 'text/html') {
      const encoding = (headers.get('content-transfer-encoding') || '').trim().toLowerCase();
      const charset = type.parameters.get('charset');
      const decoded = decode(decodeTransfer(body, encoding), charset);
      return { text: mime === 'text/plain' ? decoded.trim() : textFromHtml(decoded), plain: mime === 'text/plain', attachments: [] };
    }
    return { text: '', plain: false, attachments: [] };
  }

  function senderFrom(value = '') {
    const text = String(value).trim();
    const bracket = text.match(/<\s*([^<>\s]+@[^<>\s]+)\s*>/);
    const naked = text.match(/^([^<>\s]+@[^<>\s]+)(?:\s+\(([^()]*)\))?$/);
    if (bracket) {
      const name = text.slice(0, bracket.index).trim().replace(/^"|"$/g, '').replace(/\\(["\\])/g, '$1');
      return { senderName: name, senderEmail: bracket[1] };
    }
    if (naked) return { senderName: naked[2] || '', senderEmail: naked[1] };
    return { senderName: text, senderEmail: '' };
  }

  function isoDate(value) {
    if (value == null || value === '') return '';
    let safeValue = value;
    if (typeof value === 'number' && Math.abs(value) < 100_000_000_000) safeValue = value * 1000;
    if (typeof value === 'string') {
      safeValue = value.trim();
      const china = safeValue.match(/^(\d{4})[-年/.](\d{1,2})[-月/.](\d{1,2})(?:日)?(?:[ T]+(\d{1,2}):(\d\d)(?::(\d\d))?)?$/);
      if (china) {
        const [, year, month, day, hour = '00', min = '00', second = '00'] = china;
        safeValue = `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}T${hour.padStart(2, '0')}:${min}:${second}+08:00`;
      }
    }
    const date = new Date(safeValue);
    return Number.isNaN(date.valueOf()) ? '' : date.toISOString();
  }

  function cleanId(value = '') {
    return String(value ?? '').trim().replace(/^<\s*|\s*>$/g, '');
  }

  function parseBinary(binary, folder = '') {
    const part = partOf(binary.replace(/^\xEF\xBB\xBF/, '').replace(/\r\n?/g, '\n'));
    if (!part.headers.size || !['subject', 'from', 'sender', 'date', 'message-id', 'content-type'].some(name => part.headers.has(name))) {
      throw new Error('缺少可识别的邮件头');
    }
    const content = readPart(part);
    return {
      ...senderFrom(decodeHeader(part.headers.get('from') || part.headers.get('sender'))),
      subject: decodeHeader(part.headers.get('subject')),
      body: content.text.replace(/&nbsp;|&#160;|&#x0*a0;|\u00a0/giu,' '),
      date: isoDate(decodeHeader(part.headers.get('date'))),
      messageId: cleanId(decodeHeader(part.headers.get('message-id'))),
      attachments: [...new Set(content.attachments)],
      folder: folder || '',
    };
  }

  function parseEml(source, folder = '') {
    return parseBinary(binaryInput(source), folder);
  }

  function readMailMedia(source, imageTypes) {
    const parts = [];
    const html = [];

    function visit(part, depth) {
      if (depth >= 24) return;
      const { headers, body } = part;
      const type = parameterField(headers.get('content-type'));
      const disposition = parameterField(headers.get('content-disposition'));
      const boundary = type.parameters.get('boundary');
      if (type.value.startsWith('multipart/') && boundary && disposition.value !== 'attachment') {
        for (const child of multipartParts(body, boundary)) visit(partOf(child), depth + 1);
        return;
      }
      const encoding = (headers.get('content-transfer-encoding') || '').trim().toLowerCase();
      if (type.value === 'text/html' && disposition.value !== 'attachment' && body.length < 4000000) {
        html.push(decode(decodeTransfer(body, encoding), type.parameters.get('charset')));
        return;
      }
      if (!imageTypes.has(type.value)) return;

      parts.push({
        type: type.value,
        disposition: disposition.value,
        name: getParameter(disposition.parameters, 'filename') || getParameter(type.parameters, 'name'),
        id: cleanId(decodeHeader(headers.get('content-id'))),
        location: decodeHeader(headers.get('content-location')),
        loadBytes(limit) {
          const maximumEncodedLength = encoding === 'base64' ? limit * 1.45 : (encoding === 'quoted-printable' ? limit * 3.15 : limit);
          return body.length <= maximumEncodedLength ? decodeTransfer(body, encoding) : new Uint8Array();
        },
      });
    }

    const binary = binaryInput(source).replace(/^\xEF\xBB\xBF/, '');
    visit(partOf(binary), 0);
    return { parts, html };
  }

  function mboxEntries(source) {
    const binary = binaryInput(source).replace(/^\xEF\xBB\xBF/, '').replace(/\r\n?/g, '\n');
    const envelope = /^From \S+\s+(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+\d{1,2}\s+\d{2}:\d{2}(?::\d{2})?\s+[^\n]*\b\d{4}\b[^\n]*$/gm;
    const matches = [...binary.matchAll(envelope)];
    if (!matches.length) return binary.trim() ? [binary] : [];
    return matches.map((match, index) => {
      const start = match.index + match[0].length + 1;
      const end = matches[index + 1]?.index ?? binary.length;
      return binary.slice(start, end).replace(/^>(?=>*From )/gm, '');
    });
  }

  const safeString = value => typeof value === 'string' ? value.trim() : '';

  function rowFromJson(entry) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error('需要一条邮件对象');
    const rawSender = entry.from ?? entry.sender ?? entry['发件人'];
    const sender = typeof rawSender === 'object' && rawSender ? {
      senderName: safeString(rawSender.name ?? rawSender.senderName),
      senderEmail: safeString(rawSender.address ?? rawSender.email ?? rawSender.senderEmail),
    } : senderFrom(safeString(rawSender));
    const html = safeString(entry.html ?? entry['HTML正文']);
    const row = {
      senderName: safeString(entry.senderName ?? entry.fromName ?? entry['发件人姓名'] ?? entry['发件人名称']) || sender.senderName,
      senderEmail: safeString(entry.senderEmail ?? entry.fromEmail ?? entry['发件人邮箱'] ?? entry['发件地址']) || sender.senderEmail,
      subject: safeString(entry.subject ?? entry.title ?? entry['主题'] ?? entry['标题']),
      body: safeString(entry.body ?? entry.text ?? entry.content ?? entry['正文'] ?? entry['内容']) || (html ? textFromHtml(html) : ''),
      date: isoDate(entry.date ?? entry.receivedAt ?? entry.sentAt ?? entry['日期'] ?? entry['时间'] ?? entry['收件时间']),
      messageId: cleanId(entry.messageId ?? entry['Message-ID'] ?? entry['邮件标识']),
      attachments: [],
      folder: safeString(entry.folder ?? entry['文件夹']),
    };
    const rawAttachments = entry.attachments ?? entry['附件'];
    const attachments = Array.isArray(rawAttachments) ? rawAttachments : [rawAttachments];
    row.attachments = [...new Set(attachments.map(item => safeString(item?.name ?? item?.filename ?? item)).filter(Boolean))];
    if (!row.subject && !row.body && !row.senderName && !row.senderEmail && !row.messageId) throw new Error('邮件缺少主题、正文或发件人');
    return row;
  }

  async function parseFiles(files) {
    const rows = [];
    const errors = [];
    for (const file of files) {
      const ext = file.name.split('.').pop().toLowerCase();
      const folder = file.name.replace(/\.[^.]+$/, '');
      let entries;
      let read;
      try {
        switch (ext) {
          case 'eml':
            entries = [await file.arrayBuffer()];
            read = parseEml;
            break;
          case 'mbox':
            entries = mboxEntries(await file.arrayBuffer());
            if (!entries.length) throw new Error('文件里没有可读邮件');
            read = entry => parseBinary(entry, folder);
            break;
          case 'json': {
            const parsed = JSON.parse((await file.text()).replace(/^\uFEFF/, ''));
            entries = Array.isArray(parsed) ? parsed : (Object.hasOwn(parsed ?? {}, 'messages') ? parsed.messages : [parsed]);
            if (!Array.isArray(entries)) throw new Error('messages 需要是邮件数组');
            read = rowFromJson;
            break;
          }
          default:
            throw new Error('支持 EML、MBOX 和 JSON');
        }
      } catch (error) {
        errors.push(`${file.name} · ${error instanceof SyntaxError ? 'JSON 格式无效' : error.message}`);
        continue;
      }
      for (const [index, entry] of entries.entries()) {
        try {
          rows.push(read(entry));
        } catch (error) {
          const label = entries.length > 1 ? `第 ${index + 1} 封 · ` : '';
          errors.push(`${file.name} · ${label}${error.message}`);
        }
      }
    }
    return { rows, errors };
  }

  function fingerprint(value) {
    let first = 0x811c9dc5;
    let second = 0x33375433;
    for (let index = 0; index < value.length; index++) {
      const code = value.charCodeAt(index);
      first = Math.imul(first ^ code, 0x01000193);
      second = Math.imul(second ^ code, 0x9e3779b1);
    }
    return `${(first >>> 0).toString(36)}-${(second >>> 0).toString(36)}`;
  }

  function identity(row) {
    const id = cleanId(row.messageId).replace(/@[^@]*$/, domain => domain.toLowerCase());
    if (id) return `id:${id}`;
    const sender = safeString(row.senderEmail || row.senderName).normalize('NFKC').toLowerCase();
    const body = safeString(row.body).replace(/\r\n?/g, '\n');
    return `mail:${fingerprint(JSON.stringify([sender, isoDate(row.date), safeString(row.subject), body, row.attachments || []]))}`;
  }

  globalThis.CampusImport = { parseEml, parseFiles, identity };
  if (typeof module === 'object' && module.exports) {
    module.exports = { ...globalThis.CampusImport, readMailMedia };
  }
})();
