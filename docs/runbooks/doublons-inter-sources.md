# Alerte `catalogue.duplicates.cross_source` (avertissement, puis critique)

Le catalogue public compte trop de **groupes de doublons inter-sources** : des ventes visibles qui ont le même
jour de vente (heure de Paris), la même mise à prix (à l'euro près) et la même ville normalisée, et qui viennent
d'au moins deux sources différentes (`source_name`). C'est le signe que la fusion du pipeline ne rapproche plus
les annonces (paires du rapport jamais approuvées, nouvelle source mal rapprochée, clé de rapprochement cassée).

Seuils (`app_private.cross_source_duplicate_thresholds()`) : avertissement à partir de **100 groupes**, critique à
partir de **200**. Ce sont des signaux, pas des verdicts : deux lots distincts de même prix, même jour et même
ville vendus par deux sources forment un groupe sans être un doublon. **Les seuils sont à abaisser** sur la
première mesure faite après l'activation de la fusion, décision du propriétaire (changer la fonction par une migration).

## Diagnostic

1. Le nombre : `select details from operational_alerts where alert_key = 'catalogue.duplicates.cross_source';`
   (`groups`, `lines`, seuils).
2. La liste des groupes, avec les ventes concernées (rôle de service ; aucune donnée personnelle) :

   ```sql
   select d.*, array_agg(s.id order by s.source_name) as sale_ids,
          array_agg(distinct s.source_name) as sources
   from app_private.cross_source_duplicate_groups() d
   join public.auction_sales s
     on (s.sale_date at time zone 'Europe/Paris')::date = d.sale_day
    and round(s.starting_price_eur)::bigint = d.starting_price_eur
    and app_private.normalize_commune_name(s.city) = d.city_key
    and app_private.auction_sale_is_publicly_visible(s.id)
   group by d.sale_day, d.starting_price_eur, d.city_key, d.line_count, d.source_count
   order by d.line_count desc, d.sale_day;
   ```

3. Relire quelques groupes à la main (même adresse, même surface, même tribunal ?). Une majorité de vrais
   doublons confirme une panne de la fusion ; une majorité de lots distincts demande de relever le seuil.
4. Quand les paires ont-elles été approuvées pour la dernière fois ? Résumé du dernier passage de `dedupe-sweep.yml`.

## Actions

- Paires en attente : suivre `docs/runbooks/chantier-f-reparations-donnees.md`, partie 23. Ne pas fusionner à la main en base.
- Une source nouvelle ou modifiée rapproche mal : corriger la clé de rapprochement du pipeline
  (`services/data-pipeline/src/dedupe.py`), pas la valeur du seuil.
- Seuil trop bas pour le bruit normal : le relever par migration, en notant la mesure qui le justifie.

## Réunir des paires approuvées

Le workflow `dedupe-sweep` réunit les paires écrites dans `approved_pairs`
(`<fiche conservée>:<fiche supprimée>`, séparées par des virgules), même celles que le rapport ne propose pas. Pour plus de
deux fiches, écrire une paire par fiche supprimée, toutes vers la même fiche conservée.

1. Sans `apply` : verdict de chaque paire, jamais d'écriture, quelles que soient les variables du dépôt.
2. Avec `apply` et `confirm_target` = `production` : écriture, si toutes les paires sont acceptées.

Une paire est refusée si l'une des deux fiches :

- n'existe plus, est protégée par une relecture, ou figure ailleurs dans la liste comme fiche supprimée ;
- est masquée, annulée, reportée, retirée ou close, ou ne vient que de sites retirés ;
- porte une page exclue, sous opposition ou retirée par la rétention ;
- est la fiche à supprimer, et une demande d'avocat, une demande de publication ou un avis sur un signal y est attaché ;
- est la fiche à supprimer, et une demande de l'agent d'information ou un message déjà envoyé à un professionnel y est attaché
  (un brouillon jamais envoyé ne bloque pas) : inverser alors la paire, pour garder la fiche qui porte l'échange ;
- n'a pas le même jour d'audience, la même mise à prix ou le même département que l'autre, ou si l'un d'eux est inconnu.

Une paire est aussi refusée si un même compte a débloqué les deux fiches ou pris des notes sur les deux, ou si la fiche
réunie serait masquée. Une seule paire refusée annule toute la liste : le résumé donne
son numéro d'ordre et le motif. Retirer la paire, ou corriger la fiche, puis relancer. Au plus 100 fiches sont supprimées par
passage.

Quand plusieurs annonces d'une même adresse se ressemblent, le rapport propose toutes les paires possibles (« choisir la bonne
paire ») : n'en approuver qu'une par annonce, après avoir lu les pages.

Le journal est public. Ce workflow n'y écrit que des identifiants de fiches, des numéros de paires et des motifs ; une erreur
n'y laisse que son type et son code SQL. Le détail des paires à relire est dans « Dedupe candidates report ».

La fiche conservée garde ce qu'elle dit et reçoit ce qui lui manque. Les favoris, suivis, ventes débloquées, alertes
envoyées, dossiers et rapports des comptes la rejoignent, et l'ancienne adresse y renvoie. Les collectes suivantes mettent à
jour cette fiche : elles ne recréent pas l'autre.

## Fermeture

Automatique : le nombre de groupes repasse sous le seuil d'avertissement, l'alerte devient inactive puis se ferme
deux heures plus tard.
