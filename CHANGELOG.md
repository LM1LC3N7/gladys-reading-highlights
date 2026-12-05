# Changelog

All notable changes to this integration are documented in this file. The format
follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project
uses [semantic versioning](https://semver.org/).

Describe each change under `## [Unreleased]` as you make it. The Release
workflow moves that section under the version it ships, and the section becomes
the notes of the version's GitHub Release.

## [Unreleased]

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
