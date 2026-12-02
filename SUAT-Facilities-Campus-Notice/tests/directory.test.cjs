'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const directory = require('../directory.js');

test('a known capacity filter excludes rooms with unknown capacity', () => {
  const spaces = [
    { id: 'a', type: 'meeting', campus: '主校区', college: '先行书院', capacity: 4, purposes: ['discussion'] },
    { id: 'b', type: 'meeting', campus: '主校区', college: '先行书院', purposes: ['discussion'] },
    { id: 'c', type: 'meeting', campus: '主校区', college: '曙光书院', capacity: 12, purposes: ['discussion'] },
    { id: 'd', type: 'multipurpose', campus: '主校区', college: '先行书院', capacity: 20, purposes: ['event'] },
  ];
  const matches = directory.filterSpaces(spaces, {
    category: 'meeting', campus: '主校区', college: '先行书院', purpose: 'discussion', people: 4,
  });
  assert.deepEqual(matches.map(({ id }) => id), ['a']);
});

test('sharing keeps only facility conditions and restores them on a private local path', () => {
  const shared = directory.shareUrl(
    'file:///C:/Local%20Preview/dist/index.html?unrelated=yes#classrooms',
    { category: 'meeting', campus: 'all', college: '先行书院', purpose: 'discussion', people: 4,
      date: '2026-12-13', time: '19:00' }
  );
  assert.equal(shared, 'file:///C:/Local%20Preview/dist/index.html?category=meeting&college=%E5%85%88%E8%A1%8C%E4%B9%A6%E9%99%A2&purpose=discussion&people=4&date=2026-12-13&time=19%3A00#facilities');
  assert.deepEqual(directory.readQuery(new URL(shared).search), {
    category: 'meeting', campus: 'all', college: '先行书院', purpose: 'discussion', people: 4,
    date: '2026-12-13', time: '19:00',
  });
});

test('malformed query values never turn into false capacity or date requirements', () => {
  const value = directory.readQuery('?people=4.5&date=2026-02-30&time=29%3A10');
  assert.equal(value.people, null);
  assert.equal(value.date, '');
  assert.equal(value.time, '');
});
