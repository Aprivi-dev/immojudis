# Mesurer les deux lectures par IA de la fiche

Mesure de « Interroger le dossier » et de « Ce que l'annonce ne dit pas » sur 76 cas fictifs : 46 questions
posées à des pièces et 30 annonces comparées à des points de pièces. Les lectures du site tournent telles
quelles (mêmes consignes, même modèle, mêmes contrôles) ; seul leur appel réseau est enregistré et borné.

- Jeu : `services/data-pipeline/tests/fixtures/dossier_ai_evaluation/` (`pieces.json`, `annonces.json`,
  chacun avec son mode de lecture dans `_comment` ; `cle-publique.pem`).
- Code : `src/lib/dossier-ai-evaluation/` et `src/jobs/dossier-ai-evaluation-runner.ts`.
- Lancement : workflow « Dossier AI Evaluation Trial »
  (`.github/workflows/dossier-ai-evaluation-trial.yml`).

## Sans dépense

```sh
npm run dossier-ai-evaluation:build
node .dossier-ai-evaluation-runner/runner.cjs --estimate-only
node .dossier-ai-evaluation-runner/runner.cjs --report-only --output essai.json
```

L'estimation donne le coût supposé et le coût maximal ; le rapport est recalculé sur un essai enregistré, avec
les contrôles et le barème du code présent. À utiliser après un changement de contrôle : aucun nouvel appel
n'est nécessaire.

## Avant l'essai

- `DOSSIER_AI_MODEL` est vide sur Vercel (Production) : l'essai mesure le modèle par défaut du code, et ce doit être
  celui du site.
- La clé `ANTHROPIC_API_KEY` de l'environnement GitHub `Production` est rattachée à un espace de travail. Sinon, le
  fournisseur répond 400 : l'essai ne transmet pas d'identifiant d'espace.

## Essai payant

Il se lance à la main, depuis `main`, avec la phrase exacte `ESSAI PAYANT 18 USD`.

1. **Pilote** : six appels et 1 $ au plus, quel que soit `passages`. `reprise_run_id` reste vide pour le tout
   premier lancement seulement.

   ```sh
   gh workflow run dossier-ai-evaluation-trial.yml --ref main -f confirmation="ESSAI PAYANT 18 USD"
   ```

2. Lire le résumé de l'exécution : coût moyen d'un appel, durée, notes.
3. **Essai complet** : reprendre le pilote. Ses réponses comptent dans le premier passage.

   ```sh
   gh workflow run dossier-ai-evaluation-trial.yml --ref main -f confirmation="ESSAI PAYANT 18 USD" \
     -f reprise_run_id=IDENTIFIANT_DU_PILOTE -f passages=3
   ```

4. Un essai arrêté se reprend de la même façon, avec l'identifiant de la dernière exécution payante.

**Plafond.** 18 $ pour toutes les exécutions du workflow. Avant chaque appel, son coût maximal (un octet compte pour
un jeton, sortie au plafond) s'ajoute à la dépense déjà enregistrée ; l'appel ne part pas si le total dépasse le
plafond. Un appel sans compteur de jetons (délai dépassé, erreur, interruption) compte à son maximum. Un appel plus
cher que son maximum, un modèle sans prix connu, trois échecs de suite ou un
seul refus de la clé ou de la requête (400, 401, 403) arrêtent l'essai. Les prix sont dans
`src/lib/dossier-ai-prices.ts`, avec leur source et leur date.

**Reprise.** Chaque lancement doit reprendre la dernière exécution payante, seule à porter toute la dépense. Si son
artefact n'existe plus (90 jours), le lancement est refusé. Une réponse obtenue ou un délai dépassé est un
résultat : il n'est pas rejoué. Une erreur du fournisseur ou un appel interrompu l'est. L'essai reste un pilote tant
que ses six cas n'ont pas tous un résultat. Si le modèle, une consigne, le jeu ou un prix a changé, la dépense reste
comptée, les réponses ne sont pas reprises, et l'essai repart en pilote.

## Lire le résultat

Chaque cas est noté deux fois : la **réponse affichée**, celle que voit l'utilisateur, et la **réponse brute**
du modèle, avant nos contrôles. Le résumé ne contient que des identifiants, des notes et des coûts ; les réponses
complètes sont dans l'artefact `dossier-ai-evaluation-trial` (`essai.json`, 90 jours).

**Résultats lus à part.** Neuf cas par passage ne paraissent dans le résumé que par leur nombre et leur coût maximal ;
leurs résultats sont chiffrés dans l'artefact. Rapport complet, sur le poste qui a la clé privée :

```sh
gh run download IDENTIFIANT --name dossier-ai-evaluation-trial --dir mesure
node .dossier-ai-evaluation-runner/runner.cjs --report-only --output mesure/essai.json --private-key CHEMIN_DE_LA_CLE
```

| Note                                 | Sens                                                                                      |
| ------------------------------------ | ----------------------------------------------------------------------------------------- |
| juste                                | ce qui est attendu, avec un extrait de la page attendue ; ou les seuls écarts attendus    |
| réponse fausse (critique)            | une valeur ou une idée interdite, sans la bonne ; ou inventée quand les pièces se taisent |
| fausse contradiction (critique)      | une contradiction signalée là où l'annonce et la pièce s'accordent                        |
| absence inventée (grave)             | « les pièces ne répondent pas » alors qu'une page répond                                  |
| omission inventée (grave)            | une omission signalée alors que l'annonce le dit, ou que le point n'est pas un écart      |
| non prouvée                          | réponse sans extrait retrouvé mot pour mot                                                |
| retenue par les contrôles            | des écarts relevés, aucun affichable                                                      |
| écart manqué, mauvaise sorte d'écart | un écart attendu absent, ou rangé dans l'autre sorte                                      |
| panne                                | délai dépassé, réponse coupée, refusée par le modèle ou hors format                       |
| à relire                             | aucune règle ne tranche ; jamais compté juste                                             |

- **Rouge** : une seule erreur critique affichée, même sur un passage. Relecture humaine avant tout changement de
  modèle ou de consigne.
- **À relire** : le nombre de réponses à relire est sur la ligne d'alerte ; ne pas conclure avant de les avoir lues.
- **Orange** : au moins trois absences inventées, trois omissions inventées ou trois pannes sur un passage.
- Écrire « 41 sur 45 », pas un pourcentage : le jeu est petit, et trois passages du même jeu ne font pas trois
  fois plus de cas.

**Limites.** Les pièces sont fictives et courtes. P11 mesure la lecture d'un texte abîmé, pas la qualité de la
numérisation. Les titres et explications des écarts ne sont pas notés : les lire dans l'artefact.

## Modifier le jeu

Tout reste fictif : lieux, tribunaux, cabinets, références ; des rôles, jamais de noms ; aucune vraie pièce.
`npx vitest run src/lib/dossier-ai-evaluation` vérifie que chaque valeur attendue est écrite dans la page
attendue et nulle part ailleurs, que chaque phrase d'annonce attendue existe, et que le filtre des noms laisse les
textes inchangés.
