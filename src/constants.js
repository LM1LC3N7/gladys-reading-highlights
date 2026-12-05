import { readFileSync } from 'node:fs';

// -----------------------------------------------------------------------------
// Keys, limits and timings. The manifest keys, the external id shapes and the
// feature keys are stored in user devices and scenes: never rename them
// (test/manifest.test.js ties them to the manifest).
// -----------------------------------------------------------------------------

/** The version of the package (the release bumps it): the User-Agent follows. */
export const VERSION = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
).version;
export const USER_AGENT = `gladys-reading-highlights/${VERSION} (+https://github.com/LM1LC3N7/gladys-reading-highlights)`;

/** The official API (readwise.io/api_deets and readwise.io/reader_api). */
export const API_BASE = 'https://readwise.io';

export const ACTIONS = Object.freeze({
  TEST: 'test_connection',
});

export const SCENE_TRIGGERS = Object.freeze({
  REVIEW_READY: 'daily_review_ready',
  REVIEW_COMPLETED: 'daily_review_completed',
  DOCUMENT_SAVED: 'document_saved',
  DOCUMENT_FINISHED: 'document_finished',
  HIGHLIGHT_ADDED: 'highlight_added',
});

/** The one device: `ext:<selector>:library:account` (one account per configuration). */
export const DEVICE_TYPE = 'library';
export const DEVICE_ID = 'account';

/** The features of the device. */
export const FEATURES = Object.freeze({
  REVIEW_COUNT: 'daily_review_highlights',
  DAILY_HIGHLIGHT: 'daily_highlight',
  INBOX: 'reader_inbox',
  LATER: 'reader_later',
  SHORTLIST: 'reader_shortlist',
});

/** The Reader locations counted, with their feature (the API names `new` the Inbox). */
export const COUNTED_LOCATIONS = Object.freeze({
  new: FEATURES.INBOX,
  later: FEATURES.LATER,
  shortlist: FEATURES.SHORTLIST,
});

/**
 * The Reader locations read for changes, one request series each: the three
 * counted ones and the archive (finished documents). Never `feed` (the RSS
 * items: a burst of them must not use the pages of a real addition).
 */
export const READ_LOCATIONS = Object.freeze(['new', 'later', 'shortlist', 'archive']);

/** Every location the API documents, and the categories of a document. */
export const LOCATIONS = Object.freeze(['new', 'later', 'shortlist', 'archive', 'feed']);
export const CATEGORIES = Object.freeze([
  'article',
  'email',
  'rss',
  'highlight',
  'note',
  'pdf',
  'epub',
  'tweet',
  'video',
]);

/** Seconds between two rounds; 900 (15 min) is the default. */
export const REFRESH_INTERVALS = Object.freeze(['600', '900', '1800', '3600']);

/**
 * Our share of the published limits (per access token, per minute): 240 for
 * the API in general, 20 for the Highlight and Book LIST endpoints of v2 (the
 * export is counted there too, to be safe) and 20 for the Document LIST of
 * Reader. Half of each, in a sliding minute: a phone app or another tool of
 * the user keeps the rest.
 */
export const BUCKETS = Object.freeze({
  base: 60,
  v2list: 10,
  v3list: 10,
});
export const BUCKET_WINDOW_MS = 60_000;

export const LIMITS = Object.freeze({
  /** Pages of changes read per round (100 documents each, the API maximum). */
  CHANGE_PAGES: 3,
  PAGE: 100,
  /** Keys remembered per stream (documents, highlights) against repeats. */
  SEEN: 300,
  /** Scene events per round, every trigger together; the rest is only logged. */
  EVENTS_PER_ROUND: 20,
  /** POST /state admits 300 states per minute per integration: kept under 250. */
  STATES_PER_MINUTE: 250,
  /** Texts kept: an event text (highlight, note), a title, the feature text. */
  EVENT_TEXT: 500,
  TITLE: 200,
  NAME: 100,
  FEATURE_TEXT: 250,
  /** Highest count published (a counter beyond is not a reading). */
  COUNT_MAX: 10_000_000,
  /** Highlights of a daily review read at most. */
  REVIEW_HIGHLIGHTS: 50,
});

/** Changes are asked from this long before the reference (a write in flight at Readwise). */
export const OVERLAP_MS = 120_000;
/** A document or highlight older than this (Readwise's clock) is not announced any more. */
export const EVENT_MAX_AGE_MS = 2 * 3600_000;

/** Size caps of an answer. */
export const MAX_BYTES = Object.freeze({
  AUTH: 16 * 1024,
  REVIEW: 1024 * 1024,
  LIST: 2 * 1024 * 1024,
  EXPORT: 4 * 1024 * 1024,
});

export const TIMINGS = Object.freeze({
  /** One request, the whole exchange. */
  REQUEST_MS: 15_000,
  /** The token is checked again this often (and after a 401/403 elsewhere). */
  AUTH_EVERY_MS: 24 * 3600_000,
  /** Failures retry at the round interval at least, doubling up to this. */
  RETRY_MAX_MS: 3600_000,
  /** HTTP 429 and 5xx: pause of every request, within these bounds. */
  PAUSE_MIN_MS: 60_000,
  PAUSE_MAX_MS: 6 * 3600_000,
  /** Our share of a limit spent: waited for in the round up to this, else the round ends. */
  WINDOW_WAIT_MAX_MS: 65_000,
  /** getConfig() failing: asked again after this. */
  CONFIG_RETRY_MS: 30_000,
  /** /data unreadable: read again after this; one read bounded to DATA_READ_MS. */
  DATA_RETRY_MS: 10_000,
  DATA_READ_MS: 2_000,
  /** The test button sends at most one request in this time. */
  TEST_EVERY_MS: 60_000,
  /** Gladys waits for the answer of the button 30 s (manifest). */
  TEST_BUDGET_MS: 25_000,
});

/** Longest delay ever given to a timer (Node fires a larger one at once). */
export const MAX_TIMER_MS = 2 ** 31 - 1;

/** The persistent store (see src/store.js). */
export const STORE_FILE = 'reading-highlights.json';
