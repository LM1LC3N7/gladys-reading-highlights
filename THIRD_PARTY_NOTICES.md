# Third-party notices

No third-party code is ported nor copied in this integration. It talks to
Readwise through its public HTTP API, written from the official
documentation (read on 2026-12-05):

- the Readwise API: <https://readwise.io/api_deets> (`Authorization: Token`,
  `/api/v2/auth/`, `/api/v2/review/`, `/api/v2/export/`, the rate limits and
  `Retry-After`);
- the Reader API: <https://readwise.io/reader_api> (`/api/v3/list/`, its
  `count`, `location`, `limit`, `updatedAfter`, `pageCursor`).

The test fixtures are synthetic, shaped after the examples of that
documentation; no real answer is captured nor redistributed.

Readwise, Readwise Reader and the Readwise logos are trademarks of Readwise,
Inc. Its terms of service reserve the marks to a written agreement: this
integration therefore uses a descriptive name and **no logo**, and names the
service only to say what it works with. It is an unofficial integration, not
affiliated with nor approved by Readwise, Inc.

The only runtime dependency, `@gladysassistant/integration-sdk`, is
Apache-2.0 and installed by npm.
