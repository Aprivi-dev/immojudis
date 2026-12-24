# Alerte `dossier_ai.calls.failing` (critique)

Les lectures par IA de la fiche (« Interroger le dossier », « Ce que l'annonce ne dit pas » ;
`src/lib/dossier-ai.server.ts`) échouent. Évaluée par `public.evaluate_dossier_ai_health` (appelée par
`operational-health`, toutes les 30 min) sur les 60 dernières minutes : au moins 3 appels en panne et au
moins 50 % des appels. Une fenêtre sans aucun appel laisse l'alerte en l'état.

## Diagnostic

1. `select details from operational_alerts where alert_key = 'dossier_ai.calls.failing';`
2. `failures_by_provider_status` (statut HTTP de la réponse d'erreur du fournisseur) :
   - **401 / 403** : clé révoquée ou changée chez le fournisseur ; vérifier `ANTHROPIC_API_KEY` sur Vercel
     (Production).
   - **400** : `ANTHROPIC_WORKSPACE_ID` absent ou faux, `DOSSIER_AI_MODEL` invalide, ou déploiement récent
     (voir `docs/vercel_setup.md`, « Lectures par IA du site »).
   - **429** : limite de débit ou plafond de dépense atteint chez le fournisseur.
   - **5xx / 529** : panne ou surcharge du fournisseur ; attendre.
3. `failures_by_outcome` : `unreadable` (réponse coupée, vide ou hors format) suit en général un changement
   de modèle (`DOSSIER_AI_MODEL`) ou une réponse trop longue.
4. Journaux Vercel : les lignes d'erreur des routes `/api/sales/[id]/dossier-question` et
   `/api/sales/[id]/listing-gaps` portent `aiFailure` (catégorie), `providerStatus` et `providerRequestId`
   (identifiant à donner au support du fournisseur). Les lignes `scope: dossier-ai`
   (`call_outcome_write_failed`) signalent une issue d'appel qui n'a pas pu être enregistrée.

## Actions

Corriger la cause (clé, espace de travail, modèle, plafond). Mitigation réversible si la panne dure : retirer
`ANTHROPIC_API_KEY` sur Vercel puis redéployer ; les deux blocs disparaissent proprement de la fiche, le reste
du site ne change pas. Remettre la clé et redéployer pour revenir.

## Fermeture

Automatique, mais seulement sur des appels : sans appel dans la fenêtre (clé retirée, aucun usage), l'alerte
reste ouverte. Un appel réussi rend l'alerte inactive au passage suivant ; elle se ferme au premier passage,
deux heures plus tard au moins, dont la fenêtre contient encore un appel sous les seuils. Pour la refermer :
poser une question sur une fiche, puis de nouveau après deux heures.

## Mesurer la qualité des réponses

Cette alerte ne voit que les pannes. La justesse des réponses se mesure à part, sur un jeu fictif :
`docs/runbooks/mesure-lectures-ia.md`.
