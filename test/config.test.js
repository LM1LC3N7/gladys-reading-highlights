import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULTS, configProblem, normalizeConfig } from '../src/config.js';

const token = ['abc', 'DEF', '0123456789', 'ghij', 'klmn'].join('');

test('defaults; a strict interval; booleans as Gladys stores them', () => {
  const config = normalizeConfig({});
  assert.equal(config.intervalMs, Number(DEFAULTS.refresh_interval) * 1000);
  assert.equal(config.followReader, true);
  assert.equal(config.followHighlights, true);
  assert.equal(configProblem(config), 'token_missing');
  assert.equal(normalizeConfig({ refresh_interval: '60' }).intervalMs, 900_000);
  assert.equal(normalizeConfig({ refresh_interval: 3600 }).intervalMs, 3_600_000);
  assert.equal(normalizeConfig({ follow_reader: 'false' }).followReader, false);
  assert.equal(normalizeConfig({ follow_highlights: false }).followHighlights, false);
  assert.equal(normalizeConfig(null).token, '');
});

test('the token: trimmed, "Token " removed, never one with a space, CR, LF or invisible character', () => {
  assert.equal(normalizeConfig({ access_token: `  ${token}\n` }).token, token);
  assert.equal(normalizeConfig({ access_token: `Token ${token}` }).token, token);
  assert.equal(configProblem(normalizeConfig({ access_token: token })), null);
  for (const bad of [`${token}\r\nX: y`, `${token} x`, `${token}\u200b`, 'short', `${token}é`]) {
    assert.equal(
      configProblem(normalizeConfig({ access_token: bad })),
      'token_invalid',
      JSON.stringify(bad),
    );
  }
});
