# Vidage des pièces jointes : rendement faible, passes partielles répétées

Le vidage (`services/data-pipeline/src/document_backlog.py`) lit les pièces jointes (PDF) des ventes
actionnables. Il tourne de deux façons :

- **après chaque passage de la file d'enrichissement**, lancé par `src/autonomous_runner.py` : 6 ventes
  au plus, 8 minutes ;
- **à la main**, avec l'entrée `documents_backlog` du workflow _Immojudis Data Pipeline_ : 200 ventes et
  120 minutes par défaut (`limit`, `documents_budget_minutes`, 150 minutes au plus).

Chaque vente prend le verrou d'écriture du catalogue pour ses passes. La **lecture en avance**
(`src/document_prefetch.py`) télécharge et lit les pages des ventes suivantes dans des processus à part,
hors du verrou et sans écriture en base. Historique et cause de la boucle du 04/11/2026 :
post-mortem (dépôt interne, `docs/audits/2026-11-04-post-mortem-vidage-pieces.md`).

Les requêtes ci-dessous sont en lecture seule. Toute écriture en base (fermer une alerte, remettre des
tâches en file) est une action du propriétaire.

## Symptômes

- **Alerte `pipeline.documents_backlog.low_yield`** (avertissement, catégorie `import`) : un vidage de plus
  de 30 minutes (attente du verrou du catalogue retranchée) a lu moins de 4 ventes par heure, ou plus de
  30 % de ses passes sont partielles. Voir « L'alerte » plus bas.
- **Passes partielles répétées.** Dans le journal, une vente enchaîne `passes=4` avec le même
  `extracted a->a/n`, et ses tâches pdf finissent en `PDF document manifest is partial; continue the next
bounded pass`. Une passe partielle est normale pour une vente de plus de six pièces
  (`PDF_MAX_DOCUMENTS_PER_SALE`) ou un long rapport scanné. Une passe qui ne lit **aucune** pièce de plus
  ne l'est pas.
- **Points d'étape refusés** : `PDF document checkpoint was not persisted; retry required: <raison>`. La
  raison est journalisée depuis #423 et, depuis le 11/11/2026, écrite dans `last_error` de la tâche (un
  code comme `no_progress_entries`, jamais l'URL de la pièce). Une vente en échec attend un jour avant
  d'être reprise.
- **Une vente relue à chaque passage de la file.** Symptôme du 11/11/2026 : 3 ventes prenaient 104 des 200
  lectures pdf terminées en 48 heures. Voir « Plafond de relecture et tâches en attente » plus bas.
- **Rendement en baisse** dans le résumé d'étape du workflow (« Pièces jointes : vidage du stock »).
  Référence du 05/11/2026 sans lecture en avance : 43 ventes traitées sur 80 candidates en 150 minutes.
- La sentinelle `catalogue.quality.documents_incomplete` s'ouvre : plus de 30 ventes en ligne ont une
  pièce « incomplete » depuis plus de 3 jours.

## Diagnostic

