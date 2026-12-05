// -----------------------------------------------------------------------------
// The manifest is the contract with Gladys and the store: these tests tie it
// to the code, so a key renamed on one side only fails here.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { DEFAULTS as CONFIG_DEFAULTS, normalizeConfig } from '../src/config.js';
import {
  ACTIONS,
  CATEGORIES,
  LOCATIONS,
  REFRESH_INTERVALS,
  SCENE_TRIGGERS,
  USER_AGENT,
  VERSION,
} from '../src/constants.js';
import { buildDevice } from '../src/model.js';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const manifest = JSON.parse(read('gladys-assistant-integration.json'));
const pkg = JSON.parse(read('package.json'));
const lock = JSON.parse(read('package-lock.json'));
const handlers = read('src/handlers.js');
const app = read('src/app.js');
const dockerfile = read('Dockerfile');

function* texts(node, path = '') {
  if (Array.isArray(node)) {
    for (const [i, item] of node.entries()) yield* texts(item, `${path}[${i}]`);
  } else if (node && typeof node === 'object') {
    if ('en' in node || 'fr' in node) {
      yield [path, node];
      return;
    }
    for (const [key, value] of Object.entries(node)) yield* texts(value, `${path}.${key}`);
  }
}

const keys = (list) => (list ?? []).map((item) => item.key);
const fields = Object.fromEntries(manifest.config_schema.map((f) => [f.key, f]));
const DEFAULTS = CONFIG_DEFAULTS;
const gladys = createFakeGladys({ selector: 'reading-highlights' });
const device = buildDevice(gladys, normalizeConfig({}));
const features = device.features;

test('the store basics; version set by hand everywhere, never pinned', () => {
  assert.equal(manifest.manifest_version, 1);
  assert.equal(manifest.type, 'device');
  assert.equal(manifest.gladys_version, '>=5.1.0', 'scene triggers need 5.1');
  assert.equal(manifest.countries, undefined, 'Readwise: every country');
  assert.match(manifest.version, /^\d+\.\d+\.\d+$/);
  assert.equal(VERSION, manifest.version, 'the User-Agent version');
  assert.equal(
    USER_AGENT,
    `gladys-reading-highlights/${pkg.version} (+https://github.com/LM1LC3N7/gladys-reading-highlights)`,
  );
  assert.doesNotMatch(
    read('src/constants.js'),
    /\d+\.\d+\.\d+/,
    'no version written by hand in the code',
  );
  assert.equal(pkg.version, manifest.version);
  assert.equal(lock.version, pkg.version);
  assert.equal(lock.packages[''].version, pkg.version);
  assert.equal(
    manifest.docker_image,
    `ghcr.io/lm1lc3n7/gladys-reading-highlights:${manifest.version}`,
  );
  assert.equal(pkg.name, 'gladys-reading-highlights');
  assert.equal(lock.name, 'gladys-reading-highlights');
  assert.deepEqual(Object.keys(pkg.dependencies), ['@gladysassistant/integration-sdk']);
  assert.match(pkg.dependencies['@gladysassistant/integration-sdk'], /^\^0\.16\.1$/);
  assert.match(pkg.scripts.test, /--test-timeout=60000/);
  assert.deepEqual(manifest.transports, ['cloud']);
  assert.deepEqual(manifest.categories, ['services', 'leisure']);
  assert.doesNotMatch(
    manifest.name,
    /readwise/i,
    'the mark is reserved (terms, section 13): a descriptive name',
  );
  assert.equal(existsSync(new URL('../logo.png', import.meta.url)), false);
  assert.equal(manifest.keywords, undefined);
  assert.ok(manifest.name.length >= 3 && manifest.name.length <= 30);
  for (const lang of ['en', 'fr']) {
    const length = manifest.description[lang].length;
    assert.ok(length >= 10 && length <= 100, `description.${lang}: ${length} characters`);
    assert.ok(read(`docs/${lang}.md`).length >= 300, `docs/${lang}.md is too short for the store`);
  }
  assert.match(fields.intro.description.en, /Unofficial integration, not affiliated with Readwise/);
  assert.match(fields.intro.description.fr, /non officielle, sans lien avec Readwise/);
  assert.match(read('docs/en.md'), /never been tested with a real Readwise account/i);
  assert.match(read('docs/fr.md'), /jamais été testée avec un vrai compte Readwise/i);
});

test('the license (standard, no name) and the notices ship in the image', () => {
  const license = read('LICENSE');
  assert.match(license, /Apache License\s+Version 2\.0, January 2004/);
  assert.match(license, /Copyright \[yyyy\] \[name of copyright owner\]/);
  assert.match(read('THIRD_PARTY_NOTICES.md'), /No third-party code/);
  assert.match(read('THIRD_PARTY_NOTICES.md'), /no logo/i);
  assert.match(dockerfile, /COPY[^\n]*LICENSE[^\n]*THIRD_PARTY_NOTICES\.md/);
});

test('every text is bilingual; no "encrypted"', () => {
  for (const [path, text] of texts(manifest)) {
    assert.ok(text.en?.trim() && text.fr?.trim(), `${path} needs en and fr`);
  }
  assert.doesNotMatch(JSON.stringify(manifest), /chiffr|encrypt|hachage|hash/i);
});

