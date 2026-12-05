// -----------------------------------------------------------------------------
// The Gladys device and its states (pure).
//
//   library  `ext:<selector>:library:account`, read only:
//            highlights of the latest daily review, the first of them
//            (text), and with Reader followed the documents in the Inbox,
//            Later and Shortlist
//
// One account per configuration: the API gives no account id, so the id is
// fixed. Counters carry no unit (the core lists none for counter-sensor). A
// device republished never loses a feature: the features of the created
// device are kept.
// -----------------------------------------------------------------------------

import {
  DEVICE_FEATURE_CATEGORIES as C,
  DEVICE_FEATURE_TYPES as T,
} from '@gladysassistant/integration-sdk';
import { COUNTED_LOCATIONS, DEVICE_ID, DEVICE_TYPE, FEATURES, LIMITS } from './constants.js';
import { cleanText } from './readwise/parse.js';

export const deviceIds = (gladys) => gladys.externalIds(DEVICE_TYPE, DEVICE_ID);

const counter = (name) => ({
  name,
  category: C.COUNTER_SENSOR,
  type: T.SENSOR.INTEGER,
  min: 0,
  max: LIMITS.COUNT_MAX,
  read_only: true,
  has_feedback: false,
  keep_history: true,
});

export const SPECS = Object.freeze({
  [FEATURES.REVIEW_COUNT]: counter('Daily review highlights'),
  [FEATURES.DAILY_HIGHLIGHT]: {
    name: 'Highlight of the day',
    category: C.TEXT,
    type: T.TEXT.TEXT,
    min: 0,
    max: 0,
    read_only: true,
    has_feedback: false,
    keep_history: false,
  },
  [FEATURES.INBOX]: counter('Reader Inbox'),
  [FEATURES.LATER]: counter('Reader Later'),
  [FEATURES.SHORTLIST]: counter('Reader Shortlist'),
});

const READER = new Set(Object.values(COUNTED_LOCATIONS));

/** The features published for a configuration. */
export function featureKeys(config) {
  return Object.keys(SPECS).filter((key) => config.followReader || !READER.has(key));
}

export function buildDevice(gladys, config, created) {
  const ids = deviceIds(gladys);
  const keys = featureKeys(config);
  // A feature of the created device not published now (Reader unfollowed, or
  // unknown to this version) is kept as it is.
  const extra = (created?.features ?? []).filter(
    (f) =>
      typeof f?.external_id === 'string' && !keys.some((k) => f.external_id === ids.feature(k)),
  );
  return {
    name: 'Reading highlights',
    external_id: ids.device,
    model: 'Readwise and Reader',
    should_poll: false,
    params: [],
    features: [...keys.map((key) => ({ ...SPECS[key], external_id: ids.feature(key) })), ...extra],
  };
}

/** The text of a highlight for the feature: "text — title", bounded. */
export function highlightText(highlight) {
  if (!highlight) return '';
  const title = highlight.title ? ` — ${highlight.title}` : '';
  const room = LIMITS.FEATURE_TEXT - title.length;
  return room > 40
    ? `${cleanText(highlight.text, room)}${title}`
    : cleanText(highlight.text, LIMITS.FEATURE_TEXT);
}

/**
 * The states of a reading { review?, counts? }. An absent part publishes
 * nothing (unknown stays unknown); a review without a highlight leaves the
 * text as it was, never "none".
 */
export function readingStates(gladys, { review, counts } = {}) {
  const ids = deviceIds(gladys);
  const states = [];
  if (review && !review.none) {
    if (review.count !== null) {
      states.push({
        device_feature_external_id: ids.feature(FEATURES.REVIEW_COUNT),
        state: review.count,
      });
    }
    const text = highlightText(review.highlights[0]);
    if (text) {
      states.push({ device_feature_external_id: ids.feature(FEATURES.DAILY_HIGHLIGHT), text });
    }
  }
  for (const [location, key] of Object.entries(COUNTED_LOCATIONS)) {
    const value = counts?.[location];
    if (Number.isSafeInteger(value) && value >= 0 && value <= LIMITS.COUNT_MAX) {
      states.push({ device_feature_external_id: ids.feature(key), state: value });
    }
  }
  return states;
}
