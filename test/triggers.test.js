import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EVENT_MAX_AGE_MS, LIMITS, OVERLAP_MS } from '../src/constants.js';
import { detectDocuments, detectHighlights, detectReview } from '../src/triggers.js';

const NOW = Date.parse('2026-12-05T08:00:00Z');
const MIN = 60_000;
const doc = (id, over = {}) => ({
  id: `01h${String(id).padStart(10, '0')}`,
  parentId: null,
  location: 'new',
  savedAt: NOW - MIN,
  lastMovedAt: NOW - MIN,
  ...over,
});

test('review: first reading is a reference; a new id is ready; completed only on false -> true', () => {
  const review = { reviewId: 1, completed: false };
  assert.deepEqual(detectReview(null, review), {
    ready: false,
    completed: false,
    ref: { id: 1, completed: false },
  });
  assert.equal(
    detectReview({ id: 1, completed: false }, { reviewId: 2, completed: false }).ready,
    true,
  );
  assert.equal(
    detectReview({ id: 1, completed: false }, { reviewId: 1, completed: true }).completed,
    true,
  );
  assert.equal(
    detectReview({ id: 1, completed: true }, { reviewId: 1, completed: true }).completed,
    false,
  );
  assert.equal(
    detectReview({ id: 1, completed: null }, { reviewId: 1, completed: true }).completed,
    false,
  );
  const unknown = detectReview({ id: 1, completed: false }, { reviewId: 1, completed: null });
  assert.deepEqual(
    unknown.ref,
    { id: 1, completed: false },
    'an unreadable state keeps the reference',
  );
});

test('review: an empty review (count null) never announces, even with a new id, and keeps the reference', () => {
  const ref = { id: 1, completed: false };
  const empty = { reviewId: 2, completed: false, count: null };
  assert.deepEqual(detectReview(ref, empty), { ready: false, completed: false, ref });
  assert.deepEqual(detectReview(null, empty), { ready: false, completed: false, ref: null });
  assert.equal(detectReview(ref, { reviewId: 2, completed: false, count: 3 }).ready, true);
});

test('documents: saved and finished once, young only, no feed, no Reader highlight', () => {
  const ref = { since: NOW - 15 * MIN, seen: [] };
  const reading = {
    complete: true,
    serverNow: NOW,
    documents: [
      doc(1),
      doc(2, { location: 'feed' }),
      doc(3, { parentId: 'x' }),
      doc(4, { location: 'archive', savedAt: NOW - 90 * 24 * 60 * MIN }),
      doc(5, { savedAt: NOW - EVENT_MAX_AGE_MS - 1 }),
      doc(6, { savedAt: ref.since - OVERLAP_MS - 1 }),
      doc(7, { savedAt: null }),
    ],
  };
  const first = detectDocuments(ref, reading);
  assert.deepEqual(
    first.saved.map((d) => d.id),
    [doc(1).id],
  );
  assert.deepEqual(
    first.finished.map((d) => d.id),
    [doc(4).id],
  );
  assert.equal(first.ref.since, NOW);
  const again = detectDocuments(first.ref, { ...reading, serverNow: NOW + MIN });
  assert.equal(again.saved.length + again.finished.length, 0, 'never twice');
  // Moved to the archive again later: a new "finished".
  const moved = detectDocuments(again.ref, {
    complete: true,
    serverNow: NOW + 20 * MIN,
    documents: [
      doc(4, {
        location: 'archive',
        savedAt: NOW - 90 * 24 * 60 * MIN,
        lastMovedAt: NOW + 19 * MIN,
      }),
    ],
  });
  assert.equal(moved.finished.length, 1);
});

test('after a long stop, a change older than 2 h is not announced, a young one is', () => {
  const ref = { since: NOW - 5 * 3600_000, seen: [] };
  const old = doc(1, { savedAt: NOW - 3 * 3600_000 });
  const young = doc(2, { savedAt: NOW - MIN });
  const result = detectDocuments(ref, { complete: true, serverNow: NOW, documents: [old, young] });
  assert.deepEqual(
    result.saved.map((d) => d.id),
    [young.id],
  );
  const h = detectHighlights(ref, {
    complete: true,
    serverNow: NOW,
    highlights: [{ id: '9', createdAt: NOW - 3 * 3600_000 }],
  });
  assert.equal(h.added.length, 0);
});

test('a batch cut short announces nothing but moves on; no Date keeps the reference', () => {
  const ref = { since: NOW - 15 * MIN, seen: [] };
  const cut = detectDocuments(ref, { complete: false, serverNow: NOW, documents: [doc(1)] });
  assert.equal(cut.saved.length, 0);
  assert.equal(cut.ref.since, NOW);
  const noDate = detectDocuments(ref, { complete: true, serverNow: null, documents: [doc(1)] });
  assert.equal(noDate.saved.length, 1, 'without the server clock, the reference alone decides');
  assert.equal(noDate.ref.since, ref.since);
});

test('highlights: created after the reference, young, once; seen keys bounded', () => {
  const ref = { since: NOW - 15 * MIN, seen: [] };
  const h = (id, createdAt) => ({ id: String(id), createdAt });
  const result = detectHighlights(ref, {
    complete: true,
    serverNow: NOW,
    highlights: [
      h(1, NOW - MIN),
      h(2, NOW - 3 * 3600_000),
      h(3, null),
      h(4, ref.since - OVERLAP_MS - 1),
    ],
  });
  assert.deepEqual(
    result.added.map((x) => x.id),
    ['1'],
  );
  const many = Array.from({ length: LIMITS.SEEN + 50 }, (_, i) => h(1000 + i, NOW - MIN));
  const big = detectHighlights(result.ref, { complete: true, serverNow: NOW, highlights: many });
  assert.equal(big.ref.seen.length, LIMITS.SEEN);
});
