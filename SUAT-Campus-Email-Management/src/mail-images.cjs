'use strict';

const { createHash } = require('node:crypto');
const { mkdirSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { readMailMedia, rasterSize, imageTypes } = require('./mail-import.js');

const maximumBytes = 12 * 1024 * 1024;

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
    const size = rasterSize(data, part.type);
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
