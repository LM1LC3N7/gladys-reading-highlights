// -----------------------------------------------------------------------------
// The official Readwise API (readwise.io/api_deets) and Reader API
// (readwise.io/reader_api), read only, through five documented endpoints:
//   GET /api/v2/auth/      the token check (204), the primary route
//   GET /api/v2/review/    the latest daily review (404 when none)
//   GET /api/v2/export/    highlights updated after a date (paged)
//   GET /api/v3/list/      Reader documents: a location with `limit=1` for
//                          its `count`, or those of a location updated after
//                          a date (paged, never the `feed` location)
// The token goes in the Authorization header ("Token <token>") only, to
// readwise.io only. One request in flight at a time. Every request is counted
// in its bucket (src/constants.js, BUCKETS: half of each published limit, in
// a sliding minute); a full bucket waits for a free slot (65 s at most, cut
// by close()), else the request is not sent (LIMITED).
// -----------------------------------------------------------------------------

import {
  API_BASE,
  BUCKETS,
  BUCKET_WINDOW_MS,
  LIMITS,
  MAX_BYTES,
  READ_LOCATIONS,
  TIMINGS,
} from '../constants.js';
import { CODES, ReadwiseError, httpGet } from './http.js';
import { parseExport, parseList, parseReview, retryAfterMs, serverDate } from './parse.js';

export class ReadwiseClient {
  /**
   * @param {object} options
   * @param {string} options.token
   * @param {string} [options.base] API origin (tests only: a loopback server)
   * @param {Function} [options.request] the HTTP transport (tests inject a fake Readwise)
   * @param {() => number} [options.monotonic]
   * @param {{ setTimeout: Function, clearTimeout: Function }} [options.timers]
   * @param {object} [options.buckets] the share of each limit (tests)
   */
  constructor({
    token,
    base = API_BASE,
    request = httpGet,
    monotonic = () => performance.now(),
    timers = globalThis,
    buckets = BUCKETS,
  }) {
    this.token = token;
    this.base = base;
    this.request = request;
    this.monotonic = monotonic;
    this.timers = timers;
    this.buckets = buckets;
    this.closed = false;
    this.chain = Promise.resolve();
    /** bucket -> [monotonic times of the requests of the last minute] */
    this.sentAt = new Map();
    this.waits = new Set();
    this.abort = new AbortController();
    this.sent = 0;
  }

  close() {
    this.closed = true;
    // A request in flight is cut: nothing of this client goes on after a stop.
    this.abort.abort();
    for (const { handle, resolve } of this.waits) {
      this.timers.clearTimeout(handle);
      resolve();
    }
    this.waits.clear();
  }

  /** One request at a time (queued). */
  get(path, query, bucket, maxBytes) {
    const search = query ? `?${new URLSearchParams(query)}` : '';
    const run = this.chain.then(() => this.#send(`${this.base}${path}${search}`, bucket, maxBytes));
    this.chain = run.catch(() => {});
    return run;
  }

  #sleep(ms) {
    return new Promise((resolve) => {
      const entry = { resolve };
      entry.handle = this.timers.setTimeout(() => {
        this.waits.delete(entry);
        resolve();
      }, ms);
      this.waits.add(entry);
    });
  }

