// -----------------------------------------------------------------------------
// The integration against the SDK's fake Gladys, a fake Readwise and a fake
// clock, through the exact wiring of the container (src/handlers.js).
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { ReadingApp } from '../src/app.js';
import { ACTIONS, FEATURES, MAX_TIMER_MS, SCENE_TRIGGERS, STORE_FILE } from '../src/constants.js';
import { normalizeConfig } from '../src/config.js';
import { registerHandlers } from '../src/handlers.js';
import { buildDevice } from '../src/model.js';
import { fakeClock } from './helpers/clock.js';
import {
  NOW,
  TOKEN,
  createFakeReadwise,
  documentOf,
  highlightOf,
  reviewOf,
} from './helpers/fakeReadwise.js';

const SELECTOR = 'reading-highlights';
const ids = createFakeGladys({ selector: SELECTOR });
const BASE = { access_token: TOKEN, refresh_interval: '900' };
const DEVICE = buildDevice(ids, normalizeConfig(BASE));
const fid = (key) => DEVICE.features.find((f) => f.external_id.endsWith(`:${key}`)).external_id;
const MIN = 60_000;
const INTERVAL = 15 * MIN;

const APPS = new WeakMap();

function makeLogger() {
  const logs = [];
  const logger = Object.fromEntries(
    ['debug', 'info', 'warn', 'error'].map((level) => [
      level,
      (...args) => logs.push(`${level} ${args.map(String).join(' ')}`),
    ]),
  );
  return { logs, logger };
}

async function setup(
  t,
  { config = {}, created = [DEVICE], dataDir, rw, clock, fs, getConfigFails = 0 } = {},
) {
  clock ??= fakeClock({ wall: NOW });
  rw ??= createFakeReadwise({ clock });
  const gladys = createFakeGladys({
    selector: SELECTOR,
    config: { ...BASE, ...config },
    devices: created,
  });
  if (getConfigFails > 0) {
    const original = gladys.getConfig.bind(gladys);
    // The first call is the SDK's own (before 'connected'); the next ones are ours.
    let calls = 0;
    gladys.getConfig = async () => {
      calls += 1;
      if (calls > 1 && calls <= 1 + getConfigFails) throw new Error('Gladys starting');
      return original();
    };
  }
  const { logs, logger } = makeLogger();
  let ownDir = false;
  if (!dataDir) {
    dataDir = mkdtempSync(join(tmpdir(), 'reading-app-'));
    ownDir = true;
  }
  const app = new ReadingApp({
    gladys,
    logger,
    request: rw.request,
    dataDir,
    now: clock.now,
    monotonic: clock.monotonic,
    timers: clock.timers,
    fs,
  });
  if (!APPS.has(t)) {
    APPS.set(t, { apps: [], dirs: [] });
    t.after(async () => {
      const { apps, dirs } = APPS.get(t);
      for (const one of apps) await one.stop();
      for (const dir of dirs) await rm(dir, { recursive: true, force: true, maxRetries: 5 });
    });
  }
  APPS.get(t).apps.push(app);
  if (ownDir) APPS.get(t).dirs.push(dataDir);
  registerHandlers(gladys, app, logger);
  await gladys.connect();
  await clock.advance(0);
  return { gladys, rw, clock, logs, app, dataDir };
}

const last = (gladys, key) => gladys.fake.lastState(fid(key));
const statusText = (gladys) => gladys.fake.connectionStatus?.message?.en ?? '';
const storeOf = (dataDir) => JSON.parse(readFileSync(join(dataDir, STORE_FILE), 'utf8'));
const events = (gladys, key) => gladys.fake.sceneEvents.filter((e) => e.key === key);
const timersSane = (clock) =>
  clock.delays().every((d) => Number.isFinite(d) && d >= 0 && d <= MAX_TIMER_MS);

