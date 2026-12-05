// -----------------------------------------------------------------------------
// A fake Readwise, shaped after the official documentation
// (readwise.io/api_deets, readwise.io/reader_api): /api/v2/auth/ (204),
// /api/v2/review/ (404 "Review not found." when none), /api/v2/export/ and
// /api/v3/list/ with `updatedAfter`, `pageCursor` / `nextPageCursor`, `count`,
// `location`, `limit`, and a `Date` header from the test clock. Synthetic
// data only, never a captured answer. It plugs in as the HTTP transport of
// the app (`request`).
//
//   rw.fail.review = 500            every review request answers 500
//   rw.fail.auth = [401]            the next auth request answers 401 (a list: one each)
//   rw.fail.list = 'hang'           never answers (rejects after its timeout)
//   rw.headers = { ... }            extra headers on every answer (date: '' drops the Date)
//   rw.badCursor = 'a b'            the next page cursor of every paged answer (unreadable)
// -----------------------------------------------------------------------------

import { CODES, ReadwiseError } from '../../src/readwise/http.js';

/** A token of the documented shape, built at run time (never a literal that looks real). */
export const TOKEN = ['test', 'token', 'not', 'real', '0123456789abcdef'].join('_');
export const NOW = Date.parse('2026-12-05T08:00:00Z');
const MIN = 60_000;

let ulid = 0;
/** A Reader document id: 26 lowercase base-32 characters. */
export const docId = (n = (ulid += 1)) => `01h${String(n).padStart(23, '0')}`;

export function documentOf({
  id = docId(),
  title = 'An article',
  location = 'new',
  category = 'article',
  savedAt,
  movedAt,
  updatedAt,
  parentId = null,
} = {}) {
  const iso = (ms) => new Date(ms).toISOString().replace('Z', '+00:00');
  return {
    id,
    url: `https://read.readwise.io/${location}/read/${id}`,
    source_url: `https://example.org/${id}`,
    title,
    author: 'A. Writer',
    source: 'Reader add from import URL',
    category,
    location,
    tags: {},
    site_name: 'Example',
    word_count: 1200,
    reading_time: '5 mins',
    created_at: iso(savedAt),
    updated_at: iso(updatedAt ?? Math.max(savedAt, movedAt ?? savedAt)),
    published_date: '2026-11-01',
    summary: 'A summary.',
    image_url: null,
    parent_id: parentId,
    reading_progress: 0,
    first_opened_at: null,
    last_opened_at: null,
    saved_at: iso(savedAt),
    last_moved_at: iso(movedAt ?? savedAt),
  };
}

export function highlightOf({ id, text = `Highlight ${id}`, createdAt, updatedAt, note = '' }) {
  const iso = (ms) => new Date(ms).toISOString();
  return {
    id,
    is_deleted: false,
    text,
    location: 1,
    location_type: 'order',
    note,
    color: 'yellow',
    highlighted_at: iso(createdAt),
    created_at: iso(createdAt),
    updated_at: iso(updatedAt ?? createdAt),
    external_id: null,
    end_location: null,
    url: null,
    book_id: 77,
    tags: [],
    is_favorite: false,
    is_discard: false,
    readwise_url: `https://readwise.io/open/${id}`,
  };
}

export function reviewOf(id, texts = ['Few of the great creators have bland personalities.']) {
  return {
    review_id: id,
    review_url: `https://readwise.io/reviews/${id}`,
    review_completed: false,
    highlights: texts.map((text, i) => ({
      text,
      title: `Book ${i + 1}`,
      author: 'Someone',
      url: null,
      source_url: null,
      source_type: 'book',
      category: 'books',
      location_type: 'location',
      location: 100 + i,
      note: '',
      highlighted_at: '2026-01-01T00:00:00Z',
      highlight_url: null,
      image_url: null,
      id: 1000 + i,
      api_source: null,
    })),
  };
}

