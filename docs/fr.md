# Passages surlignés (Readwise et Reader)

Faites entrer votre lecture **Readwise** dans Gladys : les passages de la
revue du jour et le premier d'entre eux, les documents en attente dans
l'Inbox, Later et Shortlist de **Reader**, et lancez une scène quand la revue
du jour est prête ou terminée, quand un document est enregistré ou terminé,
ou quand un nouveau passage arrive. En lecture seule : Gladys ne modifie
jamais rien dans votre compte.

« Readwise », « Readwise Reader » et les logos Readwise sont des marques de
Readwise, Inc. ; intégration non officielle, non affiliée ni approuvée par
Readwise, Inc. Leurs conditions réservent ces marques, d'où un nom descriptif et aucun logo. Elle
n'a **jamais été testée avec un vrai compte Readwise** : elle est écrite
d'après la documentation officielle de l'API et testée contre un Readwise
simulé. Les retours sont les bienvenus.

## Ce qu'il faut

- Un compte Readwise (Reader est facultatif).
- Votre **jeton d'accès** : ouvrez <https://readwise.io/access_token> en étant
  connecté, et copiez le jeton. La documentation de l'API Readwise invite
  chaque utilisateur à se servir ainsi de son propre jeton ; rien d'autre
  n'est nécessaire.

## Configuration

- **Jeton d'accès** : gardé par Gladys dans sa base, jamais réaffiché, envoyé
  seulement à readwise.io, dans l'en-tête `Authorization`. Il n'apparaît ni
  dans les journaux, ni dans le statut, ni dans les fichiers de l'intégration.
- **Suivre Reader** (coché par défaut) : les nombres de documents dans
  l'Inbox, Later et Shortlist, et les déclencheurs « document enregistré » et
  « document terminé ». Décochez si vous n'utilisez pas Reader.
- **Annoncer les nouveaux passages** (coché par défaut) : le déclencheur
  « passage surligné ».
- **Intervalle de lecture** : toutes les 10, 15 (par défaut), 30 ou
  60 minutes. Les déclencheurs ont au plus ce retard.

Appuyez sur **Tester la connexion** : le jeton est vérifié une fois (au plus
une fois par minute).

## Appareil

Un appareil apparaît dans l'onglet _Découverte_ : **Reading highlights**.
Fonctions (lecture seule) :

- **Passages de la revue du jour** : le nombre de passages de la dernière
  revue. Rien n'est publié tant qu'il n'y a pas de revue, ni pour une revue
  vide.
- **Passage du jour** : le premier passage de la dernière revue, avec le
  titre de sa source (250 caractères au plus).
- **Reader Inbox**, **Reader Later**, **Reader Shortlist** (avec Reader
  suivi) : le nombre de documents à chaque emplacement, tel que Reader le
  compte (une Inbox vide est un vrai 0).

## Déclencheurs de scène

Chaque première lecture ne prend qu'une référence (gardée dans `/data`) :
rien de ce qui s'est passé avant le démarrage de l'intégration n'est annoncé,
et un redémarrage ne répète ni ne perd un événement. Un événement n'est
annoncé qu'une fois sa référence écrite dans `/data` ; si `/data` ne peut pas
être écrit, les événements de cette lecture sont abandonnés (jamais annoncés, c'est
dit dans le journal) plutôt que de risquer un doublon.

- **Revue du jour prête** : Readwise a préparé une nouvelle revue du jour.
  Variables : nombre de passages, le premier passage, son titre et son
  auteur, le lien vers la revue.
- **Revue du jour terminée** : vous avez parcouru la revue jusqu'au bout.
  Variables : nombre de passages, le lien.
- **Document enregistré dans Reader** : un document enregistré dans Reader
  (les éléments du flux et les passages surlignés dans Reader sont écartés).
  Filtres : l'emplacement (Inbox, Later, Shortlist, Archive), le type.
  Variables : titre, auteur, site, nombre de mots, lien Reader, lien
  d'origine.
- **Document terminé dans Reader** : un document déplacé dans l'Archive.
  Filtre : le type. Mêmes variables.
