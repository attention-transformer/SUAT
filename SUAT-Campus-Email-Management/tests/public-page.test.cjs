'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { test } = require('node:test');
const { Script } = require('node:vm');
const { classify } = require('../src/mail-classify.js');

const main = resolve(__dirname, '..');

test('published HTML contains the synthetic fixture and valid browser scripts', () => {
  const html = readFileSync(resolve(main, 'index.html'), 'utf8');
  const scripts = [...html.matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/g)];
  assert.equal(scripts.length, 5);
  assert.match(scripts[0][1], /application\/json/);
  const seed = JSON.parse(scripts[0][2]);
  const example = JSON.parse(readFileSync(resolve(main, 'data', 'demo-mails.json'), 'utf8'));
  assert.deepEqual(seed, example);
  assert.ok(seed.demo && seed.messages.length > 0);
  for (const message of seed.messages) {
    assert.match(message.senderEmail, /\.example$/);
    assert.match(message.messageId, /\.example$/);
    assert.equal(message.attachments.length, 0);
    assert.ok(!Object.hasOwn(message, 'images') && !Object.hasOwn(message, 'original'));
  }
  for (const [, , source] of scripts.slice(1)) new Script(source);
  assert.match(html, /7 天内截止/);
  assert.match(html, /仍可报名/);
  assert.match(html, /id="reader-actions"/);
  assert.match(html, /id="restore-file"/);
});

test('public build rejects an external data argument before changing the site', () => {
  const result = spawnSync(process.execPath, [resolve(main, 'scripts', 'build.cjs'), 'non-demo-input.json'], { encoding: 'utf8' });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /公开构建只使用仓库中的合成示例/);
});

test('meeting notices and report titles use the explicit event and subject evidence', () => {
  const input = { senderName: '学术邮箱', senderEmail: 'academic@campus.example' };
  const meeting = classify({ ...input, subject: '【会议通知】教学学术研讨会', body: '报告人：示例教师。活动时间：本周五。' });
  assert.equal(meeting.type, '会议与征稿');
  const talk = classify({ ...input, subject: '药学院系列学术讲座', body: '题为“Polymeric Nanomedicine Platforms”的报告。' });
  assert.deepEqual(talk.disciplines, ['材料', '药学与药物研发']);
});