1. **Le bilan du vidage.** Le résumé d'étape du workflow, et la ligne JSON imprimée en fin de journal,
   donnent :
   - `sales_read` : ventes traitées dont toutes les pièces sont lues avec les règles actuelles à la fin ;
   - `passes`, `partial_passes`, `partial_pass_share` : passes conclues sur un manifeste partiel (tâche
     remise en file avec « manifest is partial », ou remplacée après un point d'étape durable) ;
   - `refused_checkpoints` : passes conclues sur « checkpoint was not persisted » ;
   - `waiting_passes` : passes conclues sur « rien à lire » (la tâche attend la revalidation d'un manifeste
     complet, voir le point 2) ;
   - `documents_no_longer_read`, `sales_with_fewer_documents_read` : pièces lues avant la visite et qui ne le
     sont plus après, et nombre de ventes concernées, toutes causes confondues (lien mort, source retirée,
     pièce sortie de la liste, remplacée et illisible, texte introuvable en base). Une pièce encore à lire
     n'est pas comptée. La file automatique donne les mêmes nombres dans `reading_losses` (compte
     rendu de chaque worker) et la collecte dans `pdf_documents_no_longer_read` et
     `pdf_sales_with_fewer_documents_read` (rapport de qualité) ;
   - `elapsed_seconds`, `stop_reason` (`candidates_exhausted`, `budget`, `catalogue_lock`,
     `catalogue_lock_lost`) ;
   - `lock_wait_seconds` : temps passé à attendre le verrou du catalogue, retranché de la durée évaluée par
     l'alerte ;
   - `prefetch` : `workers`, `prepared`, `documents`, `read`, `cached`, `deferred_exhausted` (pièces encore
     reportées après tous les tours d'OCR de la préparation) et `errors` ;
   - `low_yield` : décision de l'alerte et résultat de l'enregistrement (`sync`).

   La ligne `Document backlog yield: ...` du journal reprend ces chiffres.

2. **Les fins de passe des dernières 24 heures.**

   ```sql
   select status, left(coalesce(last_error, ''), 60) as fin, count(*)
   from public.auction_enrichment_jobs
   where job_type = 'pdf' and updated_at >= now() - interval '24 hours'
   group by 1, 2
   order by 3 desc;
   ```

   Trois fins datent du 11/11/2026 :
   - `PDF pass deferred: the persisted manifest is complete and no document is due for revalidation`
     (tâche `queued`, aucun essai consommé) : le manifeste enregistré est complet, il contient une URL
     écartée (lien mort, pièce bloquée, lien non documentaire), donc son texte n'est pas restaurable sur ce
     runner, et ses vérifications sont encore valables (24 heures, 7 jours pour un refus de
     robots.txt). Il n'y a rien à lire. `next_attempt_at` est l'heure où la première vérification expire, au plus
     24 heures plus tard : la vente est alors relue, ou reportée de nouveau si rien n'est encore dû. Le report a lieu avant la passe, sans rien écrire, sauf si des faits restent à
     extraire ou si les règles de lecture ont changé. Un manifeste complet sans URL écartée dont le texte
     manque n'attend pas : il échoue (point 4).
   - `PDF pass not recorded: the final catalogue write was discarded (<code>)` (tâche `failed`, un essai
     consommé) : l'écriture de fin de passe n'a rien écrit. `revision_moved` : la ligne de la vente a changé
     pendant la passe, nouvel essai 30 minutes plus tard, quatre essais au plus. `expired` ou
     `missing_price_and_surface` : refus d'admission, nouvel essai un jour plus tard.
   - `review_required: final catalogue write refused (<code>, <version des faits>)` (tâche `cancelled`) :
     quatrième refus d'admission de suite. Le vidage ne réveille pas cette tâche pendant 7 jours
     (`REVIEW_HOLD_DAYS`) si l'audience est à plus de 7 jours, pendant 1 jour sinon (audience proche ou vente
     sans date). L'attente tombe avant si les règles de lecture changent (la version du message n'est plus
     `DOCUMENT_FACTS_VERSION`) ou si une génération plus récente, non annulée, existe (pièces changées). Une
     génération plus récente annulée ne la lève pas : la liste des pièces est revenue à celle de la tâche en
     revue. À regarder : la vente n'a plus ni prix ni surface une fois ses pièces relues, ou elle est expirée.

3. **Une vente qui boucle.** Le manifeste dit ce qui reste à lire :

   ```sql
   select source_url,
          raw_payload->'document_analysis'->'http_revalidation_pending_urls' as revalidation_en_attente,
          raw_payload->'document_analysis'->'failed_documents' as pieces_en_echec,
          raw_payload->>'document_facts_version' as version_des_faits
   from public.auction_sales
   where source_url = '<url de la vente>';
   ```

   Des URL qui restent dans `http_revalidation_pending_urls` d'un vidage à l'autre rappellent la cause du
   04/11 (corrigée par #421). Si cela revient, couper la lecture en avance (section suivante) et comparer
   avec le vidage suivant.

4. **Points d'étape refusés.** La raison suit le message, dans le journal du workflow (chercher
   `checkpoint`) et dans `last_error` (analyse absente, schéma ou empreinte, cache local absent, pages ou
   textes qui ne concordent pas, révision déplacée avant l'écriture) :

   ```sql
   select substring(last_error from 'retry required: ([a-z_]+)') as raison, count(*)
   from public.auction_enrichment_jobs
   where job_type = 'pdf' and status = 'failed'
     and last_error like 'PDF document checkpoint was not persisted%'
   group by 1
   order by 2 desc;
   ```

   Les raisons sont des codes. `no_progress_entries` : la passe n'avait aucun texte à enregistrer ; sur un
   manifeste déjà complet et sans URL écartée, c'est un texte perdu (lignes d'extraction absentes, preuve
   altérée), relu quand ses vérifications expirent. `obsolete_revision` et `revision_moved` : la ligne de la
   vente a changé avant ou pendant l'écriture du point d'étape. `no_direct_connection` : pas de connexion
   PostgreSQL directe.

