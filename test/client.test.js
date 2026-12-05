// -----------------------------------------------------------------------------
// The client against the fake Readwise and a fake clock: the buckets (our
// share of each published limit, in a sliding minute), one request at a time,
// the paging bounds; then the parsers on odd answers.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BUCKETS, LIMITS } from '../src/constants.js';
import { ReadwiseClient } from '../src/readwise/client.js';
import { CODES } from '../src/readwise/http.js';
import {
  cleanText,
  parseExport,
  parseIso,
  parseList,
  parseReview,
  retryAfterMs,
} from '../src/readwise/parse.js';
import { fakeClock } from './helpers/clock.js';
import { NOW, TOKEN, createFakeReadwise, documentOf } from './helpers/fakeReadwise.js';

function make() {
  const clock = fakeClock({ wall: NOW });
  const rw = createFakeReadwise({ clock });
  const client = new ReadwiseClient({
    token: TOKEN,
    request: rw.request,
    monotonic: clock.monotonic,
    timers: clock.timers,
  });
  return { clock, rw, client };
}

test('the Reader list bucket: 10 a minute, the 11th waits for the first to leave the minute', async () => {
  const { clock, rw, client } = make();
  const done = [];
  for (let i = 0; i < BUCKETS.v3list + 1; i += 1) {
    client.count('new').then(() => done.push(i));
  }
  await clock.advance(0);
  assert.equal(rw.count('list'), BUCKETS.v3list);
  await clock.advance(59_000);
  assert.equal(rw.count('list'), BUCKETS.v3list, 'never more than our share in a minute');
  await clock.advance(1_100);
  assert.equal(rw.count('list'), BUCKETS.v3list + 1);
  const gaps = rw.log.map((r) => r.at);
  assert.ok(gaps.at(-1) - gaps[0] >= 60_000);
  assert.equal(done.length, BUCKETS.v3list + 1);
});

test('buckets are separate; one request in flight at a time; close cuts a wait', async () => {
  const { clock, rw, client } = make();
  let inFlight = 0;
  let peak = 0;
  const request = rw.request;
  rw.request = async (...args) => {
    inFlight += 1;
    peak = Math.max(peak, inFlight);
    await new Promise((resolve) => clock.timers.setTimeout(resolve, 100));
    inFlight -= 1;
    return request(...args);
  };
  client.request = rw.request;
  const all = Promise.all([
    client.auth(),
    client.review(),
    client.count('new'),
    client.count('later'),
  ]);
  await clock.advance(1000);
  await all;
  assert.equal(peak, 1);
  const waits = [];
  for (let i = 0; i < BUCKETS.v3list + 2; i += 1) {
    waits.push(client.count('new').catch((err) => err.code));
  }
  await clock.advance(10_000);
  client.close();
  await clock.advance(0);
  const codes = await Promise.all(waits);
  assert.ok(codes.filter((c) => c === CODES.CLOSED).length >= 2);
});

test('changes: paged with the cursor, bounded to 3 pages a location, complete or not', async () => {
  const { clock, rw, client } = make();
  rw.pageSize = 2;
  for (let i = 0; i < 5; i += 1) {
    rw.documents.push(documentOf({ location: 'new', savedAt: NOW - 1000 }));
  }
  const since = NOW - 60_000;
  const p = client.documentsSince(since);
  await clock.advance(0);
  const result = await p;
  assert.equal(result.complete, true);
  assert.equal(result.documents.length, 5);
  assert.equal(result.serverNow, NOW);
  // A fresh client (the buckets of the first are partly spent): 10 changes in one location.
  const second = make();
  second.rw.pageSize = 2;
  for (let i = 0; i < 10; i += 1) {
    second.rw.documents.push(documentOf({ location: 'new', savedAt: NOW - 1000 }));
  }
  const q = second.client.documentsSince(since);
  await second.clock.advance(0);
  const cut = await q;
  assert.equal(cut.complete, false);
  assert.deepEqual(cut.cut, ['new']);
  assert.equal(cut.documents.length, 0, 'the cut location is dropped, never half announced');
  const newCalls = second.rw.log.filter((r) => r.query.location === 'new');
  assert.equal(newCalls.length, LIMITS.CHANGE_PAGES);
  assert.equal(newCalls.at(-1).query.pageCursor, 'c4');
});

