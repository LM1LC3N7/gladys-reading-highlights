// -----------------------------------------------------------------------------
// A small JSON file in the writable /data volume, for what must survive a
// restart:
//   attempt      wall clock ms of the last round, written BEFORE its first
//                request: a restart (a crash loop, a reconnection to Gladys,
//                the configuration saved unchanged) never reads sooner than
//                the interval
//   pausedUntil  wall clock ms, the end of a pause Readwise asked for (429, 5xx)
//   refused      { salt, a, b }: two marks of 8 bits each (HMACs keyed with a
//                random salt, two different labels) of the token Readwise
//                refused (HTTP 401 on /api/v2/auth/). A restart with the same
//                token does not send it again; a new token is tried unless
//                both marks coincide (1 in 65 536). Only 16 bits in all: the
//                marks cannot help guess a token; erased by a success.
//   refs         the references of the scene triggers (no secret: Readwise
//                ids and dates): review { id, completed }, reader and
//                highlights { since, seen } (since: Readwise's clock, ms)
// The token itself is never written here.
//
// /data unreadable (EACCES, EIO, EISDIR, a read that hangs) is not "empty":
// nothing is known, the caller waits a whole interval, the file is read again
// every 10 s (one read at a time, each bounded) and never written over until
// read. A file that is not JSON, or larger than 1 MB, is replaced by the next
// write: it holds nothing that cannot be learned again (a trigger reference
// lost is only set again, never an event repeated).
// -----------------------------------------------------------------------------

import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { LIMITS } from './constants.js';

export const STORE_STATES = Object.freeze({
  UNKNOWN: 'unknown',
  OK: 'ok',
  UNREADABLE: 'unreadable',
  CORRUPT: 'corrupt',
});

const positive = (v) =>
  Number.isFinite(v) && v > 0 && v < Number.MAX_SAFE_INTEGER ? Math.round(v) : null;

const SEEN_KEY = /^[a-z]:[0-9a-z:]{1,80}$/;

/** { since, seen } of a stream, or null. */
function readStream(raw) {
  const since = positive(raw?.since);
  if (since === null || !Array.isArray(raw?.seen)) return null;
  const seen = raw.seen
    .filter((key) => typeof key === 'string' && SEEN_KEY.test(key))
    .slice(0, LIMITS.SEEN);
  return { since, seen };
}

function readRefs(raw) {
  const refs = { review: null, reader: null, highlights: null };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return refs;
  const review = raw.review;
  if (
    review &&
    Number.isSafeInteger(review.id) &&
    review.id > 0 &&
    (typeof review.completed === 'boolean' || review.completed === null)
  ) {
    refs.review = { id: review.id, completed: review.completed };
  }
  refs.reader = readStream(raw.reader);
  refs.highlights = readStream(raw.highlights);
  return refs;
}

const MARK = /^[0-9a-f]{2}$/;

function readContent(parsed) {
  const refused = parsed?.refused;
  return {
    attempt: positive(parsed?.attempt),
    pausedUntil: positive(parsed?.pausedUntil),
    refused:
      refused && /^[0-9a-f]{64}$/.test(refused.salt) && MARK.test(refused.a) && MARK.test(refused.b)
        ? { salt: refused.salt, a: refused.a, b: refused.b }
        : null,
    refs: readRefs(parsed?.refs),
  };
}

/** Larger than this, the file is not ours (or damaged): replaced at the next write. */
const MAX_FILE = 1024 * 1024;

const EMPTY = () => ({
  attempt: null,
  pausedUntil: null,
  refused: null,
  refs: { review: null, reader: null, highlights: null },
});

export class Store {
  #writes = Promise.resolve();
  #reading = null;

  /**
   * @param {{ filePath: string, logger?: object, readTimeoutMs?: number,
   *   timers?: { setTimeout: Function, clearTimeout: Function }, fs?: object }} options
   */
  constructor({ filePath, logger, readTimeoutMs = 2_000, timers = globalThis, fs }) {
    this.filePath = filePath;
    this.logger = logger;
    this.readTimeoutMs = readTimeoutMs;
    this.timers = timers;
    this.fs = { readFile, writeFile, rename, rm, mkdir, ...fs };
    this.data = EMPTY();
    this.state = STORE_STATES.UNKNOWN;
  }

