# Changelog

All notable changes to this integration are documented in this file. The format
follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project
uses [semantic versioning](https://semver.org/).

Describe each change under `## [Unreleased]` as you make it. The Release
workflow moves that section under the version it ships, and the section becomes
the notes of the version's GitHub Release.

## [Unreleased]

## [0.1.1] - 2026-12-05

### Fixed

- An empty daily review (no passage) no longer announces "daily review
  ready"; it is announced once it holds passages.
- Reader documents are read by location (Inbox, Later, Shortlist, Archive),
  never the RSS feed items: a burst of feed items no longer uses the pages of
  a real addition, and a location with too many changes is silent alone.
- A 5xx spaces only its route (a `Retry-After` is honoured by it alone); the
  global pause stays for a 429 or when every route read answers 5xx; a 5xx on
  the token check blocks no other route.
- Without a `Date` header the references move on with our own clock.
- An unreadable `nextPageCursor` fails the reading instead of ending the list.
- Docs: events of an unwritable `/data` are dropped, not held back; stronger
  trademark notice (Readwise, Readwise Reader, logos; unofficial); 9 requests
  every 15 minutes.
- CI: `timeout-minutes: 30` on both jobs.

### Added

- First version: the Readwise account as one read-only device (highlights of
  the daily review, the highlight of the day, the Reader Inbox, Later and
  Shortlist counts) and five scene triggers (daily review ready, daily review
  completed, document saved in Reader, document finished in Reader,
  highlight added), through the official Readwise API with the personal
  access token.
- Our share of the published rate limits (half of each, one request at a
  time), 429 pause with `Retry-After`, refused token kept in `/data` and
  never sent again on its own.

[Unreleased]: https://github.com/LM1LC3N7/gladys-reading-highlights/compare/v0.1.1...HEAD
[0.1.1]: https://github.com/LM1LC3N7/gladys-reading-highlights/releases/tag/v0.1.1
