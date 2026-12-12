@AGENTS.md

# Immojudis

Plateforme d'exploration des ventes immobilières aux enchères en France : application
Next.js (App Router, React 19, Tailwind v4, Supabase, Mapbox, hébergée sur Vercel) et
pipeline de données Python dans `services/data-pipeline/`. Détails dans `README.md`.

## Dépôt public : documentation interne ailleurs

Ce dépôt est public. La documentation interne (feuilles de route, recherche utilisateurs, audits, notes de
phase, registre RGPD, comptes-rendus de sécurité) vit dans le dépôt privé `Aprivi-dev/immojudis-interne`, aux
mêmes chemins `docs/…` (détail : `docs/README.md`). Un chemin `docs/…` cité par un agent ou un commentaire et
absent d'ici se lit là-bas, si ce dépôt est attaché à la session ; sinon, le dire au propriétaire au lieu de
deviner. Ne jamais écrire dans ce dépôt public : un compte-rendu de faille non corrigée, des données
personnelles (noms, emails, pages sources capturées), ou de la stratégie (prix, concurrence, feuille de route).

## Vérifications avant de livrer du code

`npm ci` d'abord si `node_modules/` est absent, puis :

- `npx tsc --noEmit`
- `npm run lint`
- `npm test`
- `npm run test:security-invariants`

## Équipe d'agents

- `/equipe <mission>` lance le chef d'orchestre (`.claude/skills/equipe/`), qui délègue
  aux spécialistes de `.claude/agents/` et rend un compte-rendu à valider.
- Dans ce mode, seuls `developpeur` (code) et `redacteur-contenu` (contenus) modifient des
  fichiers, uniquement sur les points validés par l'utilisateur. Aucun agent n'écrit dans
  la base de production.
- Les comptes-rendus vont dans `docs/equipe/` du dépôt privé `Aprivi-dev/immojudis-interne`, jamais ici
  (mode d'emploi : `docs/equipe/README.md`).

## Rangement du code

Critère permanent pour qui écrit ou relit du code. Une seule question : « ces morceaux
doivent-ils changer ensemble ? » Ne pas introduire, et relever en relecture, les liens cachés,
les liens inutiles, le superflu et les cas particuliers non justifiés. Définitions et règles par
rôle : `docs/architecture/rangement-du-code.md` (seul texte de référence).

### Refonte automatique : `untangle-codebase`

Le skill est dans `.claude/skills/untangle-codebase/` (origine et licence dans son `NOTICE.md`).
Décision du propriétaire du 12/12/2026 : il s'applique automatiquement, sans validation préalable.

- **Déclenchement** : à la fin de chaque tâche de code, l'agent qui a écrit le code applique le
  skill à la zone qu'il vient de toucher, sans attendre qu'on le demande. Le propriétaire peut
  aussi le lancer lui-même sur une zone : `/untangle-codebase <zone>`. Avec `/equipe`, c'est
  `developpeur` qui s'en charge après les points validés : la refonte de la zone n'a pas besoin
  d'une validation à part.
- **Périmètre** : la zone touchée par la tâche, et elle seule. Jamais tout le dépôt d'un coup.
- **Étape 1** (question sur les commentaires et les tests) : on ne la pose pas. Les deux options
  sont retenues d'office.
- **Étapes 2 à 5** : enchaînées jusqu'au bout, boucle de l'étape 5 comprise, sans liste à valider.
  Les suppressions de commentaires et de tests suivent les règles du skill, tests en dernier.
- **Preuve** : les quatre « Vérifications avant de livrer du code » passent avant et après. La
  refonte part dans un commit séparé de celui de la tâche, et son message liste les tests supprimés.
- **Scripts d'analyse** : ceux que le skill suggère (squelette du code, graphe des dépendances)
  s'écrivent dans le scratchpad de la session, pas dans le dépôt.
- **Sous-agents** : ceux que le skill fait travailler sont en lecture seule.