5. **Le verrou.** `stop_reason = catalogue_lock`, ou de longues attentes entre deux ventes : une collecte
   tient le verrou du catalogue (jusqu'à 35 minutes, 50 pour Licitor). Ce n'est pas un défaut du vidage.

6. **La lecture des pièces est-elle effacée ailleurs ?** Si le nombre de ventes à relire remonte sans
   que le vidage ait échoué, une collecte efface peut-être `document_facts_version` (incidents corrigés
   par #422 et #425).

## Plafond de relecture et tâches en attente

Règles posées le 11/11/2026 (lot R6, note
file de lecture des pièces (dépôt interne, `docs/audits/2026-11-11-file-de-lecture-des-pieces.md`)).

- **Plafond de relecture.** Le vidage ne choisit pas une vente pour laquelle il a déjà demandé 2 lectures
  pdf terminées dans les 24 dernières heures, quelle que soit l'empreinte des tâches
  (`MAX_COMPLETED_READS_PER_DAY`, `src/document_backlog.py`). Ne comptent que les tâches terminées à la
  priorité du vidage (40) : une tâche annulée, en échec ou reportée n'a rien lu, et une tâche de la voie
  générale (priorité 30) se termine souvent sans passe, pièces à jour après restauration. Conséquence
  voulue : une vente réellement modifiée une troisième fois dans la journée n'est plus prise par le vidage
  ce jour-là ; sa tâche reste en file et la voie générale la sert à son rang. Les ventes au plafond :

  ```sql
  select source_url, count(*) as lectures_terminees_24h
  from public.auction_enrichment_jobs
  where job_type = 'pdf' and status = 'completed' and priority >= 40
    and completed_at >= now() - interval '24 hours'
  group by 1
  having count(*) >= 2
  order by 2 desc
  limit 50;
  ```

  Une vente qui y revient chaque jour reste « à relire » après chaque lecture : regarder son manifeste
  (point 3 du diagnostic) plutôt que relever le plafond.

- **Vente sans texte.** Une vente dont toutes les pièces sont écartées (liens morts, robots) ou vides a
  un manifeste complet : sa version des faits (`document_facts_version`) est posée, elle n'est plus à
  relire à chaque vidage.
- **Tâche qui attend.** La fin `PDF pass deferred` (point 2 du diagnostic) laisse la tâche en file avec
  une échéance. Le vidage ne la reprend pas avant cette échéance et n'enchaîne pas la même passe ; la visite
  compte dans `waiting_passes`. Tant qu'elle attend, les passes de faits de la vente attendent aussi (garde
  de la prise, migration `20261111050000`).
- **Écriture de fin de passe écartée.** La tâche pdf échoue avec son code, un essai consommé : elle ne peut
  plus tourner sans fin. Remettre plus tôt en file une tâche `review_required` est une écriture en base :
  décision du propriétaire.
- **Valeur remise quand une valeur de pièce est effacée.** Chaque relecture complète efface d'abord les
  valeurs lues dans les pièces et remet celles de la source, depuis `source_factual_snapshot`. Règle :
  ne jamais faire apparaître une valeur que la collecte n'aurait pas écrite pour la vente
  (`_pdf_source_reader`, `src/pdf_fact_scope.py`). L'instantané est relu par `normalize_sale` avec le
  contexte de la collecte repris du `raw_payload` de la vente (lot de l'annonce, drapeaux, titre, blocs de
  la fiche, précision des dates). Sur une annonce Licitor à plusieurs lots dont le lot n'est plus désigné
  (`source_lot_selection` absent), seul ce que l'instantané porte pour le champ est remis, sans relire le
  texte de la page ; un champ vide reste vide. Si l'instantané ne se lit pas, le champ est remis vide et le
  journal porte `Source snapshot unreadable for <url> : field <champ>`, sans la valeur. Limites : dans le
  cas sans lot, un type de bien peut être remis `other` au lieu du type lu par la collecte, et un
  instantané pris avant la lecture lot par lot (03/11/2026) porte les valeurs du premier lot.
- **Pièce que robots.txt interdit.** Le manifeste la range dans `robots_refused_documents` (`url`,
  `refused_since`, `text_kept`). Aucune requête ne part vers elle, et l'interdiction n'est réexaminée que tous
  les 7 jours (`src/robots_refusals.py`) : si le site l'a levée, la pièce est téléchargée normalement.
  Une règle vaut quelle que soit l'écriture de l'adresse : accents bruts ou codés, casse des codes `%xx`.
  `text_kept` vrai : elle avait été lue avant le refus enregistré ; son texte et ses faits restent, et elle
  compte comme lue. `text_kept` faux : jamais lue (ou texte
  introuvable en base), elle est sans texte. Un lien mort, une pièce remplacée ou
  une source retirée effacent toujours le texte. Si une écriture de l'adresse est refusée, aucune autre n'est
  essayée. Deux cas quand le texte à garder n'est pas sur le runner :
  - il est cherché en base dans les dernières lignes d'extraction de la vente, puis dans celles qui portent le
    fichier. S'il n'existe plus, la passe se termine : `text_kept` faux, faits de la pièce retirés, baisse
    comptée, autres pièces enregistrées ;
  - la base ne répond pas : si la pièce est refusée ou n'a pas répondu, la passe échoue sans rien écrire
    (`PDF pass stopped: recorded document texts unreadable in the database`), nouvel essai
    6 heures plus tard. Après quatre essais, la tâche reste `failed` et n'est plus prise par la file ; la vente garde en ligne son texte et ses faits d'avant. L'alerte des essais
    épuisés la compte, et le vidage la remet en file (essais à zéro) quand il choisit de nouveau la vente.
    Une pièce pas encore demandée n'arrête pas la passe : elle reste à lire, et sa preuve est gardée dans
    `unrestored_readings`.
- **Lecture en avance.** Une pièce est à revalider quand sa vérification enregistrée en base a plus de
  24 heures (7 jours pour un refus de robots.txt). Le fichier de suivi local (`.http.json`), que la lecture
  en avance rafraîchit, ne sert plus qu'à éviter une requête : il ne décide plus si la pièce est reprise.

## Reprendre un texte déjà lu d'une pièce interdite

Workflow manuel « Restore refused document texts »
(`.github/workflows/restore-refused-document-texts.yml`, commande `src/restore_refused_texts.py`), lançable depuis
`main` seulement. Il sert quand le manifeste d'une vente encore visible au catalogue, avec ou sans date, range une
pièce parmi les refus de robots.txt sans son texte, alors qu'une ligne d'extraction plus ancienne le contient encore.
Il ne vaut que pour la source nommée dans la commande (`SOURCE_NAME`). Aucune pièce n'est demandée au site et aucun
modèle n'est appelé.

Les refus sont cherchés dans `permanent_document_failures` et dans `robots_refused_documents` (`text_kept` faux) : une
vente de plus de six pièces ne garde ceux de ses premiers lots que dans le second. Une pièce présente aux deux endroits
compte une fois ; une pièce dont le texte est déjà gardé n'est pas reprise.

Limite connue : au-delà de six pièces, si plusieurs donnent des surfaces différentes, la surface retenue est celle de la
passe ordinaire, mais sa source et sa confiance (donc celle du score) peuvent en différer.

Une pièce revient seulement si elle est encore listée à la même adresse, si la dernière lecture non vide de la vente
la contient, si ses empreintes et ses longueurs sont cohérentes, et si rien n'indique qu'elle a été remplacée,
retirée ou supprimée. Toutes les autres sont comptées par motif. Trois motifs dépendent du **premier refus** observé
sur le même site, toutes ventes de la source confondues :

- `read_after_first_refusal` : la pièce a été lue après ce refus ;
- `site_partly_open` : une autre pièce du site a été contrôlée depuis ce refus sans être refusée, et les règles
  robots.txt gardées en base ne l'expliquent pas. L'interdiction a pu être partielle : la pièce a pu être supprimée ou
  remplacée pendant qu'elle restait permise ;
- `emptied_before_refusal` : son texte a pu disparaître avant ce refus, donc peut-être parce que la pièce a été
  supprimée. Le doute l'exclut ; `emptied_in_doubt` dit « vidée entre … et … » (création et dernière écriture de la
  ligne vide : une ligne vidée sur place garde sa date de création, celle de la lecture).

