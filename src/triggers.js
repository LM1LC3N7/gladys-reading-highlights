// -----------------------------------------------------------------------------
// The scene triggers, decided on readings (pure). Every first reading only
// sets a reference (kept in /data): never an event, and a restart neither
// repeats nor loses one.
//
// Daily review: "ready" when the review id differs from the reference (never
// for an empty review);
// "completed" when the same review goes from not completed to completed.
//
// Documents (Reader) and highlights: the changes since the reference
// (Readwise's clock, minus OVERLAP_MS for a write in flight), each announced
// once (keys remembered, LIMITS.SEEN per stream), and only while young: a
// document saved, a document moved to the archive, a highlight created less
// than EVENT_MAX_AGE_MS ago by Readwise's own clock. A batch cut short (more
// pages than a round reads: an import) announces nothing: only the reference
// moves on.
// -----------------------------------------------------------------------------

import { EVENT_MAX_AGE_MS, LIMITS, OVERLAP_MS } from './constants.js';

/**
 * @param {{ id: number, completed: boolean|null } | null} ref
 * @param {{ reviewId: number, completed: boolean|null }} review
 * -> { ready, completed, ref }
 */
export function detectReview(ref, review) {
  const next = { id: review.reviewId, completed: review.completed };
  // An empty review (no passage yet) is not a review to announce: nothing, and
  // the reference stays, so the review is announced once it holds passages.
  if (review.count === null) return { ready: false, completed: false, ref };
  if (!ref) return { ready: false, completed: false, ref: next };
  if (ref.id !== review.reviewId) return { ready: true, completed: false, ref: next };
  // An unreadable "completed" keeps the reference: never a transition guessed.
  if (review.completed === null) return { ready: false, completed: false, ref };
  return { ready: false, completed: ref.completed === false && review.completed, ref: next };
}

const young = (at, serverNow) =>
  at !== null && (serverNow === null || serverNow - at <= EVENT_MAX_AGE_MS);

/** The reference after a reading: the later of the two, the seen keys newest first. */
function moveOn(ref, keys, serverNow) {
  const seen = [...new Set([...keys, ...ref.seen])].slice(0, LIMITS.SEEN);
  return { since: Math.max(ref.since, serverNow ?? ref.since), seen };
}

/**
 * @param {{ since: number, seen: string[] }} ref
 * @param {{ documents: Array, complete: boolean, serverNow: number|null }} reading
 * -> { saved: [documents], finished: [documents], ref }
 */
export function detectDocuments(ref, { documents, complete, serverNow }) {
  const seen = new Set(ref.seen);
  const from = ref.since - OVERLAP_MS;
  const saved = [];
  const finished = [];
  const keys = [];
  for (const doc of documents) {
    // Highlights and notes made in Reader are documents with a parent: their
    // own trigger is "new highlight" (through the export).
    if (doc.parentId !== null) continue;
    const savedKey = `s:${doc.id}`;
    if (
      doc.location !== 'feed' &&
      doc.savedAt !== null &&
      doc.savedAt > from &&
      young(doc.savedAt, serverNow) &&
      !seen.has(savedKey)
    ) {
      saved.push(doc);
      keys.push(savedKey);
    }
    if (doc.location === 'archive' && doc.lastMovedAt !== null) {
      const finishedKey = `a:${doc.id}:${doc.lastMovedAt}`;
      if (doc.lastMovedAt > from && young(doc.lastMovedAt, serverNow) && !seen.has(finishedKey)) {
        finished.push(doc);
        keys.push(finishedKey);
      }
    }
  }
  if (!complete) return { saved: [], finished: [], ref: moveOn(ref, [], serverNow) };
  return { saved, finished, ref: moveOn(ref, keys, serverNow) };
}

/**
 * @param {{ since: number, seen: string[] }} ref
 * @param {{ highlights: Array, complete: boolean, serverNow: number|null }} reading
 * -> { added: [highlights], ref }
 */
export function detectHighlights(ref, { highlights, complete, serverNow }) {
  const seen = new Set(ref.seen);
  const from = ref.since - OVERLAP_MS;
  const added = [];
  const keys = [];
  for (const highlight of highlights) {
    const key = `h:${highlight.id}`;
    if (
      highlight.createdAt !== null &&
      highlight.createdAt > from &&
      young(highlight.createdAt, serverNow) &&
      !seen.has(key)
    ) {
      added.push(highlight);
      keys.push(key);
    }
  }
  if (!complete) return { added: [], ref: moveOn(ref, [], serverNow) };
  return { added, ref: moveOn(ref, keys, serverNow) };
}
