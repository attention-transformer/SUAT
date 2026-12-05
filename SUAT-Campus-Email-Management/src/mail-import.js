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

  function visibleHtml(html) {
    // Work on strings so mail markup never creates page nodes or requests its resources.
    return html
      .replace(/<!--[\s\S]*?(?:-->|$)/g, '')
      .replace(/<\s*(script|style|head|iframe|object|svg|template)\b(?:"[^"]*"|'[^']*'|[^'">])*?>[\s\S]*?(?:<\s*\/\s*\1\s*>|$)/gi, '');
  }

  function textFromHtml(html) {
    const stripped = visibleHtml(html).replace(/[\r\n\t]+/g, ' ')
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

  function htmlAttribute(attributes, name) {
    const fields = /([^\s/=<>'"]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
    for (const [, attribute, doubleQuoted, singleQuoted, unquoted] of attributes.matchAll(fields)) {
      if (attribute.toLowerCase() === name) return decodeEntities(doubleQuoted ?? singleQuoted ?? unquoted ?? '');
    }
    return '';
  }

  const maximumLinks = 24;

  function normalizeLinks(value) {
    if (!Array.isArray(value)) return [];
    const links = new Map();
    for (const link of value) {
      const candidate = safeString(link?.url);
      if (candidate.length > 4096 || !/^https?:\/\//i.test(candidate) || /[\u0000-\u001f\u007f]/.test(candidate)) continue;
      let url;
      try {
        url = new URL(candidate);
      } catch {
        continue;
      }
      if (url.username || url.password || links.has(url.href)) continue;
      const label = safeString(link.label).replace(/\s+/g, ' ').slice(0, 160) || url.hostname;
      links.set(url.href, { label, url: url.href });
      if (links.size === maximumLinks) break;
    }
    return [...links.values()];
  }

  function linksFromHtml(html) {
    const source = visibleHtml(html);
    const tags = /<(\/)?([a-z][\w:-]*)\b((?:"[^"]*"|'[^']*'|[^'">])*)>/gi;
    const links = [];
    let anchor;
    for (const match of source.matchAll(tags)) {
      const [tag, closing, name, attributes] = match;
      if (name.toLowerCase() !== 'a') continue;
      if (closing) {
        if (anchor?.url) {
          links.push({ label: textFromHtml(source.slice(anchor.start, match.index)), url: anchor.url });
        }
        anchor = undefined;
      } else {
        anchor = { url: htmlAttribute(attributes, 'href'), start: match.index + tag.length };
      }
    }
    return normalizeLinks(links);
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
      const links = normalizeLinks(items.flatMap(item => item.links || []));
      if (mime === 'multipart/alternative') {
        const selected = items.findLast(item => item.plain && item.text) || items.findLast(item => item.text);
        return { text: selected?.text || '', plain: selected?.plain || false, attachments, links };
      }
      if (mime === 'multipart/related') {
        const start = type.parameters.get('start');
        const index = start ? parts.findIndex(part => part.headers.get('content-id')?.trim() === start) : 0;
        const selected = items[Math.max(0, index)];
        return { text: selected?.text || '', plain: selected?.plain || false, attachments, links };
      }
      return { text: items.map(item => item.text).filter(Boolean).join('\n\n'), plain: items.some(item => item.plain), attachments, links };
    }

    if (mime === 'text/plain' || mime === 'text/html') {
      const encoding = (headers.get('content-transfer-encoding') || '').trim().toLowerCase();
      const charset = type.parameters.get('charset');
      const decoded = decode(decodeTransfer(body, encoding), charset);
      if (mime === 'text/plain') return { text: decoded.trim(), plain: true, attachments: [] };
      return { text: textFromHtml(decoded), plain: false, attachments: [], links: linksFromHtml(decoded) };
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

  function parseBinary(binary, folder = '', includePosters = false) {
    const part = partOf(binary.replace(/^\xEF\xBB\xBF/, '').replace(/\r\n?/g, '\n'));
    if (!part.headers.size || !['subject', 'from', 'sender', 'date', 'message-id', 'content-type'].some(name => part.headers.has(name))) {
      throw new Error('缺少可识别的邮件头');
    }
    const content = readPart(part);
    const posters = includePosters ? embeddedPosters(binary) : [];
    return {
      ...senderFrom(decodeHeader(part.headers.get('from') || part.headers.get('sender'))),
      subject: decodeHeader(part.headers.get('subject')),
      body: content.text.replace(/&nbsp;|&#160;|&#x0*a0;|\u00a0/giu,' '),
      date: isoDate(decodeHeader(part.headers.get('date'))),
      messageId: cleanId(decodeHeader(part.headers.get('message-id'))),
      attachments: [...new Set(content.attachments)],
      folder: folder || '',
      ...(content.links?.length ? { links: content.links } : {}),
      ...(posters.length ? { posters } : {}),
    };
  }

  function parseEml(source, folder = '') {
    return parseBinary(binaryInput(source), folder);
  }

  function readMailMediaBinary(binary, imageTypes) {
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

    visit(partOf(binary.replace(/^\xEF\xBB\xBF/, '')), 0);
    return { parts, html };
  }

  function readMailMedia(source, imageTypes) {
    return readMailMediaBinary(binaryInput(source), imageTypes);
  }

  const imageTypes = new Map([
    ['image/jpeg', 'jpg'], ['image/jpg', 'jpg'], ['image/pjpeg', 'jpg'],
    ['image/png', 'png'], ['image/gif', 'gif'], ['image/webp', 'webp'],
  ]);
  const jpegFrames = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);
  const maximumPosterBytes = 2 * 1024 * 1024;
  const maximumTotalPosterBytes = 4 * 1024 * 1024;
  const maximumPosterCount = 4;

  function jpegSize(bytes, data) {
    if (bytes[0] !== 0xff || bytes[1] !== 0xd8 || data.getUint16(bytes.length - 2) !== 0xffd9) return null;
    let offset = 2;
    while (offset + 5 < bytes.length && bytes[offset] === 0xff) {
      while (bytes[offset] === 0xff) offset++;
      const marker = bytes[offset++];
      if (marker === 0xd9 || marker === 0xda || offset + 7 > bytes.length) break;
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
      const length = data.getUint16(offset);
      if (length < 2 || offset + length > bytes.length) break;
      if (jpegFrames.has(marker) && length >= 8) return [data.getUint16(offset + 5), data.getUint16(offset + 3)];
      offset += length;
    }
    return null;
  }

  function webpSize(bytes, data) {
    if (data.getUint32(0) !== 0x52494646 || data.getUint32(4, true) + 8 !== bytes.length ||
        data.getUint32(8) !== 0x57454250) return null;
    const chunk = toBinary(bytes.subarray(12, 16));
    const chunkLength = data.getUint32(16, true);
    if (chunkLength > bytes.length - 20) return null;
    if (chunk === 'VP8X' && chunkLength >= 10) {
      return [(data.getUint32(24, true) & 0xffffff) + 1,
        (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16)) + 1];
    }
    if (chunk === 'VP8L' && chunkLength >= 5 && bytes[20] === 0x2f) {
      const size = data.getUint32(21, true);
      return [(size & 0x3fff) + 1, ((size >>> 14) & 0x3fff) + 1];
    }
    if (chunk === 'VP8 ' && chunkLength >= 10 && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) {
      return [data.getUint16(26, true) & 0x3fff, data.getUint16(28, true) & 0x3fff];
    }
    return null;
  }

  function rasterSize(bytes, mime) {
    if (bytes.length < 30) return null;
    const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    switch (imageTypes.get(mime)) {
      case 'jpg':
        return jpegSize(bytes, data);
      case 'png':
        if (bytes.length < 45 || data.getUint32(0) !== 0x89504e47 || data.getUint32(4) !== 0x0d0a1a0a ||
            data.getUint32(8) !== 13 || data.getUint32(12) !== 0x49484452 ||
            data.getUint32(bytes.length - 8) !== 0x49454e44) return null;
        return [data.getUint32(16), data.getUint32(20)];
      case 'gif':
        if (!/^GIF8[79]a$/.test(toBinary(bytes.subarray(0, 6))) || bytes.at(-1) !== 0x3b) return null;
        return [data.getUint16(6, true), data.getUint16(8, true)];
      case 'webp':
        return webpSize(bytes, data);
      default:
        return null;
    }
  }

  function posterName(name) {
    return (safeString(name).split(/[\\/]/).at(-1) || '')
      .replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, '')
      .trim().slice(0, 120);
  }

  function collectPosters(candidates, read) {
    const posters = [];
    const seen = new Set();
    let total = 0;
    for (const candidate of candidates) {
      const limit = Math.min(maximumPosterBytes, maximumTotalPosterBytes - total);
      const source = read(candidate, limit);
      if (!source || source.bytes.length > limit) continue;
      const { bytes, mime, name } = source;
      const size = rasterSize(bytes, mime);
      if (!size) continue;
      const [width, height] = size;
      const area = width * height;
      if (width < 240 || height < 240 || area < 90000 || width > 8000 || height > 8000 || area > 25000000) continue;
      const base64 = btoa(toBinary(bytes));
      if (seen.has(base64)) continue;
      seen.add(base64);
      const canonicalMime = imageTypes.get(mime) === 'jpg' ? 'image/jpeg' : mime;
      posters.push({ name: posterName(name) || '邮件图片 ' + (posters.length + 1), mime: canonicalMime, base64 });
      total += bytes.length;
      if (posters.length === maximumPosterCount || maximumTotalPosterBytes - total < 30) break;
    }
    return posters;
  }

  function normalizePosters(value) {
    if (!Array.isArray(value)) return [];
    return collectPosters(value, (item, limit) => {
      const mime = safeString(item?.mime).toLowerCase();
      const base64 = item?.base64;
      if (!imageTypes.has(mime) || typeof base64 !== 'string' || base64.length > 4 * Math.ceil(limit / 3) ||
          !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) return null;
      return { bytes: decodeTransfer(base64, 'base64'), mime, name: item.name };
    });
  }

  function normalizeReference(value) {
    const reference = value.trim().replace(/^<|>$/g, '');
    try {
      return decodeURIComponent(reference).toLowerCase().replace(/^cid:/, '');
    } catch {
      return reference.toLowerCase().replace(/^cid:/, '');
    }
  }

  function embeddedPosters(binary) {
    const { parts, html } = readMailMediaBinary(binary, imageTypes);
    if (!parts.length) return [];
    const references = new Map();
    const tags = /<img\b((?:"[^"]*"|'[^']*'|[^'">])*)>/gi;
    for (const document of html) {
      for (const [, attributes] of visibleHtml(document).matchAll(tags)) {
        const reference = normalizeReference(htmlAttribute(attributes, 'src'));
        if (reference && !references.has(reference)) references.set(reference, references.size);
      }
    }
    const candidates = parts.map(part => ({
      part,
      position: references.get(normalizeReference(part.id)) ?? references.get(normalizeReference(part.location)) ?? Infinity,
    })).filter(({ part, position }) => Number.isFinite(position) ||
      (part.disposition !== 'attachment' && (part.id || part.disposition === 'inline')),
    ).sort((left, right) => left.position - right.position);
    return collectPosters(candidates, ({ part }, limit) => ({ bytes: part.loadBytes(limit), mime: part.type, name: part.name }));
  }

  function mboxEntries(source) {
    const binary = binaryInput(source).replace(/^\xEF\xBB\xBF/, '');
    const envelope = /^From \S+[ \t]+(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)[ \t]+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[ \t]+\d{1,2}[ \t]+\d{2}:\d{2}(?::\d{2})?[ \t]+[^\r\n]*\b\d{4}\b[^\r\n]*(?:\r\n|\r|\n|$)/gm;
    const matches = [...binary.matchAll(envelope)];
    if (!matches.length) return binary.trim() ? [binary] : [];
    return matches.map((match, index) => {
      const start = match.index + match[0].length;
      const end = matches[index + 1]?.index ?? binary.length;
      return binary.slice(start, end).replace(/^>(?=>*From )/gm, '');
    });
  }

  const safeString = value => typeof value === 'string' ? value.trim() : '';

  function normalizeJson(entry) {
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
    const links = normalizeLinks([...normalizeLinks(entry.links), ...(html ? linksFromHtml(html) : [])]);
    const posters = normalizePosters(entry.posters);
    if (links.length) row.links = links;
    if (posters.length) row.posters = posters;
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
            read = entry => parseBinary(binaryInput(entry), '', true);
            break;
          case 'mbox':
            entries = mboxEntries(await file.arrayBuffer());
            if (!entries.length) throw new Error('文件里没有可读邮件');
            read = entry => parseBinary(entry, folder, true);
            break;
          case 'json': {
            const parsed = JSON.parse((await file.text()).replace(/^\uFEFF/, ''));
            entries = Array.isArray(parsed) ? parsed : (Object.hasOwn(parsed ?? {}, 'messages') ? parsed.messages : [parsed]);
            if (!Array.isArray(entries)) throw new Error('messages 需要是邮件数组');
            read = normalizeJson;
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

  globalThis.CampusImport = { parseEml, parseFiles, identity, normalizeJson, normalizeLinks, normalizePosters };
  if (typeof module === 'object' && module.exports) {
    module.exports = { ...globalThis.CampusImport, readMailMedia, rasterSize, imageTypes };
  }
})();
