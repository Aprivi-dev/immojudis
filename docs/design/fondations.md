# Fondations du design

Règles communes à toutes les pages d'Immojudis, validées par le propriétaire le 24/10/2026
(planche de proposition : fond, couleurs par rôle, échelle de texte, arrondis, pastilles).
Elles ne changent ni la marque (marine, or, Manrope) ni le contenu : elles retirent le bruit
visuel. Depuis le 25/10/2026, Manrope est la seule police du site, sans italique (à la place de
Cormorant Garamond et d'IBM Plex Sans), la navigation est une pilule flottante et l'accueil suit
sa maquette (`src/components/home/HomePage.module.css`, qui a sa propre échelle). Les jetons vivent dans `src/styles.css`, les composants de base
dans `src/components/ui/primitives.tsx`.

## Refonte du 29/12/2026 : des filets et des points, plus de boîtes

Direction validée par le propriétaire le 29/12/2026, sur maquettes. Elle s'applique à toutes les pages du site
hors administration et emails ; l'accueil garde sa propre mise en page. Elle remplace les règles plus bas qui
parlent de cartes blanches, d'onglets encadrés et d'arrondis.

- **Plus de boîtes** : un bloc ne se détache ni par un cadre, ni par un fond arrondi, ni par une ombre. Il se
  sépare par un filet (`border-rule`, `divide-rule`) ou par un **champ** plein écran : pierre
  (`--background`), ivoire (`--surface`), bordeaux (`--brand-navy-soft`) ou noir (`--ink-black`). Sur un champ
  sombre, la classe `on-dark` change les jetons ; le bouton principal y devient ivoire de lui-même.
- **Un point, une unité** : les montants et les fourchettes se dessinent en points carrés, sans dégradé ni
  décor. Une légende dit toujours ce que vaut un point (« Un point vaut 1 000 € »). Le calcul est dans
  `src/lib/point-grid.ts`. Un point creux est une valeur manquante ou réservée.
- **Titres** : `title-page` (36 à 60 px), `title-section` (28 à 42 px), `title-item` (24 à 32 px), `title-row` (22 à
  26 px) et `figure` (montants), en Cormorant Garamond. Ni surtitre au-dessus d'un titre, ni numéro de section. Le
  titre d'une page la nomme (« Offres », « Mes alertes ») : ni slogan, ni phrase d'encouragement.
- **Choix et actions** : `point-tab` pour un choix ou un onglet (carré plein quand il est retenu),
  `text-action` pour une action dans une ligne, `ruled-link` pour une ligne qui mène ailleurs ou se déplie.
  Un seul bouton plein par zone.
- **Champs de saisie** : `field-line`, une ligne à remplir, sans cadre ; rouge quand la valeur est refusée.
- **Marges** : `--page-gutter` aligne tout ce qui touche au bord ; les champs, eux, vont d'un bord à l'autre.
- **Icônes** : seulement quand elles aident à trouver une action ; aucune icône de décor devant un titre.
- **Cartes en points** : `PointMap` dessine la France ou un département, un point allumé par vente ;
  `DepartmentPointMap` y pose un carré noir par tribunal. Les contours sont dans
  `src/content/departements/` (domaine public, voir son `LISEZ-MOI.md`).
- **Nombres en points** : `PointCounts` pour des nombres à comparer, sur une grille commune.
- **Sections** : `SplitSection`, titre à gauche et contenu à droite, sous un filet. Une page peut finir sur un
  champ bordeaux collé au pied de page (`main[data-flush-footer]`), réservé à l'alerte ou à l'action finale.
- **Fil d'Ariane** : `Breadcrumb`, au-dessus du titre.
- **Or vif** : `--gilt`, sur un champ sombre seulement (moulure du pied de page, contour de focus). Sur un fond
  clair, l'accent reste `--gold` et le texte `--gold-text`.
- **Surface à trame** : `halftone` remplace une carte pas encore chargée ou un visuel absent. Le dessin d'un
  bien sans photo garde sa mention « Illustration ».

Les pages se construisent avec ces composants, un par type de page :

| Page                          | Composant                                                                                         |
| ----------------------------- | ------------------------------------------------------------------------------------------------- |
| Espace personnel, formulaires | `PageShell` : l'en-tête (`PageHeader`), puis le contenu dans les marges                           |
| Fiche lue par un compte       | `SaleDetailColumns` : le dossier en six parties, le panneau de décision collant à droite          |
| Texte à lire                  | `PageHeader`, puis `ReadingLayout` et ses `ReadingSection` : sommaire à gauche, texte à 68 signes |
| Document juridique            | `LegalDocument`, autour du fichier de `src/routes/`                                               |
| Connexion, mot de passe       | `AuthPage` et `AuthAside` : un champ bordeaux à gauche, le formulaire à droite                    |
| Accès réservé, chargement     | `GateScreen` et `GateLoading`                                                                     |
| Erreur, page introuvable      | `StatusPage` ; dans une page, `LoadErrorNotice` avec son bouton pour réessayer                    |

Un état (« Reçue », « Validée ») s'écrit avec `StatusPoint` : un point et son mot, à la couleur de l'état. Un
message (`Notice`) est un aplat de teinte, sans cadre ; le ton `neutral` (sable) n'annonce ni alerte ni réussite.

## Refonte du 24/11/2026 : pierre, bordeaux et Cormorant Garamond

Depuis le 24/11/2026, tout le site suit la direction de la nouvelle page d'accueil :

- **Palette « pierre et bordeaux »**. Les jetons de `src/styles.css` gardent leurs noms et changent
  de valeur : `--background` est la pierre (#ece6d3), `--brand-navy` l'encre bordeaux (#45201a),
  `--brand-navy-soft` le bordeaux des bandeaux (#56251e), `--gold` la terracotta des fonds et des
  boutons (#cf8760), `--gold-text` la terracotta foncée des textes (#8f4526). Partout où ce document
  dit « marine » ou « or », lire ces couleurs.
- **Titres en Cormorant Garamond**, texte courant en Manrope, toujours sans italique.
  `--font-display-adjust` ramène la hauteur d'œil de Cormorant à 0,47 em pour que les tailles en
  pixels ci-dessous gardent leur présence.
- **Logo** : le fronton plein sur tuile bordeaux (`BrandMark`, favicon, icônes, emails).
- **Peintures et scènes animées** : propres à l'accueil (`src/components/home/`), refait le 22/12/2026.

Les règles de rôle ci-dessous (qui porte quelle couleur, échelle de texte, arrondis) ne changent pas.

## Fond et surfaces

- Un seul fond de page : le **papier chaud** `--background` (#fbf9f5). Le ciel #eef7ff n'est plus
  utilisé.
- Les cartes, fiches et blocs sont **blancs**, posés par un filet `border-line`, **sans ombre**.
- Le **marine** `--brand-navy` sert aux bandeaux forts (hero de l'accueil, fin de page).
- Teintes de fond secondaires, toutes chaudes : `surface-tint` (#f3eee5), `surface-muted`
  (#f8f5ef), `muted` (#f4efe6). Filets : `line` (#d8cfc1), `line-soft` (#e8e1d6), `line-warm`.
- Une seule ombre, réservée à ce qui flotte au-dessus de la page : menus, fenêtres, barres
  collantes.

## Couleurs par rôle

| Rôle          | Jeton                       | Usage                                                   |
| ------------- | --------------------------- | ------------------------------------------------------- |
| Encre         | `brand-navy` / `foreground` | Titres, texte, montants                                 |
| Encre douce   | `ink-soft`                  | Texte secondaire, légendes                              |
| Or d'accent   | `gold`                      | Décor, filets forts, focus. **Jamais du texte** (2,8:1) |
| Or texte      | `gold-text`                 | Surtitres, liens, accents de titre, enchère plafond     |
| Or sur marine | `gold-light`                | Accents sur fond sombre                                 |
| Urgent        | `danger` / `danger-tint`    | Vente aujourd'hui, erreur                               |
| Attention     | `warning` / `warning-tint`  | Échéance proche, point à vérifier                       |
| Confirmé      | `success` / `success-tint`  | Donnée recoupée, action réussie                         |
| Information   | `info` / `info-tint`        | Aide, précision de méthode                              |

Les couleurs Tailwind brutes (`red-700`, `amber-50`, `slate-600`…) ne sont plus utilisées dans
le nouveau code. Un cliquet (`src/design-system.test.ts`) compte celles qui restent : le plafond
ne peut que baisser, et chaque page migrée l'abaisse.

## Échelle de texte

Rien sous **12 px**. Manrope partout, sans italique : l'accent d'un titre se marque par la
couleur. Les titres des pages autres que l'accueil gardent les tailles ci-dessous, réglées pour
Cormorant : `--font-display-adjust` (`src/styles.css`) ramène la hauteur des capitales de Manrope
à celle de Cormorant, pour que leurs mises en page ne bougent pas. L'accueil a sa propre échelle,
proportionnelle à la largeur de l'écran : Cormorant Garamond 500 à sa proportion d'origine
(`src/components/home/HomePage.module.css`).

| Rôle                  | Police                                        | Taille                   |
| --------------------- | --------------------------------------------- | ------------------------ |
| Titre de page         | Manrope 500 (ajustée)                         | 40                       |
| Section               | Manrope 500 (ajustée)                         | 30                       |
| Titre de carte        | Manrope 500 (ajustée)                         | 22                       |
| Montant clé           | Manrope 600, chiffres alignés, **marine**     | 28 (carte 22)            |
| Chapô                 | Manrope 400                                   | 18                       |
| Texte                 | Manrope 400                                   | 16                       |
| Petit texte / légende | Manrope 400                                   | 14 / 13 (`text-caption`) |
| Surtitre              | Manrope 600, capitales, interlettrage 0,14 em | 12                       |

Les **prix** sont en marine, Manrope demi-gras, `tabular-nums` : ce qu'on compare d'une vente à
l'autre doit être lisible avant d'être décoratif. L'or reste pour les surtitres et l'enchère
plafond.

## Arrondis

| Valeur | Classe                        | Usage                     |
| ------ | ----------------------------- | ------------------------- |
| 4 px   | `rounded-sm`                  | Vignettes, petits repères |
| 6 px   | `rounded-md`                  | Boutons, champs           |
| 10 px  | `rounded-lg` (= `rounded-xl`) | Cartes, fiches, blocs     |
| Pilule | `rounded-full`                | Pastilles, filtres        |

## Pastilles

Composant `Badge` (`tone` : `neutral`, `gold`, `success`, `warning`, `danger`, `info`, `pepite`).

- **Pastilles d'une carte** (décision du propriétaire du 13/11/2026, qui remplace « deux pastilles au plus par carte ») : deux au plus sur la photo ; dans le texte, le type de vente et l'échéance ; au pied de la carte, le repère « Annonce bien renseignée », pour les seules annonces du palier haut du classement par complétude. Si « Débloquée », « Pépite » et « Vu » s'appliquent à la même vente, « Vu » disparaît de la photo. La pastille « Pépite » est opaque blanche, bordure et logo or, texte `gold-text`, sans animation : elle se distingue du fond or plein de « Débloquée » et de l'encart « Sponsorisé ».
- La couleur seulement pour ce qui demande l'attention ; toujours un libellé, souvent une icône.

| Information                                  | Ton                                            | Où                                                                                                  |
| -------------------------------------------- | ---------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Type de vente (tribunal, notaire, domaniale) | `neutral` avec icône                           | Carte et fiche                                                                                      |
| Vente aujourd'hui                            | `danger`                                       | Carte et fiche                                                                                      |
| Vente dans 7 jours ou moins                  | `warning`                                      | Carte et fiche                                                                                      |
| Points à vérifier                            | `warning`                                      | Fiche seulement                                                                                     |
| Donnée recoupée                              | `success`                                      | Fiche seulement                                                                                     |
| Heure à confirmer                            | texte simple sous la date                      | Carte et fiche                                                                                      |
| Pépite                                       | `pepite` avec le logo de pépite (`PepiteIcon`) | Photo des cartes (haut gauche), tableau (icône), fiche                                              |
| Qualité de l'annonce                         | —                                              | Fiche ; cartes de /sales : repère « Annonce bien renseignée » (palier haut, décision du 13/11/2026) |

## Annonce sans photo

Décision du propriétaire du 31/10/2026, qui remplace la « case neutre » du 24/10/2026 (zone grise
de format 4/3, icône et mention « Aucun visuel fiable ») : 14 cartes sur 24 de `/sales` n'ont pas
de photo, et chacune occupait 273 px de gris.

- Une carte de `/sales` sans photo ni vue aérienne fiable montre une **illustration générique** du
  type de bien (`src/components/PropertyIllustration.tsx`) : maison, appartement, immeuble ou terrain.
  Tout autre type (garage, local commercial, bien mixte, type inconnu) prend le dessin de la
  maison, qui est le repli, mais avec un nom accessible neutre (« d'un bien immobilier »). Dessin
  sobre : traits marine `brand-navy`, sol or `gold`, fond beige `surface-tint` ; jamais une couleur
  brute.
- Elle est **toujours signalée** : pastille visible « Illustration » en haut à gauche (même style que
  l'étiquette d'une photo), et nom accessible « Illustration générique d'une maison : aucune photo
  du bien n'est disponible » (selon le type : d'un appartement, d'un immeuble, d'un terrain, ou d'un
  bien immobilier). Elle ne doit jamais passer pour une photo du bien : le même dessin sert
  à tous les biens d'un même type.
- La ville s'écrit sous le dessin quand elle est connue.
- **Hauteur réduite** : cadre 5/2 au lieu de 4/3 (146 px au lieu de 273 px sur un écran de 364 px).
  Le cadre est choisi sur les seules données de la vente (`listingMediaFrameClass`) : 4/3 dès qu'une
  photo ou une vue aérienne du bâtiment (position d'adresse ou de parcelle) est possible, pour que la
  hauteur ne change pas quand l'image arrive ou échoue.
- Un visuel **réservé** garde le fond beige et le cadenas « Visuel réservé » (visiteur sans droit).

## Migration

Page par page, dans cet ordre : fiche vente, /sales, accueil ; le reste du site suit au fil des
changements. Chaque migration n'ajoute que du CSS et des composants serveur : le budget de
JavaScript client (`scripts/check-build-budgets.mjs`) reste tenu.

### Tout le site au registre de l'accueil (24/11/2026)

Le socle commun porte désormais les règles de l'accueil, pour toutes les pages :

- **Surfaces à plat** : aucun blanc pur. `bg-white` rend l'ivoire (`--surface`) ; les gris froids de
  Tailwind (`slate`, `sky`) sont ramenés aux neutres chauds de la palette dans `src/styles.css`.
- **Angles** : 4 px pour les champs, les cartes et les blocs (`--radius`), pilule pour les boutons et
  les pastilles.
- **Boutons** : le bouton principal est une pilule presque noire (`--ink-black`), le bouton
  secondaire une pilule à filet. Le bordeaux reste aux bandeaux et aux titres.
- **États** : succès en vert olive, information en encre sur teinte pierre, alerte et erreur en tons
  chauds ; plus de bleu ni de vert froid.

### Polissage du 25/11/2026 (grille d'audit unslop)

Passe de polissage menée avec la grille d'audit de [unslop](https://github.com/heydamir/unslop), de
Damir Sokolovsky (CC BY 4.0). Règles retenues, pour toutes les pages hors administration et emails :

- **Libellés en casse normale** : plus de majuscules espacées, y compris les surtitres.
- **Graisses de 400 à 600** : la hiérarchie vient de la taille et de la couleur.
- **Rayons par taille** : pilule pour les boutons d'action, 4 px pour les onglets, les filtres, les
  pastilles et les cartes.
- **Surfaces pleines** : ni verre, ni dégradé de surface, ni reflet ; deux ombres neutres
  (`--shadow-sm`, `--shadow-float`).
- **Échelle de texte** : les tailles sur mesure rejoignent l'échelle, 12 px au minimum ; pas
  d'interlettrage négatif sous 40 px. L'échelle des titres de page (`2rem` / `2.5rem`) reste.
- **Icônes** : 16 px pour les icônes de ligne, trait de 1,5.
- **Mouvement** : une courbe pour l'interface (`--ease-out-soft`), pas de zoom au survol.
  Quatre gestes, qui partent des points du site : une photo qui arrive se forme sur la trame
  (`photo-points.module.css`), une vague de points découvre le plafond d'une vente qui vient d'être
  débloquée (`PointWave`), les chiffres d'un montant roulent quand il change (`RollingAmount`), le point
  du sommaire glisse vers la partie lue (`SaleDetailToc`). Aucun ne joue pour qui a demandé moins
  d'animations.

Écarts assumés, par choix du propriétaire : les peintures animées en boucle et les scènes épinglées
de l'accueil (avec leur propre courbe), et Cormorant sur les petits titres. Les textes juridiques
(`src/routes/`) sont soumis à une empreinte : leur fichier ne change pas, leur mise en page vient de
`src/components/reading/LegalDocument.module.css`.
