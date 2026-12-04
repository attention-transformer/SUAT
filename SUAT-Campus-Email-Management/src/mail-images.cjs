'use strict';

const { createHash } = require('node:crypto');
const { mkdirSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { readMailMedia } = require('./mail-import.js');

const pngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const jpegFrames = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);
const imageTypes = new Map([
  ['image/jpeg', 'jpg'], ['image/jpg', 'jpg'], ['image/pjpeg', 'jpg'],
  ['image/png', 'png'], ['image/gif', 'gif'], ['image/webp', 'webp'],
]);
const maximumBytes = 12 * 1024 * 1024;

function jpegSize(data) {
  if (data[0] !== 0xff || data[1] !== 0xd8 || data.readUInt16BE(data.length - 2) !== 0xffd9) return null;
  let offset = 2;
  while (offset + 5 < data.length && data[offset] === 0xff) {
    while (data[offset] === 0xff) offset++;
    const marker = data[offset++];
    if (marker === 0xd9 || marker === 0xda || offset + 7 > data.length) break;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    const length = data.readUInt16BE(offset);
    if (length < 2 || offset + length > data.length) break;
    if (jpegFrames.has(marker) && length >= 8) return [data.readUInt16BE(offset + 5), data.readUInt16BE(offset + 3)];
    offset += length;
  }
  return null;
}

function pngSize(data) {
  if (data.length < 45 || !pngSignature.equals(data.subarray(0, 8)) || data.readUInt32BE(8) !== 13 ||
      data.toString('latin1', 12, 16) !== 'IHDR' || data.toString('latin1', data.length - 8, data.length - 4) !== 'IEND') return null;
  return [data.readUInt32BE(16), data.readUInt32BE(20)];
}

function gifSize(data) {
  if (!/^(GIF87a|GIF89a)$/.test(data.toString('latin1', 0, 6)) || data.at(-1) !== 0x3b) return null;
  return [data.readUInt16LE(6), data.readUInt16LE(8)];
}

function webpSize(data) {
  if (data.length < 30 || data.toString('latin1', 0, 4) !== 'RIFF' || data.readUInt32LE(4) + 8 !== data.length ||
      data.toString('latin1', 8, 12) !== 'WEBP') return null;
  const chunk = data.toString('latin1', 12, 16);
  const chunkLength = data.readUInt32LE(16);
  if (chunkLength > data.length - 20) return null;
  if (chunk === 'VP8X' && chunkLength >= 10) return [data.readUIntLE(24, 3) + 1, data.readUIntLE(27, 3) + 1];
  if (chunk === 'VP8L' && chunkLength >= 5 && data[20] === 0x2f) {
    const size = data.readUInt32LE(21);
    return [(size & 0x3fff) + 1, ((size >>> 14) & 0x3fff) + 1];
  }
  if (chunk === 'VP8 ' && chunkLength >= 10 && data[23] === 0x9d && data[24] === 0x01 && data[25] === 0x2a) {
    return [data.readUInt16LE(26) & 0x3fff, data.readUInt16LE(28) & 0x3fff];
  }
  return null;
}

const imageSize = { gif: gifSize, jpg: jpegSize, png: pngSize, webp: webpSize };

function normalizeReference(value) {
  const text = value.trim().replace(/^<|>$/g, '');
  try {
    return decodeURIComponent(text).toLowerCase();
  } catch {
    return text.toLowerCase();
  }
}

function imageReferences(html) {
  const references = new Map();
  const sources = /\b(?:src|background)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi;
  for (const document of html) {
    for (const [, doubleQuoted, singleQuoted, unquoted] of document.matchAll(sources)) {
      const value = doubleQuoted ?? singleQuoted ?? unquoted;
      const key = normalizeReference(value).replace(/^cid:/, '');
      if (key && !references.has(key)) references.set(key, references.size);
    }
  }
  return references;
}

function safeName(name) {
  return (name.split(/[\\/]/).at(-1) || '')
    .replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, '')
    .trim().slice(0, 120);
}

function extractImages(rawEml, assetDirectory) {
  const { parts, html } = readMailMedia(rawEml, imageTypes);
  const references = imageReferences(html);
  const candidates = parts.map(part => ({
    part,
    position: references.get(normalizeReference(part.id)) ?? references.get(normalizeReference(part.location)) ?? Infinity,
  })).filter(({ part, position }) => Number.isFinite(position) ||
    (part.disposition !== 'attachment' && (part.id || part.disposition === 'inline')),
  ).sort((a, b) => a.position - b.position);

  mkdirSync(assetDirectory, { recursive: true });
  const files = new Set();
  const images = [];
  for (const { part } of candidates) {
    const bytes = part.loadBytes(maximumBytes);
    if (bytes.length < 30 || bytes.length > maximumBytes) continue;
    const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const extension = imageTypes.get(part.type);
    const size = imageSize[extension](data);
    if (!size) continue;
    const [width, height] = size;
    if (width < 240 || height < 240 || width * height < 90000 || width > 16000 || height > 16000 || width * height > 80000000) continue;

    const hash = createHash('sha256').update(data).digest('hex').slice(0, 32);
    const file = `${hash}.${extension}`;
    if (files.has(file)) continue;
    files.add(file);
    try {
      writeFileSync(join(assetDirectory, file), data, { flag: 'wx' });
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
    images.push({ file, name: safeName(part.name) || `邮件图片 ${images.length + 1}` });
    if (images.length >= 10) break;
  }
  return images;
}

module.exports = { extractImages };
