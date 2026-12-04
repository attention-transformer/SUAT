const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { crc32, deflateSync } = require('node:zlib');

const implementation = path.join(__dirname, '..', 'src', 'mail-images.cjs');
const images = fs.existsSync(implementation) ? require(implementation) : {};

function png(width, height) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  const chunk = (name, data) => {
    const typeAndData = Buffer.concat([Buffer.from(name), data]);
    const length = Buffer.alloc(4);
    const checksum = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    checksum.writeUInt32BE(crc32(typeAndData));
    return Buffer.concat([length, typeAndData, checksum]);
  };
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', deflateSync(Buffer.alloc(height * (width + 1)))), chunk('IEND', Buffer.alloc(0)),
  ]);
}

function message(html, parts) {
  const body = [
    'From: campus@example.edu', 'Subject: 讲座', 'Content-Type: multipart/related; boundary="poster"', '',
    '--poster', 'Content-Type: text/html; charset=utf-8', '', html,
  ];
  for (const { id, name, bytes, disposition = 'inline', mediaType = 'image/png' } of parts) {
    body.push('--poster', `Content-Type: ${mediaType}`);
    if (id) body.push(`Content-ID: <${id}>`);
    body.push(`Content-Disposition: ${disposition}; filename="${name}"`, 'Content-Transfer-Encoding: base64', '', bytes.toString('base64'));
  }
  body.push('--poster--', '');
  return Buffer.from(body.join('\r\n'));
}

test('extracts real posters in referenced order and reuses files across mail imports', t => {
  assert.equal(typeof images.extractImages, 'function');
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'campus-raster-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const first = png(650, 850);
  const second = png(450, 650);
  const bytes = message('<img src="cid:chosen%40id"><img src="cid:second@id">', [
    { id: 'second@id', name: '资料.png', bytes: second },
    { id: 'chosen@id', name: '海报.png', bytes: first },
    { id: 'duplicate@id', name: 'copy.png', bytes: first },
  ]);
  const names = images.extractImages(bytes, folder);
  assert.deepEqual(names.map(item => item.name), ['海报.png', '资料.png']);
  assert.match(names[0].file, /^[a-f0-9]+\.png$/);
  assert.deepEqual(fs.readFileSync(path.join(folder, names[0].file)), first);
  assert.deepEqual(fs.readFileSync(path.join(folder, names[1].file)), second);
  assert.deepEqual(images.extractImages(bytes, folder), names);
  assert.equal(fs.readdirSync(folder).length, 2);
});

test('ignores remote images, small inline graphics, unattached content, and MIME impostors', t => {
  assert.equal(typeof images.extractImages, 'function');
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'campus-img-check-'));
  t.after(() => fs.rmSync(temporary, { recursive: true, force: true }));
  const folder = path.join(temporary, 'created-by-extractor');
  const data = message('<img src="https://example.edu/remote.png"><img src="cid:icon"><img src="cid:bad">', [
    { id: 'icon', name: 'signature.png', bytes: png(64, 64) },
    { name: '普通附件.png', bytes: png(500, 700), disposition: 'attachment' },
    { id: 'bad', name: 'fake.png', bytes: Buffer.from('hidden HTML') },
    { id: 'mismatch', name: 'mislabel.jpg', bytes: png(500, 700), mediaType: 'image/jpeg' },
  ]);
  assert.deepEqual(images.extractImages(data, folder), []);
  assert.deepEqual(fs.readdirSync(folder), []);
});

test('preserves actual byte sequences when a MIME part uses binary transfer encoding', t => {
  assert.equal(typeof images.extractImages, 'function');
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'campus-bin-image-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const expected = png(650, 850);
  const bytes = Buffer.concat([
    Buffer.from('Subject: Poster\r\nContent-Type: multipart/related; boundary="encoded"\r\n\r\n' +
      '--encoded\r\nContent-Type: image/png\r\nContent-Transfer-Encoding: binary\r\nContent-ID: <poster>\r\n\r\n'),
    expected,
    Buffer.from('\r\n--encoded--\r\n'),
  ]);
  const result = images.extractImages(bytes, folder);
  assert.equal(result.length, 1);
  assert.deepEqual(fs.readFileSync(path.join(folder, result[0].file)), expected);
});
