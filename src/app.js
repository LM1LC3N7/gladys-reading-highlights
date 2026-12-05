// -----------------------------------------------------------------------------
// ReadingApp: the integration. One Readwise account, read with its personal
// access token, as one Gladys device.
//
//   start(config)  (re)starts: /data read, Discovery published, rounds scheduled
//   rounds         every `refresh_interval` (15 min by default), one request at
//                  a time: the token check (first round, after a 401/403 of
//                  another route, then daily), the daily review, the Reader
//                  counts (Inbox, Later, Shortlist), the Reader documents
//                  changed and the highlights changed since the last round
//   scene events   review ready / completed, document saved / finished,
//                  highlight added (src/triggers.js), each announced only
//                  after its reference is written in /data
//   test button    one token check, once a minute at most; the only path that
//                  sends a token Readwise refused
//
// Two clocks: `monotonic` paces the rounds, the pauses and the backoffs (a
// wall clock set back or forward never stops nor hurries them); `now` (wall)
// only dates what /data keeps. Readwise's own clock (`Date` header) dates the
// references of the triggers and decides the age of a change.
//
// Readwise refusing the token (HTTP 401 on /api/v2/auth/, the primary route)
// is final: two 8-bit marks in /data, nothing is sent again until another
// token is configured or "Test the connection" succeeds. A 401/403 on another
// route is never a refusal: that route only is spaced out (doubling up to
// 1 h) and the token is checked again at the next round. HTTP 429 pauses
// every request (Retry-After, else doubling from 1 min, 6 h at most), kept in
// /data; a 5xx spaces its route out alone, and pauses
// everything only when every route read in the round is in 5xx.
//
// Every run belongs to a generation: a restart or a stop bumps it, and the
// result of an older run is dropped after each await. Every timer goes
// through schedule(), which never arms one on a non-finite delay.
// -----------------------------------------------------------------------------

