# Alerte `catalogue.withheld_sales.rise` (avertissement)

Une source activée a nettement plus de **ventes masquées** ou d'**annonces refusées** que d'habitude. Le plus souvent, une
règle de la collecte est devenue trop sévère, ou le site source a changé de présentation.

- **Vente masquée** : une vente à venir en quarantaine, donc absente du catalogue.
- **Annonce refusée** : une annonce que le dernier passage réussi de la source a vue sans la publier.
- **Habituel** : la médiane des clichés quotidiens des 7 jours précédents.

L'alerte s'ouvre quand le total d'une source dépasse l'habituel de moitié **et** d'au moins 5 ventes masquées ou 10
annonces refusées (`app_private.withheld_sales_thresholds()`). Elle ne peut pas s'ouvrir pendant les 3 premiers jours de
mesure d'une source, ni pour un nombre stable. Les annonces à la date passée sont comptées, mais ne font pas sonner.

Une source sans passage réussi depuis 3 jours (panne, suspension) n'entre plus dans le cliché. Après un long arrêt, il reste
moins de 3 jours de mesure : l'habituel devient inconnu (« Pas encore mesurée » dans le tableau) et l'alerte attend 3 jours
de clichés après la reprise.

## Diagnostic

1. Administration > Opérations > Collectes, tableau « Ventes masquées et annonces refusées » : la source, le motif en
   hausse et jusqu'à trois annonces à ouvrir par ligne.
2. Le détail de l'alerte (nombres et codes de motif seulement) :

   ```sql
   select details -> 'rises' from public.operational_alerts where alert_key = 'catalogue.withheld_sales.rise';
   ```

3. Toutes les ventes masquées d'un motif, puis toutes les annonces refusées :

   ```sql
   select sale.id, sale.source_url from app_private.hidden_sales() hidden
   join public.auction_sales sale on sale.id = hidden.sale_id
   where hidden.source_name = '<source>' and hidden.reason = '<motif>';

   select source_url from app_private.refused_listings()
   where source_name = '<source>' and reason = '<motif>';
   ```

4. Ouvrir quelques annonces chez la source et les comparer au motif. Vérifier si une mise en ligne de la collecte précède
   la hausse (l'historique quotidien est dans `auction_pipeline_observations`, `source_name = 'withheld-sales'`).

## Actions

Les motifs connus et leurs libellés sont dans `app_private.withheld_sales_reasons()`. Tout autre motif est compté sous
`other` (« Autre motif ») : si ce nombre monte, chercher un code ajouté à la collecte et l'ajouter à cette fonction par une
migration.

| Motif                                                               | Où regarder                                                                   |
| ------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `ambiguous_persisted_identity`, `verified_detail_identity_conflict` | `services/data-pipeline/src/publication_identity.py`, `src/source_detail.py`  |
| `source_identity_mismatch`                                          | la lecture de la fiche dans `src/sources/<source>.py`                         |
| `conflicting_sale_procedure`, `*_multi_lot_first_lot_values`        | `src/admission.py` ; souvent justifié, vérifier sur l'annonce                 |
| `insufficient_listing`                                              | `src/listing_minimum.py` ; une fiche qui n'est plus lue produit le même refus |
| `department_missing`                                                | la table des communes, puis le lieu écrit sur l'annonce                       |
| `publication_failed`                                                | `docs/runbooks/pipeline-source-publication.md`                                |
| `normalization_failed`, `finalization_failed`                       | le journal du passage `data-pipeline.yml`                                     |

Corriger la règle, puis laisser la collecte suivante relire les annonces. Ne pas retirer une quarantaine à la main en base.
Un refus justifié (le site publie vraiment plus d'annonces incomplètes) ne demande rien.

## Fermeture

Automatique, deux heures après le retour sous le seuil. **Un niveau élevé qui dure devient l'habituel au bout de 4 jours
environ** : l'alerte se ferme alors sans que rien soit réparé. Le tableau, lui, garde les nombres.

Seuils mal réglés : les changer par une migration de `app_private.withheld_sales_thresholds()` seule.
