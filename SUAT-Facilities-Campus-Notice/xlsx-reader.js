(() => {
  'use strict';

  const isCommonJS = typeof module === 'object' && module.exports;
  const sax = isCommonJS ? require('./vendor/sax.js') : globalThis.sax;
  const utf8 = new TextDecoder('utf-8', { fatal: true });
  const maxArchiveSize = 25 * 1024 * 1024;
  const maxPartSize = 10 * 1024 * 1024;
  const workbookPart = 'xl/workbook.xml';
  const workbookRelations = 'xl/_rels/workbook.xml.rels';
  const crcTable = Uint32Array.from({ length: 256 }, (_, entry) => {
    for (let bit = 0; bit < 8; bit += 1) {
      entry = (entry >>> 1) ^ (entry & 1 ? 0xedb88320 : 0);
    }
    return entry;
  });

  function invalidArchive() {
    return new Error('无法读取 Excel 文件，请重新下载未加密的 .xlsx。');
  }

  function indexArchive(buffer) {
    const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const u16 = (offset) => view.getUint16(offset, true);
    const u32 = (offset) => view.getUint32(offset, true);
    if (bytes.length > maxArchiveSize) throw new Error('Excel 文件超过 25 MB，请分批导出。');
    // ZIP ends with this record and an optional comment of at most 65535 bytes.
    let end = bytes.length - 22;
    while (end >= 0 && end >= bytes.length - 65557) {
      if (u32(end) === 0x06054b50 && end + 22 + u16(end + 20) === bytes.length) break;
      end -= 1;
    }
    if (end < 0 || end < bytes.length - 65557 || u16(end + 4) || u16(end + 6)) throw invalidArchive();
    const count = u16(end + 10);
    const directory = u32(end + 16);
    const directoryEnd = directory + u32(end + 12);
    if (count === 0 || count > 1024 || count !== u16(end + 8) || directoryEnd !== end) throw invalidArchive();

    const entries = new Map();
    let record = directory;
    for (let i = 0; i < count; i += 1) {
      if (record + 46 > directoryEnd || u32(record) !== 0x02014b50) throw invalidArchive();
      const nameEnd = record + 46 + u16(record + 28);
      const next = nameEnd + u16(record + 30) + u16(record + 32);
      if (next > directoryEnd || u16(record + 34)) throw invalidArchive();
      const name = utf8.decode(bytes.subarray(record + 46, nameEnd));
      if (entries.has(name)) throw invalidArchive();
      entries.set(name, {
        flags: u16(record + 8), method: u16(record + 10), crc: u32(record + 16), compressed: u32(record + 20),
        size: u32(record + 24), offset: u32(record + 42),
      });
      record = next;
    }
    if (record !== directoryEnd) throw invalidArchive();

    function getPart(name) {
      const entry = entries.get(name);
      if (!entry) return null;
      const { flags, method, crc, compressed, size, offset } = entry;
      if (size > maxPartSize) throw new Error('Excel 工作表内容过大，请分批导出。');
      if ((flags & 0x2041) || ![0, 8].includes(method) || offset + 30 > directory
          || u32(offset) !== 0x04034b50 || flags !== u16(offset + 6) || method !== u16(offset + 8)) {
        throw invalidArchive();
      }
      const nameEnd = offset + 30 + u16(offset + 26);
      const start = nameEnd + u16(offset + 28);
      if (start + compressed > directory || utf8.decode(bytes.subarray(offset + 30, nameEnd)) !== name) {
        throw invalidArchive();
      }
      return { method, size, crc, data: bytes.subarray(start, start + compressed) };
    }

    return getPart;
  }

  async function unpack({ data, method, size }) {
    if (method === 0) {
      if (data.length !== size) throw invalidArchive();
      return data;
    }
    let decompression;
    try {
      decompression = new DecompressionStream('deflate-raw');
    } catch {
      throw new Error('此浏览器不支持解压 Excel 文件，请使用新版 Edge、Chrome 或 Firefox。');
    }
    const output = new Uint8Array(size);
    const stream = new Blob([data]).stream().pipeThrough(decompression).getReader();
    let offset = 0;
    try {
      for (let chunk = await stream.read(); !chunk.done; chunk = await stream.read()) {
        if (offset + chunk.value.length > size) {
          await stream.cancel();
          throw invalidArchive();
        }
        output.set(chunk.value, offset);
        offset += chunk.value.length;
      }
    } catch {
      throw invalidArchive();
    } finally {
      stream.releaseLock();
    }
    if (offset !== size) throw invalidArchive();
    return output;
  }

  const localName = (name) => name.slice(name.lastIndexOf(':') + 1);

  function checksum(bytes) {
    let crc = 0xffffffff;
    for (const byte of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 0xff];
    return (crc ^ 0xffffffff) >>> 0;
  }

  function parseXml(bytes, rootName) {
    const root = { children: [] };
    const stack = [root];
    let count = 0;
    const invalidXml = () => new Error('Excel 中的工作表 XML 格式有误，请重新导出。');
    try {
      const parser = sax.parser(true, { strictEntities: true });
      parser.ondoctype = () => { throw invalidXml(); };
      parser.onerror = () => { throw invalidXml(); };
      parser.onopentag = ({ name, attributes }) => {
        if (++count > 450000 || stack.length > 80) throw invalidXml();
        const node = { name: localName(name), attributes, children: [], text: '' };
        stack.at(-1).children.push(node);
        stack.push(node);
      };
      parser.onclosetag = () => stack.pop();
      const appendText = (value) => {
        if (stack.length > 1) stack.at(-1).text += value;
      };
      parser.ontext = appendText;
      parser.oncdata = appendText;
      const xml = utf8.decode(bytes);
      // Short writes let SAX enforce its internal input buffer limits.
      for (let offset = 0; offset < xml.length; offset += 32768) {
        parser.write(xml.slice(offset, offset + 32768));
      }
      parser.close();
      if (root.children.length !== 1 || root.children[0].name !== rootName) throw invalidXml();
      return root.children[0];
    } catch {
      throw invalidXml();
    }
  }

  const child = (node, name) => node?.children.find((entry) => entry.name === name);

  function internalPart(relation) {
    if (!relation || relation.attributes.TargetMode === 'External') throw invalidArchive();
    const target = relation.attributes.Target;
    if (!target) throw invalidArchive();
    const path = target.startsWith('/') ? target.slice(1) : `xl/${target}`;
    // Known XLSX workbook parts use local slash-separated paths and never fetch URLs.
    if (!/^xl\/(?:[^/\\:?#%]+\/)*[^/\\:?#%]+$/.test(path)
        || path.split('/').some((segment) => segment === '.' || segment === '..')) {
      throw invalidArchive();
    }
    return path;
  }

  function textOf(node) {
    if (!node) return null;
    const plain = child(node, 't');
    const value = plain?.text ?? node.children
      .filter((entry) => entry.name === 'r').map((run) => child(run, 't')?.text ?? '').join('');
    return value.replace(/_x([\da-f]{4})_/gi, (_, number) => String.fromCharCode(parseInt(number, 16)));
  }

  function cellValue(cell, shared) {
    if (child(cell, 'f')) return null;
    if (cell.attributes.t === 'inlineStr') return textOf(child(cell, 'is'));
    const value = child(cell, 'v')?.text;
    if (value === undefined || cell.attributes.t === 'e') return null;
    if (cell.attributes.t !== 's') return value;
    if (!/^\d+$/.test(value) || shared[Number(value)] === undefined) throw invalidArchive();
    return shared[Number(value)];
  }

  function sheetRows(sheet, shared) {
    const data = child(sheet, 'sheetData');
    if (!data) throw invalidArchive();
    const rows = [];
    for (const row of data.children) {
      if (row.name !== 'row') continue;
      let column = 0;
      const values = [];
      for (const cell of row.children) {
        if (cell.name !== 'c') continue;
        if (cell.attributes.r !== undefined) {
          const letters = /^([A-Z]{1,3})[1-9]\d*$/.exec(cell.attributes.r)?.[1];
          if (!letters) throw invalidArchive();
          column = 0;
          for (const letter of letters) column = column * 26 + letter.charCodeAt(0) - 64;
          column -= 1;
        }
        if (column >= 128) throw new Error('Excel 列数过多，请直接导出教务查询结果。');
        while (values.length < column) values.push(null);
        values[column] = cellValue(cell, shared);
        column += 1;
      }
      if (values.some((value) => value !== '' && value !== null)) rows.push(values);
      if (rows.length > 30000) throw new Error('Excel 行数过多，请分批导出。');
    }
    return rows;
  }

  async function readRows(buffer) {
    if (!sax) throw new Error('Excel 读取组件未加载，请刷新页面。');
    const getPart = indexArchive(buffer);
    const readXml = async (name, rootName) => {
      const part = getPart(name);
      if (!part) throw invalidArchive();
      const data = await unpack(part);
      if (checksum(data) !== part.crc) throw invalidArchive();
      return parseXml(data, rootName);
    };
    const work = await readXml(workbookPart, 'workbook');
    const links = await readXml(workbookRelations, 'Relationships');
    const firstSheet = child(child(work, 'sheets'), 'sheet');
    const sheetId = Object.entries(firstSheet?.attributes || {})
      .find(([name]) => name.includes(':') && localName(name) === 'id')?.[1];
    if (!sheetId) throw invalidArchive();
    const relationships = links.children.filter((entry) => entry.name === 'Relationship');
    const sheetLink = relationships.find(({ attributes }) => attributes.Id === sheetId
      && attributes.Type?.endsWith('/worksheet'));
    const sheet = await readXml(internalPart(sheetLink), 'worksheet');
    const usesSharedStrings = child(sheet, 'sheetData')?.children.some((row) => row.children
      .some((entry) => entry.name === 'c' && entry.attributes.t === 's' && !child(entry, 'f')));
    let shared = [];
    if (usesSharedStrings) {
      const stringsLink = relationships.find(({ attributes }) => attributes.Type?.endsWith('/sharedStrings'));
      const strings = await readXml(internalPart(stringsLink), 'sst');
      shared = strings.children.filter((entry) => entry.name === 'si').map(textOf);
    }
    return sheetRows(sheet, shared);
  }

  const reader = Object.freeze({ readRows });
  if (isCommonJS) module.exports = reader;
  else globalThis.CampusXlsxReader = reader;
})();
