'use strict';

const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { renderPage } = require('./render.cjs');

if (process.argv.length > 2) {
  throw new Error('公开构建只使用仓库中的合成示例。构建自己的 EML 档案请使用 scripts/build-local.cjs。');
}

const root = resolve(__dirname, '..');
const input = JSON.parse(readFileSync(resolve(root, 'data', 'demo-mails.json'), 'utf8'));
const validAddress = /^[\w.+-]+@[\w.-]+\.example$/i;
const allowed = new Set(['senderName', 'senderEmail', 'subject', 'body', 'date', 'messageId', 'attachments', 'folder']);

if (input.demo !== true || !Array.isArray(input.messages) || !input.messages.length ||
    !input.messages.every(row => validAddress.test(row.senderEmail) && validAddress.test(row.messageId) &&
      Object.keys(row).every(key => allowed.has(key)) && Array.isArray(row.attachments) && row.attachments.length === 0)) {
  throw new Error('公开构建要求 .example 合成发件人与邮件编号，且不含附件或原件路径。');
}

renderPage({ demo: true, messages: input.messages }, resolve(root, 'index.html'));
console.log(`已构建 ${input.messages.length} 封合成示例。`);