test('the review: 404 is "none"; another error is an error; the token in the header only', async () => {
  const { clock, rw, client } = make();
  rw.review = null;
  const p = client.review();
  await clock.advance(0);
  assert.deepEqual(await p, { none: true, serverNow: null });
  rw.fail.review = 'notjson';
  const q = assert.rejects(client.review(), (err) => err.code === CODES.BAD_ANSWER);
  await clock.advance(0);
  await q;
  assert.ok(rw.log.every((r) => !r.url.includes(TOKEN)));
});

test('parsers: strict, bounded, no prototype key, unknown stays unknown', () => {
  assert.equal(
    parseIso('2022-12-08T02:53:29.639650+00:00'),
    Date.parse('2022-12-08T02:53:29.639Z'),
  );
  assert.equal(parseIso('yesterday'), null);
  assert.equal(cleanText('a\u0000b\u2028c   d', 100), 'a b c d');
  assert.equal(cleanText('x'.repeat(50), 10).length, 10);
  assert.equal(parseReview({ review_id: '5', highlights: [] }), null);
  const review = parseReview({
    review_id: 5,
    review_completed: 'yes',
    highlights: [
      { text: '' },
      { text: ' A  text ', title: 'T', highlight_url: 'javascript:alert(1)' },
    ],
  });
  assert.equal(review.completed, null);
  assert.equal(review.count, 2);
  assert.deepEqual(review.highlights, [{ text: 'A text', title: 'T', author: '', url: '' }]);
  assert.equal(parseReview({ review_id: 5, highlights: [] }).count, null, 'an empty list is not 0');
  const list = parseList(
    JSON.parse(
      '{"count": "12", "nextPageCursor": "bad cursor", "results": [{"__proto__": {"id": "x"}}, {"id": "UPPER"}, {"id": "01habcdefghij", "location": "elsewhere", "category": "book", "word_count": -1}]}',
    ),
  );
  assert.equal(list.count, null);
  assert.equal(list.next, null);
  assert.equal(list.documents.length, 1);
  assert.equal(list.documents[0].location, null);
  assert.equal(list.documents[0].category, null);
  assert.equal(list.documents[0].wordCount, null);
  assert.equal(parseList({ count: 3 }), null);
  const exported = parseExport({
    nextPageCursor: null,
    results: [
      {
        title: 't',
        category: 'books',
        highlights: [
          { id: 1, text: 'kept', created_at: '2026-01-01T00:00:00Z' },
          { id: 2, text: 'gone', is_deleted: true },
          { id: 3, text: 'discarded', is_discard: true },
          { id: '4', text: 'bad id' },
        ],
      },
    ],
  });
  assert.deepEqual(
    exported.highlights.map((h) => h.id),
    ['1'],
  );
});

test('Retry-After: seconds, an HTTP date against the Date header, a huge value capped', () => {
  assert.equal(retryAfterMs({ 'retry-after': '30' }), 30_000);
  assert.equal(
    retryAfterMs({
      'retry-after': 'Sat, 05 Dec 2026 08:01:00 GMT',
      date: 'Sat, 05 Dec 2026 08:00:00 GMT',
    }),
    60_000,
  );
  assert.equal(retryAfterMs({ 'retry-after': '99999999999999' }), 1e12);
  assert.equal(retryAfterMs({}), null);
});

test('parsers: a cursor that is there but unreadable is flagged, not the end of the list', () => {
  const list = (cursor) => parseList({ results: [], nextPageCursor: cursor });
  assert.deepEqual(
    [list(undefined).unreadable, list(null).unreadable, list('abc').unreadable],
    [false, false, false],
  );
  for (const bad of ['a b', '', 'x'.repeat(201), 5]) assert.equal(list(bad).unreadable, true);
  assert.equal(parseExport({ results: [], nextPageCursor: 'a b' }).unreadable, true);
});

test('documentsSince reads by location, never the feed, and cuts one location alone', async () => {
  const { rw, client } = make();
  rw.pageSize = 1;
  const at = NOW - 1000;
  for (let i = 0; i < 5; i += 1) rw.documents.push(documentOf({ location: 'new', savedAt: at }));
  rw.documents.push(documentOf({ location: 'later', savedAt: at }));
  rw.documents.push(documentOf({ location: 'feed', category: 'rss', savedAt: at }));
  const result = await client.documentsSince(NOW - 60_000);
  assert.deepEqual(result.cut, ['new']);
  assert.equal(result.complete, false);
  assert.deepEqual(
    result.documents.map((d) => d.location),
    ['later'],
  );
  assert.ok(rw.log.every((r) => r.query.location !== 'feed'));
});
