# CLAUDE.md

Project rules for coding assistants (Claude Code reads this file) and for human
contributors.

## What this is

A Gladys Assistant **external integration**: a Node.js service (Node 22+, ESM,
no build step) that runs in its own sandboxed Docker container and talks to
Gladys through
[`@gladysassistant/integration-sdk`](https://github.com/GladysAssistant/integration-sdk-js),
its only runtime dependency. It started from the official JavaScript template.

This one reads a Readwise account (and Reader) through the official API with
the user's personal access token: one read-only device and five scene
triggers. Readwise's terms reserve its marks: descriptive name, no logo.

## Commands

```bash
npm install
npm test                                  # node --test, the built-in runner
node --test test/app.test.js              # one file
node --test --test-name-pattern "refused" # tests whose name matches
npm run lint                              # ESLint
npm run format:check                      # Prettier, as the CI runs it
npm run format                            # Prettier, fix in place
npx github:GladysAssistant/integration-store .   # store admission checks
```

The CI (`.github/workflows/ci.yml`) runs `format:check`, `lint` and `test` on
Node 22 and 24, and builds the Docker image: run the three commands before
pushing.

## Architecture

```
index.js                 SDK wiring only
src/handlers.js          the SDK handlers -> the app (shared with the tests)
src/app.js               ReadingApp: rounds, pauses, refusal, triggers, status, Discovery
src/config.js            configuration (token, Reader, highlights, interval), pure
src/model.js             the device, its features and states, pure
src/triggers.js          review / document / highlight decisions, pure
src/store.js             /data: last round, pause, refusal marks, trigger references
src/i18n.js              statuses and messages (en, fr)
src/readwise/http.js     the only network access (one GET, bounded, no redirect)
src/readwise/client.js   the documented endpoints, buckets, one request at a time
src/readwise/parse.js    the answers and headers, read strictly
test/                    node --test, fake Gladys, fake Readwise, fake and real clocks
scripts/mutants.*        mutation check of the guards (not in the image)
scripts/cover.mjs        cover.png in plain Node (no logo: the marks are reserved)
```

## Rules

- **External ids are forever**: `library:account` and the feature keys of
  `src/constants.js`; the scene trigger keys and their field and variable
  keys. Never rename one.
- **The token** goes in the `Authorization: Token` header, to readwise.io
  only; never in a URL, a log, a status, an error message nor `/data`.
  Redirects are never followed.
- **Unknown stays unknown**: an answer not as documented, an empty review, a
  404 review publish nothing, never a 0 (a Reader `count` of 0 is a real 0).
- **Clocks**: the monotonic clock paces rounds, pauses, backoffs and the
  buckets; the wall clock only dates `/data`; Readwise's `Date` header dates
  the trigger references and the age of a change. Every timer goes through
  `schedule()` (a finite, capped delay, or none).
- **Never faster than the interval**, even after a restart, a reconnection, a
  Scan or the test button (one request a minute at most). Half of each
  published rate limit at most (`BUCKETS`).
- **Refusal** only on HTTP 401 of `/api/v2/auth/`; two 8-bit marks in
  `/data`; a new token is always tried (compared in memory too); lifted by
  a successful test. A 401/403 elsewhere only spaces that route out.
- **Scene events** only after their reference is written in `/data`.
- **Versions** belong to the Release workflow, except 0.1.0 set by hand;
  never a version written in `src/` or pinned in a test.
- **Changelog** under `## [Unreleased]`; user texts bilingual (en, fr).
- **Style**: Prettier, ESLint; comments explain why, in English; tests never
  touch the network beyond loopback, and every wait in a test is bounded.