import { createHmac, randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { createLogger } from '@gladysassistant/integration-sdk';
import { configProblem, normalizeConfig } from './config.js';
import {
  COUNTED_LOCATIONS,
  LIMITS,
  MAX_TIMER_MS,
  OVERLAP_MS,
  SCENE_TRIGGERS,
  STORE_FILE,
  TIMINGS,
} from './constants.js';
import { T, reasonOf } from './i18n.js';
import { buildDevice, deviceIds, readingStates } from './model.js';
import { ReadwiseClient } from './readwise/client.js';
import { CODES, ReadwiseError } from './readwise/http.js';
import { Store } from './store.js';
import { detectDocuments, detectHighlights, detectReview } from './triggers.js';

const isHttp = (err, ...statuses) => err?.code === CODES.HTTP && statuses.includes(err.status);
const isServerError = (err) => err?.code === CODES.HTTP && err.status >= 500 && err.status <= 599;
const orNull = (value) => (value === '' || value === undefined ? null : value);

export const ROUTES = Object.freeze({
  REVIEW: 'review',
  COUNTS: 'counts',
  DOCUMENTS: 'documents',
  HIGHLIGHTS: 'highlights',
});
const READER_ROUTES = new Set([ROUTES.COUNTS, ROUTES.DOCUMENTS]);

export class ReadingApp {
  /**
   * @param {object} options
   * @param {import('@gladysassistant/integration-sdk').GladysIntegration} options.gladys
   * @param {object} [options.logger]
   * @param {Function} [options.request] the HTTP transport (tests inject a fake Readwise)
   * @param {string} [options.base] API origin (tests only: a loopback server)
   * @param {string} [options.dataDir] the writable volume
   * @param {() => number} [options.now] wall clock (ms), only for /data
   * @param {() => number} [options.monotonic] monotonic clock (ms)
   * @param {{ setTimeout: Function, clearTimeout: Function }} [options.timers]
   * @param {object} [options.fs] file functions of the store (tests)
   */
  constructor({
    gladys,
    logger = createLogger({ name: 'reading-highlights' }),
    request,
    base,
    dataDir = process.env.DATA_DIR ?? '/data',
    now = Date.now,
    monotonic = () => performance.now(),
    timers = globalThis,
    fs,
  }) {
    this.gladys = gladys;
    this.logger = logger;
    this.request = request;
    this.base = base;
    this.now = now;
    this.monotonic = monotonic;
    this.timers = timers;
    this.store = new Store({
      filePath: join(dataDir, STORE_FILE),
      logger,
      readTimeoutMs: TIMINGS.DATA_READ_MS,
      timers,
      fs,
    });
    this.config = normalizeConfig();
    this.client = null;
    this.generation = 0;
    this.running = false;
    this.handles = new Set();
    this.tickHandle = null;
    this.queue = Promise.resolve();
    this.round = null;
    this.lastTestAt = null;
    /** In memory only: the token of the previous start, to tell a new one. */
    this.lastToken = undefined;
    this.reset();
  }

  reset() {
    this.authOk = false;
    this.authAt = null;
    this.authWanted = true;
    this.authError = null;
    this.refused = false;
    this.pauseUntil = null;
    this.pauses = 0;
    this.failures = 0;
    this.dueAt = null;
    /** Readwise's clock of the latest answer (ms), or null. */
    this.serverNow = null;
    this.readings = { review: null, reviewAt: null, counts: null, countsAt: null };
    /** route -> the error of its last attempt, or null */
    this.errors = new Map();
    /** route -> { failures, nextAt (monotonic) } */
    this.backoff = new Map();
    this.roundEvents = 0;
    this.lastStatus = null;
    /** [monotonic, count] of the states published in the last minute */
    this.published = [];
  }

  // --- Lifecycle ---------------------------------------------------------------

  enqueue(task) {
    const run = this.queue.then(task);
    this.queue = run.catch(() => {});
    return run;
  }

  /** (Re)start with a configuration. */
  start(rawConfig) {
    return this.enqueue(() => this.run(rawConfig));
  }

  async stop() {
    this.generation += 1;
    this.running = false;
    this.halt();
    this.client?.close();
    // The write in progress ends before the container does (2 s at most:
    // a hung /data never holds the shutdown).
    let handle;
    await Promise.race([
      this.store.flushed(),
      new Promise((resolve) => (handle = setTimeout(resolve, 2_000))),
    ]);
    clearTimeout(handle);
  }

  /** Clears every timer of the current generation. */
  halt() {
    for (const handle of this.handles) this.timers.clearTimeout(handle);
    this.handles.clear();
    this.tickHandle = null;
  }

  /** The only way a timer is armed: a finite delay, bounded, or none at all. */
  schedule(delay, task) {
    if (!Number.isFinite(delay)) {
      this.logger.error('Timer not armed: delay not finite');
      return null;
    }
    const handle = this.timers.setTimeout(
      async () => {
        this.handles.delete(handle);
        try {
          await task();
        } catch (err) {
          this.logger.error(`Loop failed: ${this.describe(err)}`);
        }
      },
      Math.min(MAX_TIMER_MS, Math.max(0, delay)),
    );
    this.handles.add(handle);
    return handle;
  }

  /** A start that failed before reading the configuration: again later, never without a timer. */
  retryStart(task) {
    this.halt();
    this.schedule(TIMINGS.CONFIG_RETRY_MS, task);
  }

  describe(err) {
    if (err instanceof ReadwiseError) return err.message;
    return `${err?.name ?? 'Error'}: ${String(err?.message ?? '').slice(0, 200)}`;
  }

  /** The two marks of the configured token (see src/store.js). */
  marks(salt) {
    const mark = (label) =>
      createHmac('sha256', salt).update(`${label}\n${this.config.token}`).digest('hex').slice(0, 2);
    return { a: mark('refused-a'), b: mark('refused-b') };
  }

  async run(rawConfig) {
    this.halt();
    this.client?.close();
    const generation = ++this.generation;
    this.running = true;
    this.config = normalizeConfig(rawConfig);
    // A token other than the one of the previous start is always tried, even
    // when its marks coincide with those of a refused one.
    const changed = this.lastToken !== undefined && this.lastToken !== this.config.token;
    this.lastToken = this.config.token;
    this.reset();
    this.gladys.forgetPublishedStates?.();
    await this.store.load();
    if (generation !== this.generation) return;
    this.client = new ReadwiseClient({
      token: this.config.token,
      monotonic: this.monotonic,
      timers: this.timers,
      ...(this.base ? { base: this.base } : {}),
      ...(this.request ? { request: this.request } : {}),
    });
    const problem = configProblem(this.config);
    if (problem) {
      this.logger.warn(`Configuration incomplete (${problem}): nothing read`);
    } else {
      await this.restore(changed, generation);
      if (generation !== this.generation) return;
      this.logger.info(`Reading Readwise every ${this.config.intervalMs / 1000} s`);
    }
    if (!this.store.readable) this.scheduleStoreRetry(generation);
    if (!problem) await this.publishDiscovery();
    await this.updateStatus();
    if (!problem) this.scheduleTick(generation);
  }

  /** What /data says: refusal, pause, the next round. */
  async restore(changed, generation) {
    const refused = this.store.get('refused');
    if (refused && changed) {
      await this.saved({ refused: null });
      if (generation !== this.generation) return;
    } else if (refused) {
      const { a, b } = this.marks(refused.salt);
      if (a === refused.a && b === refused.b) {
        this.refused = true;
        this.logger.warn(
          'Readwise refused this token before: nothing sent until a new one or a test',
        );
      }
    }
    const mono = this.monotonic();
    const wall = this.now();
    const pausedUntil = this.store.get('pausedUntil');
    if (pausedUntil !== null && pausedUntil > wall) {
      const left = pausedUntil - wall;
      // Further than the longest pause: a clock set back, invalid.
      if (left <= TIMINGS.PAUSE_MAX_MS) this.pauseUntil = mono + left;
    }
    const { intervalMs } = this.config;
    let delay = 0;
    if (!this.store.readable) {
      delay = intervalMs; // the last attempt is unknown: a whole interval, never sooner
    } else {
      const last = this.store.get('attempt');
      // A time in the future (a clock set back) is invalid: read now.
      if (last !== null && last <= wall)
        delay = Math.min(intervalMs, Math.max(0, last + intervalMs - wall));
    }
    this.dueAt = mono + delay;
  }

  /** /data unreadable: read again every 10 s (one read at a time) until it is. */
  scheduleStoreRetry(generation) {
    this.schedule(TIMINGS.DATA_RETRY_MS, async () => {
      if (generation !== this.generation) return;
      await this.store.load();
      if (generation !== this.generation) return;
      if (this.store.readable) await this.updateStatus();
      else this.scheduleStoreRetry(generation);
    });
  }

  /** The next round, when it is due (and the pause over); none while refused. */
  scheduleTick(generation) {
    if (generation !== this.generation || !this.running) return;
    if (this.tickHandle !== null) {
      this.timers.clearTimeout(this.tickHandle);
      this.handles.delete(this.tickHandle);
      this.tickHandle = null;
    }
    if (this.refused || this.dueAt === null || configProblem(this.config)) return;
    const at = Math.max(this.dueAt, this.pauseUntil ?? -Infinity);
    this.tickHandle = this.schedule(at - this.monotonic(), async () => {
      this.tickHandle = null;
      await this.tick();
    });
  }

  /** Resolves `promise`, or rejects after `ms` (the promise keeps running). */
  within(promise, ms, message = 'Too long') {
    let handle;
    const limit = new Promise((_, reject) => {
      handle = this.timers.setTimeout(() => reject(new Error(message)), ms);
    });
    return Promise.race([promise, limit]).finally(() => this.timers.clearTimeout(handle));
  }

  /** Writes values to /data, bounded: resolves true only when they are on disk. */
  async saved(values) {
    try {
      return (await this.within(this.store.update(values), TIMINGS.DATA_READ_MS)) === true;
    } catch {
      return false;
    }
  }

  // --- Rounds ------------------------------------------------------------------

  /** One round at a time; a round of an older generation never stands for this one. */
  tick() {
    const generation = this.generation;
    if (this.round?.generation === generation) return this.round.promise;
    const promise = this.readRound().finally(() => {
      if (this.round?.promise === promise) this.round = null;
    });
    this.round = { generation, promise };
    return promise;
  }

  async readRound() {
    const generation = this.generation;
    if (!this.running || this.refused || configProblem(this.config)) return;
    const mono = this.monotonic();
    if (this.pauseUntil !== null && mono < this.pauseUntil) {
      this.scheduleTick(generation);
      return;
    }
    if (this.dueAt !== null && mono < this.dueAt) {
      this.scheduleTick(generation);
      return;
    }
    this.pauseUntil = null;
    // The period runs from the start of the round: never a cycle late.
    this.dueAt = mono + this.config.intervalMs;
    this.roundEvents = 0;
    // The attempt is in /data before the first request (bounded: a hung
    // /data never stops the rounds).
    await this.saved({ attempt: Math.round(this.now()) });
    if (generation !== this.generation) return;
    try {
      await this.readAll(generation);
    } finally {
      if (generation === this.generation) {
        await this.updateStatus();
        this.scheduleTick(generation);
      }
    }
  }

  /** The routes of this configuration, in reading order. */
  routes() {
    const list = [ROUTES.REVIEW];
    if (this.config.followReader) list.push(ROUTES.COUNTS, ROUTES.DOCUMENTS);
    if (this.config.followHighlights) list.push(ROUTES.HIGHLIGHTS);
    return list;
  }

  async readAll(generation) {
    const mono = this.monotonic();
    if (!this.authOk || this.authWanted || mono - this.authAt >= TIMINGS.AUTH_EVERY_MS) {
      const outcome = await this.checkAuth(generation);
      // A 5xx of the token check says nothing of the token: the routes go on.
      if (generation !== this.generation || (outcome !== 'ok' && outcome !== 'unsure')) return;
    }
    let read = 0;
    let serverErrors = 0;
    let lastError = null;
    for (const route of this.routes()) {
      if (!this.allowed(route, this.monotonic())) continue;
      const outcome = await this.readRoute(route, generation);
      if (generation !== this.generation || outcome.stop) return;
      read += 1;
      if (outcome.serverError) {
        serverErrors += 1;
        lastError = outcome.serverError;
      }
    }
    if (read > 0 && serverErrors === read) {
      // Every route read answered 5xx: Readwise itself is failing, every request waits.
      await this.pause(lastError, generation);
      return;
    }
    if (serverErrors === 0) this.pauses = 0;
  }

  /** The token check. Resolves 'ok', 'failed' or 'stop' (refused, paused, closed). */
  async checkAuth(generation) {
    let result;
    try {
      result = await this.client.auth();
    } catch (err) {
      if (generation !== this.generation) return 'stop';
      return this.authFailed(err, generation);
    }
    if (generation !== this.generation) return 'stop';
    await this.authAccepted(result, generation);
    return 'ok';
  }

  async authFailed(err, generation) {
    if (err?.code === CODES.CLOSED || err?.code === CODES.LIMITED) return 'stop';
    if (isHttp(err, 401)) {
      await this.refuse(generation);
      return 'stop';
    }
    if (isHttp(err, 429)) {
      await this.pause(err, generation);
      return 'stop';
    }
    if (isServerError(err)) {
      // Never a pause: the other routes are read, the check comes again with the next round.
      if (this.authError?.code !== err.code || this.authError?.status !== err.status) {
        this.logger.warn(`Token check failed: ${this.describe(err)}`);
      }
      this.authError = err;
      return 'unsure';
    }
    if (this.authError?.code !== err?.code || this.authError?.status !== err?.status) {
      this.logger.warn(`Token check failed: ${this.describe(err)}`);
    }
    this.authError = err;
    if (!this.authOk) {
      // Nothing is read before the token is known good: spaced out, doubling up to an hour.
      this.failures += 1;
      const wait = Math.min(
        TIMINGS.RETRY_MAX_MS,
        this.config.intervalMs * 2 ** Math.min(10, this.failures - 1),
      );
      this.dueAt = this.monotonic() + Math.max(wait, this.config.intervalMs);
    }
    return 'failed';
  }

  async authAccepted(result, generation) {
    if (result.serverNow !== null) this.serverNow = result.serverNow;
    const wasRefused = this.refused || this.store.get('refused') !== null;
    this.refused = false;
    this.authOk = true;
    this.authAt = this.monotonic();
    this.authWanted = false;
    this.authError = null;
    this.failures = 0;
    if (wasRefused) {
      // Readings resume at once (the rounds stopped with the refusal).
      this.dueAt = this.monotonic();
      await this.saved({ refused: null });
      if (generation !== this.generation) return;
      this.logger.info('Token accepted: readings resume');
    }
  }

  async refuse(generation) {
    this.refused = true;
    this.authOk = false;
    this.logger.warn(
      'Readwise refused the token (HTTP 401): nothing sent until a new token or a test',
    );
    const salt = randomBytes(32).toString('hex');
    await this.saved({ refused: { salt, ...this.marks(salt) } });
    if (generation !== this.generation) return;
    this.halt();
  }

  /** HTTP 429 (or every route read in 5xx): every request waits (Retry-After, else doubling from a minute). */
  async pause(err, generation) {
    this.pauses += 1;
    const asked = Number.isFinite(err?.retryAfterMs) ? err.retryAfterMs : null;
    const wait = Math.min(
      TIMINGS.PAUSE_MAX_MS,
      Math.max(
        TIMINGS.PAUSE_MIN_MS,
        asked ?? TIMINGS.PAUSE_MIN_MS * 2 ** Math.min(10, this.pauses - 1),
      ),
    );
    this.pauseUntil = this.monotonic() + wait;
    this.logger.warn(
      `Readwise answered HTTP ${err.status}: every request waits ${Math.round(wait / 1000)} s`,
    );
    await this.saved({ pausedUntil: Math.round(this.now() + wait) });
    if (generation !== this.generation) return;
  }

  /** Whether a route may be read now (a failing route waits). */
  allowed(route, mono) {
    const entry = this.backoff.get(route);
    return !entry || mono >= entry.nextAt;
  }

  /** A failing route: tried again at the next round, then every 2, 4, 8... rounds (an hour at most). */
  failed(route, err) {
    const entry = this.backoff.get(route) ?? { failures: 0, nextAt: 0 };
    entry.failures += 1;
    const base = this.dueAt ?? this.monotonic();
    entry.nextAt =
      base +
      Math.min(
        TIMINGS.RETRY_MAX_MS,
        this.config.intervalMs * (2 ** Math.min(10, entry.failures - 1) - 1),
      );
    // A Retry-After (a 503, say) is honoured by this route alone.
    if (Number.isFinite(err?.retryAfterMs)) {
      entry.nextAt = Math.max(
        entry.nextAt,
        this.monotonic() + Math.min(TIMINGS.PAUSE_MAX_MS, err.retryAfterMs),
      );
    }
    this.backoff.set(route, entry);
  }

  /** One route read, applied. Resolves { stop, serverError }. */
  async readRoute(route, generation) {
    const at = this.monotonic();
    let result;
    try {
      result = await this.fetch(route);
    } catch (err) {
      if (generation !== this.generation) return { stop: true };
      if (err?.code === CODES.CLOSED || err?.code === CODES.LIMITED) return { stop: true };
      if (isHttp(err, 429)) {
        // The limits are per token: every request waits.
        await this.pause(err, generation);
        return { stop: true };
      }
      // Never a refusal here: the token is checked again at the next round.
      if (isHttp(err, 401, 403)) this.authWanted = true;
      const previous = this.errors.get(route);
      if (previous?.code !== err?.code || previous?.status !== err?.status) {
        this.logger.warn(`${route} not read (${this.describe(err)})`);
      }
      this.errors.set(route, err);
      this.failed(route, err);
      return { stop: false, serverError: isServerError(err) ? err : null };
    }
    if (generation !== this.generation) return { stop: true };
    this.backoff.delete(route);
    this.errors.set(route, null);
    if (result.serverNow !== null && result.serverNow !== undefined)
      this.serverNow = result.serverNow;
    await this.apply(route, result, at, generation);
    return { stop: generation !== this.generation };
  }

  /** The reference time of a stream starting now: Readwise's clock, else ours. */
  referenceNow() {
    return Math.round(this.serverNow ?? this.now());
  }

  async fetch(route) {
    if (route === ROUTES.REVIEW) return this.client.review();
    if (route === ROUTES.COUNTS) {
      const counts = {};
      let serverNow = null;
      for (const location of Object.keys(COUNTED_LOCATIONS)) {
        const answer = await this.client.count(location);
        counts[location] = answer.count;
        serverNow = answer.serverNow ?? serverNow;
      }
      return { counts, serverNow };
    }
    const refs = this.store.get('refs');
    if (route === ROUTES.DOCUMENTS) {
      // The first reading only sets the reference: nothing before it is announced.
      if (!refs.reader) return { init: true, serverNow: null };
      return this.client.documentsSince(refs.reader.since - OVERLAP_MS);
    }
    if (!refs.highlights) return { init: true, serverNow: null };
    return this.client.highlightsSince(refs.highlights.since - OVERLAP_MS);
  }

  async apply(route, result, at, generation) {
    if (route === ROUTES.REVIEW) {
      this.readings.review = result;
      this.readings.reviewAt = at;
      if (!result.none) await this.reviewEvents(result, generation);
      if (generation !== this.generation) return;
      await this.publishReading({ review: result });
    } else if (route === ROUTES.COUNTS) {
      this.readings.counts = result.counts;
      this.readings.countsAt = at;
      await this.publishReading({ counts: result.counts });
    } else if (route === ROUTES.DOCUMENTS) {
      await this.documentEvents(result, generation);
    } else {
      await this.highlightEvents(result, generation);
    }
  }

  /** Room left for scene events in this round. */
  room() {
    return Math.max(0, LIMITS.EVENTS_PER_ROUND - this.roundEvents);
  }

  /**
   * The new references in /data, then the events: never an event whose
   * reference is not on disk (a restart would repeat it). /data unwritable:
   * nothing announced (said once per round in the log).
   */
  async announce(refs, events, generation) {
    const ok = await this.saved({ refs: { ...this.store.get('refs'), ...refs } });
    if (generation !== this.generation) return;
    if (events.length === 0) return;
    if (!ok) {
      this.logger.warn(`${events.length} scene event(s) not announced: /data not written`);
      return;
    }
    const allowed = events.slice(0, this.room());
    if (allowed.length < events.length) {
      this.logger.info(
        `${events.length - allowed.length} scene event(s) not announced (too many at once)`,
      );
    }
    for (const [key, data] of allowed) {
      if (generation !== this.generation) return;
      this.roundEvents += 1;
      await this.event(key, data);
    }
  }

  async reviewEvents(review, generation) {
    const { ready, completed, ref } = detectReview(this.store.get('refs').review, review);
    const first = review.highlights[0];
    const events = [];
    if (ready) {
      events.push([
        SCENE_TRIGGERS.REVIEW_READY,
        {
          highlights_count: review.count,
          first_highlight: orNull(first?.text),
          first_title: orNull(first?.title),
          first_author: orNull(first?.author),
          review_url: orNull(review.url),
        },
      ]);
    }
    if (completed) {
      events.push([
        SCENE_TRIGGERS.REVIEW_COMPLETED,
        { highlights_count: review.count, review_url: orNull(review.url) },
      ]);
    }
    await this.announce({ review: ref }, events, generation);
  }

  async documentEvents(result, generation) {
    if (result.init) {
      await this.announce({ reader: { since: this.referenceNow(), seen: [] } }, [], generation);
      return;
    }
    // No Date from Readwise: our own clock stands in (the reference still moves).
    // The locations cut are already dropped by the client: the rest is announced.
    const reading = { ...result, complete: true, serverNow: result.serverNow ?? this.now() };
    const { saved, finished, ref } = detectDocuments(this.store.get('refs').reader, reading);
    if (!result.complete) {
      this.logger.info(
        `Too many Reader changes at once in ${result.cut.join(', ')}: none announced there`,
      );
    }
    const doc = (d) => ({
      category: orNull(d.category),
      title: orNull(d.title),
      author: orNull(d.author),
      site_name: orNull(d.siteName),
      word_count: d.wordCount,
      url: orNull(d.url),
      source_url: orNull(d.sourceUrl),
    });
    const events = [
      ...saved.map((d) => [SCENE_TRIGGERS.DOCUMENT_SAVED, { location: d.location, ...doc(d) }]),
      ...finished.map((d) => [SCENE_TRIGGERS.DOCUMENT_FINISHED, doc(d)]),
    ];
    await this.announce({ reader: ref }, events, generation);
  }

  async highlightEvents(result, generation) {
    if (result.init) {
      await this.announce({ highlights: { since: this.referenceNow(), seen: [] } }, [], generation);
      return;
    }
    const reading = { ...result, serverNow: result.serverNow ?? this.now() };
    const { added, ref } = detectHighlights(this.store.get('refs').highlights, reading);
    if (!result.complete) this.logger.info('Too many highlight changes at once: none announced');
    const events = added.map((h) => [
      SCENE_TRIGGERS.HIGHLIGHT_ADDED,
      {
        category: orNull(h.category),
        text: h.text,
        note: orNull(h.note),
        title: orNull(h.title),
        author: orNull(h.author),
        url: orNull(h.url),
      },
    ]);
    await this.announce({ highlights: ref }, events, generation);
  }

  async event(key, data) {
    try {
      await this.gladys.publishSceneEvent(key, data);
    } catch (err) {
      this.logger.warn(`Scene event ${key} not sent: ${this.describe(err)}`);
    }
  }

  isCreated() {
    const id = deviceIds(this.gladys).device;
    return (this.gladys.devices ?? []).some((d) => d?.external_id === id);
  }

  async publishReading(reading) {
    if (!this.isCreated()) return;
    await this.publishStates(readingStates(this.gladys, reading));
  }

  /** Changed values only, within the state budget of Gladys (the rest waits a reading). */
  async publishStates(list) {
    if (list.length === 0) return;
    const mono = this.monotonic();
    this.published = this.published.filter(([t]) => mono - t < 60_000);
    const used = this.published.reduce((sum, [, count]) => sum + count, 0);
    if (used + list.length > LIMITS.STATES_PER_MINUTE) {
      this.logger.debug('States held back: the rate limit of Gladys is near');
      return;
    }
    try {
      const result = await this.gladys.publishChangedStates(list);
      this.published.push([mono, Number(result?.count) || 0]);
    } catch (err) {
      this.logger.warn(`States not published: ${this.describe(err)}`);
    }
  }

  // --- Status ------------------------------------------------------------------

  async updateStatus() {
    if (!this.running) return;
    const generation = this.generation;
    const notes = [];
    let connected = false;
    const problem = configProblem(this.config);
    if (problem) {
      notes.push(T.problems[problem]);
    } else if (this.refused) {
      notes.push(T.status.refused);
    } else {
      const mono = this.monotonic();
      if (this.pauseUntil !== null && mono < this.pauseUntil) {
        notes.push(T.status.paused(this.pauseUntil - mono));
      }
      if (!this.authOk) {
        notes.push(this.authError ? T.status.failing(reasonOf(this.authError)) : T.status.waiting);
      } else {
        const { review, counts } = this.readings;
        if (review?.none) notes.push(T.status.noReview);
        else if (review && review.count !== null) notes.push(T.status.review(review.count));
        if (this.config.followReader && counts) notes.push(T.status.reader(counts));
        const routes = this.routes();
        const errors = routes.map((r) => [r, this.errors.get(r)]).filter(([, e]) => e);
        if (errors.some(([r, e]) => READER_ROUTES.has(r) && isHttp(e, 401, 403))) {
          notes.push(T.status.readerDenied);
        }
        const other = errors.find(([r, e]) => !(READER_ROUTES.has(r) && isHttp(e, 401, 403)));
        if (other) notes.push(T.status.partial(reasonOf(other[1])));
        if (!review && !counts && errors.length === 0) notes.push(T.status.waiting);
        // Every route failing is never "connected".
        connected = errors.length < routes.length;
      }
      if (!this.store.readable && this.store.state !== 'unknown')
        notes.push(T.status.dataUnreadable);
    }
    const message = T.join(notes);
    const key = JSON.stringify([connected, message]);
    if (key === this.lastStatus) return;
    if (generation !== this.generation) return;
    this.lastStatus = key;
    await this.gladys.setConnectionStatus(connected, message).catch((err) => {
      this.lastStatus = null;
      this.logger.warn(`Connection status not sent: ${this.describe(err)}`);
    });
  }

  // --- Devices -----------------------------------------------------------------

  /** Discovery: the device of the account (never a reading). */
  async publishDiscovery() {
    const id = deviceIds(this.gladys).device;
    const created = (this.gladys.devices ?? []).find((d) => d?.external_id === id);
    await this.gladys
      .publishDiscoveredDevices([buildDevice(this.gladys, this.config, created)])
      .catch((err) => {
        this.logger.warn(`Discovery not published: ${this.describe(err)}`);
      });
  }

  async scan() {
    if (configProblem(this.config)) return;
    await this.publishDiscovery();
  }

  /** The device created: its states, only from readings younger than the interval. */
  async deviceCreated(device) {
    if (device?.external_id !== deviceIds(this.gladys).device) return;
    const mono = this.monotonic();
    const fresh = (readAt) => readAt !== null && mono - readAt < this.config.intervalMs;
    const { review, reviewAt, counts, countsAt } = this.readings;
    await this.publishStates(
      readingStates(this.gladys, {
        review: fresh(reviewAt) ? review : null,
        counts: fresh(countsAt) ? counts : null,
      }),
    );
  }

  // --- Configuration button ----------------------------------------------------

  /**
   * One token check, even after a refused token (the way to lift it), never
   * during a pause Readwise asked for, once a minute at most.
   */
  async testConnection() {
    const problem = configProblem(this.config);
    if (problem) throw new Error(T.problems[problem].en);
    const mono = this.monotonic();
    if (this.pauseUntil !== null && mono < this.pauseUntil)
      return T.status.paused(this.pauseUntil - mono);
    if (this.lastTestAt !== null && mono - this.lastTestAt < TIMINGS.TEST_EVERY_MS) {
      return T.test.tooSoon(Math.ceil((TIMINGS.TEST_EVERY_MS - (mono - this.lastTestAt)) / 1000));
    }
    this.lastTestAt = mono;
    const generation = this.generation;
    let result;
    try {
      result = await this.within(this.client.auth(), TIMINGS.TEST_BUDGET_MS, 'No answer in time');
    } catch (err) {
      if (generation === this.generation) {
        if (isHttp(err, 401)) await this.refuse(generation);
        else if (isHttp(err, 429)) await this.pause(err, generation);
        else if (err instanceof ReadwiseError) this.authError = err;
        await this.updateStatus();
      }
      if (isHttp(err, 401)) {
        throw new Error('Readwise refused the access token (HTTP 401).', { cause: err });
      }
      throw new Error(`Readwise not reached (${reasonOf(err).en}).`, { cause: err });
    }
    if (generation !== this.generation) return T.test.ok;
    await this.authAccepted(result, generation);
    if (generation !== this.generation) return T.test.ok;
    await this.updateStatus();
    this.scheduleTick(generation);
    return T.test.ok;
  }
}
