'use strict';

const { mkdirSync, readFileSync, writeFileSync } = require('node:fs');
const { dirname, resolve } = require('node:path');

function readSource(name) {
  return readFileSync(resolve(__dirname, '..', 'src', name), 'utf8').replace(/\r\n/g, '\n');
}

function renderPage(input, output) {
  const seed = JSON.stringify(input).replace(/</g, '\\u003c');
  const page = readSource('mail-page.html')
    .replace('/* INLINE_CSS */', () => readSource('mail-style.css'))
    .replace('/* INLINE_SEED */', () => seed)
    .replace('/* INLINE_IMPORT */', () => readSource('mail-import.js'))
    .replace('/* INLINE_CLASSIFY */', () => readSource('mail-classify.js'))
    .replace('/* INLINE_NOTICES */', () => readSource('mail-notices.js'))
    .replace('/* INLINE_APP */', () => readSource('mail-app.js'));
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, page, 'utf8');
}

module.exports = { renderPage };