  /** The requests of `bucket` still inside the sliding minute (pruned). */
  #recent(bucket, mono) {
    const times = (this.sentAt.get(bucket) ?? []).filter((t) => mono - t < BUCKET_WINDOW_MS);
    this.sentAt.set(bucket, times);
    return times;
  }

  async #admit(bucket) {
    const cap = this.buckets[bucket];
    for (let i = 0; i < 3; i += 1) {
      const mono = this.monotonic();
      const times = this.#recent(bucket, mono);
      if (times.length < cap) {
        times.push(mono);
        return;
      }
      const wait = times[0] + BUCKET_WINDOW_MS - mono;
      if (wait > TIMINGS.WINDOW_WAIT_MAX_MS) break;
      await this.#sleep(Math.max(1, wait));
      if (this.closed) throw new ReadwiseError(CODES.CLOSED, 'Client closed');
    }
    throw new ReadwiseError(CODES.LIMITED, 'Our share of the rate limit is spent: not sent', {
      route: bucket,
    });
  }

  async #send(url, bucket, maxBytes) {
    if (this.closed) throw new ReadwiseError(CODES.CLOSED, 'Client closed');
    await this.#admit(bucket);
    if (this.closed) throw new ReadwiseError(CODES.CLOSED, 'Client closed');
    this.sent += 1;
    const response = await this.request(url, {
      token: this.token,
      timeout: TIMINGS.REQUEST_MS,
      maxBytes,
      signal: this.abort.signal,
    });
    if (this.closed) throw new ReadwiseError(CODES.CLOSED, 'Client closed');
    const { status } = response;
    const serverNow = serverDate(response.headers);
    if (status >= 300 && status <= 399) {
      throw new ReadwiseError(CODES.REDIRECT, `HTTP ${status} (redirect not followed)`, {
        status,
      });
    }
    if (status < 200 || status > 299) {
      throw new ReadwiseError(CODES.HTTP, `HTTP ${status}`, {
        status,
        retryAfterMs: retryAfterMs(response.headers),
      });
    }
    if (status === 204) return { json: null, serverNow };
    let json;
    try {
      json = JSON.parse(response.body?.toString('utf8') ?? '');
    } catch {
      throw new ReadwiseError(CODES.BAD_ANSWER, 'Not JSON');
    }
    return { json, serverNow };
  }

  /** The token check: resolves { serverNow } on 204 (any 2xx), rejects otherwise. */
  async auth() {
    const { serverNow } = await this.get('/api/v2/auth/', null, 'base', MAX_BYTES.AUTH);
    return { serverNow };
  }

  /** The latest daily review, or { none: true } when Readwise has none (404). */
  async review() {
    let answer;
    try {
      answer = await this.get('/api/v2/review/', null, 'base', MAX_BYTES.REVIEW);
    } catch (err) {
      if (err?.code === CODES.HTTP && err.status === 404) return { none: true, serverNow: null };
      throw err;
    }
    const review = parseReview(answer.json);
    if (!review) throw new ReadwiseError(CODES.BAD_ANSWER, 'Not a daily review');
    return { ...review, none: false, serverNow: answer.serverNow };
  }

  /** The number of Reader documents in a location (one request, `limit=1`). */
  async count(location) {
    const { json, serverNow } = await this.get(
      '/api/v3/list/',
      { location, limit: '1' },
      'v3list',
      MAX_BYTES.LIST,
    );
    const page = parseList(json);
    if (!page || page.count === null) {
      throw new ReadwiseError(CODES.BAD_ANSWER, 'Not a document count');
    }
    return { count: page.count, serverNow };
  }

  /**
   * The Reader documents updated after `sinceMs`, one location at a time
   * (READ_LOCATIONS: never `feed`, the RSS items), LIMITS.CHANGE_PAGES pages
   * at most each. A location with more pages left (too many changes at once)
   * is `cut`: its documents are dropped, the other locations stay whole.
   * `complete` false: some location was cut. `serverNow`: the Date of the
   * first answer (later changes come next time).
   */
  async documentsSince(sinceMs) {
    const documents = [];
    const cut = [];
    let serverNow = null;
    let first = true;
    for (const location of READ_LOCATIONS) {
      const found = [];
      let next = null;
      let done = false;
      for (let page = 0; page < LIMITS.CHANGE_PAGES && !done; page += 1) {
        const query = {
          location,
          updatedAfter: new Date(sinceMs).toISOString(),
          limit: String(LIMITS.PAGE),
        };
        if (next) query.pageCursor = next;
        const answer = await this.get('/api/v3/list/', query, 'v3list', MAX_BYTES.LIST);
        const parsed = parseList(answer.json);
        if (!parsed || parsed.unreadable) {
          throw new ReadwiseError(CODES.BAD_ANSWER, 'Not a document list');
        }
        if (first) serverNow = answer.serverNow;
        first = false;
        found.push(...parsed.documents);
        next = parsed.next;
        done = !next;
      }
      if (done) documents.push(...found);
      else cut.push(location);
    }
    return { documents, complete: cut.length === 0, cut, serverNow };
  }

  /** The highlights updated after `sinceMs` (the export), like documentsSince. */
  async highlightsSince(sinceMs) {
    const highlights = [];
    let next = null;
    let serverNow = null;
    for (let page = 0; page < LIMITS.CHANGE_PAGES; page += 1) {
      const query = { updatedAfter: new Date(sinceMs).toISOString() };
      if (next) query.pageCursor = next;
      const answer = await this.get('/api/v2/export/', query, 'v2list', MAX_BYTES.EXPORT);
      const parsed = parseExport(answer.json);
      if (!parsed || parsed.unreadable) {
        throw new ReadwiseError(CODES.BAD_ANSWER, 'Not a highlight export');
      }
      if (page === 0) serverNow = answer.serverNow;
      highlights.push(...parsed.highlights);
      next = parsed.next;
      if (!next) return { highlights, complete: true, serverNow };
    }
    return { highlights, complete: false, serverNow };
  }
}
