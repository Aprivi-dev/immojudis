# Départements en points

`points.json` : ce que `src/lib/department-points.server.ts` dessine.

- `france` et `departments` : contours remplis de points carrés. Source : Natural Earth 1:10m,
  « Admin 1 – States, Provinces » (domaine public, aucune mention exigée). Un point par case dont le centre est
  dans le département ; grille Mercator pour un département (environ 430 points chacun), repère de
  `department-geography.ts` pour la France.
- `courts` : commune de chaque tribunal judiciaire, clé « département ville » normalisée par
  `normalizeFrenchSearchText`, latitude et longitude au centième de degré (environ un kilomètre). Liste des
  tribunaux : `docs/reference/tribunaux-judiciaires-emails-2026-11-01.csv`.

`public/media/catalogue/france-points.svg` (carte de `/sales`) vient des mêmes contours.
