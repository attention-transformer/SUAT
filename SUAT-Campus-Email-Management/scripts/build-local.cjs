'use strict';

const { createHash } = require('node:crypto');
const { lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } = require('node:fs');
const { basename, dirname, isAbsolute, join, relative, resolve, sep } = require('node:path');
const { identity, parseEml } = require('../src/mail-import.js');
const { extractImages } = require('../src/mail-images.cjs');
const { renderPage } = require('./render.cjs');

const project = realpathSync(resolve(__dirname, '..'));
const archive = join(project, 'private-archive');
const output = join(archive, 'index.html');
const mailData = join(archive, 'mail-data');
const originals = join(mailData, 'originals');
const images = join(mailData, 'images');

function isWithin(parent, candidate) {
  const offset = relative(parent, candidate);
  return offset !== '..' && !offset.startsWith(`..${sep}`) && !isAbsolute(offset);
}

function checkArchivePath(path, isDirectory) {
  const file = lstatSync(path, { throwIfNoEntry: false });
  if (!file) return;
  if (file.isSymbolicLink() || (isDirectory ? !file.isDirectory() : !file.isFile())) {
    throw new Error('档案输出路径已存在且类型不符。请检查 private-archive 的目录和文件。');
  }
}

function* emlFiles(directory) {
  const entries = readdirSync(directory, { withFileTypes: true });
  for (const entry of entries) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) yield* emlFiles(path);
    else if (entry.isFile() && /\.eml$/i.test(entry.name)) yield path;
  }
}

function addAssets(message, content) {
  const hash = createHash('sha256').update(content).digest('hex');
  const filename = `${hash}.eml`;
  const original = join(originals, filename);
  mkdirSync(originals, { recursive: true });
  try {
    writeFileSync(original, content, { flag: 'wx' });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    checkArchivePath(original, false);
  }
  message.original = `mail-data/originals/${filename}`;
  message.images = extractImages(content, images);
}

function main(args) {
  if (args.length !== 1) {
    throw new Error('用法：node scripts/build-local.cjs "包含 EML 原件的目录"');
  }
  const input = realpathSync(resolve(args[0]));
  if (!lstatSync(input).isDirectory()) throw new Error('请选择包含 EML 原件的目录。');
  if (isWithin(input, archive) || isWithin(archive, input)) {
    throw new Error('请选择 private-archive 之外且不包含该输出目录的邮件导出目录。');
  }
  for (const directory of [archive, mailData, originals, images]) checkArchivePath(directory, true);
  checkArchivePath(output, false);

  const unique = new Map();
  let unreadable = 0;
  let duplicates = 0;
  for (const path of emlFiles(input)) {
    let content;
    let message;
    try {
      content = readFileSync(path);
      const folder = dirname(path);
      const name = basename(folder);
      message = parseEml(content, folder === input || name.toLowerCase() === 'inbox' ? '收件箱' : name);
    } catch {
      unreadable++;
      continue;
    }
    const key = identity(message);
    if (unique.has(key)) {
      duplicates++;
      continue;
    }
    addAssets(message, content);
    unique.set(key, message);
  }

  if (!unique.size) throw new Error(`目录中没有可解析的 EML 邮件。无法读取 ${unreadable} 个 EML 文件。`);
  renderPage({
    messages: [...unique.values()],
    note: '本机私有档案。此文件与相邻的 mail-data 文件夹包含邮件内容，请留在本机。',
  }, output);
  console.log(`已生成 private-archive/index.html。保存 ${unique.size} 封邮件，跳过 ${duplicates} 封重复邮件，${unreadable} 个 EML 文件无法读取。`);
}

try {
  main(process.argv.slice(2));
} catch (error) {
  console.error(`本机档案生成失败：${error.message}`);
  process.exitCode = 1;
}