test('first round: token checked, review and counts published, references set, no event', async (t) => {
  const { gladys, rw, dataDir } = await setup(t);
  assert.deepEqual(
    rw.log.map((r) => r.route),
    ['auth', 'review', 'list', 'list', 'list'],
    'the change streams only set their reference: no request for them',
  );
  assert.deepEqual(
    rw.log.filter((r) => r.route === 'list').map((r) => r.query),
    [
      { location: 'new', limit: '1' },
      { location: 'later', limit: '1' },
      { location: 'shortlist', limit: '1' },
    ],
  );
  assert.equal(last(gladys, FEATURES.REVIEW_COUNT), 3);
  assert.equal(last(gladys, FEATURES.DAILY_HIGHLIGHT), 'First passage. — Book 1');
  assert.equal(last(gladys, FEATURES.INBOX), 2);
  assert.equal(last(gladys, FEATURES.LATER), 1);
  assert.equal(last(gladys, FEATURES.SHORTLIST), 0, 'a count of the API, not an empty list');
  assert.equal(gladys.fake.sceneEvents.length, 0);
  assert.equal(gladys.fake.connectionStatus.connected, true);
  assert.match(
    statusText(gladys),
    /Daily review: 3 highlights\. Reader: 2 in the Inbox, 1 for later\./,
  );
  const saved = storeOf(dataDir);
  assert.deepEqual(saved.refs.review, { id: 877266693, completed: false });
  assert.equal(saved.refs.reader.since, NOW);
  assert.equal(saved.refs.highlights.since, NOW);
  assert.equal(saved.attempt, NOW);
  const discovered = gladys.fake.discoveredDevices;
  assert.equal(discovered.length, 1);
  assert.equal(discovered[0].features.length, 5);
});

test('changes: document saved, document finished, highlight added, review ready and completed; each once', async (t) => {
  const { gladys, rw, clock, dataDir } = await setup(t);
  await clock.advance(INTERVAL - 2 * MIN);
  const now = clock.now();
  const saved = documentOf({ location: 'later', title: 'Fresh read', savedAt: now - MIN });
  const old = rw.documents[0];
  Object.assign(
    old,
    documentOf({
      id: old.id,
      location: 'archive',
      title: 'Done',
      savedAt: NOW - 30 * 24 * 60 * MIN,
      movedAt: now - 2 * MIN,
    }),
  );
  const feedItem = documentOf({ location: 'feed', category: 'rss', savedAt: now - MIN });
  const child = documentOf({
    location: 'new',
    category: 'highlight',
    savedAt: now - MIN,
    parentId: saved.id,
  });
  rw.documents.push(saved, feedItem, child);
  rw.books[0].highlights.push(
    highlightOf({ id: 501, text: 'A new idea.', note: 'mine', createdAt: now - MIN }),
  );
  await clock.advance(2 * MIN);
  const listCalls = rw.log.filter((r) => r.route === 'list' && r.query.updatedAfter);
  assert.deepEqual(
    listCalls.map((r) => r.query.location),
    ['new', 'later', 'shortlist', 'archive'],
    'by location, never the feed',
  );
  for (const call of listCalls) {
    assert.equal(
      call.query.updatedAfter,
      new Date(NOW - 2 * MIN).toISOString(),
      'reference minus the overlap',
    );
  }
  const savedEvents = events(gladys, SCENE_TRIGGERS.DOCUMENT_SAVED);
  assert.equal(savedEvents.length, 1, 'neither the feed item nor the Reader highlight');
  assert.deepEqual(savedEvents[0].data, {
    location: 'later',
    category: 'article',
    title: 'Fresh read',
    author: 'A. Writer',
    site_name: 'Example',
    word_count: 1200,
    url: saved.url,
    source_url: saved.source_url,
  });
  const finished = events(gladys, SCENE_TRIGGERS.DOCUMENT_FINISHED);
  assert.equal(finished.length, 1);
  assert.equal(finished[0].data.title, 'Done');
  const added = events(gladys, SCENE_TRIGGERS.HIGHLIGHT_ADDED);
  assert.equal(added.length, 1);
  assert.deepEqual(added[0].data, {
    category: 'books',
    text: 'A new idea.',
    note: 'mine',
    title: 'A Book',
    author: 'An Author',
    url: 'https://readwise.io/open/501',
  });
  // The next day's review, then completed.
  rw.review = reviewOf(877266700, ['Tomorrow.']);
  await clock.advance(INTERVAL);
  const ready = events(gladys, SCENE_TRIGGERS.REVIEW_READY);
  assert.equal(ready.length, 1);
  assert.deepEqual(ready[0].data, {
    highlights_count: 1,
    first_highlight: 'Tomorrow.',
    first_title: 'Book 1',
    first_author: 'Someone',
    review_url: 'https://readwise.io/reviews/877266700',
  });
  rw.review.review_completed = true;
  await clock.advance(INTERVAL);
  assert.equal(events(gladys, SCENE_TRIGGERS.REVIEW_COMPLETED).length, 1);
  await clock.advance(3 * INTERVAL);
  assert.equal(gladys.fake.sceneEvents.length, 5, 'nothing repeated');
  // A restart (same /data): nothing repeated either.
  await setup(t, { dataDir, rw, clock: fakeClock({ wall: clock.now() + MIN }) });
  assert.equal(storeOf(dataDir).refs.reader.seen.length >= 2, true);
});