- **Passage surligné** : un nouveau passage est arrivé dans Readwise (de
  Reader, d'une Kindle, d'une appli...). Filtre : le type de sa source.
  Variables : le passage, sa note, le titre, l'auteur, le lien Readwise.

Un document ou un passage n'est annoncé que s'il est récent : enregistré,
déplacé ou créé moins de 2 heures avant la lecture, selon l'horloge de
Readwise. Quand plus de changements arrivent d'un coup dans un emplacement qu'une
lecture n'en prend (trois pages de 100 par emplacement : un import), aucun de
cet emplacement n'est annoncé (les autres emplacements le sont) ; les lectures
suivantes repartent de là. Au plus 20 événements par lecture.

## Requêtes et limites

Readwise publie ses limites par jeton : 240 requêtes par minute, 20 par
minute pour les points de liste (et 20 pour la liste des documents de
Reader). L'intégration en utilise au plus la moitié, sur une minute
glissante, pour laisser le reste à vos autres outils. Une requête à la fois.
Une lecture envoie :

- la vérification du jeton (première lecture, après un refus d'une autre
  requête, puis une fois par jour) ;
- la revue du jour ;
- avec Reader suivi, trois comptes (Inbox, Later, Shortlist) et les
  documents changés depuis la lecture précédente, une liste par emplacement
  (Inbox, Later, Shortlist, Archive ; jamais les éléments de flux RSS) ;
- avec les nouveaux passages annoncés, les passages changés depuis la
  lecture précédente.

Soit 9 requêtes toutes les 15 minutes avec les réglages par défaut. Une
lecture n'arrive jamais avant l'intervalle, même après un redémarrage
(l'heure de la dernière lecture est gardée dans `/data`).

## Erreurs

- **Jeton refusé** (HTTP 401 à la vérification du jeton) : plus rien n'est
  envoyé, même après un redémarrage, jusqu'à ce que vous saisissiez un autre
  jeton ou appuyiez sur **Tester la connexion** (un succès relance les
  lectures aussitôt). Enregistrer la configuration avec le même jeton ne le
  renvoie pas. Un nouveau jeton saisi pendant que l'intégration tourne est
  toujours essayé ; un jeton saisi pendant qu'elle était arrêtée n'est retenu
  que dans le cas rare (1 sur 65 536) où les deux marques coïncident :
  appuyez alors sur **Tester la connexion**.
- **Un 401 ou 403 sur une autre requête** (par exemple Reader sans accès)
  n'est pas un refus : cette lecture est espacée (lecture suivante, puis
  toutes les 2, 4... lectures, une heure au plus), le jeton est revérifié, le
  reste continue.
- **HTTP 429** (trop de requêtes) : toutes les requêtes attendent le délai
  demandé par Readwise (`Retry-After`), sinon 1 minute doublée, entre
  1 minute et 6 heures ; gardé dans `/data`.
- **HTTP 5xx** : seule cette route est espacée (un `Retry-After` ne vaut que
  pour elle) ; les autres routes sont lues, et un 5xx sur la vérification du
  jeton n'en bloque aucune. Toutes les requêtes n'attendent, comme pour un 429,
  que si toutes les routes lues du tour répondent 5xx.
- **Curseur de page suivante illisible** : la lecture échoue (jamais prise
  pour la fin de la liste) ; les références n'avancent pas.
- **Pas de réponse** en 15 s, réponse trop grande, redirection, réponse
  inattendue : cette lecture est espacée et réessayée.
- **`/data` illisible** : les lectures attendent un intervalle entier, le
  fichier est relu toutes les 10 secondes, les événements sont abandonnés.

## Confidentialité

L'intégration ne parle qu'à `readwise.io`, avec votre jeton, et ne fait que
lire. `/data` garde l'heure de la dernière lecture, la fin d'une pause, les
identifiants et dates Readwise des références des déclencheurs et,
seulement tant qu'un jeton est refusé, deux marques de 8 bits de ce jeton
(calculées avec un sel aléatoire ; elles ne peuvent pas aider à deviner un
jeton et sont effacées par un succès). Les textes des passages ne vont qu'à
Gladys, comme états et variables de scène.
