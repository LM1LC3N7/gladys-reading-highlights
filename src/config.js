// -----------------------------------------------------------------------------
// The configuration the user fills (manifest `config_schema`), normalized.
// Pure. An invalid entry is only flagged, never kept nor shown back: a token
// pasted with an invisible character must never reach a status or a log.
// -----------------------------------------------------------------------------

import { REFRESH_INTERVALS } from './constants.js';

// Defaults: they MUST match the `default` values of the manifest.
export const DEFAULTS = Object.freeze({
  follow_reader: true,
  follow_highlights: true,
  refresh_interval: '900',
});

/**
 * What an access token may hold: letters, digits, - and _ (the tokens of
 * readwise.io/access_token are 50 such characters; a little room either way).
 * Never a space, CR, LF nor any other character that could end a header.
 */
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{20,200}$/;

const text = (value) => (typeof value === 'string' ? value.trim() : '');

const flag = (value, fallback) => {
  if (value === true || value === 'true') return true;
  if (value === false || value === 'false') return false;
  return fallback;
};

export function normalizeConfig(raw = {}) {
  raw = raw ?? {};
  // "Token xxx" pasted whole: the word is the header's, not the token's.
  const token = text(raw.access_token).replace(/^Token\s+/i, '');
  const interval = REFRESH_INTERVALS.includes(String(raw.refresh_interval))
    ? String(raw.refresh_interval)
    : DEFAULTS.refresh_interval;
  return {
    token,
    tokenInvalid: token !== '' && !TOKEN_PATTERN.test(token),
    followReader: flag(raw.follow_reader, DEFAULTS.follow_reader),
    followHighlights: flag(raw.follow_highlights, DEFAULTS.follow_highlights),
    intervalMs: Number(interval) * 1000,
  };
}

/** What is missing or wrong for a reading, or null when the configuration can be used. */
export function configProblem(config) {
  if (!config.token) return 'token_missing';
  if (config.tokenInvalid) return 'token_invalid';
  return null;
}