test('a restart neither repeats an event nor reads sooner than the interval', async (t) => {
  const first = await setup(t);
  const { rw, clock, dataDir } = first;
  await clock.advance(INTERVAL - MIN);
  rw.documents.push(documentOf({ location: 'new', title: 'Saved', savedAt: clock.now() }));
  await clock.advance(MIN);
  assert.equal(events(first.gladys, SCENE_TRIGGERS.DOCUMENT_SAVED).length, 1);
  await first.app.stop();
  const sent = rw.log.length;
  const clock2 = fakeClock({ wall: clock.now() + 5 * MIN });
  const again = await setup(t, { dataDir, rw, clock: clock2 });
  assert.equal(rw.log.length, sent, 'the last round was 5 min ago: nothing yet');
  await clock2.advance(10 * MIN - 1000);
  assert.equal(rw.log.length, sent);
  await clock2.advance(2000);
  assert.ok(rw.log.length > sent);
  assert.equal(events(again.gladys, SCENE_TRIGGERS.DOCUMENT_SAVED).length, 0, 'not repeated');
});

test('an event is published only after its reference is on disk', async (t) => {
  const { gladys, rw, clock, app } = await setup(t);
  const order = [];
  const update = app.store.update.bind(app.store);
  app.store.update = async (values) => {
    const ok = await update(values);
    if (values.refs) order.push(`saved:${ok}`);
    return ok;
  };
  const publish = gladys.publishSceneEvent.bind(gladys);
  gladys.publishSceneEvent = async (key, data) => {
    order.push(`event:${key}`);
    return publish(key, data);
  };
  await clock.advance(INTERVAL - MIN);
  rw.documents.push(documentOf({ location: 'new', savedAt: clock.now() }));
  await clock.advance(MIN);
  const index = order.indexOf(`event:${SCENE_TRIGGERS.DOCUMENT_SAVED}`);
  assert.ok(index > 0);
  assert.equal(order[index - 1], 'saved:true');
});

test('/data not writable: no event announced (a restart could repeat it), readings go on', async (t) => {
  let failWrites = false;
  const { writeFile } = await import('node:fs/promises');
  const fs = {
    writeFile: (...args) => {
      if (failWrites) {
        const err = new Error('EIO');
        err.code = 'EIO';
        return Promise.reject(err);
      }
      return writeFile(...args);
    },
  };
  const { gladys, rw, clock, logs } = await setup(t, { fs });
  failWrites = true;
  await clock.advance(INTERVAL - MIN);
  rw.documents.push(documentOf({ location: 'new', savedAt: clock.now() }));
  rw.documents.find((d) => d.location === 'later').location = 'new';
  await clock.advance(MIN);
  assert.equal(events(gladys, SCENE_TRIGGERS.DOCUMENT_SAVED).length, 0);
  assert.ok(logs.some((l) => /not announced: \/data not written/.test(l)));
  assert.equal(last(gladys, FEATURES.INBOX), 4, 'the counts are still published');
});

test('/data unreadable (EACCES): a whole interval first, read again every 10 s, triggers wait', async (t) => {
  let unreadable = true;
  const { readFile } = await import('node:fs/promises');
  const reads = [];
  const fs = {
    readFile: (...args) => {
      reads.push(1);
      if (unreadable) {
        const err = new Error('EACCES');
        err.code = 'EACCES';
        return Promise.reject(err);
      }
      return readFile(...args);
    },
  };
  const { gladys, rw, clock, dataDir } = await setup(t, { fs });
  assert.equal(rw.log.length, 0, 'the last attempt is unknown: nothing yet');
  assert.match(statusText(gladys), /\/data unreadable/);
  await clock.advance(30_000);
  assert.ok(reads.length >= 4, 'read again every 10 s');
  unreadable = false;
  await clock.advance(10_000);
  assert.doesNotMatch(statusText(gladys), /\/data unreadable/);
  await clock.advance(INTERVAL);
  assert.ok(rw.count('auth') === 1);
  assert.ok(storeOf(dataDir).refs.reader);
});