  get readable() {
    return this.state === STORE_STATES.OK || this.state === STORE_STATES.CORRUPT;
  }

  /** Reads the file (one read at a time, bounded); resolves the new state. */
  load() {
    if (this.#reading) return this.#reading;
    let handle;
    const read = this.fs.readFile(this.filePath, 'utf8').then(
      (content) => {
        if (content.length > MAX_FILE) return { state: STORE_STATES.CORRUPT, data: EMPTY() };
        try {
          return { state: STORE_STATES.OK, data: readContent(JSON.parse(content)) };
        } catch {
          return { state: STORE_STATES.CORRUPT, data: EMPTY() };
        }
      },
      (err) =>
        err?.code === 'ENOENT'
          ? { state: STORE_STATES.OK, data: EMPTY() }
          : { state: STORE_STATES.UNREADABLE, code: String(err?.code ?? '') },
    );
    const limit = new Promise((resolve) => {
      handle = this.timers.setTimeout(
        () => resolve({ state: STORE_STATES.UNREADABLE, code: 'TIMEOUT' }),
        this.readTimeoutMs,
      );
    });
    // The read that hangs keeps the slot until it settles: never two at once.
    read.finally(() => {
      this.timers.clearTimeout(handle);
      this.#reading = null;
    });
    const result = Promise.race([read, limit]).then((outcome) => {
      if (outcome.state === STORE_STATES.UNREADABLE) {
        if (this.state !== STORE_STATES.UNREADABLE) {
          this.logger?.warn(
            `/data unreadable (${outcome.code || 'error'}): read again in a moment`,
          );
        }
        this.state = STORE_STATES.UNREADABLE;
        return this.state;
      }
      if (outcome.state === STORE_STATES.CORRUPT && this.state !== STORE_STATES.CORRUPT) {
        this.logger?.warn(
          '/data file is not ours (not JSON or too large): replaced at the next write',
        );
      }
      if (this.state !== STORE_STATES.OK && this.state !== STORE_STATES.CORRUPT) {
        // First successful read: the file, merged with what this run learned
        // (the later attempt, the later pause; a refusal learned now stays).
        const mine = this.data;
        const file = outcome.data;
        this.data = {
          attempt: Math.max(mine.attempt ?? 0, file.attempt ?? 0) || null,
          pausedUntil: Math.max(mine.pausedUntil ?? 0, file.pausedUntil ?? 0) || null,
          refused: mine.refused ?? file.refused,
          refs: {
            review: mine.refs.review ?? file.refs.review,
            reader: mine.refs.reader ?? file.refs.reader,
            highlights: mine.refs.highlights ?? file.refs.highlights,
          },
        };
      }
      this.state = outcome.state;
      return this.state;
    });
    this.#reading = result;
    return result;
  }

  get(key) {
    return this.data[key];
  }

  /**
   * Sets values, then writes the file. Resolves true when written; false when
   * /data is unreadable (not written over) or the write failed (kept in memory).
   */
  async update(values) {
    Object.assign(this.data, values);
    if (!this.readable) return false;
    return this.#save();
  }

  /** Resolves when the writes queued so far are done (or failed). */
  flushed() {
    return this.#writes;
  }

  #save() {
    const write = this.#writes.then(() => this.#write());
    this.#writes = write.catch(() => {});
    return write;
  }

  async #write() {
    const tmp = `${this.filePath}.tmp`;
    try {
      await this.fs.mkdir(dirname(this.filePath), { recursive: true });
      await this.fs.writeFile(tmp, `${JSON.stringify(this.data, null, 2)}\n`, { mode: 0o600 });
      await this.fs.rename(tmp, this.filePath);
      return true;
    } catch (err) {
      await this.fs.rm(tmp, { force: true }).catch(() => {});
      this.logger?.warn(`/data not written (${String(err?.code ?? 'error')}): kept in memory`);
      return false;
    }
  }
}
