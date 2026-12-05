const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const { crc32, deflateSync } = require('node:zlib');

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

test('retains labeled web links from the HTML alternative while keeping plain body text', () => {
  const source = [
    'Subject: 活动报名',
    'Content-Type: multipart/alternative; boundary="options"',
    '',
    '--options', 'Content-Type: text/plain; charset=utf-8', '', '报名请查看通知',
    '--options', 'Content-Type: text/html; charset=utf-8', '',
    '<p><a class="cta" href="https://events.example/register?id=1&amp;group=2"> <strong>活动</strong>报名 &amp; 说明 </a></p>',
    '<p><a href="https://events.example/register?id=1&amp;group=2">再次报名</a></p>',
    '<p><a href="mailto:info@example.edu">联系邮箱</a><a href="/poster">相对地址</a></p>',
    '--options--',
  ].join('\r\n');

  const row = mail.parseEml(source);
  assert.equal(row.body, '报名请查看通知');
  assert.deepEqual(row.links, [{
    label: '活动报名 & 说明',
    url: 'https://events.example/register?id=1&group=2',
  }]);
});

function grayscalePng(width, height) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  const chunk = (kind, content) => {
    const payload = Buffer.concat([Buffer.from(kind), content]);
    const size = Buffer.alloc(4);
    const checksum = Buffer.alloc(4);
    size.writeUInt32BE(content.length);
    checksum.writeUInt32BE(crc32(payload));
    return Buffer.concat([size, payload, checksum]);
  };
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.alloc((width + 1) * height))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

test('ordinary file import keeps real embedded posters in display order', async () => {
  const first = grayscalePng(400, 500).toString('base64');
  const second = grayscalePng(500, 600).toString('base64');
  const small = grayscalePng(24, 24).toString('base64');
  const source = [
    'Subject: 活动海报', 'Content-Type: multipart/related; boundary="event"', '',
    '--event', 'Content-Type: text/html; charset=utf-8', '',
    '<p>详见海报</p><img src="cid:first%40id"><img src="cid:second@id"><img src="cid:icon"><img src="https://events.example/remote.png">',
    '--event', 'Content-Type: image/png; name="第二张.png"', 'Content-ID: <second@id>',
    'Content-Disposition: inline', 'Content-Transfer-Encoding: base64', '', second,
    '--event', 'Content-Type: image/png; name="第一张.png"', 'Content-ID: <first@id>',
    'Content-Disposition: inline', 'Content-Transfer-Encoding: base64', '', first,
    '--event', 'Content-Type: image/png; name="logo.png"', 'Content-ID: <icon>',
    'Content-Disposition: inline', 'Content-Transfer-Encoding: base64', '', small,
    '--event', 'Content-Type: image/png; name="普通附件.png"', 'Content-Disposition: attachment',
    'Content-Transfer-Encoding: base64', '', first,
    '--event--',
  ].join('\r\n');

  const { rows, errors } = await mail.parseFiles([makeFile('活动海报.eml', source)]);
  assert.deepEqual(errors, []);
  assert.equal(rows[0].body, '详见海报');
  assert.deepEqual(rows[0].posters, [
    { name: '第一张.png', mime: 'image/png', base64: first },
    { name: '第二张.png', mime: 'image/png', base64: second },
  ]);
});

test('loads portable links and raster posters from JSON while ignoring disk paths', async () => {
  const poster = grayscalePng(420, 620).toString('base64');
  const source = JSON.stringify({
    subject: '公开讲座',
    html: '<p>报名见 <a href="https://events.example/apply">报名表</a></p>',
    links: [{ label: '官网', url: 'http://events.example/' }, { label: '相对地址', url: '/register' }],
    posters: [
      { name: '海报.png', mime: 'image/png', base64: poster },
      { name: '错误格式.jpg', mime: 'image/jpeg', base64: poster },
      { name: '未支持图形.svg', mime: 'image/svg+xml', base64: Buffer.from('<svg/>').toString('base64') },
    ],
    original: 'mail-data/originals/1.eml',
    images: [{ name: '其他.png', file: '1.png' }],
  });
  const { rows, errors } = await mail.parseFiles([makeFile('邮件.json', source)]);
  assert.deepEqual(errors, []);
  assert.equal(rows[0].body, '报名见 报名表');
  assert.deepEqual(rows[0].links, [
    { label: '官网', url: 'http://events.example/' },
    { label: '报名表', url: 'https://events.example/apply' },
  ]);
  assert.deepEqual(rows[0].posters, [{ name: '海报.png', mime: 'image/png', base64: poster }]);
  assert.equal(Object.hasOwn(rows[0], 'original'), false);
  assert.equal(Object.hasOwn(rows[0], 'images'), false);
});

test('MBOX import preserves bytes of binary MIME posters', async () => {
  const poster = grayscalePng(400, 500);
  const source = Buffer.concat([
    Buffer.from([
      'From campus@example.edu Tue Dec 1 14:04:00 2026',
      'Subject: 活动海报', 'Content-Type: multipart/related; boundary="event"', '',
      '--event', 'Content-Type: text/html; charset=utf-8', '', '<img src="cid:poster">',
      '--event', 'Content-Type: image/png; name="海报.png"', 'Content-ID: <poster>',
      'Content-Transfer-Encoding: binary', '', '',
    ].join('\r\n')),
    poster,
    Buffer.from('\r\n--event--\r\n'),
  ]);
  const { rows, errors } = await mail.parseFiles([makeFile('收件箱.mbox', source)]);
  assert.deepEqual(errors, []);
  assert.deepEqual(rows[0].posters, [{ name: '海报.png', mime: 'image/png', base64: poster.toString('base64') }]);
});