Ces règles sont la copie de `app_private.robots_policies` (24 heures au plus, lue avec notre agent) : la commande ne
demande rien au site. Elles expliquent une permission quand une règle `Allow` l'emporte sur l'interdiction (les
images d'un dossier interdit, par exemple) ou qu'aucune interdiction ne vise l'adresse ; la pièce à
reprendre doit alors être interdite par ces mêmes règles, sinon elle est comptée dans `not_forbidden_by_stored_rules`.
`allowed_since_first_refusal` compte ces contrôles sans refus, une fois par adresse :

| Valeur                 | Ce que disent les règles gardées                                | Effet              |
| ---------------------- | --------------------------------------------------------------- | ------------------ |
| `allowed_by_exception` | une règle `Allow` l'emporte sur l'interdiction                  | n'exclut rien      |
| `outside_the_ban`      | aucune interdiction ne vise l'adresse                           | n'exclut rien      |
| `forbidden`            | adresse interdite : permise auparavant, ou refus non enregistré | `site_partly_open` |
| `rules_unknown`        | copie absente, trop ancienne ou lue avec un autre agent         | `site_partly_open` |

Une exception à `site_partly_open` : le texte est encore dans la dernière ligne écrite de la vente et les règles gardées
interdisent la pièce. Une suppression ou un remplacement constaté aurait réécrit cette ligne ou en aurait ajouté une.

Pour les contrôles `forbidden`, `allowed_while_forbidden` donne les jours des premiers refus (`first_refusals`) et des
contrôles (`checks`), le nombre à moins d'une heure d'un refus de la même vente (`near_a_refusal_of_the_sale`) et leur
issue (`outcomes`) : `received`, fichier reçu ; `failed`, autre échec enregistré ; `untraced`, issue absente du
manifeste.

`erased_refusals` compte à part les refus que le manifeste a perdus : jusqu'au 24/12/2026, une vente de plus de six
pièces n'y gardait que l'échec de son dernier lot. Un tel contrôle n'exclut rien et n'est pas dans les comptes
ci-dessus. Il faut toutes ces conditions : issue absente, à moins d'une heure d'un refus du même site dans la même
vente, vente de plus de six pièces, contrôle d'avant cette correction, pièce que les règles gardées interdisent.

`partly_open_texts` répartit les pièces exclues par `site_partly_open` : `emptied_after_last_allowed`, texte disparu
après le dernier contrôle `forbidden` ; `emptied_in_doubt`, peut-être avant ; `text_in_last_row`, texte présent mais
pièce que les règles n'interdisent plus ; `rules_unknown`. Même disparu après, un texte ne revient pas : une pièce
permise plus tard, supprimée, puis refusée ne garde au manifeste que son refus.

Si seul `rules_unknown` bloque, relancer le comptage après une collecte de la source, qui renouvelle la copie.

Motifs des ventes écartées en entier (`excluded_sales`) à connaître :

- `expired` : la vente a une date et elle est sortie du catalogue ; `undated_and_hidden` : sans date, et son annonce
  n'est plus affichée. C'est la règle de date du catalogue public (`sale_catalogue_projection_is_live`) ;
- `no_reading_recorded` : aucune lecture de pièce n'est enregistrée à l'adresse de la vente ;
- `empty_readings_since_refusal` : toutes ses lectures sont vides et créées après le premier refus : aucune lecture
  d'avant l'interdiction n'est enregistrée ;
- `empty_reading_before_refusal` : ses lectures sont vides, l'une d'avant le premier refus (ou refus sans date). Elle a
  pu contenir un texte, réécrit sur place depuis, ou n'en avoir jamais eu : la base ne le dit pas.

Le manifeste ne garde que le dernier contrôle de chaque pièce : si toutes les pièces d'un site ont fini par être
refusées, le comptage ne voit pas que l'interdiction a d'abord été partielle.

`other_texts`, au comptage seulement, cherche ailleurs le texte des pièces exclues par `emptied_before_refusal`,
`absent_from_last_reading` ou faute de lecture non vide de la vente. `apply` ne se sert d'aucune de ces deux sources, et
un texte retrouvé ne lève pas le doute sur la pièce : elle a pu être supprimée avant le refus.

- `older_rows` : toutes les lignes d'extraction de la vente, avec les mêmes contrôles de date et d'empreinte ;
- `collection_cache` : l'entrée la plus récente du cache de `data-pipeline.yml`, que le workflow restaure à part sans
  jamais en enregistrer. `restored` faux : aucun cache trouvé, ce n'est pas une erreur. Ses fichiers de plus de 14 jours
  sont retirés à chaque collecte.

Issues (`documents`) : `found`, texte daté d'avant le premier refus du site ; `date_unknown`, texte du cache sans date
enregistrée d'avant ce refus (`undated_files` donne les jours des fichiers, à titre indicatif) ;
`written_after_first_refusal`, ligne écrite depuis ; `incoherent_or_replaced` ; `absent`. `complete_sales` compte les
ventes dont toutes les pièces refusées sans texte seraient retrouvées. Dans `searched`, `not_searched` donne le motif des
pièces laissées de côté.

1. **Lire d'abord le robots.txt du site**, dans un navigateur : l'interdiction doit viser toutes les pièces, hors
   exceptions `Allow` comme les images. Si elle ne vise que certains dossiers de pièces, ne pas écrire.
2. **Compter** : lancer sans rien cocher. Le journal donne le nombre de ventes et de textes, les motifs d'exclusion
   (`excluded_sales`, `excluded_documents`), les ventes que l'écriture masquerait (`sales_to_quarantine`), les jours
   des lectures reprises (`last_readings`) et des premiers refus (`first_refusals`), et les appels payants que la
   collecte ferait ensuite (`later_paid_calls`) : `facts`, faits du modèle absents du cache durable ;
   `document_readings`, synthèses des pièces à refaire. Les lectures doivent toutes précéder les premiers refus.
   Que regarder au comptage : si l'une de ces valeurs n'est pas nulle, ne pas écrire les ventes concernées.

   | Valeur                     | Ce qu'elle signale                                      |
   | -------------------------- | ------------------------------------------------------- |
   | `read_after_first_refusal` | pièce lue après le premier refus du site                |
   | `site_partly_open`         | permission que les règles gardées n'expliquent pas      |
   | `undated_refusal`          | refus sans date : rien ne situe la disparition du texte |
   | `file_replaced`            | un autre fichier a été vu à la même adresse             |
   | `sales_to_quarantine`      | l'écriture masquerait la vente du catalogue             |

   Les quatre premières sont déjà exclues pièce par pièce. `sales_to_quarantine` ne l'est pas : `apply` écrirait aussi
   ces ventes, donc ne pas le cocher tant que cette valeur n'est pas nulle.

3. **Écrire** : `apply` coché, `confirm_target` = `production`, et `accept_paid_calls` au moins égal au total de
   `later_paid_calls`. L'écriture est refusée au-delà de 15 ventes ou si le nombre d'appels dépasse celui accepté.
   **Une seule vente en erreur (`errors`) bloque l'écriture de toutes** : relancer, puis chercher la cause.
   Dans `outcomes`, `quarantined` compte les ventes écrites mais masquées du catalogue, et `discarded` celles que
   l'écriture a écartées sans rien enregistrer.
4. **Contrôler tout de suite** : relancer sans rien cocher ; `sales_to_restore` doit être à 0. Le retour arrière n'est
   utilisable que jusqu'à la passe suivante de la file de relecture.
5. **Supprimer la copie sous 7 jours** (voir « Copie de l'état d'avant »).

Après l'écriture, la pièce est dans `robots_refused_documents` avec `text_kept` vrai : la collecte garde son texte et
réexamine l'interdiction sept jours après le dernier contrôle. Les faits lus par règles dans le texte sont recalculés
tout de suite ; ceux du modèle reviennent du cache, sinon la file les relit. Une transaction par vente : après un
arrêt, relancer reprend les ventes restantes, sans effet sur celles déjà écrites.

**Copie de l'état d'avant.** Elle est dans `app_private.restored_document_texts_backup`, porte des données
personnelles et échappe à la purge des ventes. La supprimer dès le résultat vérifié, au plus tard 7 jours après
l'écriture ; la fin du journal rappelle la date (`reminder`) :

```sql
drop table app_private.restored_document_texts_backup;
```

**Retour arrière.** Utilisable seulement jusqu'à la passe suivante de la file de relecture, qui modifie la vente.
Écriture en base, décidée par le propriétaire. Seules reviennent les ventes restées exactement
telles que la reprise les a écrites (empreinte de la ligne, date de mise à jour comprise) : une vente modifiée depuis,
même par une réparation, n'est pas touchée, et une écriture interrompue avant son marquage non plus. Le dernier
résultat compte ces ventes laissées telles quelles. Seules les lectures de pièces (`pdf_text`) écrites par la reprise
sont retirées. Lancer ensuite le recalcul des ventes, qui refait les tables dérivées :

```sql
-- retour arriere : restored_document_texts_backup
begin;
set local time zone 'UTC';
create temp table restored_unchanged on commit drop as
select backup.*
  from app_private.restored_document_texts_backup backup
  join public.auction_sales sale on sale.source_url = backup.source_url
 where md5(to_jsonb(sale)::text) = backup.restored_sale_digest;
do $$
declare
  columns text;
begin
  select string_agg(quote_ident(column_name), ', ' order by ordinal_position) into columns
    from information_schema.columns
   where table_schema = 'public' and table_name = 'auction_sales'
     and is_generated = 'NEVER' and column_name not in ('id', 'updated_at');
  execute format(
    'update public.auction_sales sale set (%1$s) = (
       select %1$s from jsonb_populate_record(null::public.auction_sales, backup.sale_row)
     ), updated_at = now()
     from restored_unchanged backup where sale.source_url = backup.source_url',
    columns
  );
end
$$;
delete from public.auction_extractions extraction
 using restored_unchanged backup
 where extraction.id = any(backup.restored_extraction_ids)
   and extraction.provider = 'pdf_text'
   and not exists (
     select 1 from jsonb_array_elements(backup.extraction_rows) saved
      where (saved ->> 'id')::uuid = extraction.id
   );
update public.auction_extractions extraction
   set result = saved -> 'result', updated_at = (saved ->> 'updated_at')::timestamptz
  from restored_unchanged backup, jsonb_array_elements(backup.extraction_rows) saved
 where extraction.id = (saved ->> 'id')::uuid and extraction.id = any(backup.restored_extraction_ids);
select (select count(*) from app_private.restored_document_texts_backup)
     - (select count(*) from restored_unchanged) as ventes_laissees_telles_quelles;
commit;
```

**À retirer après usage** (outil à usage unique) :

- la table : `drop table app_private.restored_document_texts_backup;`
- `.github/workflows/restore-refused-document-texts.yml` ;
- `services/data-pipeline/src/restore_refused_texts.py` ;
- `services/data-pipeline/tests/test_restore_refused_texts.py` et `test_restore_refused_texts_postgres.py` ;
- dans `tests/test_workflow_security.py`, le bloc qui commence à `RESTORE_TEXTS_WORKFLOW` ;
- dans `src/pdf_enrichment.py`, le paramètre `download` de `enrich_sale_from_pdfs` et la classe `DocumentDownload` ;
- dans `src/pdf_recorded_texts.py`, `refusal_check_dates` et le paramètre `refused_at` (et leur appel) ;
- cette section du runbook.

## Interrupteur : nombre de processus de lecture en avance

Variable de dépôt GitHub `DOCUMENT_BACKLOG_PREFETCH_WORKERS` (Settings, Secrets and variables, Actions,
onglet Variables). Le workflow la lit à chaque exécution (`.github/workflows/data-pipeline.yml`), pour le
vidage manuel comme pour celui qui suit chaque passage de la file. Aucun commit n'est nécessaire.

| Valeur                       | Effet                                                                 |
| ---------------------------- | --------------------------------------------------------------------- |
| absente                      | 3 processus (défaut du workflow)                                      |
| `0`                          | lecture en avance coupée : une vente à la fois, sous le verrou        |
| `1` à `6`                    | ce nombre de processus                                                |
| plus de `6`                  | 6 (plafond de `src/document_prefetch.py`)                             |
| négative                     | 0                                                                     |
| non numérique (`off`, `non`) | **3** : la valeur est ignorée. Pour couper, écrire `0`, rien d'autre. |

`0` reste possible avec l'expression `${{ vars.DOCUMENT_BACKLOG_PREFETCH_WORKERS || '3' }}` : une
variable de dépôt est une chaîne, et `'0'` est une chaîne non vide, donc retenue telle quelle. Seules une
variable absente ou vide prennent le défaut. Le test
`test_the_workflow_takes_the_worker_count_from_a_repository_variable` vérifie l'expression.

Couper (exemple avec la CLI GitHub, droits d'administration du dépôt) :

```bash
gh variable set DOCUMENT_BACKLOG_PREFETCH_WORKERS --body 0
```

Chaque processus multiplie le délai par hôte (`PDF_HOST_MIN_DELAY_SECONDS`) par le nombre de processus.
Le rythme cumulé vers un même site ne dépend donc pas de ce réglage.

## Point connu : OCR orphelin après l'arrêt d'un processus de lecture en avance

Suivi ouvert le 14/11/2026 (état des lieux, D20), non corrigé. Une fois l'échéance du vidage passée,
`DocumentPrefetcher.close()` arrête les processus de lecture en avance encore vivants après
`STOP_GRACE_SECONDS` (10 s). Un `tesseract` lancé par l'un d'eux (`src/pdf_ocr.py`, `subprocess.run`) n'est
pas arrêté avec lui : le délai de `subprocess.run` est tenu par le processus arrêté. L'orphelin vit le temps
de l'OCR de sa page, et le runner GitHub tue les processus restants en fin de job.

Correction prévue : lancer `tesseract` avec `start_new_session=True` et arrêter son groupe de processus quand
le processus de lecture reçoit SIGTERM, ou lui faire recevoir la mort de son parent (`PR_SET_PDEATHSIG`, Linux).
Une demi-douzaine de tests simulent `subprocess.run` et seraient à reprendre.

## Retour à la normale

1. Supprimer la variable (`gh variable delete DOCUMENT_BACKLOG_PREFETCH_WORKERS`) ou la remettre à `3`.
2. Lancer un vidage manuel (`documents_backlog`, budget de 120 à 150 minutes) une fois la cause corrigée.
3. Une vente bloquée un jour par un échec est reprise d'elle-même le lendemain. La remettre en file plus
   tôt est une écriture en base : décision du propriétaire.

## Vérification

Sur le vidage manuel suivant (résumé d'étape) :

- `refused_checkpoints` à 0, ou des raisons comprises et suivies ;
- `partial_pass_share` sous 30 %, sans vente qui enchaîne des passes sans lire de pièce ;
- `sales_read` comparable à la référence : 43 ventes traitées en 150 minutes sans lecture en avance le
  05/11/2026. Avec 3 processus, le rendement attendu est supérieur, mais il reste à mesurer ;
- `prefetch.errors` faible, `prefetch.deferred_exhausted` limité aux longs rapports scannés ;
- l'alerte `pipeline.documents_backlog.low_yield` n'est pas rouverte.

## L'alerte `pipeline.documents_backlog.low_yield`

- **Règle** (`src/document_backlog_yield.py`, constantes `LOW_YIELD_*`) : seul un vidage de **plus de
  30 minutes**, attente du verrou du catalogue retranchée (`lock_wait_seconds`), est évalué. L'alerte est
  active si son débit est de **moins de 4 ventes lues par heure** (`sales_read_per_hour`, sur la durée
  évaluée), ou si **plus de 30 %** de ses passes sont partielles. Le seuil de débit vaut environ le quart
  de la référence saine du 05/11/2026 (43 ventes en 150 minutes, environ 17 par heure) : il signale un
  vidage qui tourne sans lire, pas un vidage simplement plus lent. Un vidage plus court, dont celui de
  8 minutes après chaque passage de la file, ne touche pas l'alerte, pas plus qu'un vidage arrêté faute
  d'avoir obtenu le verrou (`stop_reason` = `catalogue_lock`). Ces seuils (revue de code du 08/11/2026)
  restent à recalibrer sur les premiers vidages mesurés.
- **Enregistrement** : en fin de vidage, `app_private.sync_documents_backlog_low_yield_alert` (migration
  `20261111131500`), qui passe par le mécanisme commun `app_private.sync_operational_alert`. Tant que la
  migration n'est pas appliquée, le journal dit `is not deployed yet` et le vidage se termine normalement.
- **Détail** : `select details from public.operational_alerts where alert_key =
'pipeline.documents_backlog.low_yield';` (bilan chiffré, durée évaluée et débit,
  `reasons` : `low_read_rate`, `partial_passes`, et seuils).
- **Fermeture** : un vidage long sain marque la condition levée. L'alerte se ferme au premier vidage long
  évalué au moins deux heures plus tard (hystérésis commune). Les vidages longs étant manuels, la
  fermeture peut se faire attendre. La fermer à la main est une écriture en base, décidée par le
  propriétaire.

## Retour arrière

- **Lecture en avance** : variable à `0` (voir « Interrupteur »). C'est le retour arrière immédiat, sans
  déploiement.
- **Pilotage par variable** : revenir au commit précédent du workflow remet la valeur écrite en dur.
- **Alerte** : `drop function app_private.sync_documents_backlog_low_yield_alert(boolean, jsonb,
timestamptz);` (migration du propriétaire). Le vidage note alors `is not deployed yet` et continue. Le bilan
  du résumé d'étape reste.
- **Correctifs de la série #413 à #430** : un `git revert` du commit concerné, après lecture de son
  message. #421 et #422 corrigent des pertes de lecture : ne pas les annuler sans remplacement.
- **Lot R6 du 11/11/2026** (plafond de relecture, tâches en attente, motif dans `last_error`) : un
  `git revert` du commit concerné. Aucune migration, aucune donnée à reprendre : une tâche en attente
  est une tâche `queued` ordinaire, reprise à son échéance par l'ancien code comme par le nouveau, et une
  tâche annulée `review_required` est réveillée par l'ancien vidage dès sa visite suivante.
