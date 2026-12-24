# Retirer une photo hébergée, ou toutes celles d'une source

Immojudis héberge une copie de la photo principale de chaque vente (test du 16/10/2026) : fichiers
WebP de 640 px et 1600 px dans le bucket public `sale-photos`, une ligne par photo dans
`public.sale_photos`. Ce runbook sert quand un titulaire de droits, une personne photographiée ou une
source demande que la copie disparaisse.

| Motif                              | Délai cible                                        |
| ---------------------------------- | -------------------------------------------------- |
| Droit d'auteur (titulaire ou site) | **72 heures** après réception de la demande        |
| RGPD (personne reconnaissable)     | **1 mois** au plus après réception (article 12 §3) |

Accuser réception tout de suite, noter la date de réception : c'est elle qui fait courir le délai.

## Ce qui existe

- `public.sale_photos` : `status` vaut `stored` (copie servie), `failed`, `gone`, `blocked` ou
  `withdrawn`. Seules les lignes `stored` sont lues par le site (`public.sale_photo_mirrors`). La ligne
  garde `sha256`, l'empreinte de l'original téléchargé.
- Une ligne `withdrawn` **empêche aussi la recopie** : le pipeline ne copie que les photos sans ligne
  (ou en échec récent). Supprimer la ligne autoriserait une nouvelle copie.
- Interrupteurs : variable de dépôt `PHOTO_MIRROR_ENABLED` (pipeline, `true` pour copier) et
  `NEXT_PUBLIC_PHOTO_MIRROR` (site, `on` pour afficher les copies). Ils arrêtent les copies et leur
  affichage, mais ne suppriment aucun fichier.
  - `PHOTO_MIRROR_ENABLED` à autre chose que `true` : plus aucun téléchargement ni copie, mais les
    retraits continuent (le pipeline les applique à chaque passage planifié, interrupteur éteint ou
    non : un retrait n'attend jamais la réactivation).
  - `NEXT_PUBLIC_PHOTO_MIRROR` est **intégrée au build** (préfixe `NEXT_PUBLIC_`) : changer sa valeur
    dans Vercel ne change rien tant que le site n'est pas **redéployé**. Pour couper l'affichage des
    copies, la vider (ou la mettre hors `on`) puis redéployer en production.
  - Même après le redéploiement, les pages en cache gardent les chemins des copies un moment : le
    cache des pages dure 300 s (5 minutes) et le navigateur des visiteurs 60 s. Compter donc environ
    6 minutes avant que plus personne ne reçoive l'ancien chemin.
  - Si le fichier a déjà disparu du bucket (retrait par la procédure ci-dessous), l'image copiée
    répond 404 et le site retombe sur l'URL de la source (lien direct) : pas d'image cassée, mais
    l'image de la source reste affichée (voir le paragraphe suivant).
- `public.sale_photo_mirrors` ne renvoie une copie que si sa vente est au catalogue public : une
  vente mise en quarantaine, terminée ou périmée cesse d'être servie (au plus 5 minutes après, cache
  compris), sans attendre sa purge.
- Les fichiers sont supprimés par `/api/cron/sale-retention` (toutes les 5 minutes), qui vide la file
  `public.sale_retention_storage_queue` avec l'API Storage. Le bucket doit figurer dans la liste
  blanche de `src/lib/sale-retention.ts` (`sale-photos` y est ; sans cela le cron s'arrête sur
  « Unexpected retention bucket » et ne vide plus aucun bucket).

