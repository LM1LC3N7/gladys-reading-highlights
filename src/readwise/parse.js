// -----------------------------------------------------------------------------
// The answers of the Readwise API (v2) and of the Reader API (v3), read
// strictly (pure). Anything not as documented is dropped: an unknown value
// stays unknown, never a 0. Texts are bounded and stripped of control
// characters; objects are read with Object.hasOwn (no prototype key reaches
// the code).
// -----------------------------------------------------------------------------

import { CATEGORIES, LIMITS, LOCATIONS } from '../constants.js';

const own = (obj, key) =>
  obj !== null && typeof obj === 'object' && !Array.isArray(obj) && Object.hasOwn(obj, key)
    ? obj[key]
    : undefined;

/** A display text: controls removed, spaces collapsed, bounded. '' when none. */
export function cleanText(value, max) {
  if (typeof value !== 'string') return '';
  // eslint-disable-next-line no-control-regex
  const flat = value.slice(0, max * 4).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ');
  const trimmed = flat.replace(/\s+/g, ' ').trim();
  return trimmed.length > max ? `${trimmed.slice(0, max - 1)}…` : trimmed;
}

/** An ISO-8601 date of the API (microseconds included) -> ms, or null. */
export function parseIso(value) {
  if (typeof value !== 'string' || value.length > 40) return null;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:?\d{2})$/.test(value)) {
    return null;
  }
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

