// -----------------------------------------------------------------------------
// Runtime texts shown in Gladys: the connection status and the answer of the
// "Test" button are { en, fr }. No text of Readwise (a highlight, an error
// body) and nothing the user typed goes in a status.
// -----------------------------------------------------------------------------

import { CODES } from './readwise/http.js';

const minutes = (ms) => Math.max(1, Math.ceil(ms / 60_000));

/** Why a request failed, in a few words. */
export function reasonOf(err) {
  switch (err?.code) {
    case CODES.UNREACHABLE:
      return { en: 'no connection', fr: 'pas de connexion' };
    case CODES.TIMEOUT:
      return { en: 'no answer in time', fr: 'pas de réponse à temps' };
    case CODES.HTTP:
      return { en: `HTTP error ${err.status}`, fr: `erreur HTTP ${err.status}` };
    case CODES.REDIRECT:
      return {
        en: `redirect (HTTP ${err.status}) not followed`,
        fr: `redirection (HTTP ${err.status}) non suivie`,
      };
    case CODES.TOO_LARGE:
      return { en: 'answer too large', fr: 'réponse trop grande' };
    case CODES.BAD_ANSWER:
      return { en: 'unexpected answer', fr: 'réponse inattendue' };
    case CODES.LIMITED:
      return { en: 'rate limit share spent', fr: 'part de la limite de débit épuisée' };
    default:
      return { en: 'error', fr: 'erreur' };
  }
}

const join = (parts) => ({
  en: parts.map((p) => p.en).join(' '),
  fr: parts.map((p) => p.fr).join(' '),
});

export const T = {
  join,
  problems: {
    token_missing: {
      en: 'Enter your Readwise access token.',
      fr: "Saisissez votre jeton d'accès Readwise.",
    },
    token_invalid: {
      en: 'The token holds a space or a character a token never has: paste it again.',
      fr: "Le jeton contient un espace ou un caractère qu'un jeton n'a jamais : collez-le de nouveau.",
    },
  },
  status: {
    refused: {
      en: 'Readwise refused the access token (HTTP 401): enter a valid token, or press "Test the connection". Nothing is sent until then.',
      fr: "Readwise a refusé le jeton d'accès (HTTP 401) : saisissez un jeton valide, ou appuyez sur « Tester la connexion ». Rien n'est envoyé d'ici là.",
    },
    paused: (ms) => ({
      en: `Readwise asked to slow down: next request in ${minutes(ms)} min.`,
      fr: `Readwise demande de ralentir : prochaine requête dans ${minutes(ms)} min.`,
    }),
    failing: (reason) => ({
      en: `Readwise not read (${reason.en}). Tried again later.`,
      fr: `Readwise non lu (${reason.fr}). Nouvel essai plus tard.`,
    }),
    waiting: { en: 'Waiting for the first reading.', fr: 'En attente de la première lecture.' },
    dataUnreadable: {
      en: '/data unreadable: readings wait a whole interval, scene events are dropped.',
      fr: '/data illisible : les lectures attendent un intervalle entier, les événements sont abandonnés.',
    },
    review: (count) => ({
      en: `Daily review: ${count} ${count === 1 ? 'highlight' : 'highlights'}.`,
      fr: `Revue du jour : ${count} passage${count === 1 ? '' : 's'}.`,
    }),
    noReview: {
      en: 'No daily review yet.',
      fr: 'Pas encore de revue du jour.',
    },
    reader: (counts) => ({
      en: `Reader: ${counts.new ?? '?'} in the Inbox, ${counts.later ?? '?'} for later.`,
      fr: `Reader : ${counts.new ?? '?'} dans l'Inbox, ${counts.later ?? '?'} pour plus tard.`,
    }),
    readerDenied: {
      en: 'Reader refuses this token (HTTP 401/403: no Reader access?). Tried again later.',
      fr: "Reader refuse ce jeton (HTTP 401/403 : pas d'accès à Reader ?). Nouvel essai plus tard.",
    },
    partial: (reason) => ({
      en: `Some readings failed (${reason.en}).`,
      fr: `Certaines lectures ont échoué (${reason.fr}).`,
    }),
  },
  test: {
    ok: {
      en: 'Connected to Readwise: the access token is accepted.',
      fr: "Connecté à Readwise : le jeton d'accès est accepté.",
    },
    tooSoon: (seconds) => ({
      en: `Tested less than a minute ago: try again in ${seconds} s.`,
      fr: `Testé il y a moins d'une minute : réessayez dans ${seconds} s.`,
    }),
  },
};
