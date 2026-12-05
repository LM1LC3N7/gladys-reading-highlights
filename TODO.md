# TODO — Reading highlights (Readwise and Reader) v1

Handoff document: what is done, what was decided, what comes next. Keep it up
to date at the end of every milestone.

## Status

- [x] **Milestone 1 — core** (2026-12-05, lot 29): the account as one
      read-only device (highlights of the daily review, highlight of the day,
      Reader Inbox / Later / Shortlist counts), five scene triggers, token
      refusal, pauses, references and last round in `/data`, docs en/fr,
      cover without logo. Tested against the SDK's fake Gladys, a fake
      Readwise shaped after the documentation and loopback HTTP servers (real
      clock sped up). **Never tested with a real Readwise account** (no
      account, no key: lot 29 rule).
- [ ] **Left open at milestone 1** (VM short of memory on 2026-12-05,
      earlyoom killing every node process): the 20 runs under Node 22 gave
      19/20 then 9/20, every failure a whole test file killed (SIGTERM,
      no assertion failed); rerun them, and `gi install` in the sandbox
      (`RUNNING`, `docker ps` 20 s after), not done.
- [ ] **Milestone 2 — real account** (if Louis drops a token in the
      sandbox): check, first:
  - the shape of the token (assumed 50 letters and digits; the config admits
    20 to 200 of `[A-Za-z0-9_-]`);
  - `/api/v2/review/`: `review_completed` turns true when the review is done
    on the web and in the app; the review id changes once a day; a 404 when
    none;
  - `/api/v3/list/?location=new&limit=1`: `count` is the total of the
    location (the documentation's example says so) and does not include the
    highlights and notes made in Reader (documents with a `parent_id`);
  - the order of `/api/v3/list/?updatedAfter=` (unknown: a batch of more than
    3 pages announces nothing, whatever the order);
  - whether `/api/v2/export/` is counted in the 20/min of the list endpoints
    (assumed, to be safe) and its page size;
  - what Reader answers to an account without Reader (assumed 401 or 403:
    spaced out, said in the status);
  - the `Date` header is present (without it, the app passes our own clock
    as Readwise's: the references move on with it and "young" is judged by
    it; at worst our clock is more than 2 h off and nothing is announced).
- [ ] **Milestone 3 — more** (not in v1): webhooks of Readwise (they exist)
      through Gladys Plus instead of polling; a "document to read next"
      text; tags as trigger filters; a widget.
- [ ] **Milestone 4 — first release**: Docker image, Release workflow, store
      check, the `gladys-assistant-integration` topic at the first release.

## Decisions

- **Version 0.1.0** set by hand (package.json, lock, manifest,
  `docker_image`); the User-Agent reads package.json.
- **SDK `^0.16.1`** (latest on npm on 2026-12-05); **Gladys `>=5.1.0`**
  (scene triggers). No `countries` (Readwise works everywhere); no
  `keywords`. Categories `services`, `leisure`; transport `cloud` only.
- **Name and logo**: the general terms of Readwise (2026-11-24, § 13) reserve
  its marks to a written agreement. Descriptive repository and display name
  (`gladys-reading-highlights`, "Reading highlights"), the service named only
  in descriptions ("for Readwise"), **no logo** on the cover (Louis's logo
  rule, exception for reserved marks; lot 29 brief). The device model says
  "Readwise and Reader" (nominative use).
- **Terms**: Readwise has no API-specific terms; its API documentation
  invites each user to take their own token (readwise.io/access_token); the
  general terms allow personal non-commercial use. Kept (lot 29, question 3,
  default).
- **Token**: in the `Authorization: Token` header only, to readwise.io only;
  redirects never followed. "Token " pasted with it is removed; a space, CR,
  LF or invisible character makes it invalid (said, never sent).
- **Refusal**: HTTP 401 on `/api/v2/auth/` only (primary route), kept in
  `/data` as two 8-bit HMAC marks (labels `refused-a` / `refused-b`, random
  salt). A new token is always tried: compared in memory with the token of
  the previous start, and after a restart by the marks (both coinciding:
  1 in 65,536, tested with a fixed salt). Saving the configuration with the
  same token does not send it again; the test button does (and lifts the
  refusal on success). A 401/403 on any other route spaces that route out
  (next round, then 2, 4... rounds, 1 h at most) and asks for a token check
  at the next round.
- **Requests**: one at a time; buckets at half of each published limit
  (base 60/min, v2 list 10/min, v3 list 10/min) in a sliding minute of the
  monotonic clock; a full bucket waits up to 65 s, cut by `stop()`.
  Interval 10 min at the fastest, 15 min by default. 429: every request
  waits (Retry-After, else 1 min doubling, 1 min to 6 h), in `/data`. 5xx:
  that route spaced out alone (its `Retry-After` honoured by it only, a 5xx
  of `/api/v2/auth/` blocks no route); global pause only on a 429 or when
  every route read in the round is in 5xx. Reader documents: one list per
  location (new, later, shortlist, archive; never `feed`), 3 pages each; a
  location over the limit is silent alone (3 counts + 4 lists = 7 requests of
  the 10/min bucket). An unreadable `nextPageCursor` is an error, not the end.
- **Triggers**: the first reading of each stream only sets its reference;
  changes asked from the reference minus 2 min, deduplicated by keys (300
  per stream), announced only when younger than 2 h by Readwise's `Date`;
  a location with more than 3 pages announces nothing (an import); 20 events per
  round. An event is published only after `store.update` returned true: an
  unwritable `/data` drops the events (never announced) rather than risk a
  repeat after a restart. A different account behind a new token keeps the references of
  the previous one (the API gives no account id): at worst one "review
  ready" event, and old documents are filtered out by their age.
- **Values**: a 404 review or an empty one publishes nothing; the Reader
  `count` is published as given (0 included: an API count, not an empty
  list). The highlight of the day is the first highlight of the review,
  with its title, 250 characters at most.
- **Store**: `/data/reading-highlights.json`, mode 0600, atomic writes;
  unreadable (EACCES, EIO, EISDIR, hung read) = unknown, never written over,
  read again every 10 s; not JSON or over 1 MB = replaced at the next write.
- **Model module**: the brief named `gladys-todoist` (read-only neighbour);
  its sync model does not fit a polled read-only account, so the structure
  (store, rounds, refusal, tests, mutants) follows `gladys-sentry`, a
  reviewed cloud read-only module of the same shape.

## Next patch

- Review r2 minors (`_lots/lot29/reviews/reading-highlights-r2.md`): mutant n° 17 of `scripts/mutants.json` no longer matches anything (BADMATCH, the script exits 1): update or remove it; if the token check answers 5xx at the first round, the status says "not read" although the routes are read; milestone 2: check whether the export cursor is a number. The 20 runs under node:22-alpine were not done (VM out of memory): run them at the next patch.