test('the configuration matches the code; the token a secret without default; no key prefixed gladys_', () => {
  for (const [key, value] of Object.entries(DEFAULTS))
    assert.equal(fields[key].default, value, key);
  assert.deepEqual(
    fields.refresh_interval.options.map((o) => o.value),
    REFRESH_INTERVALS,
  );
  assert.deepEqual(keys(manifest.config_schema), [
    'intro',
    'access_token',
    'follow_reader',
    'follow_highlights',
    'refresh_interval',
  ]);
  for (const field of manifest.config_schema) assert.doesNotMatch(field.key, /^gladys_/);
  assert.equal(fields.access_token.type, 'secret');
  assert.equal(fields.access_token.default, undefined);
  assert.match(
    fields.access_token.description.en,
    /Kept by Gladys in its database, never shown again, sent only to/,
  );
  assert.match(
    fields.access_token.description.fr,
    /Gardé par Gladys dans sa base, jamais réaffiché, envoyé seulement/,
  );
  assert.equal(fields.access_token.placeholder, undefined, 'no example token');
});

test('sections store nothing; links https', () => {
  for (const section of manifest.config_schema.filter((f) => f.type === 'section')) {
    assert.equal(section.required, undefined, section.key);
    assert.equal(section.default, undefined, section.key);
    for (const link of section.links ?? []) assert.match(link.url, /^https:\/\//);
    for (const text of Object.values(section.description)) assert.ok(text.length <= 1000);
  }
});

test('actions, scene triggers and handlers: the keys of the manifest are the keys of the code', () => {
  assert.deepEqual(keys(manifest.actions).sort(), Object.values(ACTIONS).sort());
  for (const name of Object.keys(ACTIONS))
    assert.ok(handlers.includes(`onAction(ACTIONS.${name}`), name);
  assert.ok(manifest.actions.every((a) => a.timeout_seconds >= 5 && a.timeout_seconds <= 120));
  assert.deepEqual(keys(manifest.scene_triggers).sort(), Object.values(SCENE_TRIGGERS).sort());
  for (const name of Object.keys(SCENE_TRIGGERS)) {
    assert.ok(app.includes(`SCENE_TRIGGERS.${name}`), `${name} fired by the app`);
  }
  for (const trigger of manifest.scene_triggers) {
    assert.ok(trigger.fields.length <= 10 && trigger.variables.length <= 20);
    for (const field of trigger.fields) {
      assert.ok(['string', 'number', 'select', 'multi_select'].includes(field.type));
      assert.equal(field.required, false, 'empty: any');
    }
  }
  for (const absent of ['scene_actions', 'widgets', 'music'])
    assert.equal(manifest[absent], undefined, absent);
  for (const handler of ['onScanRequest(', 'onConfigUpdated(', 'onDeviceCreated(']) {
    assert.ok(handlers.includes(handler), handler);
  }
});

test('trigger select options are values the API documents', () => {
  for (const trigger of manifest.scene_triggers) {
    for (const field of trigger.fields) {
      const values = field.options.map((o) => o.value);
      if (field.key === 'location') assert.ok(values.every((v) => LOCATIONS.includes(v)));
      if (field.key === 'category' && trigger.key !== 'highlight_added')
        assert.ok(values.every((v) => CATEGORIES.includes(v)));
      assert.equal(new Set(values).size, values.length);
    }
  }
});

test('scene event data: every declared key, flat, null never undefined (src/app.js)', () => {
  for (const trigger of manifest.scene_triggers) {
    for (const key of [...keys(trigger.fields), ...keys(trigger.variables)]) {
      assert.match(app, new RegExp(`\\b${key}:`), `${trigger.key}.${key} sent by the app`);
    }
  }
});

test('features: every NOT NULL column; read only; no switch, no binary', () => {
  assert.equal(features.length, 5);
  assert.equal(device.name.length <= 30, true);
  for (const f of features) {
    for (const column of [
      'name',
      'min',
      'max',
      'read_only',
      'has_feedback',
      'category',
      'type',
      'external_id',
    ]) {
      assert.ok(f[column] !== undefined && f[column] !== null, `${f.external_id} ${column}`);
    }
    assert.equal(f.read_only, true);
    assert.ok(!['switch', 'light', 'lock', 'button'].includes(f.category), f.external_id);
    assert.equal(f.unit, undefined, 'counter-sensor and text: no unit in the core list');
    assert.doesNotMatch(f.external_id.split(':').slice(2).join(':'), /\./);
  }
});

test('supported_options: none published (the rules of the core would apply to any)', () => {
  const core = '/home/claude/code/Gladys/server/utils/normalizeSupportedOptions.js';
  const normalize = existsSync(core)
    ? createRequire(import.meta.url)(core).normalizeSupportedOptions
    : null;
  for (const f of features) {
    if (f.supported_options === undefined) continue;
    for (const option of f.supported_options) {
      assert.equal(typeof option.label, 'string');
      assert.ok(option.label.length > 0 && option.label === option.label.trim());
    }
    if (normalize)
      assert.deepEqual(
        normalize(f.supported_options, { allowStringValues: true }),
        f.supported_options,
      );
  }
  assert.equal(features.filter((f) => f.supported_options !== undefined).length, 0);
});