export function createFakeReadwise({ clock } = {}) {
  const rw = {
    tokens: new Set([TOKEN]),
    review: reviewOf(877266693, ['First passage.', 'Second passage.', 'Third passage.']),
    /** Reader documents (every location) */
    documents: [
      documentOf({ location: 'new', savedAt: NOW - 30 * 24 * 60 * MIN }),
      documentOf({ location: 'new', savedAt: NOW - 20 * 24 * 60 * MIN }),
      documentOf({ location: 'later', savedAt: NOW - 10 * 24 * 60 * MIN }),
      documentOf({ location: 'archive', savedAt: NOW - 9 * 24 * 60 * MIN }),
      documentOf({ location: 'feed', category: 'rss', savedAt: NOW - 24 * 60 * MIN }),
    ],
    /** export books: [{ title, author, category, highlights: [...] }] */
    books: [
      {
        user_book_id: 77,
        title: 'A book',
        readable_title: 'A Book',
        author: 'An Author',
        category: 'books',
        readwise_url: 'https://readwise.io/bookreview/77',
        highlights: [highlightOf({ id: 500, createdAt: NOW - 5 * 24 * 60 * MIN })],
      },
    ],
    pageSize: 100,
    badCursor: null,
    fail: {},
    headers: {},
    log: [],
    count(route) {
      return rw.log.filter((r) => r.route === route).length;
    },
  };

  const answer = (status, body, headers = {}) => ({
    status,
    headers: {
      date: new Date(clock.now()).toUTCString(),
      'content-type': 'application/json',
      ...rw.headers,
      ...headers,
    },
    body: Buffer.from(
      body === undefined ? '' : typeof body === 'string' ? body : JSON.stringify(body),
    ),
  });

  const failure = (route) => {
    const f = rw.fail[route];
    if (Array.isArray(f)) return f.length > 0 ? f.shift() : undefined;
    return f;
  };

  const ROUTES = {
    '/api/v2/auth/': 'auth',
    '/api/v2/review/': 'review',
    '/api/v2/export/': 'export',
    '/api/v3/list/': 'list',
  };

  const page = (list, q) => {
    const size = Math.min(rw.pageSize, Number(q.get('limit') ?? 100) || 100);
    const start = Number(q.get('pageCursor')?.replace('c', '') ?? 0);
    const more = start + size < list.length;
    const next = more ? (rw.badCursor ?? `c${start + size}`) : null;
    return { slice: list.slice(start, start + size), next };
  };

  rw.request = async (url, { token, timeout, maxBytes } = {}) => {
    const target = new URL(url);
    const route = ROUTES[target.pathname] ?? target.pathname;
    const q = target.searchParams;
    rw.log.push({
      route,
      url,
      query: Object.fromEntries(q),
      token,
      at: clock.monotonic(),
      timeout,
      maxBytes,
    });
    const f = failure(route);
    if (f === 'hang') {
      await new Promise((resolve) => clock.timers.setTimeout(resolve, timeout));
      throw new ReadwiseError(CODES.TIMEOUT, 'No answer in time');
    }
    if (f === 'throw') throw new ReadwiseError(CODES.UNREACHABLE, 'ECONNRESET');
    if (f === 'notjson') return answer(200, '<html>');
    if (typeof f === 'object' && f !== null) return answer(f.status, f.body ?? {}, f.headers);
    if (typeof f === 'number')
      return answer(f, `<html>Error ${f} ${token}</html>`, { 'content-type': 'text/html' });
    if (!rw.tokens.has(token)) {
      return answer(401, { detail: 'Authentication credentials were not provided.' });
    }
    if (route === 'auth') return answer(204);
    if (route === 'review') {
      return rw.review ? answer(200, rw.review) : answer(404, { detail: 'Review not found.' });
    }
    const after = q.get('updatedAfter') ? Date.parse(q.get('updatedAfter')) : null;
    if (route === 'list') {
      let list = rw.documents;
      if (q.get('location')) list = list.filter((d) => d.location === q.get('location'));
      if (after !== null) list = list.filter((d) => Date.parse(d.updated_at) > after);
      const { slice, next } = page(list, q);
      return answer(200, { count: list.length, nextPageCursor: next, results: slice });
    }
    if (route === 'export') {
      const books = rw.books
        .map((b) => ({
          ...b,
          highlights: b.highlights.filter(
            (h) => after === null || Date.parse(h.updated_at) > after,
          ),
        }))
        .filter((b) => b.highlights.length > 0);
      const { slice, next } = page(books, q);
      return answer(200, { count: books.length, nextPageCursor: next, results: slice });
    }
    return answer(404, { detail: 'Not found.' });
  };
  return rw;
}