test('FileStore load: EIO, EISDIR, truncated JSON, a file over 1 MB', async (t) => {
  for (const [label, prepare, expected] of [
    [
      'EIO',
      () => ({ readFile: () => Promise.reject(Object.assign(new Error('x'), { code: 'EIO' })) }),
      'unreadable',
    ],
    ['truncated', (dir) => (writeFileSync(join(dir, STORE_FILE), '{"attempt": 12'), {}), 'corrupt'],
    [
      'huge',
      (dir) => (writeFileSync(join(dir, STORE_FILE), `{"x":"${'a'.repeat(1_100_000)}"}`), {}),
      'corrupt',
    ],
  ]) {
    const dir = mkdtempSync(join(tmpdir(), 'reading-load-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const fs = prepare(dir);
    const { app } = await setup(t, { dataDir: dir, fs });
    assert.equal(app.store.state, expected, label);
    await app.stop();
  }
  // A directory where the file should be: unreadable, never written over.
  const dir = mkdtempSync(join(tmpdir(), 'reading-load-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { mkdirSync } = await import('node:fs');
  mkdirSync(join(dir, STORE_FILE));
  const { app } = await setup(t, { dataDir: dir });
  assert.equal(app.store.state, 'unreadable');
});

test('401 on the token check: refused, kept in /data, nothing sent again until a new token or a test', async (t) => {
  const { gladys, rw, clock, dataDir, app } = await setup(t, {
    config: { access_token: 'z'.repeat(40) },
  });
  assert.equal(rw.count('auth'), 1);
  assert.equal(rw.log.length, 1, 'nothing else read');
  assert.match(statusText(gladys), /refused the access token/);
  const refused = storeOf(dataDir).refused;
  assert.match(refused.a, /^[0-9a-f]{2}$/);
  assert.match(refused.b, /^[0-9a-f]{2}$/);
  await clock.advance(5 * INTERVAL);
  assert.equal(rw.log.length, 1);
  // Saved again with the same token: still not sent.
  await app.start({ ...BASE, access_token: 'z'.repeat(40) });
  await clock.advance(INTERVAL);
  assert.equal(rw.log.length, 1);
  // A restart with the same token: not sent either.
  const clock2 = fakeClock({ wall: clock.now() });
  await setup(t, { dataDir, rw, clock: clock2, config: { access_token: 'z'.repeat(40) } });
  await clock2.advance(2 * INTERVAL);
  assert.equal(rw.log.length, 1);
  // Another token: tried at once, the refusal erased.
  await app.start(BASE);
  await clock.advance(0);
  assert.equal(rw.count('auth'), 2);
  assert.equal(storeOf(dataDir).refused, null);
});

test('a new token is tried even when both of its marks coincide with the refused one (fixed salt)', async (t) => {
  const salt = 'ab'.repeat(32);
  const marks = (token) => {
    const mark = (label) =>
      createHmac('sha256', salt).update(`${label}\n${token}`).digest('hex').slice(0, 2);
    return { a: mark('refused-a'), b: mark('refused-b') };
  };
  const refusedToken = 'r'.repeat(40);
  const target = marks(refusedToken);
  let twin = null;
  for (let i = 0; i < 2_000_000 && !twin; i += 1) {
    const candidate = `twin_${i.toString(36).padStart(30, '0')}`;
    const m = marks(candidate);
    if (m.a === target.a && m.b === target.b) twin = candidate;
  }
  assert.ok(twin, 'a coinciding token found within the bound');
  const dataDir = mkdtempSync(join(tmpdir(), 'reading-twin-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  writeFileSync(join(dataDir, STORE_FILE), JSON.stringify({ refused: { salt, ...target } }));
  const clock = fakeClock({ wall: NOW });
  const rw = createFakeReadwise({ clock });
  rw.tokens.add(twin);
  const { app, gladys } = await setup(t, {
    dataDir,
    rw,
    clock,
    config: { access_token: refusedToken },
  });
  assert.equal(rw.log.length, 0, 'the refused token is not sent');
  // In the same process, the twin is a change: tried, accepted.
  await app.start({ ...BASE, access_token: twin });
  await clock.advance(0);
  assert.equal(rw.count('auth'), 1);
  assert.equal(gladys.fake.connectionStatus.connected, true);
  // After a restart, a token whose first mark only coincides is tried too.
  let half = null;
  for (let i = 0; i < 100_000 && !half; i += 1) {
    const candidate = `half_${i.toString(36).padStart(30, '0')}`;
    const m = marks(candidate);
    if (m.a === target.a && m.b !== target.b) half = candidate;
  }
  assert.ok(half, 'a half-coinciding token found within the bound');
  const dataDir2 = mkdtempSync(join(tmpdir(), 'reading-half-'));
  t.after(() => rm(dataDir2, { recursive: true, force: true }));
  writeFileSync(join(dataDir2, STORE_FILE), JSON.stringify({ refused: { salt, ...target } }));
  const clock2 = fakeClock({ wall: NOW });
  const rw2 = createFakeReadwise({ clock: clock2 });
  rw2.tokens.add(half);
  await setup(t, { dataDir: dataDir2, rw: rw2, clock: clock2, config: { access_token: half } });
  assert.equal(rw2.count('auth'), 1, 'tried at once');
});

test('the test button sends a refused token once, lifts the refusal on success, never twice a minute', async (t) => {
  const { gladys, rw, clock, dataDir } = await setup(t, {
    config: { access_token: 'q'.repeat(40) },
  });
  assert.equal(rw.log.length, 1);
  const refusedAck = await gladys.fake.action(ACTIONS.TEST, {});
  assert.equal(refusedAck.success, false);
  assert.match(JSON.stringify(refusedAck), /refused the access token/);
  assert.equal(rw.count('auth'), 2);
  const tooSoon = await gladys.fake.action(ACTIONS.TEST, {});
  assert.match(JSON.stringify(tooSoon), /less than a minute ago/);
  assert.equal(rw.count('auth'), 2);
  rw.tokens.add('q'.repeat(40)); // the account fixed on Readwise's side
  await clock.advance(MIN);
  const ok = await gladys.fake.action(ACTIONS.TEST, {});
  assert.match(JSON.stringify(ok), /token is accepted/);
  assert.equal(storeOf(dataDir).refused, null);
  await clock.advance(0);
  assert.ok(rw.count('review') >= 1, 'readings resume');
});

test('401/403 on another route is never a refusal: that route spaced out, the token checked again', async (t) => {
  const { gladys, rw, clock, dataDir } = await setup(t);
  rw.fail.list = 403;
  await clock.advance(INTERVAL);
  assert.equal(storeOf(dataDir).refused, null);
  assert.match(statusText(gladys), /Reader refuses this token/);
  assert.equal(gladys.fake.connectionStatus.connected, true, 'the review still reads');
  const lists = rw.count('list');
  await clock.advance(INTERVAL);
  assert.equal(rw.count('auth'), 2, 'the token checked again');
  assert.equal(rw.count('list'), lists + 2, 'both Reader routes retried at the next round');
  await clock.advance(INTERVAL);
  assert.equal(rw.count('list'), lists + 2, 'then every 2, 4... rounds');
  assert.ok(rw.count('review') >= 4, 'the review is never blocked');
  rw.fail.review = 401;
  rw.fail.list = undefined;
  await clock.advance(2 * INTERVAL);
  assert.equal(storeOf(dataDir).refused, null);
});

test('429 with Retry-After: every request waits, kept in /data across a restart', async (t) => {
  const { gladys, rw, clock, dataDir } = await setup(t);
  rw.fail.review = [
    { status: 429, body: { detail: 'slow down' }, headers: { 'retry-after': '1800' } },
  ];
  await clock.advance(INTERVAL);
  const sent = rw.log.length;
  assert.match(statusText(gladys), /asked to slow down: next request in 30 min/);
  assert.equal(storeOf(dataDir).pausedUntil, Math.round(clock.now() + 1800_000));
  await clock.advance(INTERVAL);
  assert.equal(rw.log.length, sent, 'paused');
  const clock2 = fakeClock({ wall: clock.now() });
  await setup(t, { dataDir, rw, clock: clock2 });
  await clock2.advance(14 * MIN);
  assert.equal(rw.log.length, sent, 'still paused after a restart');
  await clock2.advance(2 * MIN);
  assert.ok(rw.log.length > sent);
});

test('5xx on one route spaces that route alone; no global pause unless every route read fails', async (t) => {
  const { gladys, rw, clock, dataDir } = await setup(t);
  rw.fail.review = 503;
  await clock.advance(INTERVAL);
  assert.equal(rw.count('list'), 3 + 4 + 3, 'the counts and the changes still read');
  assert.equal(gladys.fake.connectionStatus.connected, true);
  assert.equal(storeOf(dataDir).pausedUntil ?? null, null);
  // The Reader list (counts and documents: one URL) and the review in 5xx, the highlights read.
  rw.fail.list = 500;
  const exports = rw.count('export');
  await clock.advance(INTERVAL);
  assert.equal(rw.count('export'), exports + 1, 'the highlights are read at the same round');
  assert.equal(storeOf(dataDir).pausedUntil ?? null, null, 'no global pause');
  assert.doesNotMatch(statusText(gladys), /slow down/);
  rw.fail = {};
  await clock.advance(4 * INTERVAL);
  assert.equal(gladys.fake.connectionStatus.connected, true);
});

test('only the list in 5xx: the review and the highlights are read in the same round', async (t) => {
  const { rw, clock, app } = await setup(t);
  rw.fail.list = 503;
  const [reviews, exports] = [rw.count('review'), rw.count('export')];
  await clock.advance(INTERVAL);
  assert.equal(rw.count('review'), reviews + 1);
  assert.equal(rw.count('export'), exports + 1);
  assert.equal(app.pauseUntil, null);
});

test('every route read in 5xx: a global pause', async (t) => {
  const { rw, clock, app, dataDir } = await setup(t);
  rw.fail.review = 503;
  rw.fail.list = 503;
  rw.fail.export = 503;
  await clock.advance(INTERVAL);
  assert.notEqual(app.pauseUntil, null);
  assert.ok(storeOf(dataDir).pausedUntil > clock.now());
});

test('5xx on the token check blocks no other route', async (t) => {
  const clock = fakeClock({ wall: NOW });
  const rw = createFakeReadwise({ clock });
  rw.fail.auth = 503;
  const { gladys, app } = await setup(t, { rw, clock });
  assert.equal(app.pauseUntil, null);
  assert.ok(rw.count('review') >= 1, 'the review is read');
  assert.ok(rw.count('list') >= 3, 'Reader is read');
  assert.ok(gladys.fake.connectionStatus);
  const before = rw.count('review');
  await clock.advance(INTERVAL);
  assert.equal(rw.count('review'), before + 1);
});

test('a 503 with Retry-After spaces only its route for that long', async (t) => {
  const { rw, clock } = await setup(t);
  rw.fail.review = [{ status: 503, body: {}, headers: { 'retry-after': String(2 * 3600) } }];
  await clock.advance(INTERVAL);
  const reviews = rw.count('review');
  await clock.advance(3 * INTERVAL);
  assert.equal(rw.count('review'), reviews, 'the review waits');
  assert.ok(rw.count('export') >= 4, 'the others go on');
  await clock.advance(2 * 3600_000);
  assert.ok(rw.count('review') > reviews);
});

test('an empty review with a new id announces nothing; once it has passages, it is announced', async (t) => {
  const { gladys, rw, clock, dataDir } = await setup(t);
  rw.review = reviewOf(877266700, []);
  await clock.advance(INTERVAL);
  assert.equal(events(gladys, SCENE_TRIGGERS.REVIEW_READY).length, 0);
  assert.equal(storeOf(dataDir).refs.review.id, 877266693, 'the reference stays');
  rw.review = reviewOf(877266700, ['Now there is one.']);
  await clock.advance(INTERVAL);
  assert.equal(events(gladys, SCENE_TRIGGERS.REVIEW_READY).length, 1);
});

test('a burst of feed items does not hide a real addition (350 feed items + 1 Later)', async (t) => {
  const { gladys, rw, clock } = await setup(t);
  await clock.advance(INTERVAL - MIN);
  const now = clock.now();
  for (let i = 0; i < 350; i += 1) {
    rw.documents.push(documentOf({ location: 'feed', category: 'rss', savedAt: now - 1000 }));
  }
  rw.documents.push(documentOf({ location: 'later', title: 'Real', savedAt: now - 1000 }));
  await clock.advance(MIN);
  const saved = events(gladys, SCENE_TRIGGERS.DOCUMENT_SAVED);
  assert.equal(saved.length, 1);
  assert.equal(saved[0].data.title, 'Real');
  assert.ok(
    rw.log.every((r) => r.query.location !== 'feed'),
    'the feed is never asked',
  );
});

test('a location with too many changes is silent alone; the others are announced', async (t) => {
  const { gladys, rw, clock } = await setup(t);
  await clock.advance(INTERVAL - MIN);
  const now = clock.now();
  for (let i = 0; i < 350; i += 1) {
    rw.documents.push(documentOf({ location: 'new', savedAt: now - 1000 }));
  }
  rw.documents.push(documentOf({ location: 'later', title: 'Real', savedAt: now - 1000 }));
  await clock.advance(MIN);
  const saved = events(gladys, SCENE_TRIGGERS.DOCUMENT_SAVED);
  assert.deepEqual(
    saved.map((e) => e.data.title),
    ['Real'],
  );
});

test('without a Date header, the references move on with our clock and an addition is announced once', async (t) => {
  const clock = fakeClock({ wall: NOW });
  const rw = createFakeReadwise({ clock });
  rw.headers = { date: '' };
  const { gladys, dataDir } = await setup(t, { rw, clock });
  const first = storeOf(dataDir).refs.reader.since;
  for (let i = 0; i < 3; i += 1) await clock.advance(INTERVAL);
  const later = storeOf(dataDir).refs.reader.since;
  assert.ok(later > first + 2 * INTERVAL, 'the reference moves with every round');
  rw.documents.push(documentOf({ location: 'later', savedAt: clock.now() - 1000 }));
  rw.books[0].highlights.push(highlightOf({ id: 777, createdAt: clock.now() - 1000 }));
  await clock.advance(INTERVAL);
  await clock.advance(INTERVAL);
  assert.equal(events(gladys, SCENE_TRIGGERS.DOCUMENT_SAVED).length, 1);
  assert.equal(events(gladys, SCENE_TRIGGERS.HIGHLIGHT_ADDED).length, 1);
  const queries = rw.log.filter((r) => r.query.updatedAfter && r.query.location === 'new');
  const stamps = queries.map((r) => Date.parse(r.query.updatedAfter));
  assert.ok(stamps.at(-1) > stamps[0], 'updatedAfter never stays frozen');
});

test('an unreadable nextPageCursor is a failed reading, never the end of the list', async (t) => {
  const { gladys, rw, clock, dataDir } = await setup(t);
  await clock.advance(INTERVAL - MIN);
  const now = clock.now();
  rw.pageSize = 1;
  rw.badCursor = 'not a cursor!';
  rw.documents.push(documentOf({ location: 'new', savedAt: now - 1000 }));
  rw.documents.push(documentOf({ location: 'new', savedAt: now - 1000 }));
  const since = storeOf(dataDir).refs.reader.since;
  await clock.advance(MIN);
  assert.equal(events(gladys, SCENE_TRIGGERS.DOCUMENT_SAVED).length, 0);
  assert.equal(storeOf(dataDir).refs.reader.since, since, 'the reference did not move');
  assert.match(statusText(gladys), /failed|not read|unexpected/i);
});

test('every route failing is never "connected"', async (t) => {
  const { gladys, rw, clock } = await setup(t);
  rw.fail.review = 'throw';
  rw.fail.list = 'throw';
  rw.fail.export = 'throw';
  await clock.advance(INTERVAL);
  assert.equal(gladys.fake.connectionStatus.connected, false);
  assert.match(statusText(gladys), /Some readings failed \(no connection\)/);
});

test('no daily review (404): nothing published, said; an empty review publishes no 0', async (t) => {
  const clock = fakeClock({ wall: NOW });
  const rw = createFakeReadwise({ clock });
  rw.review = null;
  const { gladys } = await setup(t, { rw, clock });
  assert.equal(last(gladys, FEATURES.REVIEW_COUNT), undefined);
  assert.equal(last(gladys, FEATURES.DAILY_HIGHLIGHT), undefined);
  assert.match(statusText(gladys), /No daily review yet/);
  const clock2 = fakeClock({ wall: NOW });
  const rw2 = createFakeReadwise({ clock: clock2 });
  rw2.review = reviewOf(5, []);
  const second = await setup(t, { rw: rw2, clock: clock2 });
  assert.equal(last(second.gladys, FEATURES.REVIEW_COUNT), undefined);
});

test('a document saved long ago (more than 2 h by Readwise clock) is not announced; a batch cut short announces nothing', async (t) => {
  const { gladys, rw, clock, dataDir } = await setup(t);
  await clock.advance(INTERVAL - MIN);
  // Imported now, but saved three hours ago.
  rw.documents.push(
    documentOf({ location: 'new', savedAt: clock.now() - 3 * 60 * MIN, updatedAt: clock.now() }),
  );
  await clock.advance(MIN);
  assert.equal(events(gladys, SCENE_TRIGGERS.DOCUMENT_SAVED).length, 0);
  // An import: more than 3 pages of changes.
  rw.pageSize = 2;
  for (let i = 0; i < 8; i += 1) {
    rw.documents.push(documentOf({ location: 'new', savedAt: clock.now() + MIN }));
  }
  await clock.advance(INTERVAL);
  assert.equal(events(gladys, SCENE_TRIGGERS.DOCUMENT_SAVED).length, 0);
  assert.ok(storeOf(dataDir).refs.reader.since > NOW, 'the reference moved on');
});

test('getConfig() failing in "connected": asked again every 30 s, then the readings start', async (t) => {
  const { gladys, rw, clock, logs } = await setup(t, { getConfigFails: 2 });
  assert.equal(rw.log.length, 0);
  assert.ok(logs.some((l) => /Start failed/.test(l)));
  assert.ok(timersSane(clock));
  await clock.advance(30_000);
  assert.equal(rw.log.length, 0, 'second failure');
  await clock.advance(30_000);
  assert.ok(rw.count('auth') === 1);
  assert.equal(gladys.fake.connectionStatus.connected, true);
});

test('a device created later: only readings younger than the interval are published', async (t) => {
  const { gladys, app } = await setup(t, { created: [] });
  assert.equal(last(gladys, FEATURES.REVIEW_COUNT), undefined, 'not created: nothing published');
  gladys.devices.push(DEVICE);
  await app.deviceCreated(DEVICE);
  assert.equal(last(gladys, FEATURES.REVIEW_COUNT), 3);
  gladys.forgetPublishedStates();
  const before = gladys.fake.states.length;
  // Readings older than the interval: never published as new.
  app.readings.reviewAt -= INTERVAL;
  app.readings.countsAt -= INTERVAL;
  await app.deviceCreated(DEVICE);
  assert.equal(gladys.fake.states.length, before);
});

test('Reader unfollowed: no Reader request, its features not published (kept on a created device)', async (t) => {
  const { gladys, rw } = await setup(t, {
    config: { follow_reader: false, follow_highlights: false },
  });
  assert.deepEqual(
    rw.log.map((r) => r.route),
    ['auth', 'review'],
  );
  const [device] = gladys.fake.discoveredDevices;
  assert.equal(device.features.length, 5, 'the created device keeps its Reader features');
  const fresh = buildDevice(ids, normalizeConfig({ ...BASE, follow_reader: false }));
  assert.equal(fresh.features.length, 2);
});

test('the secret appears nowhere: logs, /data, statuses, events, errors', async (t) => {
  const { gladys, rw, clock, logs, dataDir } = await setup(t);
  rw.fail.review = 500;
  rw.fail.list = [403];
  await clock.advance(INTERVAL);
  rw.fail = { auth: [401] };
  rw.tokens.delete(TOKEN);
  await clock.advance(INTERVAL);
  logs.push(JSON.stringify(await gladys.fake.action(ACTIONS.TEST, {})));
  const all = [
    ...logs,
    readFileSync(join(dataDir, STORE_FILE), 'utf8'),
    JSON.stringify(gladys.fake.connectionStatus),
    JSON.stringify(gladys.fake.sceneEvents),
  ].join('\n');
  assert.ok(!all.includes(TOKEN));
  assert.ok(
    rw.log.some((r) => r.token === TOKEN),
    'it was sent, to Readwise only',
  );
});

test('stop: no timer left, nothing sent after', async (t) => {
  const { rw, clock, app } = await setup(t);
  await app.stop();
  const sent = rw.log.length;
  await clock.advance(5 * INTERVAL);
  assert.equal(rw.log.length, sent);
  assert.equal(app.handles.size, 0);
});

test('a hung request is cut by its deadline; a stop during a hung /data write never waits long', async (t) => {
  const { rw, clock, gladys } = await setup(t);
  rw.fail.review = 'hang';
  await clock.advance(INTERVAL + 20_000);
  assert.match(statusText(gladys), /no answer in time/);
  let hang = false;
  const { writeFile } = await import('node:fs/promises');
  const fs = { writeFile: (...a) => (hang ? new Promise(() => {}) : writeFile(...a)) };
  const second = await setup(t, { fs });
  hang = true;
  const pending = second.app.saved({ attempt: 1 });
  const started = performance.now();
  await second.app.stop();
  assert.ok(performance.now() - started < 3000);
  await second.clock.advance(3000);
  assert.equal(await pending, false);
});

test('a clock set back or forward never hurries nor stops the rounds', async (t) => {
  const { rw, clock } = await setup(t);
  const sent = rw.count('auth') + rw.count('review');
  clock.setWall(clock.now() + 10 * INTERVAL);
  await clock.advance(INTERVAL - 1000);
  assert.equal(rw.count('review') + rw.count('auth'), sent);
  clock.setWall(clock.now() - 20 * INTERVAL);
  await clock.advance(2000);
  assert.equal(rw.count('review'), 2);
});