Ce runbook retire **notre copie**. La fiche peut encore afficher l'image à partir de l'URL de la
source (lien direct). Si la demande vise aussi cet affichage, il faut en plus masquer l'image ou la
vente (procédure habituelle de retrait d'une annonce), ce que ce document ne fait pas.

## Caches : ce qu'un retrait n'efface pas tout de suite

Le pipeline dépose les fichiers avec `cache-control: max-age=31536000` (**1 an**, constante
`CACHE_CONTROL_SECONDS` de `photo_mirror.py`). Le nom d'un fichier contient l'empreinte de l'image
d'origine : une image nouvelle a toujours un nouveau nom, un fichier n'est jamais écrasé, donc rien
n'a besoin d'être revalidé. C'est un **compromis assumé** : un retrait reste effectif, parce que le
fichier est supprimé du bucket et que le site cesse de donner son chemin (ligne `withdrawn`, au plus
6 minutes plus tard), mais **un navigateur qui a déjà l'image peut la réafficher sans interroger le
serveur, jusqu'à 1 an**, pour qui a gardé un onglet ouvert, une page en cache ou l'adresse directe du
fichier. Ce qu'on peut promettre à un demandeur : plus aucun visiteur ne reçoit cette image depuis
le site après environ 6 minutes, et l'adresse du fichier répond 404 à tout navigateur qui la
demande. Ce qu'on ne peut pas promettre : effacer la copie locale d'un navigateur.

- **Seuls les fichiers déposés après ce changement ont 1 an** : `max-age` est fixé à l'envoi et les
  fichiers existants ne sont jamais renvoyés (`upsert` à `false`). Les plus anciens gardent 86 400 s
  (1 jour). Le cache de ces derniers s'épuise donc au plus tard un jour après un retrait.
- **CDN de Supabase** (doc « Smart CDN », vérifiée le 16/10/2026) : à la suppression ou à la
  modification d'un objet, le cache du CDN est invalidé automatiquement, en **60 secondes** au plus
  (le temps que l'information gagne tous les centres de données), copies transformées comprises.
  Mais le Smart CDN n'est activé automatiquement que **pour les projets Pro et au-delà** : sur une
  autre offre, rien n'indique que la suppression purge le CDN, qui peut alors garder le fichier
  jusqu'à l'expiration de son cache (1 an ici) ou son éviction. **À vérifier : l'offre du projet
  Supabase** (tableau de bord, Facturation), avant de s'appuyer sur cette purge.
- La doc de Supabase le dit aussi : même invalidé côté CDN, un navigateur ne rafraîchit pas son cache
  pour autant, et elle conseille, pour un objet qui pourrait être supprimé, une durée de cache
  navigateur plus courte (1 heure par défaut). Si un retrait doit être **immédiatement** visible
  jusque dans les navigateurs, il faut revenir à une durée courte : modifier
  `CACHE_CONTROL_SECONDS` (ne vaut que pour les nouveaux fichiers).
- Pour vérifier le 404 à l'étape 4 sans être trompé par un cache, ajouter à l'adresse une chaîne de
  requête inédite (`…/<chemin>?cacheNonce=1`, voir la doc Supabase) : le CDN la traite comme un
  nouvel objet et interroge l'origine.

## Retirer une photo

Les requêtes ci-dessous écrivent en production : elles se lancent à la main, dans l'éditeur SQL
Supabase (rôle `service_role`), par une personne habilitée. Jamais depuis un agent.

1. **Retrouver la photo.** Lecture seule :

   ```sql
   select p.id, p.sale_id, p.source_url, p.source_host, p.status, p.sha256, p.path_640, p.path_1600,
          (select count(*) from public.sale_photos o
            where o.id <> p.id and o.sale_id = p.sale_id and o.status = 'stored'
              and (o.path_640 in (p.path_640, p.path_1600) or o.path_1600 in (p.path_640, p.path_1600))
          ) as autres_copies_du_meme_fichier
   from public.sale_photos p
   where p.sale_id = '<sale_id>'            -- ou : p.source_url = '<url de la photo>'
   order by p.created_at;
   ```

   Une même photo publiée sous deux URL d'une vente donne **un seul fichier** (même vente, même
   empreinte), partagé par deux lignes. Si `autres_copies_du_meme_fichier` n'est pas 0 et que la
   demande vise l'image elle-même, retirer **toutes** les lignes qui la portent (filtrer par
   `sale_id` et `sha256` à l'étape 3) : sinon l'autre ligne continue de servir le fichier, qui
   reste en place.

2. **Garder la preuve minimale** (avant d'effacer quoi que ce soit), dans le registre des demandes
   de droits, **sans l'image** : empreinte `sha256`, identifiant de la vente, hôte de la source, date
   de réception de la demande, date du retrait, motif (droit d'auteur, RGPD, autre) et suite donnée.
   La ligne `sale_photos` garde `sha256` tant que la vente existe ; le registre garde la preuve
   après la purge de la vente.

3. **Retirer la copie.** Une seule transaction : la ligne passe en `withdrawn` (le site cesse de
   servir la copie dès cet instant), ses fichiers entrent dans la file de rétention et ses chemins
   sont effacés.

   ```sql
   begin;
   with target as (
     select id, path_640, path_1600
     from public.sale_photos
     where sale_id = '<sale_id>' and source_url = '<url de la photo>' and status = 'stored'
     for update
   ), queued as (
     -- Un fichier qu'une autre copie `stored` (hors de la sélection) utilise encore reste en place.
     insert into public.sale_retention_storage_queue (bucket, object_path)
     select distinct 'sale-photos', file.object_path
     from target, lateral (values (target.path_640), (target.path_1600)) as file(object_path)
     where file.object_path is not null
       and not exists (
         select 1 from public.sale_photos o
         where o.status = 'stored'
           and o.id not in (select id from target)
           and file.object_path in (o.path_640, o.path_1600)
       )
     on conflict (bucket, object_path) do nothing
   )
   update public.sale_photos photo
      set status = 'withdrawn', path_640 = null, path_1600 = null,
          bytes_640 = null, bytes_1600 = null, last_attempt_at = now()
     from target
    where photo.id = target.id;
   commit;
   ```

   Le pipeline fait la même chose tout seul à chaque passage planifié pour une source retirée du
   catalogue (voir plus bas), même quand `PHOTO_MIRROR_ENABLED` est éteint : pour une demande
   urgente, utiliser la requête ci-dessus sans attendre le passage suivant.

   **Aucune ligne `stored`, vente encore en base** : la copie est déjà partie (vente sortie du catalogue
   à sa date, voir « Ce qui part tout seul »), mais elle serait refaite si la vente revenait. Poser la
   ligne `withdrawn` qui l'empêche, pour la photo principale actuelle de la vente :

   ```sql
   insert into public.sale_photos (sale_id, source_url, source_host, status, last_attempt_at)
   select s.id, s.catalogue_thumbnail_url,
          lower(split_part(split_part(s.catalogue_thumbnail_url, '://', 2), '/', 1)), 'withdrawn', now()
     from public.auction_sales s
    where s.id = '<sale_id>' and s.catalogue_thumbnail_url is not null
   on conflict (sale_id, source_url) do update
      set status = 'withdrawn', last_attempt_at = now()
    where sale_photos.status <> 'stored'
   returning id, source_url, status;
   ```

   Elle doit renvoyer une ligne, et `source_url` doit être la photo visée par la demande. La ligne
   bloque cette adresse, pas l'image : si la source la republie sous une autre adresse, elle sera
   copiée. Revérifier la vente si elle revient au catalogue.

4. **Vérifier.** Attendre le passage du cron (5 minutes), puis :
   - `select count(*) from public.sale_retention_storage_queue where bucket = 'sale-photos';`
     revient à 0 (sinon lire le dernier appel de `/api/cron/sale-retention`) ;
   - l'ancienne URL publique `…/storage/v1/object/public/sale-photos/<chemin>` répond 404 (jusqu'à
     60 secondes après la suppression, le temps de la purge du CDN ; voir « Caches » plus haut pour
     la contourner et pour les navigateurs qui ont déjà l'image) ;
   - `select * from public.sale_photo_mirrors(array['<url de la photo>']);` ne renvoie rien.

5. **Répondre** au demandeur dans le délai cible, sans joindre l'image.

## Retirer toutes les photos d'une source

1. **Arrêter les nouvelles copies.** Au choix, du plus propre au plus brutal :
   - retirer la source du catalogue (`select public.set_catalogue_source_withdrawal('<source>', true, '<motif>')`,
     voir `services/data-pipeline/src/source_withdrawal.py`). Au début de chaque passage, le pipeline
     passe alors en `withdrawn` les copies de cette source et supprime leurs fichiers. Attention : il
     reconnaît les photos d'une source par `SOURCE_HOSTS` (aujourd'hui Licitor seulement) et par les
     ventes dont toutes les sources sont retirées ; pour une autre source, ajouter son hôte à
     `SOURCE_HOSTS` (modification de code) ou passer par la requête de l'étape 2 ;
   - ajouter l'hôte à `BLOCKED_HOSTS` dans `services/data-pipeline/src/photo_mirror.py` (modification
     de code : les photos de cet hôte prennent le statut `blocked` sans téléchargement) ;
   - repasser `PHOTO_MIRROR_ENABLED` à `false` (arrête toutes les sources ; les retraits
     continuent de s'appliquer).
2. **Retirer les copies déjà faites**, avec la requête de l'étape 3 ci-dessus en remplaçant le filtre
   du `where` de `target` par :

   ```sql
   where source_host in ('<hôte 1>', '<hôte 2>') and status = 'stored'
   ```

   (ou `source_host like '%.exemple.fr'` pour tous les sous-domaines). Les lignes en `failed` n'ont
   pas de fichier : les laisser.

   Les ventes sorties du catalogue à leur date n'ont plus de ligne `stored`. Pour que leurs photos ne
   soient pas recopiées si elles reviennent, lancer aussi la requête « Aucune ligne `stored` » de
   l'étape 3 ci-dessus, en remplaçant `s.id = '<sale_id>' and s.catalogue_thumbnail_url is not null` par :

   ```sql
   lower(split_part(split_part(s.catalogue_thumbnail_url, '://', 2), '/', 1)) in ('<hôte 1>', '<hôte 2>')
   ```

3. **Garder la preuve minimale** : une ligne par source dans le registre (hôte, date de la demande,
   date du retrait, motif, nombre de photos retirées).
4. **Vérifier** comme à l'étape 4 ci-dessus.

## Rétablir une photo

Si la demande était infondée ou si la source a donné son accord par écrit, supprimer la ligne
`withdrawn` autorise une nouvelle copie. Attention : la nouvelle copie retombe sur **le même chemin**
(`{sale_id}/{16 premiers caractères du sha256}-640.webp`, même empreinte) que l'ancienne. Si ce
chemin attend encore dans `public.sale_retention_storage_queue` (retrait fait par la requête de
l'étape 3, cron pas encore passé), le cron effacerait le fichier tout juste recopié.

1. **Lire le chemin à surveiller** :

   ```sql
   select id, sale_id, left(sha256, 16) as prefixe
   from public.sale_photos where id = '<id>' and status = 'withdrawn';
   ```

2. **Attendre que la file soit vide pour ce chemin** (le cron passe toutes les 5 minutes) :

   ```sql
   select object_path from public.sale_retention_storage_queue
   where bucket = 'sale-photos' and object_path like '<sale_id>/<prefixe>-%';
   ```

   Tant que cette requête renvoie une ligne, ne pas supprimer la ligne `withdrawn`. Si la file ne se
   vide pas, lire le dernier appel de `/api/cron/sale-retention` (voir « Vérifier » plus haut) plutôt
   que de la vider à la main : retirer une entrée au moment où le cron l'a déjà lue ne sauve pas le
   fichier.

3. **Supprimer la ligne** (aucun fichier n'y est attaché, donc rien n'entre dans la file) :

   ```sql
   delete from public.sale_photos where id = '<id>' and status = 'withdrawn';
   ```

   Le prochain passage du pipeline recopie la photo (interrupteur `PHOTO_MIRROR_ENABLED` à `true`).

Garde du pipeline : avant d'écrire une copie, il vérifie que ses deux chemins ne sont pas dans la file
de rétention. S'ils y sont encore, il **reporte** la photo au passage suivant (aucune ligne écrite,
aucun fichier envoyé) : oublier l'étape 2 retarde donc la copie sans jamais la faire effacer.

## Ce qui part tout seul

- Vente purgée : la ligne `sale_photos` part en cascade, un déclencheur place ses fichiers (un seul
  si l'original faisait 640 px ou moins) dans `sale_retention_storage_queue`, et le cron les supprime.
- Vente que le catalogue ne montre plus parce que sa date est passée ou qu'elle est reportée, mais
  gardée en base : `/api/cron/sale-retention` supprime ses lignes `stored` et leurs fichiers à son
  passage suivant (`public.retire_photos_of_past_sales`, 100 fichiers au plus par passage). Si elle
  revient au catalogue, le pipeline recopie sa photo. Les lignes `withdrawn` restent. Une vente
  masquée avant sa date (quarantaine, absence de la source, annulation) garde ses copies jusqu'à
  cette date.
- Photo principale changée : quand la `catalogue_thumbnail_url` d'une vente n'est plus l'URL d'une
  copie `stored`, chaque passage du pipeline (interrupteur allumé) supprime cette ligne, 300 au plus
  par passage ; ses fichiers entrent dans la file de rétention, sauf ceux qu'une autre copie de la
  vente utilise encore. Les lignes `withdrawn` ne sont jamais supprimées ainsi : elles empêchent la
  recopie.
- Fichier orphelin (copie interrompue) : le pipeline tente de le retirer lui-même ; sinon il se
  repère dans le bucket par un nom absent de `sale_photos.path_640` et `path_1600`.

## `sale_document_photos` : photos tirées des pièces jointes

Publication maintenue par décision du propriétaire du 08/11/2026, procès-verbaux d'huissier compris.
Les délais cibles et la preuve minimale sont ceux des sections précédentes.

### Ce qui existe

- `services/data-pipeline/src/pdf_photos.py` lit les pièces jointes PDF des ventes au catalogue dont
  le type est `pv_huissier`, `cahier_conditions_vente`, `proces_verbal` ou `conditions_vente` (jamais
  les diagnostics). Il en extrait les photos du bien, **12 au plus par vente**, ré-encodées en WebP
  640 px et 1600 px dans le bucket public `sale-photos`, sous `documents/{sale_id}/`. Les fichiers
  ont le même `cache-control` d'un an que les copies de `sale_photos` (voir « Caches » plus haut).
- `public.sale_document_photos` : une ligne par photo (`status` vaut `stored` ou `withdrawn`), avec
  `document_url`, `image_sha256`, `page_number`, `position`, `path_640`, `path_1600` et `public_url`.
  La galerie ne lit que les lignes `stored` (`app_private.sale_document_photo_media`) : une ligne
  passée en `withdrawn` n'est plus servie, au cache des pages près (environ 6 minutes).
- `public.sale_document_photo_scans` : une ligne par pièce jointe examinée. Un document n'est relu
  que s'il n'a pas de ligne, ou si sa ligne est `failed` avec des essais restants. Une ligne
  `withdrawn` empêche donc toute relecture du document.
- Le passage est une étape du lanceur automatique, après la file d'enrichissement
  (`autonomous_runner.py`). Variable de dépôt `PDF_PHOTOS_ENABLED` : allumée par défaut ; à `false`,
  plus aucun document n'est lu, mais les retraits continuent.
- Au début de chaque passage, interrupteur éteint ou non, les lignes `withdrawn` sont supprimées (500
  au plus par passage). Le déclencheur `sale_document_photos_enqueue_files_after_delete` met alors
  leurs fichiers dans `sale_retention_storage_queue`, sauf un fichier qu'une autre photo `stored` de
  la même vente utilise encore, et `/api/cron/sale-retention` les supprime.
- **Limite** : contrairement à `sale_photos`, la ligne `withdrawn` ne reste pas. Une fois qu'elle est
  supprimée, rien n'empêche la même image de revenir si un **autre** document de la même vente, pas
  encore lu, la contient. Après un retrait, revérifier la vente une semaine plus tard (étape 1).
  Pour un blocage durable par image, il faut modifier le code.

### Retirer une photo de document

Comme plus haut, les requêtes qui écrivent se lancent à la main, dans l'éditeur SQL Supabase (rôle
`service_role`), par une personne habilitée. Jamais depuis un agent.

1. **Retrouver la photo.** Lecture seule. L'adresse de l'image contient l'identifiant de la vente
   (`…/sale-photos/documents/<sale_id>/<empreinte>-1600.webp`) :

   ```sql
   select p.id, p.sale_id, p.document_url, d.document_type, d.label, p.page_number, p.position,
          p.status, p.image_sha256, p.path_640, p.path_1600, p.public_url
   from public.sale_document_photos p
   join public.auction_sales s on s.id = p.sale_id
   left join public.auction_documents d
     on d.source_url = s.source_url and d.document_url = p.document_url
   where p.sale_id = '<sale_id>'      -- ou : p.public_url = '<adresse de l image>'
   order by p.document_url, p.position;
   ```

2. **Garder la preuve minimale**, sans l'image : `image_sha256`, identifiant de la vente, hôte du
   document, date de réception de la demande, date du retrait, motif et suite donnée.

3. **Masquer la photo et bloquer la relecture du document.** Une seule transaction :

   ```sql
   begin;
   update public.sale_document_photos
      set status = 'withdrawn', updated_at = now()
    where sale_id = '<sale_id>' and id = '<id>' and status = 'stored';
   -- Le document n'est plus relu, même s'il était en échec avec des essais restants.
   update public.sale_document_photo_scans
      set status = 'withdrawn', reason = 'manual_withdrawal', updated_at = now()
    where sale_id = '<sale_id>' and document_url = '<document_url>';
   commit;
   ```

   Pour toutes les photos d'un document, remplacer `and id = '<id>'` par
   `and document_url = '<document_url>'` dans le premier `update`.

   **Aucune ligne trouvée à l'étape 1, vente encore en base** : les photos sont déjà parties (vente
   sortie du catalogue à sa date), mais les pièces seraient relues si la vente revenait. Bloquer
   **toutes** les pièces de la vente, car une autre pièce peut contenir la même image :

   ```sql
   insert into public.sale_document_photo_scans (sale_id, document_url, status, reason)
   select distinct s.id, d.document_url, 'withdrawn', 'manual_withdrawal'
     from public.auction_sales s
     join public.auction_documents d on d.source_url = s.source_url
    where s.id = '<sale_id>'
   on conflict (sale_id, document_url) do update
      set status = 'withdrawn', reason = 'manual_withdrawal', updated_at = now()
   returning document_url;
   ```

   Aucune photo de ces pièces ne reviendra. Une pièce ajoutée plus tard par la source serait lue :
   revérifier la vente si elle revient au catalogue. Les étapes 4 et 5 sont alors sans objet.

4. **Supprimer les fichiers.** Le prochain passage de l'étape s'en charge. Pour une demande urgente,
   ne pas l'attendre et supprimer la ligne : le déclencheur met ses fichiers en file.

   ```sql
   delete from public.sale_document_photos where id = '<id>' and status = 'withdrawn';
   ```

5. **Vérifier**, après le passage du cron (5 minutes) :
   - `select count(*) from public.sale_document_photos where id = '<id>';` renvoie 0 ;
   - `select object_path from public.sale_retention_storage_queue where bucket = 'sale-photos' and object_path like 'documents/<sale_id>/%';`
     ne renvoie plus rien (sinon, lire le dernier appel de `/api/cron/sale-retention`) ;
   - l'ancienne `public_url` répond 404 (voir « Caches » plus haut pour le CDN et les navigateurs) ;
   - `select app_private.sale_document_photo_media(null, '<sale_id>');` ne contient plus l'adresse.

6. **Répondre** au demandeur dans le délai cible, sans joindre l'image.

### Retirer les photos de documents d'une source

- `select public.set_catalogue_source_withdrawal('<source>', true, '<motif>')` : à chaque passage,
  même interrupteur éteint, le pipeline supprime les photos des ventes dont toutes les sources sont
  retirées et celles dont le document est sur un hôte de la source retirée (`SOURCE_HOSTS` de
  `source_withdrawal.py`). Il passe aussi leurs documents en `withdrawn` dans
  `sale_document_photo_scans`, pour qu'ils ne soient plus relus.
- Pour un hôte absent de `SOURCE_HOSTS`, utiliser l'étape 3 en remplaçant, dans les deux `update`,
  le filtre par `split_part(split_part(document_url, '://', 2), '/', 1) = '<hôte>'` (en gardant
  `status = 'stored'` dans le premier), puis l'étape 4 avec le même filtre et `status = 'withdrawn'`.
  Pour les ventes dont les photos sont déjà parties, lancer aussi la requête « Aucune ligne trouvée »
  de l'étape 3, en remplaçant `s.id = '<sale_id>'` par
  `split_part(split_part(d.document_url, '://', 2), '/', 1) = '<hôte>'`.
- Pour arrêter toute nouvelle extraction : passer `PDF_PHOTOS_ENABLED` à `false`. Les photos déjà
  publiées restent en place.

### Ce qui part tout seul

- Vente purgée : ses photos partent en cascade et leurs fichiers entrent dans la file de rétention.
- Vente que le catalogue ne montre plus, sa date passée : même règle que pour `sale_photos`. L'examen
  `done` des documents concernés part avec les photos, pour qu'ils soient relus si la vente revient.
  Si un document ou une photo de document de la vente est `withdrawn`, les examens restent et ses photos de documents ne
  reviennent pas : un autre document pourrait contenir la photo retirée.
- Document retiré de l'annonce par la source : quand l'interrupteur est allumé, chaque passage
  supprime ses photos, 300 au plus par passage, ainsi que sa ligne d'examen. S'il réapparaît, il est
  relu.