/** An https link of an answer, or '' (never a javascript: or a huge one). */
export function cleanUrl(value) {
  return typeof value === 'string' && /^https?:\/\/[^\s"<>\\]{1,800}$/.test(value) ? value : '';
}

const header = (headers, name) => {
  const value = headers?.[name];
  const first = Array.isArray(value) ? value[0] : value;
  return typeof first === 'string' ? first.trim() : null;
};

/** The `Date` header of an answer (Readwise's clock) -> ms, or null when unreadable. */
export function serverDate(headers) {
  const value = header(headers, 'date');
  if (!value || value.length > 40) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * The wait an HTTP 429 or 503 asks for, in ms, or null: Retry-After (seconds,
 * as the documentation says, or an HTTP date against the Date header).
 */
export function retryAfterMs(headers) {
  const retry = header(headers, 'retry-after');
  if (retry === null) return null;
  // A huge value is capped (the pause has a ceiling anyway), never ignored.
  if (/^\d{10,30}$/.test(retry)) return 1e12;
  if (/^\d{1,9}$/.test(retry)) return Number(retry) * 1000;
  const at = Date.parse(retry);
  const now = serverDate(headers);
  if (Number.isFinite(at) && now !== null) return Math.max(0, at - now);
  return null;
}

const count = (value) =>
  Number.isSafeInteger(value) && value >= 0 && value <= LIMITS.COUNT_MAX ? value : null;

const cursor = (value) =>
  typeof value === 'string' && /^[A-Za-z0-9:._=-]{1,200}$/.test(value) ? value : null;

/**
 * The next page of an answer: { next, unreadable }. No `nextPageCursor` (or
 * null) is the end of the list; a cursor that is there but unreadable is not:
 * `unreadable` (the reading fails, the list is never taken for complete).
 */
function nextPage(json) {
  const raw = own(json, 'nextPageCursor');
  if (raw === null || raw === undefined) return { next: null, unreadable: false };
  const next = cursor(raw);
  return { next, unreadable: next === null };
}

/** A Reader document id (ULID-like, lowercase) or null. */
const documentId = (value) =>
  typeof value === 'string' && /^[0-9a-z]{10,40}$/.test(value) ? value : null;

/**
 * GET /api/v2/review/ -> { reviewId, url, completed, count, highlights: [{ text,
 * title, author, url }] } or null when not as documented. `completed` is null
 * when not a boolean.
 */
export function parseReview(json) {
  const id = own(json, 'review_id');
  const list = own(json, 'highlights');
  if (!Number.isSafeInteger(id) || id <= 0 || !Array.isArray(list)) return null;
  const completed = own(json, 'review_completed');
  const highlights = [];
  for (const item of list.slice(0, LIMITS.REVIEW_HIGHLIGHTS)) {
    const text = cleanText(own(item, 'text'), LIMITS.EVENT_TEXT);
    if (!text) continue;
    highlights.push({
      text,
      title: cleanText(own(item, 'title'), LIMITS.TITLE),
      author: cleanText(own(item, 'author'), LIMITS.NAME),
      url: cleanUrl(own(item, 'highlight_url')) || cleanUrl(own(item, 'url')),
    });
  }
  return {
    reviewId: id,
    url: cleanUrl(own(json, 'review_url')),
    completed: typeof completed === 'boolean' ? completed : null,
    // The highlights the review holds (a list cut at 50 is still counted
    // whole); an empty list is not a reading: unknown, never 0.
    count: list.length > 0 && list.length <= LIMITS.COUNT_MAX ? list.length : null,
    highlights,
  };
}

/** A Reader document -> the fields the integration uses, or null. */
function parseDocument(item) {
  const id = documentId(own(item, 'id'));
  if (!id) return null;
  const location = own(item, 'location');
  const category = own(item, 'category');
  const parent = own(item, 'parent_id');
  const words = own(item, 'word_count');
  return {
    id,
    // Highlights and notes made in Reader are documents too, with a parent.
    parentId: parent === null || parent === undefined ? null : String(parent).slice(0, 40),
    title: cleanText(own(item, 'title'), LIMITS.TITLE),
    author: cleanText(own(item, 'author'), LIMITS.NAME),
    siteName: cleanText(own(item, 'site_name'), LIMITS.NAME),
    location: LOCATIONS.includes(location) ? location : null,
    category: CATEGORIES.includes(category) ? category : null,
    url: cleanUrl(own(item, 'url')),
    sourceUrl: cleanUrl(own(item, 'source_url')),
    wordCount: Number.isSafeInteger(words) && words >= 0 && words <= 1e8 ? words : null,
    savedAt: parseIso(own(item, 'saved_at')) ?? parseIso(own(item, 'created_at')),
    lastMovedAt: parseIso(own(item, 'last_moved_at')),
    updatedAt: parseIso(own(item, 'updated_at')),
  };
}

/**
 * GET /api/v3/list/ -> { count, next, unreadable, documents } or null when not as
 * documented. `count` (the total of the filter, every page together) is null
 * when not a count.
 */
export function parseList(json) {
  const results = own(json, 'results');
  if (!Array.isArray(results)) return null;
  const documents = results
    .slice(0, LIMITS.PAGE * 2)
    .map(parseDocument)
    .filter(Boolean);
  return { count: count(own(json, 'count')), ...nextPage(json), documents };
}

/**
 * GET /api/v2/export/ -> { next, unreadable, highlights: [{ id, text, note, createdAt,
 * title, author, category, url }] } or null when not as documented. Deleted
 * and discarded highlights are dropped.
 */
export function parseExport(json) {
  const results = own(json, 'results');
  if (!Array.isArray(results)) return null;
  const highlights = [];
  for (const book of results.slice(0, 1000)) {
    const list = own(book, 'highlights');
    if (!Array.isArray(list)) continue;
    const title =
      cleanText(own(book, 'readable_title'), LIMITS.TITLE) ||
      cleanText(own(book, 'title'), LIMITS.TITLE);
    const author = cleanText(own(book, 'author'), LIMITS.NAME);
    const category = cleanText(own(book, 'category'), 20);
    for (const item of list.slice(0, 5000)) {
      const id = own(item, 'id');
      if (!Number.isSafeInteger(id) || id <= 0) continue;
      if (own(item, 'is_deleted') === true || own(item, 'is_discard') === true) continue;
      const text = cleanText(own(item, 'text'), LIMITS.EVENT_TEXT);
      if (!text) continue;
      highlights.push({
        id: String(id),
        text,
        note: cleanText(own(item, 'note'), LIMITS.EVENT_TEXT),
        createdAt: parseIso(own(item, 'created_at')),
        title,
        author,
        category: /^[a-z_]{1,20}$/.test(category) ? category : '',
        url: cleanUrl(own(item, 'readwise_url')),
      });
    }
  }
  return { ...nextPage(json), highlights };
}
