((createDirectory) => {
  const directory = createDirectory();
  if (typeof module === 'object' && module.exports) module.exports = directory;
  else globalThis.CampusDirectory = directory;
})(() => {
  'use strict';

  const selectionKeys = ['category', 'campus', 'college', 'purpose'];

  function isDate(value) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const parsed = new Date(`${value}T00:00:00.000Z`);
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().startsWith(value);
  }

  function readQuery(search) {
    const params = new URLSearchParams(search);
    const selections = Object.fromEntries(selectionKeys.map((key) => [key, params.get(key) || 'all']));
    const people = Number(params.get('people'));
    const date = params.get('date') || '';
    const time = params.get('time') || '';
    return {
      ...selections,
      people: Number.isSafeInteger(people) && people > 0 ? people : null,
      date: isDate(date) ? date : '',
      time: /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time) ? time : '',
    };
  }

  function filterSpaces(spaces, criteria) {
    return spaces.filter((space) => (criteria.category === 'all' || criteria.category === space.type)
      && (criteria.campus === 'all' || criteria.campus === space.campus)
      && (criteria.college === 'all' || criteria.college === space.college)
      && (criteria.purpose === 'all' || space.purposes?.includes(criteria.purpose))
      && (criteria.people === null || (Number.isInteger(space.capacity) && space.capacity >= criteria.people)));
  }

  function shareUrl(pageUrl, criteria) {
    const url = new URL(pageUrl);
    url.search = '';
    url.hash = 'facilities';
    for (const key of selectionKeys) {
      if (criteria[key] !== 'all') url.searchParams.set(key, criteria[key]);
    }
    for (const key of ['people', 'date', 'time']) {
      if (criteria[key]) url.searchParams.set(key, criteria[key]);
    }
    return url.href;
  }

  return { filterSpaces, readQuery, shareUrl };
});
