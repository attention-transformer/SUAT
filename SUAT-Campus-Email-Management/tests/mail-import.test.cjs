const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');

const implementation = path.join(__dirname, '..', 'src', 'mail-import.js');
if (fs.existsSync(implementation)) require(implementation);
const mail = globalThis.CampusImport || {};
const makeFile = (name, data) => new File([data], name);

test('decodes folded encoded headers, text transfer encodings and attachment names', () => {
  assert.equal(typeof mail.parseEml, 'function');
  const source = [
    'From: =?UTF-8?B?5a2m5pyv6YKu566x?= <Faculty@example.edu>',
    'Subject: =?UTF-8?B?5a2m5pyv?=',
    ' =?UTF-8?Q?=E8=AE=B2=E5=BA=A7?=',
    'Date: Tue, 1 Dec 2026 14:04:00 +0800',
    'Message-ID: <mail-1@example.edu>',
    'Content-Type: multipart/mixed; boundary="mixed"',
    '',
    '--mixed',
    'Content-Type: multipart/alternative; boundary="alts"',
    '',
    '--alts',
    'Content-Type: text/plain; charset=gb18030',
    'Content-Transfer-Encoding: quoted-printable',
    '',
    '=C4=E3=BA=C3',
    '--alts',
    'Content-Type: text/html; charset=utf-8',
    'Content-Transfer-Encoding: base64',
    '',
    'PGI+aWdub3JlIG1lPC9iPg==',
    '--alts--',
    '--mixed',
    'Content-Type: application/pdf',
    "Content-Disposition: attachment; filename*0*=UTF-8''%E8%AE%B2;",
    ' filename*1*=%E4%B9%89.pdf',
    'Content-Transfer-Encoding: base64',
    '',
    'dGVzdA==',
    '--mixed--',
  ].join('\r\n');
  assert.deepEqual(mail.parseEml(source), {
    senderName: '学术邮箱', senderEmail: 'Faculty@example.edu', subject: '学术讲座', body: '你好',
    date: '2026-12-01T06:04:00.000Z', messageId: 'mail-1@example.edu', attachments: ['讲义.pdf'], folder: '',
  });
});

test('reads HTML email as plain text without embedded resources', () => {
  assert.equal(typeof mail.parseEml, 'function');
  const { body } = mail.parseEml('Subject: Notice\nContent-Type: text/html; charset=utf-8\n\n' +
    '<style>p{background:url(https://example.edu/a)}</style><script>alert(1)</script>' +
    '<p>课程 &amp; 报告<img src="https://example.edu/c?d=&gt;" alt=" poster"></p><p>&#x6DF1;圳<br>地点</p>');
  assert.equal(body, '课程 & 报告 poster\n深圳\n地点');
});

test('imports mixed supported files, decodes quoted mbox lines and reports malformed entries', async () => {
  assert.equal(typeof mail.parseFiles, 'function');
  const mbox = [
    'From one@example.edu Tue Dec 1 14:04:00 2026',
    'From: One <one@example.edu>', 'Subject: 主题一', '', '正文', '>From quoted line', '',
    'From - Wed Dec 2 08:00:00 2026',
    'From: Two <two@example.edu>', 'Subject: 主题二', '', '第二封', '',
  ].join('\n');
  const json = JSON.stringify({ messages: [{ 发件人: '图书馆 <lib@example.edu>', 标题: '馆务', 正文: '开馆时间', 日期: '2026-12-01 08:00' }, null] });
  const { rows, errors } = await mail.parseFiles([
    makeFile('收件箱.mbox', mbox), makeFile('校园通知.json', json), makeFile('坏邮件.eml', 'bad'), makeFile('x.pdf', 'dummy'),
  ]);
  assert.deepEqual(rows.map(row => row.subject), ['主题一', '主题二', '馆务']);
  assert.equal(rows[0].body, '正文\nFrom quoted line');
  assert.equal(rows[0].folder, '收件箱');
  assert.equal(rows[2].senderName, '图书馆');
  assert.equal(rows[2].senderEmail, 'lib@example.edu');
  assert.equal(rows[2].date, '2026-12-01T00:00:00.000Z');
  assert.equal(errors.length, 3);
});

test('deduplicates message IDs and distinguishes no-ID messages with different dates or content', () => {
  assert.equal(typeof mail.identity, 'function');
  assert.equal(mail.identity({ messageId: '<x@school.EDU>', body: 'a' }), mail.identity({ messageId: 'x@school.edu', body: 'b' }));
  const entry = { senderName: '图书馆', senderEmail: 'a@example.edu', subject: '讲座', date: '2026-12-01T08:00:00.000Z', body: '地点 X' };
  assert.notEqual(mail.identity(entry), mail.identity({ ...entry, body: '地点 Y' }));
  assert.notEqual(mail.identity(entry), mail.identity({ ...entry, date: '2026-12-02T08:00:00.000Z' }));
  assert.equal(mail.identity(entry), mail.identity({ ...entry, senderEmail: 'A@EXAMPLE.EDU', folder: '归档' }));
});
