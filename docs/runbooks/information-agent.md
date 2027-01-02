# Agent d’information — guide d’exploitation

Mise à jour : 23 octobre 2026 (renvois et variables) ; 14 novembre 2026 (pilote, lot B) ; 27 novembre 2026 (publication automatique arbitrée par Claude Haiku, étape 6). Écran : **Admin › Agent IA** (`/admin/agent-ia`). État de production : l’envoi manuel est ouvert depuis le 2 novembre 2026 (`INFORMATION_AGENT_OUTBOUND_ENABLED=true`, constaté le 14/11), voir « Piloter le pilote » ; à revérifier avant de s’y fier.

## Règle d’exploitation

> Chaque e-mail est déclenché par un administrateur, fiche par fiche, après l’affichage de l’aperçu exact du message, **sauf** ceux du pilote automatique (lot 2, décision du propriétaire du 02/11/2026, qui remplace la décision du 14/10). Le pilote est le seul expéditeur automatisé ; il est **désactivé par défaut**, en simulation il n’envoie rien, et son mode réel est bloqué par le contrôle de préparation (voir « Pilote automatique »). Aucun cron, webhook, workflow ni déclencheur SQL autre que celui du pilote n’envoie de message. Une seule exception, portée par la même tâche et **fermée par défaut** : le remerciement à l’avocat qui a répondu (voir « Remerciement automatique »). Aucune relance. La lecture des réponses est automatique, et elle n’envoie rien.

## Parcours pour une fiche

1. **Inventaire.** À l’ouverture d’une fiche depuis la file, le serveur établit ce que la fiche contient déjà et ce qui manque (module `src/lib/information-agent-inventory.ts`). Il lit :
   - les champs de la vente (date, mise à prix, surfaces, occupation, pièces, visites, tribunal) ;
   - `source_blocks` de la vente et de chaque source fusionnée, dont `caracteristiques_bien` (pièces jointes, photos, surfaces, échéance, prix, désignation cadastrale) et `listing_completeness.source_property_features` ;
   - les pièces `auction_documents` de **toutes** les URL sources de la fiche (annonce principale, `source_urls`, observations) et la liste `source_blocks.documents` ;
   - les faits extraits des PDF par le pipeline (`pdf_occupancy_candidates`, `pdf_rooms_candidates`, `pdf_surface_candidates`…), `source_energy_diagnostics`, `cadastre_location`, `visit_contact`. Seuls le libellé de la pièce et la page sont repris, jamais l’extrait.

   Une valeur publiée par une source compte comme disponible : elle se vérifie dans la revue des faits, pas auprès du contact. Sont demandées les informations **absentes, contradictoires ou estimées**. Les éléments sans objet ne sont pas demandés (PV descriptif hors vente judiciaire ; surface, pièces et diagnostics d’un parking ; diagnostics d’un terrain). Si le cahier des conditions de vente est consultable, les modalités (garantie exigée pour enchérir, frais, délais) ne sont pas redemandées.

2. **Brouillon.** Le serveur choisit le contact référencé de la fiche (avocat, notaire, gestionnaire) s’il est unique et fiable ; sinon l’administrateur saisit l’adresse. Ne sont jamais proposées ni acceptées, quelle que soit leur origine : les adresses de juridiction (`@justice.fr`, `@*.justice.gouv.fr`), la messagerie RPVA des avocats (`@avocat-conseil.fr`), les adresses de l'Ordre, du barreau, du bâtonnier et des CARPA, et les adresses techniques (`noreply`, `dpo`, `rgpd`, `abuse`, `postmaster`…) (`src/lib/information-agent/excluded-addresses.ts`, miroir Python `information_sufficiency.py`, cas partagés `information_agent_contact_cases.json`). L'opposition est contrôlée avant de retenir une adresse : un professionnel opposé sous une autre adresse n'est ni proposé ni enregistré. Au plus deux questions, par priorité ; les pièces manquantes donnent une seule question, qui demande où et comment consulter le cahier des conditions de vente et ses annexes, dont les diagnostics, sans demander de transmission ni nommer le procès-verbal descriptif (relecture juridique-rgpd du 14/11/2026). L’inventaire est enregistré dans la mission (`metadata.inventory`) et affiché dans le panneau : « À obtenir » et « Déjà disponible ».

3. **Aperçu (obligatoire).** Le bouton « Afficher l’aperçu » (`POST /api/admin/information-agent/missions/preview`) rend l’e-mail exact (HTML et texte) sans rien écrire ni envoyer, et liste les motifs qui bloqueraient l’envoi :
   - contact opposé ou en rebond permanent ;
   - contact déjà sollicité dans les 30 derniers jours (toutes ventes), à cette adresse ou sous une autre adresse du même professionnel (clés d’identité), avec la date du dernier envoi et celle de la levée (exception après une réponse : voir « Délai après une réponse ») ; ce contrôle et le refus d’un second brouillon pour une vente déjà sollicitée à cette adresse s’appliquent dès la création du brouillon ;
   - vente relue : retirée, vendue ou supprimée, date annoncée passée, ou date ou mise à prix changées depuis le brouillon (régénérer le brouillon) ; vente que le site ne montre pas (quarantaine) : la demande n’est pas annulée et pourra partir si la vente réapparaît, tant que la purge des demandes jamais envoyées (21 jours) n’est pas passée. Contrôle refait juste avant l’envoi ;
   - message sans aucune question (aucune ligne commençant par « - ») ;
   - origine de l’adresse inconnue (adresse absente de l’annonce de cette vente et aucune page publique indiquée, ou source d'annuaire, de site ou d'autre annonce sans lien exact) ;
   - professionnel opposé sous une autre adresse (clé d'identité), adresse exclue (juridiction, RPVA, Ordre, CARPA, `noreply`, `dpo`, `rgpd`), page d'origine d'une adresse saisie exclue (réseau social, moteur de recherche, annuaire commercial, notaires.fr, annuaires des barreaux de Paris et de Marseille) ;
   - mention commerciale dans l'objet, le texte ou le message rendu (offre, compte, inscription, mise en avant, partenariat, mise en relation, prix d'Immojudis, tout lien hors politique de confidentialité, dépôt privé, opposition, plainte CNIL et page source de l'adresse) ;
   - envoi désactivé, restriction canari, configuration d’envoi, identité du responsable de traitement ou secret du lien d’opposition manquants.

   L’aperçu renvoie une empreinte HMAC du contenu exact et de l’administrateur. Seuls le jeton de l’adresse de réponse et le lien privé de dépôt sont illustratifs : ils sont attribués à l’envoi.

4. **Envoi manuel.** « Valider et envoyer » reste grisé tant que l’aperçu n’a pas été affiché pour la version finale ou qu’un contrôle échoue. Toute modification (destinataire, nom, objet, texte, page d’origine) invalide l’aperçu. Le serveur refuse un envoi sans empreinte valide (`approve_and_send` exige `approvalConfirmed: true` et `previewFingerprint`), revérifie l’opposition avant l’approbation, après l’approbation et juste avant l’appel au fournisseur ; le déclencheur `information_agent_missions_contact_guard` refuse aussi en base le passage en `sending`/`sent` d’un contact opposé. Un échec avant l’envoi laisse la mission en `failed` : on la reprend à la main, rien n’est rejoué automatiquement. Une fois le message accepté par Resend, la mission n’est plus jamais rétrogradée : si l’enregistrement qui suit échoue, elle reste `sent` avec l’identifiant Resend et un motif « enregistrement incomplet », et l’administrateur ne la renvoie pas. L’appel à Resend est limité à 15 secondes ; après une expiration, la reprise réutilise la même clé d’idempotence.

5. **Réponses.** Trois canaux, tous rattachés au dossier de la vente avec leur provenance :
   - réponse à l’adresse `enquete+<jeton>@…` : webhook Resend signé, puis file traitée toutes les 2 minutes (`/api/cron/information-agent-inbound`, pg_cron) — **réception seulement**. Une réponse écrite à l’adresse d’expédition, donc sans jeton, est rattachée grâce à son expéditeur quand une seule enquête correspond (voir « Réponse sans jeton »). Un message sans dossier ouvert (jeton absent ou inconnu, dossier supprimé avec la vente, dossier clos, jetons multiples) n’est jamais ignoré en silence : il est conservé pour un administrateur (voir « Messages non rattachés » plus bas), son motif est journalisé (« Inbound email without an open case », sans adresse ni contenu) et une demande d’opposition d’un expéditeur authentifié est enregistrée sur son adresse ;
   - dépôt via le lien privé (`/contribuer/<mission>`) : note, liens, fichiers contrôlés (signature, taille, quota). La page rappelle les questions de l’email. Le quota est de 12 fichiers par dossier ; une réservation expirée sans validation est libérée (objet orphelin supprimé d’abord, 15 minutes après l’expiration du lien) avant toute nouvelle réservation ;
   - réponse reçue hors circuit (téléphone, courrier, autre adresse) : « Consigner une réponse reçue » sur une mission envoyée, enregistrée comme import manuel (expéditeur non vérifié).

   Une demande de ne plus être contacté vaut opposition globale sur chacun des trois canaux : « STOP » ou « Stop, merci » seul sur une ligne, « (merci de / veuillez / je vous demande de) ne plus me contacter, m’écrire, me solliciter, me relancer », « ne m’écrivez plus », « cessez vos envois », « je me désabonne », « je ne souhaite plus recevoir vos messages » ou « être contacté », « je m’oppose au traitement de mes données » (`information-agent-inbound/reply-intent.ts`). Une opposition de trop coûte moins qu’une opposition manquée. Les faits extraits deviennent des candidats `pending` ; la revue affiche leur provenance (e-mail, portail, import manuel, expéditeur différent du contact). Rien n’est publié sans décision humaine, sauf en mode « Automatique » de la publication automatique (surface, terrain, nombre de pièces du corps d’une réponse d’avocat ; étape 6, voir « Publication automatique arbitrée par Claude Haiku ») ; une pièce ou une photo exige en plus des droits « autorisés », une analyse terminée et le « caviardage vérifié ». Les faits acceptés alimentent `auction_fact_claims` (déclencheur `bridge_accepted_information_agent_fact_claim`).

## File de travail, préparation en deux étapes et suivi (lot 1, 02/11/2026)

- **File utile.** La « File d’enrichissement » (Admin › Agent IA) n’est plus la file de maturité du catalogue : la RPC `admin_information_agent_queue` filtre **avant** la pagination (vente en cours, hors quarantaine, date non passée, pas déjà sollicitée) et répartit en classes A (avocat ou cabinet, adresse dans l’annonce ou au registre interne), C (greffe du tribunal), B (adresse seulement dans un texte libre : « à confirmer ») et D (contact impossible). L’ordre est A, C puis B. Le SQL est un filtre sûr (sur-ensemble) ; la page affichée est revérifiée en TypeScript avec le résolveur du brouillon (`classifyInformationAgentSaleContacts`, greffe compris). Les fiches de classe D sont dans un bloc replié « Contact impossible (N) » avec le motif (téléphone seul, nom seul, rien) et l’action « Saisir une adresse trouvée sur une page publique » (flux manuel, page d’origine obligatoire). La file ne dépend plus d’`INFORMATION_AGENT_ADDRESS_SEARCH_ENABLED`. Une vente dont le dossier a rebondi redevient éligible pour un autre destinataire.
- **Préparer.** « Ouvrir le message » appelle `POST /api/admin/information-agent/missions/prepare` : brouillon (créé, ou retrouvé s’il est unique, modifiable et au gabarit publié courant) **et** aperçu exact dans la même réponse. L’administrateur relit, coche « J’ai relu le message exact… », puis « Valider et envoyer » (`PATCH approve_and_send`, inchangé : empreinte d’aperçu, confirmation explicite). Plafond de **30 validations par administrateur et par jour de Paris** (`INFORMATION_AGENT_ADMIN_DAILY_APPROVAL_CAP`), contrôlé à l’aperçu (information) et **dans la fonction d’approbation** (`approve_information_agent_mission_admin`, verrou consultatif par administrateur : deux validations simultanées ne dépassent jamais le plafond).
- **Hygiène des adresses** (`address-hygiene.ts`, `address-deliverability.ts`) : longueurs (254 / 64 / 63), artefacts d’extraction (`mailto`, `%`, `..`, noms d’images), domaines réservés, domaine sans MX ni A/AAAA (NXDOMAIN ou « null MX » : bloquant ; SERVFAIL ou délai : non bloquant), cache DNS de 24 h en mémoire, **deux rebonds passagers en 30 jours : bloquant**. Aucune sonde SMTP, aucun service tiers. Interrupteur de secours `INFORMATION_AGENT_ADDRESS_CHECK=off`, **sans effet en production** (`VERCEL_ENV=production`) ; la suite de tests l’utilise. La résolution DNS est bornée : 2 s par requête, un essai, 4 s au total par domaine, une seule résolution pour des appels simultanés, un échec retenu 60 s. Adresses techniques exclues en plus : `abuse`, `postmaster`, `hostmaster`, `webmaster`, `root`, `mailer-daemon`, `spam`, `privacy`, `security`, `newsletter`, `unsubscribe` (miroir Python à jour). Limite connue : la fonction SQL `app_private.listing_has_contact_email` (règle du minimum d’annonce) n’a pas ces exclusions, volontairement (la modifier changerait les suppressions d’annonces vides).
- **Messageries grand public** (gmail, outlook, orange, free…) : listées dans `INFORMATION_AGENT_CONSUMER_MAIL_BRANDS`, réservées à la validation manuelle, sauf professionnel nommé (voir « Messageries grand public et pilote »).
- **Suivi de remise.** `email_send_log` (webhooks delivered, delayed, failed, bounced, complained) donne l’état de chaque message. Un rebond ou une plainte marque aussi le dossier et la mission (`metadata.delivery`). Trois alertes de santé s’ajoutent (`evaluate_information_agent_health`) : taux de rebond définitif ≥ 3 % sur 14 jours (au moins 10 envois ; critique à 5 %), plainte, message sans dossier en attente depuis plus de 24 h (que faire : « Alertes de remise et messages sans dossier », ci-dessous).
- **Indicateurs.** Le panneau « Suivi des envois et de la réception » donne, sur 30 jours, envoyés, remis, retardés, rebonds, plaintes, oppositions, réponses et délai de réponse, toujours avec l’effectif (« 1 sur 12 »).
- **Aller-retour de réception.** Prouvé par la sonde automatique du pilote, sans aucun geste (voir « Sonde automatique d’aller-retour »). Le bouton « J’ai vérifié l’aller-retour réel » reste un secours.

## Alertes de remise et messages sans dossier

Trois alertes de `evaluate_information_agent_health`, évaluées par la santé opérationnelle toutes les 30 minutes environ. Chacune se ferme seule deux heures après que sa condition est redevenue fausse. Les requêtes ci-dessous sont en lecture seule (éditeur SQL de Supabase) et n’affichent aucune adresse.

### `information_agent.delivery.bounce_rate` (avertissement, critique à 5 %)

Dans l’administration : « Trop d’adresses rejetées sur les envois de l’Agent IA » (lien vers Agent IA › Envois). Sur les 14 derniers jours, au moins 10 envois réels (hors essais et envois internes) et au moins 3 % de rebonds définitifs ; critique à partir de 5 %. Le détail donne `sent`, `permanent_bounces` et `percent`.

1. Lire le panneau « Suivi des envois et de la réception » (Agent IA › onglet Pilote) : rebonds et effectifs sur 30 jours.
2. Compter les envois des 14 derniers jours par état :
   ```sql
   select status, coalesce(bounce_type, '') as type_de_rebond, count(*)
   from public.email_send_log
   where category = 'agent'
     and mode not in ('test', 'internal')
     and created_at >= now() - interval '14 days'
   group by 1, 2
   order by 3 desc;
   ```
3. Une adresse en rebond définitif n’est plus jamais sollicitée : rien à faire pour elle. La question est la qualité des adresses retenues : relire, dans Agent IA › Envois, les derniers envois marqués « Rebond » (envoi « Manuel » ou « Pilote », vente, destinataire) avant de valider de nouveaux envois.
4. Pilote en mode réel : il s’arrête seul au-delà de ses propres seuils de rebonds (voir « Pilote automatique », « Arrêt automatique »). S’il tourne encore et que l’alerte est critique, cliquer « Arrêt d’urgence ».
5. Critique (5 % ou plus) : le propriétaire peut cesser de valider des envois manuels le temps de comprendre la cause.

Fermeture : quand le taux repasse sous 3 % sur 14 jours glissants (ou moins de 10 envois), puis deux heures.

### `information_agent.delivery.complaint` (critique)

Dans l’administration : « Plainte d’un destinataire de l’Agent IA (message signalé comme indésirable) » (lien vers Agent IA › Envois). Au moins une plainte sur les 14 derniers jours. Le détail donne `complaints`.

1. **Pilote d’abord** (onglet Pilote). En mode réel, le pilote ne s’arrête seul que sur les plaintes visant ses propres envois : une sur ses 100 premiers envois (motif `complaint`), puis 2 sur 14 jours (motif `complaints_14d`). Une plainte sur un envoi manuel ne l’arrête pas. Vérifier son état (« Vérifier qu’un arrêt est effectif ») ; s’il tourne encore, cliquer « Arrêt d’urgence ».
2. L’adresse qui s’est plainte est déjà en opposition : elle ne sera plus jamais sollicitée. Ne pas lui écrire.
3. Retrouver l’envoi concerné dans Agent IA › Envois (état de remise « Plainte ») et relire le message envoyé.
4. Plusieurs plaintes : le propriétaire peut couper l’envoi manuel le temps de comprendre (`INFORMATION_AGENT_OUTBOUND_ENABLED=false`, voir « `INFORMATION_AGENT_OUTBOUND_ENABLED` : l’envoi manuel de tout l’agent »).
5. Ne pas réarmer le pilote tant que la cause n’est pas comprise (« Réarmer après un arrêt automatique »).

Fermeture : l’alerte reste ouverte 14 jours après la dernière plainte (fenêtre glissante), puis deux heures. C’est normal.

### `information_agent.unrouted.pending` (avertissement)

Dans l’administration : « Messages reçus sans dossier, en attente de traitement » (lien vers Agent IA › Réponses). Au moins un message reçu à l’adresse de réponse, sans dossier ouvert, attend depuis plus de 24 heures. Le détail donne `count` et `oldest_at`.

1. Ouvrir Agent IA › onglet Réponses › « Messages non rattachés ».
2. Lire chaque message (motif, expéditeur, extrait). Un « STOP » y est déjà enregistré comme opposition.
3. Une information utile à une annonce se consigne sur l’enquête concernée, jamais en répondant depuis ce panneau.
4. Cliquer « Marquer comme traité ».

« Rattachement automatique impossible » (le fournisseur ne garde plus le message) ou « abandonné » (trop d’essais en échec) : lire l’extrait, ou demander un nouvel envoi à la main.

Fermeture : plus aucun message en attente depuis plus de 24 heures, puis deux heures.

### Réponse sans jeton

Un professionnel peut écrire à l’adresse d’expédition au lieu de répondre à `enquete+<jeton>@…`. Le message est rattaché (`information-agent-inbound/tokenless-reply.ts`) si **toutes** ces conditions sont réunies :

- aucun jeton dans les adresses (plusieurs jetons : non rattaché, comme avant) ;
- expéditeur authentifié (`pass`) ;
- son adresse exacte est celle d’**une seule** enquête envoyée avant la réception et encore ouverte. Une seconde enquête ouverte à la réception, même close depuis, rend le choix incertain : non rattaché, sauf jeton cité (ci-dessous) ;
- ce que le message cite de son dossier concorde. L’objet et le corps sont lus en entier, historique compris : une adresse `enquete+…@` ou une référence `IJ-…` d’un autre dossier empêche le rattachement (un dossier disparaît avec sa vente, l’unique enquête restante peut donc être celle d’une autre vente). Un jeton cité valide désigne son enquête parmi celles de cet expéditeur ;
- moins de 20 enquêtes envoyées à cette adresse (limite de lecture : au-delà, la liste peut être incomplète).

Une opposition explicite est enregistrée d’abord. L’exercice d’un autre droit (« je demande l’accès à mes données », « d’où tenez-vous mon adresse ? ») n’enregistre aucune opposition : la réponse n’est pas lue, elle attend une relecture (`possible_opposition`), et la personne doit recevoir une réponse dans le mois. Le libellé seul de notre lien, « Ne plus être contacté », peut venir de notre email cité : il ne compte qu’une fois le message rattaché et notre texte retiré ; non rattaché, le message attend une lecture humaine. Le message suit ensuite le circuit normal (pièces, lecture, relecture), avec `metadata.channel = email_without_token` ; la relecture et chaque information le signalent. **Rien n’en est publié sans un administrateur** : l’adresse prouve qui écrit, pas de quelle vente il parle. Il ne prouve pas non plus l’aller-retour, puisqu’il n’est pas passé par l’adresse à jeton.

**Reprise.** Chaque passage de `/api/cron/information-agent-inbound` relit les messages « pas de jeton », authentifiés et encore à traiter, qui n’ont pas été examinés (`recovery_status` nul), cinq au plus, par leur identifiant chez le fournisseur. `attached` : rattaché, sorti de la liste ; `not_attachable` : la règle ne s’applique pas ; `provider_unavailable` : message effacé chez le fournisseur, à traiter à la main ; `attempts_exhausted` : 24 essais en échec, à traiter à la main. Une panne passagère est réessayée après 10 minutes et fait échouer la tâche. Rejouer la reprise ne crée aucun doublon.

### Réponses en attente de relecture

`information_agent.review.waiting` (avertissement ; Agent IA › Réponses) : une réponse ou une information attend une décision depuis plus de 48 heures, ou sa vente a lieu dans moins de 5 jours, ou une lecture a été abandonnée après 10 essais. Le détail ne donne que des nombres : `replies`, `facts`, `waiting_over_48h`, `sale_within_5_days`, `abandoned_readings`, et `oldest_at`. Une réponse dont toutes les informations ont été décidées par un administrateur, sans pièce refusée ni autre motif de relecture, ne compte plus (`information_agent_replies_waiting_review`, seule définition, lue aussi par le résumé quotidien).

1. Ouvrir Agent IA › Réponses et traiter d’abord les ventes les plus proches.
2. Lecture abandonnée : lire le message, saisir l’information à la main, puis « Marquer comme traité ».

Fermeture : plus rien dans ces trois cas, puis deux heures.

## Pilote automatique (lot 2, 02/11/2026)

**État à la livraison : désactivé (`off`).** Depuis la livraison du 23/11/2026, `AUTOPILOT_LEGAL_MIN_PRIVACY_VERSION` (`autopilot-readiness.ts`) vaut `2026-11-23.2` (adresses Licitor décodées comprises) : le mode réel reste impossible tant que cette version de la politique de confidentialité n’est pas en vigueur, puis il dépend du contrôle de préparation et du bouton « Passer le pilote en mode réel » (bloc « Mise en service du mode réel » de l’onglet Pilote).

- **Périmètre.** Les destinataires dont l’adresse figure dans l’annonce de la vente (`source_kind = sale_listing`) et dont le type est ouvert ; **par défaut, l’avocat poursuivant seul** (voir « Types de destinataires »). Autres origines : le greffe du référentiel, si son type est ouvert (voir « Greffe écrit par le pilote »), et l’adresse d’un **avocat** que l’agent a retrouvée, si `allow_searched_addresses` est ouvert (voir « Adresses retrouvées par recherche »). Jamais : saisies d’administrateur, annuaires, messageries grand public sans professionnel nommé. Adresses Licitor décodées **incluses pour tous les types ouverts** (`contactRefusal`), avec l’accord écrit de Licitor (décision du propriétaire du 23/11/2026, politique de confidentialité 2026-11-23.2) : le réglage `allow_licitor_decoded` est activé ; il reste refermable depuis le panneau du pilote (motif journalisé), et les adresses décodées sont alors de nouveau exclues. L’adresse du cabinet poursuivant décodée sur Avoventes, avec l’accord écrit du site, ne dépend pas de ce réglage : elle passe tous les autres contrôles, et se coupe à la collecte (voir « Avoventes »). Aucune relance ; contenu = ce que `buildInformationRequestDraft` produit avec le gabarit publié, questions du catalogue fermé, aucun texte libre ni d’IA.
- **Types de destinataires** (`autopilot_recipient_types`, migration `20270105002500`, **à appliquer avant le code**). Six types ouvrables (`AUTOPILOT_RECIPIENT_TYPES`) : avocats, notaires, services de l’État, commissaires de justice, gestionnaires et organisateurs, greffes des tribunaux (`court_registry`). **Un contact au rôle non établi (`other`) ne s’ouvre pas** : rien ne dit qu’il est un professionnel ; le pilote l’écarte (`recipient_type_closed_other`) et il se contacte à la main, après relecture. Le type doit venir du rôle du contact : un « contact de l’annonce » que seule la vente désigne (vente notariale, cession, vente de l’AGRASC) n’est jamais écrit en automatique (`recipient_type_unknown`). Sans personne nommée, un destinataire autre qu’un avocat n’est écrit que si son adresse vient d’un champ fermé (champ de la vente, bloc de contact, adresse de `operator_contacts` chez un opérateur connu) : une étude de commissaires de justice citée dans un texte libre, ou au registre sans nom de personne, reste refusée (`identity_incomplete`), c’est voulu ; l’administrateur peut lui écrire. « Avocats » est toujours ouvert : pour tout arrêter, arrêter le pilote. Les autres se cochent un par un dans « Réglages du pilote » (motif journalisé), une fois leurs conditions réunies ; chaque décision ne porte que sur le type coché ou décoché, la base l’applique à sa liste du moment : un type que le pilote vient de retirer n’est pas rouvert par une décision sur un autre. L’écran dit ce qui manque, le serveur refuse sinon, et chaque passage les recontrôle, simulation comprise (`autopilotRecipientTypeGaps`) :
  - un texte propre à ce type existe, et son empreinte figure dans `INFORMATION_AGENT_AUTOPILOT_APPROVED_TEMPLATE` ;
  - la politique de confidentialité publiée décrit ces envois : `AUTOPILOT_RECIPIENT_TYPES_MIN_PRIVACY_VERSION` (`autopilot-readiness.ts`) porte le numéro de la première version qui le fait ;
  - pour les notaires, `INFORMATION_AGENT_NOTARY_SEND_ENABLED` est aussi à `true`.

  Une condition qui cesse d’être remplie écarte ce type seul : les avocats continuent. Le type est contrôlé au tri de la file, à l’examen et juste avant l’envoi : un type décoché entre le brouillon et l’envoi bloque l’envoi, et le passage continue avec le candidat suivant. Le journal compte les ventes d’un type fermé (`recipient_type_closed_<type>`) après les contrôles faits sur l’annonce, mais avant ceux qui demandent une lecture (article 14, brouillon d’administrateur, pauses) : c’est un maximum.

- **Messageries grand public et pilote.** Une adresse gmail, orange, free… n’est écrite en automatique que si la rubrique de contact de la vente (champ ou bloc avocat, bloc notaire, bloc de contact dont l’intitulé dit la profession, registre interne) donne le **nom d’une personne** et sa **profession** : avocat, notaire ou commissaire de justice (`autopilotNamedProfessional`). Jamais d’après un texte libre ou une recherche, ni pour une étude, un cabinet ou plusieurs associés sans personne désignée, ni pour un autre type (`consumer_domain`). Même règle au tri, à l’examen et à l’envoi. Un domaine grand public n’est pas une structure : les plafonds comptent par boîte, sans plafond ni espacement par domaine, et une opposition vaut pour l’adresse et l’identité, jamais pour le domaine.
- **Greffe écrit par le pilote** (type `court_registry`, **fermé par défaut**, mêmes conditions d’ouverture que les autres ; migrations `20270105002500` puis `20270105002800`, **à appliquer avant le code**). Seulement pour une vente au tribunal confirmée, sans aucun professionnel connu, même sans adresse (annonce ou registre : `autopilot-court-registry.ts`, relu juste avant l’envoi), à l’adresse du référentiel (`court_registry_contacts`). Les greffes passent en dernier, pour les places restantes. Plafonds : **un message par tribunal sur 7 jours glissants**, envois manuels compris, et 3 par jour ; la base les tient sous verrou (`guard_information_agent_mission_contact`). La règle des 7 jours vaut pour tous les envois, manuels ou automatiques (migration `20270105003420`). Le délai de l’article 14 ne s’applique pas (adresse de service d’une juridiction) ; plage d’envoi, oppositions, délai avant la vente, pauses, sonde et empreinte approuvée s’appliquent. La date de relevé est celle de l’import du référentiel (`imported_at`) : au-delà de 6 mois, `address_stale`, réimporter le fichier. Une réponse de greffe se relit toujours à la main ; « mauvais destinataire » ne retire que ce type.
- **Candidat** (`autopilot-rules.ts`, `autopilot-candidates.ts`) : classe A de la file, contact non ambigu, identité complète (avocat : nom et barreau ou ville ; autre type : personne, structure identifiée, ou boîte de service lue dans un champ structuré de la source), messagerie grand public seulement pour un professionnel nommé, MX valide, adresse relevée il y a au plus 6 mois, audience à 10 jours ou plus, au moins une lacune sur laquelle ce type peut être interrogé, aucun brouillon d’administrateur sur la vente (jamais annulé), identité non exclue, **article 14** (adresse collectée pour la première fois depuis au plus le délai, ou personne déjà informée ; voir « Première collecte » ci-dessous ; délai réglable de 1 à 90 jours, voir « Délai Article 14 du pilote », **30 jours au plus en mode réel** depuis la relecture juridique du 23/11/2026 (contrainte de la base, migration `20261209100200`, et contrôle de préparation `art14_live`) ; règle non désactivable depuis le lot B du 14/11/2026, à l’écran, côté serveur et en base : migration `20261119100810` ; « déjà informée » ne compte qu’un envoi **remis** (`metadata.delivery.status` `delivered`, écrit sur `email.delivered`, ou `complained`) ; sans état de remise, la personne n’est pas informée ; par l’identité, un envoi à une adresse `resend.dev` ou d’un domaine interne ne compte pas), pause après une réponse (voir « Délai après une réponse »), 6 mois après 2 envois sans réponse (un envoi compte une fois, même lu par son dossier et par sa mission). Depuis le lot B : une vente qui a déjà un **brouillon simulé en attente** n’est pas reprise (`simulated_draft_pending`, en simulation seulement), et le **délai de 30 jours par destinataire** (toutes ventes, même règle que la création d’un brouillon) s’applique dès la sélection (`recipient_cooldown`).
- **Première collecte d’une adresse** (article 14, migration `20270104230100`, **ordre : migration, index `auction_sales_contact_addresses_idx` par `npm run db:indexes:concurrent`, puis code** ; sans l’index, chaque recherche dépasserait le délai de l’API et serait coupée : le pilote ne retient alors aucun candidat, passage en erreur, rien d’envoyé ; **reprise** : relancer le workflow `apply-supabase-migrations.yml`, qui supprime un index invalide et le reconstruit ; toute modification de `information_agent_sale_addresses` impose `reindex index concurrently public.auction_sales_contact_addresses_idx`) : la plus ancienne date connue, toutes ventes confondues, parmi le registre, l’annuaire des avocats référencés et les ventes en base dont l’annonce cite l’adresse. Enregistrer l’adresse au registre ne la rajeunit pas. Date inconnue : aucun envoi automatique (`art14_unknown`). Le tri de la file lit la même date sans chercher dans les autres ventes ; l’examen et la revérification à l’envoi la lisent en entier (`information_agent_first_collected_at`). **Limite :** une adresse dont toutes les traces ont été supprimées (registre purgé, ventes supprimées), puis revue, est datée de son nouveau relevé ; une adresse retirée d’une annonce encore en base n’est plus datée par cette annonce.
- **Brouillons simulés en attente** (« Prêtes à valider ») : 10 au plus (`AUTOPILOT_MAX_PENDING_SIMULATED_DRAFTS`). En tête de chaque passage de simulation, les brouillons en attente sont relus comme à l’aperçu : celui dont la vente a changé depuis sa préparation (date, mise à prix, vente retirée ou passée) est annulé et compté `draft_stale`, **jamais** comme rejet de politique ; de même pour un brouillon réutilisé. Plafond encore atteint ensuite, **rotation** (décision du propriétaire du 26/11/2026, précisée à la relecture de la PR #574 ; simulation et passage à la demande seulement, le mode réel n’est pas concerné) : **au plus une fois par jour de Paris**, tant qu’aucun passage planifié n’a fait d’envoi simulé ce jour-là, le pilote annule lui-même ses brouillons simulés en attente les plus anciens (date de préparation), jamais envoyés, juste assez pour rendre **une** place, puis prépare un nouveau brouillon comme d’habitude. Le « déjà fait aujourd’hui » se lit dans le journal du pilote avec la même définition que les jours effectifs (`clean_simulation_days` de `information_agent_autopilot_stats`, migration `20261209100100`) : un évènement `would_send` d’un passage dont le `run` n’est pas marqué « à la main » ; les envois simulés d’un passage à la demande ne l’empêchent donc pas. Seuls les brouillons de l’administrateur d’exécution sont annulés : après un changement d’administrateur d’exécution, ceux de l’ancien restent dans la liste et sont à envoyer ou annuler à la main tant qu’ils tiennent le plafond. Chaque annulation est comptée `draft_rotated` et laisse au journal un évènement « Candidat écarté » avec la vente et la mission : c’est le pilote qui a annulé, pas un administrateur (la mission elle-même porte seulement le statut « annulée »). Un envoi simulé d’un passage planifié suffit pour que la journée compte ; la rotation n’est ni une anomalie ni une erreur de passage. Elle n’a pas lieu, et le passage garde le code `simulated_backlog` sans chercher de candidat, si elle a déjà servi ce jour-là, si aucun brouillon en attente n’appartient à l’administrateur d’exécution, ou si la relecture des brouillons en attente est incomplète (borne de temps d’un passage à la demande, plus de 20 brouillons en attente) ou en erreur. Une annulation de rotation impossible est une erreur du passage (`cancel_failed`, la journée ne compte pas) et arrête la rotation jusqu’au passage suivant. Pour garder un brouillon, l’envoyer avant qu’il ne devienne le plus ancien. **En mode réel**, chaque passage annule les brouillons simulés encore en attente de l’administrateur d’exécution (`simulated_draft_cancelled`) : ils ne retiennent plus leur vente.
- **Plafonds** (manuels inclus dans le total du jour ; minimum entre phase, réglage et `INFORMATION_AGENT_AUTOPILOT_DAILY_CAP`) : semaine 1 : 5 par jour, 3 par heure ; semaine 2 : 10 ; semaine 3 : 20 ; semaine 4 : 30 ; croisière 40 ; dur 20 par jour (`AUTOPILOT_HARD_DAY_CAP` : ces envois partagent le quota quotidien d’emails du site avec les alertes des clients) et 12 par heure. Par structure (cabinet, office notarial, service de l’État) : 1 par jour et 2 par 7 jours, 15 minutes entre deux envois vers le même domaine ; sur un domaine partagé par toute une profession (`notaires.fr`, `gouv.fr`), la structure est l’office (code CRPCEN) ou, sans code, la boîte, et le domaine partagé a en plus son plafond de 3 par jour (`AUTOPILOT_SHARED_DOMAIN_DAY_CAP`), voir « Destinataires lus dans l’annonce » ; par type de destinataire autre que l’avocat : 3 par jour (`AUTOPILOT_RECIPIENT_TYPE_DAY_CAP`), pris dans le total ; compte incomplet, aucun envoi à ces types ; par tribunal : 3 par jour ; intervalle aléatoire de 2 à 12 minutes. Plage : lundi au vendredi hors jours fériés, 9 h 30-11 h 30 et 14 h-16 h 30 (Paris). La phase suit la date du premier envoi automatique : chaque semaine terminée avec au moins un envoi fait monter d’une phase, sauf si les rebonds définitifs atteignent 3 % (au moins deux rebonds ; sous 34 envois, le taux se calcule avec les semaines précédentes, quatre au plus) ; la phase attend alors et la semaine suivante est jugée à son tour. Une semaine sans envoi est neutre : elle ne fait pas monter et ne compte pas parmi les semaines sans plainte. Une plainte compte dans la semaine de l’envoi visé, pas dans celle où elle arrive : elle ramène cette semaine-là à la semaine 1, et la montée ne reprend qu’après quatre semaines d’envois sans plainte, comptées depuis cet envoi. Une plainte tardive sur un envoi ancien peut donc laisser la phase au-dessus de la semaine 1. L’arrêt automatique compte aussi par envoi : une plainte sur l’un des 100 premiers envois automatiques tant que leur total ne dépasse pas 100, ensuite deux plaintes sur les envois des 14 derniers jours.
- **Arrêt automatique** (mode « off », alerte critique `information_agent.autopilot.auto_stop`, réactivation manuelle et journalisée) : 1 plainte sur les 100 premiers envois (puis 2 sur 14 jours) ; 3 rebonds définitifs sur les 30 premiers envois ou 3 % sur 100 envois mûrs ; 2 rejets de politique ou de contenu en 7 jours ; moins de 95 % remis sur 24 h (20 envois au moins) ; 6 % d’oppositions sur 14 jours (3 au moins) ; administrateur d’exécution rétrogradé ; réponse « mauvais destinataire » à un envoi fait à un avocat ; toute cause inconnue. **Causes techniques** (`api_errors`, 3 erreurs d’API consécutives hors 429 ; `unverified_send`, tout envoi « à vérifier » ; `email_failed`, échec de domaine ou de quota) : pause et reprise automatique, voir « Pause technique ». **Pause de 24 h** si 20 % des messages sont retardés. Avertissements à la moitié des seuils.
- **Adresses retrouvées par recherche** (`allow_searched_addresses`, **fermé par défaut**, migration `20270105003300` ; `autopilot-address-search.ts`). Ouvert, et si `INFORMATION_AGENT_ADDRESS_SEARCH_ENABLED=true`, chaque passage cherche, après ses envois, l’adresse de trois ventes au plus (60 s au plus) : vente sans aucune adresse, avocat poursuivant nommé, audience à 10 jours ou plus, au moins une question à poser, dans l’ordre de la file. Règles de la recherche : « Recherche automatique de l'adresse ». L’adresse trouvée va au registre interne avec son origine réelle (`other_listing`, `firm_website`) ; la vente entre alors en classe A et suit toutes les règles du pilote. Une vente cherchée ne l’est plus pendant 30 jours ; un site qui a refusé la lecture (`robots.txt`, blocage) n’est plus jamais rouvert. Mémoire et comptes : évènements `address_search` du journal (vente, code du résultat, empreinte des sites qui ont refusé ; ni nom, ni adresse). La recherche tourne aussi en mode simulation ; une panne de la recherche ne change rien aux envois. **Article 14** : une adresse du site date du jour de la recherche ; une adresse reprise d’une autre annonce garde la date de cette annonce, donc elle est souvent écartée (`art14_window_expired`).
- **Erreur sur une adresse retrouvée.** Un « mauvais destinataire » ou un rebond définitif sur un message du pilote à une adresse retrouvée ferme **ce seul réglage** : ni le pilote ni le type avocat ne s’arrêtent, et l’alerte critique `information_agent.autopilot.searched_addresses_closed` s’ouvre. Elle se ferme quand un administrateur ouvre ou ferme ce réglage ; pour le garder fermé, l’ouvrir puis le refermer. Avant de rouvrir, lire le dossier cité par le journal et la page d’origine. Le même dossier ne referme pas un réglage rouvert. Une plainte pour indésirable arrête toujours tout le pilote, et les seuils de rebonds comptent aussi ces messages.
- **Mauvais destinataire.** Une réponse d’un expéditeur authentifié qui dit « ce n’est pas moi », « je ne suis pas l’avocat (le notaire, le commissaire de justice, l’étude, le service, l’organisateur, le gestionnaire) de ce dossier », « cette vente ne nous concerne pas », « nous ne sommes pas chargés de cette vente », « notre service ne gère pas cette vente », « mauvais destinataire »…, au singulier ou au pluriel (`detectWrongRecipientSignal`) exclut du pilote pendant 24 mois l’identité **et l’adresse exacte**, avocat compris (validation manuelle seulement) et, si le message venait du pilote, l’arrête (`wrong_recipient`), sauf pour une adresse retrouvée par recherche (ci-dessus). Les deux sont contrôlées à la sélection et à l’envoi : la même adresse reste exclue sous un autre nom ou dans une autre ville. **Message envoyé à un autre type qu’un avocat** : seuls les types du dossier sont retirés du réglage, le pilote continue, et une alerte critique par type s’ouvre (`information_agent.autopilot.recipient_type_suspended.<type>`) ; elle se ferme quand un administrateur ouvre ou ferme **ce type** dans « Réglages du pilote » : pour le garder fermé, l’ouvrir puis le refermer (impossible tant qu’il lui manque une condition d’ouverture ; l’alerte reste alors ouverte). Un type inconnu arrête le pilote. L’arrêt ou le retrait précède l’évènement `wrong_recipient`, qui marque le signalement comme traité : un traitement interrompu est repris au rejeu, sans second arrêt ni seconde alerte. Un type déjà fermé est journalisé pour le dossier (`removed: false`), sans alerte : le rejeu de ce dossier ne referme pas un type rouvert depuis. Vocabulaire voisin (autre cabinet, confrère, « pas concerné » sans la vente, « plus en charge de ce dossier ») : relecture humaine, aucun arrêt ; une phrase nuancée (« pas directement », « mais… ») n’arrête rien non plus. Bouton « Mauvais destinataire » dans la revue des réponses, même effet. **Dossier du pilote, expéditeur non vérifié** (relecture sécurité de la PR #553) : un « mauvais destinataire » fort reçu par le jeton de réponse exclut 24 mois l’adresse destinataire du dossier (jamais celle de l’expéditeur), puis arrête le pilote ou retire le type du destinataire (motif `wrong_recipient_unverified`). L’identité de la personne n’est exclue qu’à la confirmation par un administrateur (bouton « Mauvais destinataire »). Un « STOP » non vérifié sur un dossier du pilote enregistre l’opposition de l’adresse destinataire du dossier (jamais celle de l’expéditeur). Sur un dossier manuel, rien ne change : relecture humaine.
- **Contrôle de préparation** (mode réel, à l’activation et à chaque passage) : environnement d’envoi ouvert et canari coupé ; secrets ; expéditeur sur le domaine de réception ; domaine Resend vérifié (lecture de `GET /domains`) ; aller-retour prouvé depuis moins de 30 jours (sonde automatique, réponse réelle ou attestation manuelle, voir « Sonde automatique d’aller-retour ») ; version de politique de confidentialité au moins égale à la constante ; règle de l’article 14 active avec un délai de 30 jours au plus ; AIPD attestée le 23/11/2026 ou après (heure de Paris) ; au moins 15 envois manuels réels avec taux propres (décision du propriétaire du 23/11/2026, au lieu de 30 ; destinataires distincts, hors adresses `resend.dev`, domaines internes et comptes administrateurs, migration `20261209100100`) ; au moins 7 jours de simulation sans anomalie (l’absence d’anomalie n’est exigée qu’à l’activation : en mode réel, ce sont les arrêts automatiques qui agissent), **dont 5 jours effectifs** (depuis le lot B : un jour compte s’il a au moins un envoi simulé par un passage planifié et aucun passage en erreur, `clean_simulation_days`, migration `20261119100820` ; les envois simulés d’un passage lancé à la main ne comptent pas ; une erreur de passage, planifié ou à la main, gâte sa journée sans remettre la simulation à zéro) ; aucune mission bloquée ; administrateur d’exécution toujours administrateur ; modèle de message publié identique au modèle approuvé pour l’envoi automatique (`INFORMATION_AGENT_AUTOPILOT_APPROVED_TEMPLATE`, audit du 24/11/2026). **Porte SQL** (défense en profondeur, `set_information_agent_autopilot_mode`, migration `20261209100300`) : en plus du verrou `live_allowed`, le passage en réel exige une session en double authentification (`aal2`, quel que soit l’interrupteur `admin_mfa_required`), l’AIPD du 23/11/2026 ou après, une preuve d’aller-retour de moins de 30 jours, 15 envois manuels réels sans plainte et avec moins de 3 % de rebonds définitifs, et 7 jours de simulation. Les seuils sont recopiés de `autopilot-readiness.ts` : les deux changent ensemble.
- **Sonde automatique d’aller-retour** (migration `20270101100000`). Avant le contrôle de préparation, en simulation comme en réel, un passage planifié envoie une sonde si la preuve la plus récente a plus de 7 jours : un message de l’expéditeur des demandes à `enquete+sonde-…@<domaine de réception>`, adresse signée (HMAC), valable 2 heures, à usage unique, une par 24 heures au plus. Le webhook réel la reçoit, vérifie signature, fraîcheur, expéditeur (le nôtre) et authentification (`pass`), puis inscrit la preuve (`information_agent_roundtrip_probes`, source `probe`). Une sonde envoyée ne prouve rien : seule sa réception compte. Elle ne crée ni dossier, ni mission, ni message non rattaché, et ne compte ni dans les plafonds ni dans les indicateurs (journal d’envoi en mode `internal`). Envoi de l’agent coupé ou canari : pas de sonde (`roundtrip_probe_outbound_closed` dans les journaux Vercel), et l’écran le dit. Une sonde de notre expéditeur dont la signature n’est plus reconnue (secret changé entre l’envoi et la réception) est ignorée et journalisée (`unrecognized_signature`). **Alerte critique `information_agent.roundtrip.missing`** : le contrôle automatique a échoué, la dernière sonde échue n’a rien prouvé. Le détail donne `reason` et son explication :
  - `not_received` : le webhook n’a rien reçu. Vérifier chez Resend que le domaine reçoit (enregistrement MX) et que le webhook est actif, puis les journaux Vercel de `/api/webhooks/resend/information-agent` ;
  - `send_failed` : l’envoi a échoué. Lire les journaux du pilote (`roundtrip_probe_error`) et l’état de Resend ;
  - `sender_not_authenticated` : reçue, mais l’authentification a échoué. Lire les verdicts `spf`, `dkim` et `dmarc` dans la ligne `roundtrip_probe` des journaux Vercel, puis vérifier les enregistrements DNS du domaine d’envoi ;
  - `sender_authentication_missing` : reçue, mais le fournisseur ne donne aucun verdict. Ce n’est pas une panne de réception ni de DNS : à voir avec le fournisseur. En attendant, une réponse réelle authentifiée ou l’attestation manuelle prouvent l’aller-retour ;
  - `sender_mismatch` : l’expéditeur reçu n’est pas `INFORMATION_AGENT_EMAIL_FROM` ;
  - `expired` : revenue après 2 heures. Attendre la sonde suivante ; une répétition se signale.

  Une sonde repart 24 heures après la précédente ; l’alerte se referme deux heures après une preuve plus récente, ou quand la dernière sonde a plus de 7 jours (envoi coupé volontairement).

- **Mode réel bloqué.** Alerte critique `information_agent.autopilot.blocked` : le mode réel est demandé, ni arrêté ni en pause, et chaque passage planifié est refusé avant tout envoi (`not_ready`, ou `roundtrip_proof_error` si la preuve est illisible), avec plus de 24 heures entre le premier et le dernier refus. Le détail donne `since` et, en clair, les contrôles en échec (`failed_checks`). Ouvrir l’onglet Pilote, dépliant « Conditions du mode réel », et suivre la phrase d’action de chaque contrôle « À faire ». Elle se referme seule deux heures après un passage qui franchit le contrôle, ou si le pilote est éteint, arrêté ou en pause.
- **Mode réel sans envoi.** Avertissement `information_agent.autopilot.warning.no_send` (`autopilot-no-send.ts`) : les passages planifiés examinent la file, mais le pilote n’a rien envoyé pendant deux jours ouvrés complets (fériés exclus), comptés depuis son dernier envoi, sa mise en mode réel ou la fin d’une pause. Le détail donne le dernier envoi et le premier motif d’écart du dernier passage (`main_reason`). Conduite : lire les trois premiers motifs dans l’onglet Pilote, puis la ligne du lexique ci-dessous ; un plafond, un type fermé ou un modèle non approuvé se règle, un manque de contacts dans les annonces non. Il se referme seul deux heures après le premier envoi, ou si le pilote est éteint, arrêté ou en pause. Aucun passage, ou passages tous refusés : ce sont les alertes `silent` et `blocked`.
- **De la vente à l’information publiée** (onglet Pilote). Ventes incomplètes à interroger et part dont l’annonce donne un contact (état du jour ; tri grossier de la file, le contrôle du contact en retient moins), puis demandes envoyées, remises, avec réponse, et informations publiées sur 30 jours, manuel compris ; enfin les trois premiers motifs d’écart du dernier passage planifié. Des nombres seulement.
- **Attestation de l’aller-retour** (secours, la sonde la remplace). Plus un simple clic : une réponse de test **reçue par le circuit réel** (jamais importée à la main, expéditeur authentifié et identique au destinataire, identifiant du fournisseur présent), routée vers un dossier **envoyé** de l’administrateur dont le destinataire est une adresse d’un **domaine interne** (liste blanche `information_agent_internal_domains`, `immojudis.com` par défaut, modifiable par la RPC journalisée `set_information_agent_internal_domain` ; jamais une messagerie grand public), doit exister dans les 24 dernières heures. Procédure : créer une demande à une adresse interne, y répondre, attendre qu’elle arrive en revue, puis cliquer sur « J’ai vérifié l’aller-retour réel ». Chaque attestation est inscrite (qui, quand) dans `information_agent_roundtrip_attestations`, en ajout seul. **Depuis le 23/11/2026 (migration `20261209100300`), une réponse réelle prouve aussi l’aller-retour**, sans clic : `public.information_agent_roundtrip_proof` retient la preuve la plus récente entre l’attestation, la trace durable (`information_agent_operations.inbound_roundtrip_proved_at` et `_case_id`, écrite par l’ingestion via `record_information_agent_roundtrip_reply_proof`, elle survit à la purge de la vente) et une réponse calculée à la volée (`information_agent_roundtrip_reply_proofs`, seule définition des conditions) : reçue par le vrai webhook (identifiant du fournisseur, `imported_manually` faux, file entrante), pas une réponse automatique (`auto_reply`), ni datée dans le futur, expéditeur authentifié (`sender_authentication.status = pass`) et identique au destinataire du dossier, rattachée automatiquement à un dossier envoyé, reçue après l’envoi. Aucun domaine interne n’est exigé pour ce chemin (l’expéditeur est un vrai tiers). Ne comptent jamais : un expéditeur non authentifié ou autre que le destinataire, une réponse consignée à la main, un message non routé, un dossier jamais envoyé. Le garde de `set_information_agent_autopilot_mode` et le contrôle de préparation lisent cette même fonction (moins de 30 jours) ; le passage en réel journalise la preuve retenue (`after_values.roundtrip_proof` : nature, date, dossier, jamais d’adresse) et l’écran du pilote la dit dans la ligne « Aller-retour ». Le bouton manuel reste en secours.
- **Verrous du lot 3.** Colonne `live_allowed` des réglages (faux par défaut) : tant qu'une migration du lot 3 ne la passe pas à vrai, même un appel direct de la RPC ne peut pas mettre le pilote en mode réel. Levé par la migration `20261209100900` (journalisée, mode inchangé), la dernière du lot : **DÉPLOIEMENT : appliquer les migrations AVANT le code**, la borne de l’article 14 (`20261209100200`) et la porte SQL (`20261209100300`) étant en place avant la levée du verrou. Le webhook de l’agent doit être abonné aussi à `email.delivered` et `email.failed` (`INFORMATION_AGENT_WEBHOOK_EVENTS`).
- **Échéance de l’aller-retour.** À chaque passage (simulation ou réel), une preuve la plus récente de plus de 25 jours ouvre l’avertissement `information_agent.autopilot.warning.roundtrip_expiry` ; il reste ouvert après l’expiration à 30 jours (mode réel alors bloqué, `not_ready`) et n’est renotifié qu’une fois par 24 heures. Une nouvelle preuve (sonde, réponse réelle ou attestation) le referme. Comme la sonde repart dès 7 jours, il signale que les sondes n’aboutissent plus depuis des semaines. Le journal, les attestations et les réglages ne s'écrivent que par les RPC (`service_role` n'a ni `delete` ni `update`, la purge est bornée à la date du jour, `truncate` bloqué). Un « @ » dans un motif est neutralisé dans le journal (l'arrêt d'urgence ne peut pas échouer) ; les motifs saisis refusent « @ ».
- **Revérification à l'envoi.** Juste avant le fournisseur (et avant l'approbation), l'envoi du pilote revérifie : pilote en mode réel, aucune autre origine que l'annonce ou, pour le type « greffes », le référentiel des tribunaux, ou pour l'avocat, réglage ouvert, l'adresse retrouvée par recherche (origine résolue et aucune autre origine enregistrée pour l'adresse et la vente), type de destinataire toujours ouvert, messagerie grand public (sous-domaines compris) d'un professionnel nommé seulement, aucune identité ni adresse exclue, pauses de 90 jours et de 6 mois, article 14, date de relevé présente. Le pilote n'est pas soumis au plafond de 30 validations des administrateurs (il a ses propres plafonds). Un brouillon du pilote validé à la main est réécrit `trigger = manual`.
- **Exécution.** `pg_cron` toutes les 10 minutes, aux minutes 3, 13, 23… 53 (`immojudis-information-agent-autopilot`), appel HTTP **seulement si le mode n’est pas « off »**, production seulement (`VERCEL_ENV=production`), bail `information-agent-autopilot` de 330 secondes (la route est coupée à 300). Simulation : brouillons et aperçus, événements `would_send`, aucun appel au fournisseur. Réel : `runAdminInformationAgentAction` (`approve_and_send`) avec `trigger: autopilot`, mode d’envoi `autopilot` dans le journal, trace (passage, empreinte du texte rendu pied compris, contrôles). Filet SQL : une mission marquée `trigger = autopilot` ne passe pas en `sending` si le pilote n’est pas en mode réel.
- **Réglages et journal.** Panneau « Pilote automatique » (Admin › Agent IA › onglet Pilote ; l’accueil de l’administration y mène par « Mettre le pilote en service » tant que le pilote n’est pas en mode réel). En haut : l’état, la ligne « Dernier passage planifié … · prochain passage : … » et l’arrêt d’urgence, toujours permis et toujours visible (bouton rouge, aussi en haut de chaque onglet). Puis, tant que le pilote n’est pas en mode réel, le bloc « Mise en service du mode réel », visible sans rien déplier, en trois étapes : 1. les conditions du contrôle de préparation, chacune « OK » ou « À faire » avec la phrase d’action à mener ; 2. l’attestation de l’AIPD (version pré-remplie, motif de l’attestation, confirmation) ; 3. le motif du changement et le bouton « Passer le pilote en mode réel » (confirmation). Le bouton grisé dit pourquoi (motif manquant, condition « À faire ») ; un refus du serveur, par exemple la double authentification, s’affiche dessous. Les boutons « Éteint » et « Simulation » suivent le bloc, avec le même motif. En mode réel, le bloc laisse place à « Pilote en mode réel » : motif, « Éteint », « Simulation » (retour en simulation) et le dépliant « Conditions du mode réel », où une condition redevenue « À faire » (aller-retour expiré) se voit. Plus bas : dépliant « Réglages du pilote » (plafond par jour, « Ouvrir » ou « Fermer les adresses Licitor décodées »), dépliant « Conformité » (délai de l’article 14 avec confirmation ; l’attestation de l’AIPD n’y est active qu’en mode réel, sinon elle est à l’étape 2). **Version de l’AIPD pré-remplie** : constante `AIPD_VERSION` de `AdminInformationAgentAutopilotPanel.tsx`, aujourd’hui `AIPD-AGENT-INFO-PILOTE v1.1` (AIPD du 23/11/2026, version 1.1, validée par le propriétaire, document conservé hors du dépôt dans son dossier) : **la changer à chaque nouvelle version de l’AIPD**. Journal en ajout seul (`information_agent_autopilot_events`, sans adresse, 5 ans, purge dédiée `purge_information_agent_autopilot` appelée par `runDataRetention`).
- **Interdits.** Les adresses, réponses et silences collectés ne servent jamais à la mise en avant payante, au classement d’avocats ni à la mise en relation.

## Piloter le pilote (lot B, 14/11/2026)

Tout se lit dans **Admin › Agent IA › onglet Pilote**. Les heures sont celles de Paris.

### Lire les « Derniers événements »

- **Où.** Le dépliant « Derniers événements » (les 20 derniers, du plus récent au plus ancien). Au-dessus des boutons, la ligne « Dernier passage planifié : … · prochain passage : … » donne l’heure du dernier passage de la tâche planifiée qui a travaillé (un passage lancé à la main n’y compte pas) et celle du prochain passage possible (toutes les 10 minutes, aux minutes 3, 13, 23… 53, dans la plage d’envoi).
- **Passage.** Un évènement par passage qui a travaillé : « 7 examinées, 2 préparées, 2 simulées, 0 envoyées · écartées : motif (n), … · en erreur : motif (n) ». Un passage hors plage, en pause, pilote éteint, hors production ou pendant qu’un autre passage tient le bail **ne laisse aucun évènement**.
- **Envoi simulé.** Un brouillon prêt, ajouté à « Prêtes à valider ».
- **Candidat écarté.** Un refus à l’aperçu ou au dernier contrôle avant l’envoi. **Seuls « rejet de politique à l’aperçu » et « rejet de contenu à l’aperçu » comptent pour l’arrêt automatique** (2 en 7 jours, comptés depuis la dernière réactivation). Les motifs « écartées » d’un passage ne comptent jamais.
- **Arrêt automatique, Pause technique, Reprise automatique, Arrêt d’urgence, Changement de mode, Réglages modifiés, AIPD attestée.** Avec le motif saisi ou le motif de l’arrêt, en clair.
- Un code inconnu de l’écran s’affiche « motif non répertorié (code) » : le signaler.

### Vérifier qu’un arrêt est effectif

Après « Arrêt d’urgence » ou un arrêt automatique :

1. Le panneau dit « État : Éteint » ; le bandeau dit « Éteint » ou « Arrêté automatiquement » ; « Arrêt d’urgence » est grisé.
2. La ligne dit « prochain passage : aucun (pilote éteint) » ou « aucun (arrêt automatique, réactivation manuelle) ».
3. Le journal commence par « Arrêt d’urgence » ou « Arrêt automatique ».
4. **Plus aucun appel** : en mode « off », la tâche pg_cron n’appelle plus l’application. Vingt minutes plus tard (deux créneaux), aucun nouvel évènement « Passage ». Un passage déjà commencé relit le mode avant chaque candidat et s’interrompt (`interrupted`).
5. Si l’écran affiche « Arrêt enregistré, état non relu », recharger la page avant toute autre action.

### Couper en urgence quand le site est indisponible

Le bouton « Arrêt d’urgence » passe par l’application : si le site ne répond plus (panne Vercel, déploiement cassé, connexion administrateur impossible), on coupe le pilote **directement en base**, dans l’éditeur SQL de Supabase (rôle propriétaire `postgres`). La RPC `stop_information_agent_autopilot` n’y est pas utilisable : elle exige `is_admin()`, donc un utilisateur connecté, absent de l’éditeur SQL.

1. **Couper l’appel planifié** (plus aucun passage, même si l’application revient) :
   `select cron.unschedule('immojudis-information-agent-autopilot');`
2. **Passer le mode à « off »** et le journaliser comme un arrêt d’urgence (acteur nul : le système), dans la même transaction :
   ```sql
   begin;
   select app_private.autopilot_log_event(
     'emergency_stop', null, 'stop',
     jsonb_build_object('mode', (select mode from public.information_agent_autopilot_settings where singleton)),
     jsonb_build_object('mode', 'off'),
     'Arrêt d''urgence en base : site indisponible', null, '{}'::jsonb
   );
   update public.information_agent_autopilot_settings
   set mode = 'off', simulation_started_at = null, updated_by = null, updated_at = statement_timestamp()
   where singleton;
   commit;
   ```
   Le mode « off » bloque aussi un passage déjà commencé : il relit le mode avant chaque candidat, et le filet SQL refuse le passage en `sending` d’une mission du pilote hors mode réel.
3. **Vérifier** : `select mode from public.information_agent_autopilot_settings;` rend `off`, et `select jobname from cron.job where jobname = 'immojudis-information-agent-autopilot';` ne rend aucune ligne.

**Remise en route**, une fois le site revenu et la cause comprise :

1. Recréer la tâche planifiée, à l’identique de la migration `20261110230000`, avec l’horaire de `20270104235900` (elle n’appelle l’application que si le mode n’est pas « off ») :
   `select cron.schedule('immojudis-information-agent-autopilot', '3-59/10 * * * *', 'select app_private.invoke_information_agent_autopilot_endpoint();');`
   Vérifier qu’il n’y a qu’une ligne : `select jobid, schedule, active from cron.job where jobname = 'immojudis-information-agent-autopilot';`
2. Réactiver **depuis l’écran** (onglet Pilote), jamais par SQL : motif saisi, puis « Simulation », comme dans « Réarmer après un arrêt automatique ». L’horloge des 7 jours de simulation repart de cet instant ; le passage en mode réel (« Passer le pilote en mode réel ») repasse par la porte SQL et le contrôle de préparation.

### Ouvrir les destinataires l’un après l’autre

Le workflow « Run a data repair » ouvre un réglage du pilote par lancement, dans cet ordre (fichier
`supabase/repairs/20270105100100_open_next_information_agent_step.sql`) :

1. ventes débloquées ou suivies d’abord (`prioritise_buyer_sales`) ;
2. services de l’État ;
3. organisateurs de vente ;
4. notaires ;
5. commissaires de justice ;
6. adresses retrouvées par recherche (`allow_searched_addresses` ; étape passée tant que la colonne n’existe pas) ;
7. greffes des tribunaux.

```bash
# Contrôle : état des étapes, prochaine étape, refus éventuel. Rien n’est écrit.
gh api -X POST repos/{owner}/{repo}/actions/workflows/run-data-repair.yml/dispatches \
  -f ref=main -f 'inputs[repair]=20270105100100_open_next_information_agent_step'

# Ouverture de la prochaine étape, et d’elle seule.
gh api -X POST repos/{owner}/{repo}/actions/workflows/run-data-repair.yml/dispatches \
  -f ref=main -f 'inputs[repair]=20270105100100_open_next_information_agent_step' \
  -f 'inputs[apply]=true' -f 'inputs[confirm_target]=production'
```

**Avant l’étape suivante**, dans l’onglet Pilote : le pilote est en mode réel, sans arrêt ni pause ; aucune alerte du pilote
n’est ouverte ; un passage a eu lieu depuis l’ouverture, et ses motifs d’écart ne montrent pas le type ouvert comme bloqué par
une condition manquante. Plusieurs étapes peuvent s’ouvrir le même jour : aucun délai n’est imposé.

Ouvrir un type ne suffit pas à envoyer : ses conditions (« Types de destinataires ») sont recontrôlées à chaque passage. Le
fichier refuse (P0001) si le pilote n’est pas en mode réel, est arrêté ou en pause, ou s’il a fermé lui-même un réglage : un
administrateur le rouvre alors à l’écran, motif à l’appui. Tant qu’il reste fermé, les étapes suivantes s’ouvrent à l’écran.

**Retour arrière** : décocher le réglage dans « Réglages du pilote », motif à l’appui. L’étape 1 n’a pas de case : la requête
est à la fin du fichier. Une étape refermée redevient la prochaine : ne pas relancer l’ouverture si elle doit rester fermée.

### Pause technique

Une cause technique met le pilote en pause sans changer son mode ni l’horloge de simulation (migration `20270105003000`, **à appliquer avant le code**). La liste fermée des causes est dans `halt_information_agent_autopilot` : `api_errors`, `email_failed`, `unverified_send`. Toute autre cause est un arrêt complet.

- **Pendant la pause**, aucun envoi du pilote. Le panneau dit « En pause jusqu’au …, reprise automatique si la panne est résolue » et la cause ; l’avertissement `information_agent.autopilot.warning.technical_pause` est ouvert par la tâche de santé. La tâche planifiée vérifie l’état toutes les 10 minutes, jour et nuit ; en mode réel, elle envoie la sonde d’aller-retour (une par 24 heures au plus).
- **Reprise** au plus tôt à 9 h 30 (Paris) le jour ouvré suivant, si aucun envoi n’est « à vérifier » ni bloqué et, en mode réel, si une sonde partie après la panne est revenue. Sinon, la date est repoussée d’une heure. Les causes d’arrêt complet sont relues avant chaque décision. Les erreurs d’API et les échecs d’envoi se recomptent depuis la reprise ; les autres compteurs gardent leur historique.
- **Arrêt complet** (alerte critique, réactivation manuelle) si la cause dure encore après 72 heures, si une autre cause apparaît, ou si une nouvelle cause technique survient moins de 7 jours après une reprise automatique.
- **Envoi « à vérifier »** : si l’email est parti, Resend l’annonce et la demande passe seule en « envoyée » (voir « Envoi « à vérifier » »). Sans cette annonce, le traiter pendant la pause permet la reprise automatique ; sinon le pilote s’arrête après 72 heures.
- **Un administrateur l’emporte toujours.** Un changement de mode ou un arrêt d’urgence efface la pause ; un arrêt n’est jamais levé automatiquement.

### Réarmer après un arrêt automatique

1. Lire le motif : avis rouge du panneau, alerte critique « Pilote de l’Agent IA arrêté automatiquement » de l’accueil.
2. Lire ce qui l’a précédé dans « Derniers événements ». Pour `policy_rejections` : chaque « Candidat écarté : rejet de politique à l’aperçu » porte l’identifiant de la vente dans le journal ; ouvrir la vente dans « À contacter », préparer le message et lire les motifs de blocage de l’aperçu. **Ne pas réarmer tant que la cause n’est pas comprise**, et corrigée si c’est un défaut.
3. Saisir un motif qui dit ce qui a été vérifié, puis « Simulation ». La réactivation est journalisée ; les rejets, les erreurs d’API et les échecs d’envoi se recomptent depuis elle. L’horloge des 7 jours de simulation repart de cet instant : un arrêt automatique la remet à zéro.
4. Au créneau suivant, vérifier que « Dernier passage planifié » avance et qu’aucun nouvel arrêt n’apparaît.

### Si aucun passage n’a lieu

En mode « Simulation », dans la plage d’envoi (lundi au vendredi hors jours fériés, 9 h 30-11 h 30 et 14 h-16 h 30), un évènement « Passage » paraît toutes les 10 minutes (de 9 h 33 à 11 h 23 et de 14 h 03 à 16 h 23), même plafond atteint (« écartées : plafond des brouillons simulés en attente atteint », et une fois par jour au plus « brouillon simulé le plus ancien annulé par le pilote… »). Quand l’alerte « Pilote de l’Agent IA muet » s’ouvre (40 minutes de plage ouverte cumulées sans passage planifié, point 4), ou que « Dernier passage planifié » ne bouge plus pendant la plage (un passage lancé à la main ne la fait pas avancer) :

1. **Panneau.** Mode « Simulation » ? Aucun avis de pause ni d’arrêt ? « Prochain passage » cohérent ?
2. **Passage en erreur.** Une erreur levée (base, API d’authentification indisponible : depuis le lot B, elle fait échouer le passage au lieu d’arrêter le pilote) ne laisse aucun évènement. Lire les journaux Vercel de `/api/cron/information-agent-autopilot` (lignes `information_agent.autopilot`) et, en lecture seule dans l’éditeur SQL : `select started_at, status, error_message from public.operational_job_runs where job_name = 'information-agent-autopilot' order by started_at desc limit 10;`.
3. **Appel jamais parti.** Tâche pg_cron `immojudis-information-agent-autopilot` : `select status, return_message, start_time from cron.job_run_details where jobid = (select jobid from cron.job where jobname = 'immojudis-information-agent-autopilot') order by start_time desc limit 5;`. Puis les secrets Vault `immojudis_operational_health_url` et `immojudis_operational_health_secret`, et `VERCEL_ENV=production` sur le déploiement.
4. **Alerte « Pilote de l’Agent IA muet ».** Elle s’ouvre (avertissement, e-mail d’exploitation, lien vers l’onglet Pilote) quand la garde du pilote le laisse travailler (mode autre que « off », ni pause ni arrêt automatique, plage ouverte) et que 40 minutes de plage ouverte se sont cumulées depuis le dernier passage planifié, nuits, pause de midi et jours fériés exclus (`information_agent.autopilot.silent`, évaluée par la santé opérationnelle toutes les 30 minutes : elle part au plus 30 minutes après ces 40 minutes). Hors plage, rien n’est écrit : elle reste ouverte la nuit et à midi, et un rappel part toutes les 24 heures. Elle ne se referme qu’après un passage planifié, ou quand le pilote est éteint, arrêté automatiquement ou en pause, et deux heures plus tard seulement. Un passage lancé à la main ne la fait pas taire et ne remplace pas la tâche planifiée : ses envois simulés ne font pas un jour effectif. La porte « 7 jours de simulation » compte toujours le temps écoulé : noter les plages sans passage dans le compte-rendu de la journée.

### `INFORMATION_AGENT_OUTBOUND_ENABLED` : l’envoi manuel de tout l’agent

- **État.** `true` en production depuis le 02/11/2026, sur décision du propriétaire : envois manuels, validés un par un. `INFORMATION_AGENT_OUTBOUND_CANARY_ONLY=false`. Constaté dans Vercel par le chef d’orchestre le 14/11.
- **Portée.** Cette variable ouvre l’envoi **manuel** de tout l’agent (« Valider et envoyer », pour tout destinataire admis), pas le pilote. En simulation, le pilote ne s’en sert pas : il ne fait que des aperçus. En mode réel, elle n’est qu’un des verrous du contrôle de préparation.
- **Couper en urgence.** La passer à `false` dans Vercel (cible Production), puis **redéployer la production** : la valeur ne s’applique qu’au déploiement suivant. Si le pilote tourne, cliquer en plus « Arrêt d’urgence ». Vérification : l’aperçu d’un brouillon affiche « Envoi de l’agent désactivé pendant la phase de validation. » et « Valider et envoyer » reste grisé.

### Lexique des codes

Les codes paraissent dans les journaux Vercel, dans le résumé rendu par la tâche planifiée et dans le journal du pilote (`skip_<code>`, `error_<code>`). L’écran les traduit ; liste complète et libellés : `AUTOPILOT_CODE_LABELS` (`src/lib/information-agent/autopilot-view.ts`), complétée par un test à chaque nouveau code.

| Codes                                                                                                                                      | Sens                                                                                                                                                                                                                                | Conduite                                                                                           |
| ------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `disabled`, `auto_stopped`, `paused`, `outside_window`, `not_production`, `busy`                                                           | Passage sauté : éteint, arrêté, en pause, hors plage, hors production, bail tenu                                                                                                                                                    | Rien, sauf durée anormale                                                                          |
| `not_ready`, `not_live`                                                                                                                    | Contrôle de préparation non satisfait ; pilote plus en mode réel                                                                                                                                                                    | Attendu tant que le mode réel est verrouillé                                                       |
| `on_demand_started`, `not_simulation`, `on_demand_cooldown`                                                                                | Passage de simulation lancé à la main : trace de début ; refusé hors Simulation ; déjà lancé il y a moins de 10 min                                                                                                                 | Rien ; réessayer après le délai                                                                    |
| `simulated_draft_pending`, `simulated_backlog`                                                                                             | Vente déjà simulée (simulation) ; plafond de 10 brouillons simulés en attente atteint (rotation déjà faite ce jour-là, ou impossible)                                                                                               | Rien ; voir « Brouillons simulés en attente »                                                      |
| `simulated_draft_cancelled`                                                                                                                | Brouillon de simulation annulé au passage en mode réel                                                                                                                                                                              | Rien                                                                                               |
| `roundtrip_probe_error` (journaux Vercel)                                                                                                  | Envoi de la sonde d’aller-retour impossible ; le passage continue                                                                                                                                                                   | Voir « Sonde automatique d’aller-retour »                                                          |
| `draft_rotated`                                                                                                                            | Plafond atteint : brouillon simulé le plus ancien annulé par le pilote pour rendre une place (une fois par jour au plus, simulation seulement)                                                                                      | Rien ; envoyer à temps ceux à garder                                                               |
| `recipient_cooldown`, `draft_refused`                                                                                                      | Destinataire sollicité il y a moins de 30 jours, sans réponse qui ramène ce délai ; brouillon refusé par les garde-fous                                                                                                             | Attendu après un envoi manuel                                                                      |
| `draft_stale`                                                                                                                              | Brouillon caduc (vente changée depuis sa préparation), annulé                                                                                                                                                                       | Rien : le passage suivant en prépare un neuf                                                       |
| `sale_hidden`                                                                                                                              | Vente que le site ne montre pas (quarantaine) : rien ne part. À l’aperçu, le brouillon reste. Au second contrôle, juste avant l’envoi, la demande passe « en échec » et le journal porte `send_refused` avec le motif `sale_hidden` | Rien : quand la vente revient, le pilote reprend le brouillon, ou en refait un neuf après un échec |
| `policy_rejected`, `content_rejected`                                                                                                      | Rejet de politique ou de contenu à l’aperçu : **compte pour l’arrêt**                                                                                                                                                               | Lire les blocages de l’aperçu (voir « Réarmer »)                                                   |
| `licitor_decoded_refused`, `sale_too_soon`, `sale_undated`, `notary_send_closed`, `consumer_domain`, `not_class_a`                         | Écartés par la file : Licitor fermé, vente à moins de 10 jours, vente sans date annoncée, vente notariale, messagerie grand public sans professionnel nommé, pas de contact unique                                                  | Rien                                                                                               |
| `searched_address_refused`                                                                                                                 | Adresse retrouvée par recherche, réglage fermé                                                                                                                                                                                      | Rien ; voir « Adresses retrouvées par recherche »                                                  |
| `searched_address_bounced`, `wrong_recipient` sur `close_searched_addresses`                                                               | Motifs de fermeture des adresses retrouvées par recherche                                                                                                                                                                           | Voir « Erreur sur une adresse retrouvée »                                                          |
| `recipient_type_closed_<type>`, `recipient_type_unknown`                                                                                   | Type de destinataire fermé au pilote, ou inconnu (`role_not_lawyer` dans les anciens journaux) ; `other` : rôle non établi, à contacter à la main                                                                                   | Rien ; voir « Types de destinataires »                                                             |
| `recipient_template_missing`, `recipient_template_not_approved`, `recipient_privacy_version`                                               | Type ouvert dont une condition n’est plus remplie : texte absent ou non approuvé, politique de confidentialité                                                                                                                      | Relire et approuver le texte, ou décocher le type                                                  |
| `court_registry_sale`, `court_registry_professional_known`, `court_registry_no_address`, `court_registry_refused`                          | Greffe écarté : vente ou tribunal non confirmé, professionnel connu, aucune adresse utilisable, origine et type discordants                                                                                                         | Rien                                                                                               |
| `court_registry_week_cap`                                                                                                                  | Ce tribunal a déjà reçu un message depuis moins de 7 jours, ou plafond du jour des greffes atteint en base                                                                                                                          | Rien                                                                                               |
| `draft_recipient_mismatch`                                                                                                                 | Brouillon créé pour un autre type que celui du candidat, annulé                                                                                                                                                                     | Une répétition se signale                                                                          |
| `template_not_approved`                                                                                                                    | Mode réel : modèle publié différent du modèle approuvé (`INFORMATION_AGENT_AUTOPILOT_APPROVED_TEMPLATE`)                                                                                                                            | Relire le modèle, puis l’approuver ou republier l’ancien                                           |
| `art14_window_expired`, `art14_unknown`                                                                                                    | Adresse collectée depuis plus que le délai de l’article 14, ou date inconnue                                                                                                                                                        | Rien : validation manuelle seulement                                                               |
| `opposition_check_failed`                                                                                                                  | Contrôle d’opposition impossible (panne passagère) : candidat écarté, journalisé                                                                                                                                                    | Une répétition se signale                                                                          |
| `opposed`, `address_excluded`, `identity_excluded`, `admin_draft_exists`, `reply_pause`, `silence_pause`, `no_unpublished_gap`             | Opposition ou rebond définitif, adresse exclue ou structure inconnue, identité exclue, brouillon d’administrateur, pauses, rien à demander                                                                                          | Rien                                                                                               |
| `cap_reached`, `hour_cap`, `interval`, `domain_cap`, `court_cap`, `structure_cap`, `recipient_type_cap`, `recipient_type_count_incomplete` | Plafonds (mode réel)                                                                                                                                                                                                                | Rien                                                                                               |
| `draft_error`, `cancel_failed`, `preview_error`, `mark_failed`, `stale_check_failed`, `run_errors`                                         | Erreurs du passage : alerte « Pilote de l’Agent IA : dernier passage en erreur »                                                                                                                                                    | Lire les journaux Vercel ; une répétition se signale                                               |
| `policy_rejections`, `acting_admin_invalid`, `wrong_recipient`, `complaint`                                                                | Motifs d’arrêt automatique                                                                                                                                                                                                          | Voir « Réarmer après un arrêt automatique »                                                        |
| `api_errors`, `unverified_send`, `email_failed`                                                                                            | Causes techniques : pause, puis reprise automatique                                                                                                                                                                                 | Voir « Pause technique »                                                                           |
| `technical_resumed`                                                                                                                        | Passage qui a levé une pause technique ; il n’envoie rien                                                                                                                                                                           | Rien                                                                                               |

## Avant d’appliquer les migrations du lot B (au plus tard le 16/11 à 9 h 30)

Trois migrations : `20261119100800` (marque « simulé » posée par la base), `20261119100810` (article 14 non
désactivable, délai de 1 à 90 jours, valeur par défaut 90), `20261119100820` (jours de simulation effectifs). Avant de les appliquer, en
lecture seule dans l’éditeur SQL :

1. **Lire la ligne de réglages.**
   `select mode, simulation_started_at, auto_stopped_at, allow_licitor_decoded, art14_rule_enabled, art14_max_age_days from public.information_agent_autopilot_settings;`
   `art14_rule_enabled` doit valoir `true` et `art14_max_age_days` être entre 1 et 90. Sinon, rétablir d’abord par l’écran (Conformité : « Rétablir la règle de l’article 14 », délai de 90 jours au plus, motif journalisé) : `20261119100810` refuse de s’appliquer tant que la ligne est hors bornes, sans rien modifier. La migration ne change pas la valeur enregistrée. Mesure du chef d’orchestre le 14/11 : règle active, 30 jours, `allow_licitor_decoded = true`.
2. **Compter les brouillons simulés en attente.**
   `select count(*) from public.information_agent_missions where status = 'draft' and metadata ->> 'trigger' = 'autopilot' and metadata ->> 'autopilot_simulated' = 'true';`
   Au-delà de 10, la simulation ne préparera rien avant qu’on en envoie ou en annule (après annulation automatique des brouillons caducs). Mesure du 14/11 : 0.
3. **Vérifier que la fonction de marque existe**, avant le passage du 16/11 à 9 h 30 si le code du lot B est déjà déployé :
   `select to_regprocedure('public.mark_information_agent_autopilot_simulated(uuid)') is not null;`
   Sans elle, chaque brouillon simulé finit en erreur `mark_failed` : aucun envoi simulé, alerte « dernier passage en erreur », et aucun jour effectif.

Après application, relire le panneau : « Conformité » doit dire « appliqué à chaque candidat, non désactivable » et le délai appliqué ; un délai enregistré de plus de 90 jours s’y affiche « enregistré : … jours, appliqué : 90 : à rétablir ». Puis, si le propriétaire le décide, passer le délai à 90 jours (section suivante).

### Délai Article 14 du pilote

**Délai Article 14 du pilote : 90 jours au plus, décision du propriétaire du 14/11/2026, contre l’avis de juridique-rgpd (art. 14.3.a RGPD : information au plus tard un mois après le relevé) ; risque accepté par le propriétaire.** Les lignes directrices WP260 vont dans le même sens que l’avis de juridique-rgpd. La base admet 1 à 90 jours (`20261119100810`, valeur par défaut de la colonne : 90), l’application aussi (`AUTOPILOT_ART14_MAX_DAYS`). La valeur enregistrée en production reste 30 tant qu’on ne la change pas. **Depuis la relecture juridique du 23/11/2026, ces 90 jours ne valent plus qu’en simulation** : en mode réel, la base refuse un délai de plus de 30 jours (contrainte `information_agent_autopilot_settings_art14_live_max_days`, migration `20261209100200`), et le contrôle de préparation le dit avant (`AUTOPILOT_ART14_LIVE_MAX_DAYS`).

Passer la valeur à 90 depuis l’écran, après le déploiement et la migration :

1. Admin › Agent IA › onglet Pilote : saisir un motif de 8 caractères au moins dans « Motif du changement » (étape 3 du bloc de mise en service, ou bloc « Pilote en mode réel ») (par exemple « Délai article 14 à 90 jours, décision du propriétaire du 14/11 »).
2. Ouvrir le dépliant « Conformité (article 14, AIPD) », saisir `90` dans « Délai en jours ».
3. Cliquer « Modifier le délai de l’article 14 », lire la confirmation (« … de 30 à 90 jours ? … »), puis confirmer.
4. Vérifier : « Conformité » affiche « délai d’information : 90 jours (réglable de 1 à 90) », et « Derniers événements » commence par « Réglages modifiés » avec le motif.

## Marche de la simulation (à partir du 16/11/2026)

Elle remplace la marche du compte-rendu `docs/equipe/2026-11-14-administration-et-pilote.md`.

0. **Lire l’état d’abord, sans rien cliquer.** Selon la base (mesure du 14/11), le pilote est en simulation depuis le 14/11 à 10:47 UTC (11 h 47 à Paris), et un réglage a été modifié à 10:45 UTC (11 h 45). Dans l’onglet Pilote :
   - « État : Simulation (aucun envoi) » : ne recliquer ni « Simulation » (refusé : « Le pilote est déjà dans ce mode ») ni « Éteint » (l’horloge des 7 jours repartirait de zéro) ;
   - « Derniers événements » : retrouver « Réglages modifiés » de 11 h 45 et « Changement de mode » de 11 h 47, avec leurs motifs. Si l’un ne vous dit rien, le noter et le signaler avant d’aller plus loin ;
   - « Réglages du pilote » : adresses Licitor décodées ouvertes ou fermées au pilote (décision du 14/11 : ouvertes) ;
   - « Prêtes à valider » : le nombre sur 10. Pour qu’un jour compte dans la porte du mode réel (5 jours effectifs), la simulation doit pouvoir préparer au moins un brouillon ce jour-là : depuis le 26/11/2026, plafond atteint, le pilote annule lui-même le plus ancien une fois par jour (`draft_rotated`) ; rien à traiter à la main, sauf envoyer ceux à garder et, après un changement d’administrateur d’exécution, les brouillons de l’ancien.
1. **Où sont les réglages.** Dans le dépliant « Réglages du pilote » du panneau, sous les compteurs ; l’article 14 dans « Conformité » ; l’AIPD à l’étape 2 de « Mise en service du mode réel », en haut de l’onglet (dans « Conformité » une fois en mode réel). L’onglet « Réglages » de l’Agent IA (gabarit, publication automatique) ne règle pas le pilote.
2. **Rien ne se passe avant le passage de 9 h 30.** Le pilote ne travaille que du lundi au vendredi, 9 h 30-11 h 30 et 14 h-16 h 30, jours fériés exclus : aucun passage n’a eu lieu le samedi 14 ni le dimanche 15. La ligne « prochain passage » le confirme.
3. **Les « À faire » de « Mise en service du mode réel » sont attendus.** Le contrôle de préparation porte sur le mode réel (verrou du lot 3, politique de confidentialité, AIPD, 15 envois manuels, 7 jours de simulation…) ; la simulation ne s’en sert pas.
4. **Lexique des codes** : voir « Piloter le pilote ». Les plus fréquents lundi : `licitor_decoded_refused`, `sale_too_soon`, `simulated_draft_pending`, `recipient_cooldown`, `simulated_backlog`.
5. **Après un arrêt `policy_rejections`** (« deux rejets de politique ou de contenu en 7 jours »), **ne pas réarmer** avant d’avoir lu les blocages : voir « Réarmer après un arrêt automatique ».
6. **Avant chaque envoi manuel, annuler les autres brouillons du pilote adressés au même avocat**, tant que le lot B (T1) n’est pas en production : ouvrir chaque vente de « Prêtes à valider » (le destinataire s’affiche dans l’éditeur), puis « Annuler la mission » pour chacune adressée au même avocat ou au même cabinet. Sans cela, l’aperçu de ces brouillons serait refusé (délai de 30 jours), et deux refus arrêteraient le pilote. Une fois le lot B en production, ces brouillons ne sont plus repris par le pilote : les annuler libère seulement le plafond de 10.
7. **Envois manuels** : un par un, comme décrit dans le compte-rendu du 14/11 (« Reprendre », aperçu, « J’ai relu le message exact », « Valider et envoyer »). En cas de doute : « Arrêt d’urgence ».

## Protocole de mesure du pilote (D16, 14/11/2026)

Défini avec `statisticien` avant le premier envoi : rien ne se décide sur un chiffre choisi après coup.

- **Indicateur principal.** Part des dossiers envoyés qui apportent **au moins une information acceptée dans les 14 jours** suivant l’envoi.
  - Numérateur : dossiers envoyés dont au moins une information tirée d’une réponse (e-mail, dépôt, réponse consignée) a été acceptée par un administrateur au plus 14 jours après l’envoi.
  - Dénominateur : tous les dossiers envoyés de la cohorte, remis ou non : un rebond n’a rien apporté.
  - Cohorte : semaine d’envoi (lundi-dimanche, heure de Paris). Elle se lit 14 jours après son dernier envoi, pas avant : les envois du 17 au 19/11 se lisent le 03/12 au plus tôt.
  - Toujours en quatre cases, jamais fondues : **pilote** (`trigger = autopilot`) ou **envoi manuel**, croisé avec **adresse Licitor décodée** ou **autre adresse**.
  - Indicateurs secondaires, même découpage : remis, réponse reçue, opposition, délai de réponse.
- **Ce que les effectifs permettent.**
  - Sur 1 à 3 envois, un taux ne dit rien : 0 réponse sur 3 laisse une borne haute de 56 % (intervalle de Wilson à 95 %).
  - Pour une précision de ±10 points, il faut environ 80 dossiers par case si la part est voisine de 30 % (près de 100 si elle est voisine de 50 %).
  - En deçà, on rapporte les effectifs et l’intervalle, sans conclusion.
- **Jamais un taux sans son effectif.** On écrit « 2 sur 7 (29 %, intervalle de 8 à 64 %) », jamais « 29 % ».
- **Requête.** Une requête agrégée, en lecture seule et sans adresse, est écrite et lancée après le premier envoi réel, puis chaque lundi, par `qualite-donnees` avec `statisticien`. Elle sert aussi au lot R8 du registre des pièces.

## Destinataires lus dans l’annonce : tous les contacts professionnels

Décision du propriétaire (11/11/2026) : l’outil ne contacte pas que des avocats, il contacte aussi les notaires et toute personne référencée sur la source ; une adresse générique suffit, quelqu’un de la structure saura transmettre. Ce lot ne fait que la première étape : **l’outil voit et sait utiliser les adresses déjà en base**. Il n’envoie rien de plus : la recherche d’adresse reste éteinte, le pilote automatique reste réservé à l’avocat poursuivant (`role_not_lawyer`) et verrouillé, la publication automatique reste verrouillée, et les envois aux notaires sont ouverts si `INFORMATION_AGENT_NOTARY_SEND_ENABLED` vaut `true` (voir plus bas).

- **Où est le code.** `contact-resolution.ts` (résolution pure des destinataires), `listing-contacts.ts` (blocs de contact de l’annonce et tables des rôles), `contact-structure.ts` (adresse générique, domaines, office, plafond), `opposition-keys.ts` (seule définition des clés d’opposition d’un destinataire), `listing-contact-keys.ts` (les mêmes clés pour un contact lu dans l’annonce), `recipient-questions.ts` et `recipient-templates.ts` (questions et texte par destinataire), `contacts.ts` (registre, oppositions, écritures), `dry-run.ts` (mesure à blanc).
- **Ce qui est lu.** En plus de `lawyer_contact`, des blocs cités, des descriptions et du registre interne, le résolveur lit `raw_payload.source_property_features` de la vente et de chaque observation fusionnée : `contact` (`name`, `email`), `manager` (`manager_name`, `email`, `direction_email`, `managers[]`, ancienne forme `contacts[]`), `lawyer` (`name`, `email`), `lawyer.notary` (`person`, `firm`, `email`) et `listing.office_crpcen`. Dans les blocs cités, la liste `operator_contacts` de la source `agrasc` est la seule liste de textes lue. Seuls ces champs sont recopiés dans l’instantané interne de la vente. L’origine enregistrée est l’annonce (`sale_listing`), avec la source et l’URL de l’annonce lue.
- **Rôle** (tables fermées `informationAgentListingBlockRole` et `informationAgentSaleFieldRole`). Cinq rôles établis : avocat, notaire, service de l’État (`organizer`, structure `state_service`), organisateur de la vente (`organizer`, structure `sale_organizer`), commissaire de justice (`commissaire_de_justice`, « huissier » compris) ; sinon « contact de l’annonce ». Le rôle vient de l’organisateur de la vente (`sale_procedure.organizer_type`, colonne puis `raw_payload`) **et de la source de l’annonce**, jamais du nom d’un champ libre :
  - vente notariale : le bloc `contact` et `lawyer_contact` sont « notaire » seulement si la source est `notaires` ; sinon « contact de l’annonce » ;
  - bloc fermé `lawyer.notary` : notaire d’une vente notariale ou sans organisateur déclaré ; dans une vente au tribunal, son adresse n’est retenue nulle part, sauf si le bloc avocat de la même annonce la porte aussi : elle est alors celle de l’avocat ;
  - source `agrasc`, hors vente notariale : `lawyer_contact`, `contact`, `manager` et `operator_contacts` sont l’organisateur de la vente. `operator_contacts` reprend toutes les adresses de la description libre de l’opérateur : seul le domaine d’un opérateur connu (`INFORMATION_AGENT_OPERATOR_MAIL_DOMAINS`, liste fermée) y établit un rôle, notaire en `notaires.fr`, organisateur sinon ; toute autre adresse est un contact de l’annonce, proposé à l’administrateur et jamais écrit en automatique. Une adresse que la description donne à un occupant, à une autre partie, à son conseil ou à un avocat est écartée ;
  - cession de l’État : le bloc `manager` et `lawyer_contact` sont « service de l’État » (rôle `organizer` au registre) seulement si la source est `cessions_etat` ;
  - avocat poursuivant : le bloc `lawyer` est l’avocat ; le bloc `contact` ne l’est que si son adresse est aussi celle de l’avocat ; `lawyer_contact` est l’avocat, sauf sur une source `notaires` ou `cessions_etat` (contact de l’annonce) ;
  - organisateur inconnu, absent ou hors liste : le rôle de la source (`notaires`, `cessions_etat`, `agrasc`) ; à défaut, `lawyer_contact` n’est « avocat » que si un bloc `lawyer` porte la même adresse ; sinon « contact de l’annonce ». Le pilote n’écrit qu’aux types de destinataires ouverts.
  - **Champ en texte libre** (organisation des visites, vendeur) : contact de l’annonce, confiance basse, jamais choisi seul, parce que l’adresse peut être celle d’une partie. Seule une profession (commissaire de justice, huissier, notaire, avocat) donne le rôle, si elle est la **dernière personne ou qualité nommée** avant l’adresse dans la même phrase ou, à défaut, écrite juste après elle. « L’avocat ou le propriétaire : x@… » écarte l’adresse ; « occupé par le propriétaire, s’adresser à l’avocat : x@… » donne l’avocat.
  - **Registre interne** : une ligne « avocat » dont le nom affiché porte une autre profession prend le rôle de ce nom ; si « avocat » y figure aussi, elle reste avocat. Les professions se lisent en mots entiers (« Lhuissier » et « Notari » sont des noms). Conseil d’une autre partie (« avocat de la partie saisie », « avocat du débiteur ») : jamais retenu. Mandataire, liquidateur, administrateur judiciaire ou syndic : rôle non établi, proposé à l’administrateur et jamais écrit en automatique ; de même « avocat des héritiers », « des époux X » ou « des indivisaires », qui peut être l’avocat poursuivant d’une licitation. Le nom de l’avocat de la vente (`lawyer_name`) se lit de la même façon pour l’adresse de `lawyer_contact` et du bloc avocat : conseil d’une autre partie, écartée partout dans l’annonce ; rôle non établi, contact de l’annonce. « Avocat de X » n’est établi que si X poursuit la vente ou vend (poursuivant, créancier saisissant, requérant, vendeur, syndicat des copropriétaires, liquidateur ou mandataire judiciaire, banque, caisse, crédit, fonds commun de titrisation) ; tout autre client (« avocat du preneur », « avocat de M. X ») laisse le rôle non établi. « Avocat du barreau de… », « de la cour », « de permanence » ne nomment pas de client. « Avocat du vendeur » reste avocat ici, parce que le vendeur d’une licitation est celui qui poursuit, mais pas dans un texte libre. La collecte Licitor applique la même règle à l’intitulé du bloc (`title_quality`, miroir de `informationAgentTitleQuality` ; cas communs : `professional_title_cases.json`).
  - **Personne qui suit la vente** (négociateur d’une étude sur `notaires`, responsable de la vente chez l’opérateur sur `agrasc`) : l’agent écrit d’abord à l’étude ou au service. La collecte (`named_person_contact.py`) ne relève cette personne que si la page déjà lue ne donne aucune autre adresse utilisable, et seulement dans le registre interne (`metadata.observation_channel = 'listing_named_person'`, rôle `notary` ou `organizer`, nom et adresse, pas de téléphone) ; un contact sans nom, un particulier désigné par une civilité sans profession ou une partie à la vente (vendeur, propriétaire, occupant…) est écarté. Le résolveur ne la lit (`namedPerson`) que si aucune autre adresse de la vente n’est retenue, même une adresse de confiance basse. Conservation, purge, opposition et date du premier relevé : celles de toute ligne `sale_listing` du registre (voir « Conservation de ces adresses »). Une fiche non relue depuis n’a pas encore cette adresse : elle arrive à la relecture suivante de son détail.
  - **Nom de l’avocat de la vente** (`lawyer_name`) : prêté à une adresse sans nom seulement si elle vient d’un champ fermé (champ de la vente, bloc avocat, registre), jamais d’un texte libre (`informationAgentContactName`). L’opposition de cet avocat reste contrôlée dans les deux cas (`listingContactOppositionKeys`).
  - **Conséquence à connaître :** une vente au tribunal dont la procédure ne déclare pas d’organisateur (`organizer_type` absent ou `unknown`, source `vench` par exemple) et dont l’annonce n’a pas de bloc `lawyer` donne maintenant « contact de l’annonce » au lieu d’« avocat ». C’est le sens sûr : le pilote ne lui écrit pas, l’administrateur voit le contact et décide. Le volume se mesure avec la mesure à blanc (`selectedByRole.source_contact`).
  - Sur une source `notaires` ou `cessions_etat`, un bloc cité, une description ou une ligne du registre ne donne jamais le rôle « avocat ». Organisateur non déclaré : la source vaut organisateur (`informationAgentImpliedOrganizerType`), l’adresse d’un « avocat » est refusée comme sur une vente notariale ou une cession déclarée (`role_not_sale_interlocutor`). Organisateur déclaré « avocat poursuivant » sur une telle source : l’adresse reste « contact de l’annonce », à confirmer par l’administrateur.
- **Jamais retenu** : un avocat publié dans une vente notariale ou une cession, un notaire cité dans une vente au tribunal, un gestionnaire hors cession, y compris quand l’adresse vient du registre interne (`role_not_sale_interlocutor`) ; une adresse accompagnée, avant ou juste après elle dans la même ligne ou la même phrase, d’une autre qualité (débiteur, syndic, conseil ou avocat d’une partie, partie saisie, liquidateur, mandataire ou administrateur judiciaire, créancier inscrit, propriétaire, locataire, occupant, vendeur, adjudicataire, gardien, concierge, héritier, époux, indivisaire : `not_sale_interlocutor`, liste fermée) ; « étude » seule ne vaut plus « notaire ».
- **Cessions de l’État.** `direction_email` est la boîte du service : lue d’abord, toujours retenue. Elle est générique quand elle porte un mot de boîte fonctionnelle au sens du pipeline (`INFORMATION_AGENT_STATE_FUNCTIONAL_MAILBOX_WORDS`, copie de `_FUNCTIONAL_MAILBOX_RE` dans `services/data-pipeline/src/sources/cessions_etat_page.py`, comparée mot pour mot par un test) ; sinon le pipeline a désigné une personne et l’adresse reste nominative. Le gestionnaire nommé (`manager_name`) se reconnaît par son nom normalisé (« DURAND Marie » et « Marie Durand ») ; ce n’est que si aucune personne ne porte ce nom que la première personne listée est le contact de la vente. L’adresse nominative d’une autre personne n’est jamais retenue, même répétée ailleurs (`nominative_other_person`).
- **Générique avant nominative.** Une adresse est générique si sa partie locale commence par un mot de `INFORMATION_AGENT_GENERIC_LOCAL_PARTS` (`contact`, `accueil`, `etude`, `office`, `cabinet`, `secretariat`, formes d’exercice, boîtes des services de l’État), ou si elle est **seule ou suivie de chiffres** pour un mot ambigu de `INFORMATION_AGENT_GENERIC_LOCAL_PARTS_ALONE` (`bureau`, `domaine`, `courrier`, `ventes`… : `bureau.martin@` est une personne). La préférence ne joue qu’entre des adresses que l’annonce donne **ensemble** pour un même interlocuteur (même bloc de contact, ou champ `lawyer_contact` quand les deux adresses partagent le même domaine propre ; `jean.dupont@cabinet-a` et `contact@cabinet-b` restent à départager par l’administrateur) : la générique passe devant la nominative, avec l’écart de 12 points qui la fait choisir seule. Un domaine commun ou une mention dans un texte libre ne donne ni rang ni rôle. Au registre interne, deux adresses relevées sur la même page sous le même intitulé viennent du même bloc : générique d’abord, sinon la seule qui porte le nom et le prénom du professionnel publié (`emailRecallsName`), sinon l’administrateur départage.
- **Nom incomplet.** Un avocat que son bloc nomme d’un seul mot (« Maître Exemple ») prend le nom publié par la vente (« Maître Jeanne Exemple ») si ce mot est le nom de famille et si la vente n’a qu’une annonce, celle d’où vient l’adresse (`completedInformationAgentName`). Une vente réunie garde le nom du bloc. Le nom complété ne fait qu’ajouter des clés d’opposition.
- **Questions et texte selon le destinataire.** Six types (`INFORMATION_AGENT_QUESTION_AUDIENCES`, seule liste). Avocat poursuivant (`lawyer`) : tout le catalogue. Notaire (`notary`) et service de l’État (`state_service`) : surface, pièces, occupation, visites, lieu de consultation du cahier des charges. Commissaire de justice (`judicial_officer`) : visites seulement. Organisateur (`sale_organizer`) : visites, conditions de la vente, surface, pièces. Rôle non établi (`other`) : visites, conditions de la vente. Rien d’autre, deux questions au plus. Le greffe a sa seule question, hors de ces listes. **Adresse saisie par l’administrateur sur une vente au tribunal**, absente de l’annonce : texte, questions et lien de dépôt de l’avocat ; si l’annonce la cite et que la résolution l’a écartée (propriétaire, occupant, autre partie), texte et questions du rôle non établi. Sinon, quand le rôle n’est pas établi (adresse saisie, contact de l’annonce), **l’organisateur de la vente décide**, et quand il n’est pas déclaré, la source de l’annonce : la liste du notaire, du service de l’État ou de l’organisateur s’applique par défaut sur une vente notariale, une cession ou une vente de l’AGRASC. Le destinataire retenu est enregistré (`metadata.question_audience`) et relu à l’aperçu et à l’envoi ; l’écran ne propose que les questions admises pour lui, et une question hors liste est refusée avec la liste de celles qui le sont. Un brouillon à un autre destinataire que l’avocat ou le greffe, enregistré sans la révision de son modèle (`metadata.recipient_template_revision`), est refusé : « Ce brouillon date d’avant une mise à jour : régénérez-le. » **Un brouillon sans ce champ (créé avant ce lot) est refusé à l’aperçu et à l’envoi : il faut le régénérer** avec le bouton « Régénérer le brouillon » du brouillon ouvert (toujours actif sur un brouillon modifiable, que la vente vienne de la file ou que le brouillon soit ouvert depuis la liste des envois). Le serveur recrée le brouillon et annule l’ancien pour cette vente et cette adresse. Resélectionner la vente dans la file ne suffit pas : cela rouvre l’ancien brouillon. **Avant tout passage du pilote en simulation**, annuler les brouillons du pilote antérieurs à ce lot (`metadata.trigger = autopilot`, sans `question_audience`) : relus par le pilote, ils seraient comptés `policy_rejected`, et deux rejets en 7 jours déclenchent son arrêt automatique. Chaque destinataire autre que l’avocat a son texte (`recipient-templates.ts`), la question en tête : il annonce la relecture de l’équipe, dit qu’il est inutile de joindre des pièces (lien de dépôt réservé à l’avocat et au greffe) et ce qui prime sur la demande (secret professionnel, règles de l’administration). Le message à l’organisateur ne dit rien de l’origine du bien ; le titre d’une vente de l’AGRASC qui en parle est remplacé par « Vente immobilière » (`informationAgentSaleTitle`).
- **Envois aux notaires : ouverts si `INFORMATION_AGENT_NOTARY_SEND_ENABLED` vaut `true`** (`assertInformationAgentNotarySendAllowed`, `config.ts`). Tant que `INFORMATION_AGENT_NOTARY_SEND_ENABLED` ne vaut pas exactement `true`, l’aperçu signale le blocage et l’approbation comme l’envoi sont refusés pour un destinataire de rôle notaire, pour tout destinataire d’une vente notariale (y compris une vente d’une source `notaires` sans organisateur déclaré) et pour toute adresse en `notaires.fr` ou l’un de ses sous-domaines, quels que soient le rôle et la vente. Le brouillon et la mesure à blanc restent possibles. À n’activer qu’après l’autorisation attendue sur la réutilisation des annonces notariales.
- **Opposition au niveau de la structure**, sans migration : clés `structure|office|<crpcen>` et `structure|domain|<domaine propre>` dans `information_agent_identity_oppositions`.
  - Jamais de clé pour un domaine partagé (`notaires.fr`, `gouv.fr`), une messagerie collective, de profession, de barreau, d’ordre ou d’hébergeur (`INFORMATION_AGENT_COLLECTIVE_MAIL_DOMAINS` : `avocat.fr`, `avocatparis.org`, `ovh.net`…, et tout domaine qui contient « barreau » ou « ordre-avocats ») ni une messagerie grand public, fournisseurs d’accès compris (`isConsumerMailAddress`, seule liste).
  - L’opposition d’un domaine vaut pour ses sous-domaines (les domaines parents sont contrôlés) ; l’inverse n’est pas vrai. Un suffixe public à deux niveaux (`asso.fr`, `com.fr`, `co.uk`… : `INFORMATION_AGENT_PUBLIC_SUFFIXES`) n’est jamais une structure.
  - Quand les blocs de l’annonce ne publient qu’un seul code d’office, il vaut pour tout notaire retenu sur cette vente, que l’organisateur soit déclaré ou non ; une adresse saisie ensuite sur un domaine sans structure propre garde l’office de la vente (`informationAgentOfficeCodeFor`).
  - Seule l’adresse **générique** porte la clé de sa structure : si elle s’oppose (lien, réponse, STOP), le déclencheur existant propage la clé et l’opposition vaut pour la structure ; l’opposition d’une adresse nominative ne vaut que pour la personne. Le pied du message et la page d’opposition le disent. Sur la page d’opposition, cette information vient d’une lecture qui ne bloque jamais rien : si elle échoue, l’erreur est journalisée sans adresse, la page garde son texte ordinaire et l’opposition est enregistrée quand même. Conséquence : le délai de 30 jours s’applique aussi entre deux adresses génériques d’une même structure.
  - Contrôlée au brouillon, à l’aperçu, avant l’approbation, après l’approbation, juste avant le fournisseur, à la sélection du pilote et dans la mesure à blanc, toujours par `recipientOppositionKeys`.
  - Enregistrement manuel : fonction serveur `recordInformationAgentStructureOpposition` (réservée à un administrateur, aucun bouton à ce stade) ou, en `service_role`, `insert into public.information_agent_identity_oppositions (identity_key) values ('structure|domain|<domaine>');`. Levée : même procédure que pour une clé d’identité.
- **Pied du message, variante « structure ».** Le mot suit la structure : « votre cabinet » pour un avocat, « votre étude » pour un notaire ou un commissaire de justice, « votre service » pour un service de l’État, « votre organisme » pour un organisateur, formule générale quand la structure n’est pas connue. Adresse générique **sans personne nommée** : catégories « l’adresse de contact de votre cabinet et, si vous répondez, le nom, la fonction et les coordonnées de la personne qui répond » et origine « L’adresse de contact de votre cabinet figure dans l’annonce… ». Adresse générique **avec un nom** (« Me … ») : catégories et origine ordinaires. Dans les deux cas, quand une structure est identifiée : « Si vous vous opposez depuis l’adresse de contact de votre cabinet, nous n’écrirons plus à aucune adresse de ce cabinet. »
- **Pied d’un envoi automatique.** Avocat poursuivant : certaines informations peuvent être reprises sans relecture, « mauvais destinataire » arrête l’envoi automatique. Autre professionnel au type établi : même annonce de publication sans relecture que l’avocat, « mauvais destinataire » exclut l’adresse 24 mois et arrête l’envoi automatique pour ce type de contact (`INFORMATION_AGENT_AUTOMATIC_SEND_PROFESSIONAL`, `information-agent-compliance.ts`). Chaque variante change avec la règle qu’elle annonce.
- **Rôle `commissaire_de_justice` au registre** : migration `20270105002600`, à appliquer avant le code et avant la collecte, qui l’écrivent.
- **Plafonds du pilote** (`autopilot-rules.ts`). `AUTOPILOT_STRUCTURE_DAY_CAP` (1) et `AUTOPILOT_STRUCTURE_WEEK_CAP` (2) : hors domaine partagé la structure est le domaine (inchangé, code `domain_cap`) ; sur `notaires.fr` et `gouv.fr` elle est l’office ou la boîte (`structure_cap`), et le domaine a son plafond bas `AUTOPILOT_SHARED_DOMAIN_DAY_CAP` (3 par jour, sous-domaines confondus, `shared_domain_cap`). Les envois par structure y sont comptés par l’application (`loadAutopilotStats`, lecture seule des missions des 8 derniers jours, même définition d’un envoi que la fonction SQL de la migration `20261110230000_information_agent_autopilot.sql`). Au-delà de 1 000 missions sur 8 jours le compte est rendu incomplet : le pilote n’écrit plus en domaine partagé (`structure_count_incomplete`) et l’écran du pilote l’affiche, sans erreur. Le pilote refusant aujourd’hui tout destinataire qui n’est pas un avocat, ces plafonds ne servent qu’à partir du jour où ce périmètre sera élargi.
- **Adresses écartées**, inchangées et valables pour tous les rôles : juridictions (`justice.fr` hors greffe de secours), RPVA, Ordre, CARPA, adresses techniques, opposition, rebond définitif. Une messagerie grand public publiée dans l’annonce reste admise en validation manuelle ; le pilote ne l’admet que pour un professionnel nommé.
- **Écran d’administration.** Sous le champ « Email » du brouillon : rôle (Avocat, Notaire, Service de l’État…), origine de l’adresse et nature (générique ou nominative). Le libellé, la source et le lien viennent de la même provenance ; une adresse du registre interne s’affiche « relevée à la collecte de l’annonce (jamais affichée sur Immojudis) », jamais « publiée ». La ligne disparaît dès que l’administrateur saisit une autre adresse.
- **Mesure à blanc** (`dry-run.ts`, `measureInformationAgentRecipients({ auth, saleIds })`). Fonction serveur en lecture seule, réservée à un administrateur, sans route (un test l’interdit) : pour chaque vente, le destinataire que l’outil retiendrait, son rôle, l’origine et la nature de l’adresse, ou le motif. Elle n’écrit rien et n’envoie rien. Pour la lancer : mettre un identifiant de vente par ligne dans un fichier, puis `INFORMATION_AGENT_DRY_RUN_SALE_IDS_FILE=/chemin/ventes.txt SUPABASE_URL=… SUPABASE_SERVICE_ROLE_KEY=… npx vitest run src/lib/information-agent-dry-run.manual.test.ts`. La sortie ne contient que des comptages (issue, rôle, nature de l’adresse, source, motifs de refus et de blocage). Écarts connus avec un vrai brouillon : délai de 30 jours, vente déjà sollicitée, statut de la vente et résolution DNS non contrôlés.
- **Limites connues.** La recherche d’adresse (`address-search.ts`) ne cherche toujours que l’avocat. La fonction SQL de classement de la file (`admin_information_agent_queue`) et le miroir Python ne lisent pas `source_property_features` : une vente dont la seule adresse est dans ces blocs peut manquer dans la file avant la vérification exacte par le résolveur (migration à prévoir). Les listes de domaines sont fermées : un domaine commun à une profession qui n’y figure pas serait traité comme un domaine propre. La lecture des demandes d’une adresse pour la page d’opposition se fait par comparaison insensible à la casse (`ilike`), comme le délai de 30 jours : la table des demandes n’a pas de colonne d’adresse normalisée, une lecture par index demanderait une migration.

## Lecture d’une réponse

**Le texte lu.** Le corps gardé (`information_agent_messages.body_text`) est la réponse débarrassée de notre propre
message (`information-agent-inbound/own-message.ts`) ; les règles, la lecture par l’IA et l’arbitre lisent tous ce
texte. Hors de la citation, seule une question recopiée est retirée ; dans la citation, seulement des phrases entières de
notre message. Ce que le professionnel écrit dedans est gardé, précédé d’un repère (« [Sous notre question :
Occupation] » ou « [Dans notre message] »). L’historique d’un tiers cité dans le message n’est jamais une réponse. Si
notre message n’est pas reconnu, rien n’est retiré. Un message déjà enregistré garde son texte quand son traitement est
repris.

**Signaux cherchés sur tout le message.** Une opposition, un refus de publier, un mauvais destinataire et un report sont
cherchés dans tout ce qui a été reçu (texte et version HTML, signature et historique compris), hors nos propres phrases.
Rien n’est retiré avant cette recherche.

**Mentions types en pied de message** (`legal-notice.ts`). Une phrase type entière placée après la formule de politesse
(« Conformément au RGPD, vous disposez d’un droit d’accès et d’opposition. ») ne vaut pas opposition. C’est son seul
effet : la réponse est alors lue pour la relecture, jamais publiée sans elle. Une phrase qui demande ou ordonne quelque
chose (« merci de », « ne plus », supprimer, diffuser…), parle de son auteur (« me », « moi », « sans mon accord ») ou
s’oppose n’est jamais une mention type : elle compte comme le reste du message, où qu’elle soit placée.
« Si vous avez reçu ce message par erreur, merci de nous en avertir. » ne dit aucune opposition et n’en vaut pas une.

**Motif de la réponse** (`reception-review.ts`), affiché sous le message dans l’onglet Réponses :

| Situation                                                                      | Lecture                           | Publication sans relecture |
| ------------------------------------------------------------------------------ | --------------------------------- | -------------------------- |
| Expéditeur non vérifié, mauvais destinataire, consigne adressée à un outil     | aucune                            | jamais                     |
| Plainte ou opposition possible (`possible_opposition`), même sous la signature | aucune, pièces non conservées     | jamais                     |
| Vente reportée, annulée, radiée ou amiable (`sale_status_change`)              | informations et pièces gardées    | jamais                     |
| Texte ajouté ou modifié dans notre message cité (`text_in_own_message`)        | informations et pièces gardées    | jamais                     |
| Demande de ne pas publier, mention type mise de côté (`publication_wording`)   | informations et pièces gardées    | jamais                     |
| Refus de répondre, réponse sans information reconnue comme telle               | à lire (`ambiguous_reply_review`) | jamais                     |

« PRIORITAIRE : la réponse annonce un report… » se traite d’abord : vérifier auprès de la source, puis corriger la
vente. Le détecteur signale, il ne lit ni ne change la date.

**Case « inconnue ».** Une occupation ou un type de bien « unknown » compte comme une case vide : la réponse n’est plus
marquée en conflit. Exception : une occupation inconnue parce que des sources se contredisent (`occupancy_conflict`,
`occupation_conflict`) reste à trancher par une personne.

**Visite et DPE acceptés.** Une visite ou une classe de DPE acceptée s’affiche sur la fiche des comptes qui reçoivent
les pièces de la vente (`get_sale_accepted_reply_facts`) : « Visite : … Source : avocat poursuivant, message du
JJ/MM/AAAA. À confirmer dans le cahier des conditions de vente, comme toute donnée de la fiche. » La qualité (avocat
poursuivant, notaire, service de l’État, commissaire de justice, organisateur de la vente) n’est citée que si le type du
destinataire est établi, que l’adresse contactée (ou une adresse du même domaine propre) a répondu par e-mail et que DKIM et DMARC sont valides ; sinon « Source : réponse reçue le … ».
Une valeur lue dans une pièce dit la pièce et sa page ; sans page connue, elle ne s’affiche pas. Une visite lue dans un
procès-verbal descriptif, un bail, une pièce de type inconnu ou des annexes ne s’affiche pas.

- **Avant d’accepter** : l’écran montre la phrase exacte de la fiche. Adresses e-mail, liens et numéros de téléphone sont
  masqués ; un nom ou un code d’accès ne l’est pas : refuser le texte. Quand il semble citer une personne, une
  confirmation de plus est demandée.
- **Retirer de la fiche** : onglet Réponses, « Visites et DPE affichés sur les fiches ». Le retrait est
  définitif (l’information ne peut plus être acceptée depuis ce message) et n’enregistre aucune opposition ; les valeurs
  acceptées plus anciennes du même champ partent avec elle. Si l’information n’est plus acceptée au moment du clic, rien
  n’est retiré et la liste est relue ; une valeur plus récente n’est jamais touchée. Une fiche déjà ouverte peut la montrer
  jusqu’à son rechargement (ou, après 5 minutes, jusqu’au retour sur l’onglet). L’auteur et la date du retrait sont gardés avec l’information. Pour une demande d’un
  professionnel, utiliser « Enregistrer une opposition ».
- **Conservation** : le texte est lu dans l’information acceptée, jamais copié sur la vente. Une opposition (adresse ou
  identité), un mauvais destinataire ou la purge du dossier le font disparaître de la fiche. `raw_payload` ne garde que
  des identifiants.

Pour une date de vente, accepter le même jour que la fiche garde l’heure d’audience connue ; un autre jour remplace la
date, sans heure : la compléter.

La date acceptée tient tant que les sites répètent la date et le créneau qu’ils affichaient à l’acceptation
(`services/data-pipeline/src/accepted_date.py`). Dès qu’un site publie une autre date, la sienne revient, définitivement ;
s’il publie la date acceptée, son heure est reprise. Un site ajouté ensuite compte dès qu’il annonce une date à venir
qu’aucun site n’affichait, même plus proche ; un site alors sans date suit la même règle. Une vente dite annulée ou
retirée par un site reste masquée. Limite : si la dernière lecture d’un site est perdue alors que deux sites étaient en
désaccord, sa répétition peut faire revenir une date de site.

Retirer `raw_payload.information_agent_verified_facts.sale_date` (l’effacement d’un professionnel le fait) rend la main à
la date des sites à la lecture suivante. Deux exceptions : si aucun site ne donne de date et que celle de la vente venait
d’une pièce, la date acceptée reste, à corriger à la main ; après la fusion de deux fiches, si la réponse venait de la
fiche supprimée, son dossier est parti avec elle et l’effacement ne retrouve plus la trace, qui ne contient plus que la
date, l’instant de réception et ce que les sites affichaient.

**Questions choisies.** Deux au plus par demande. Une date d’audience ou une mise à prix contradictoire entre deux
sources passe avant tout. Ensuite, dans cet ordre : surface, occupation, pièces, visites, diagnostics,
puis mise à prix, date et composition (`INFORMATION_AGENT_ASKABLE_QUESTION_KEYS`). Une question n’est posée que si sa
réponse peut paraître sur la fiche : photos, références cadastrales et modalités de vente ne le sont pas, ni l’adresse
exacte ni les charges de copropriété. Une vente à qui il ne manque que cela n’est pas candidate au pilote.
Un brouillon préparé avant cette règle (plus de deux questions, ou une question retirée) est régénéré par « Ouvrir le
message » et par le pilote ; son aperçu et son envoi sont refusés. Exception : un envoi « à vérifier » se renvoie à
l’identique, car l’email est peut-être parti.

**Contacts vus par la file** (migration `20270105002700`). Classe A : adresse dans le champ avocat, au registre interne
(canaux du filtre SQL, les mêmes que `INFORMATION_AGENT_REGISTRY_CHANNELS` : un canal absent du SQL n’entre pas dans la file),
retrouvée par l’agent (`other_listing`, `firm_website`), dans un bloc de contact de l’annonce (`source_blocks` nommé contact, notaire, visite, vendeur… ; `contact`, `manager`,
`lawyer` de `source_property_features`), ou dans les mêmes blocs d’une annonce jointe (`observations`). Tri grossier :
le résolveur TypeScript garde le dernier mot.

**Ordre de la file du pilote.** Destinataire le plus sûr d’abord, puis les ventes sans surface, sans occupation ou sans
aucune pièce, puis l’audience la plus proche (celles à moins de dix jours, ou sans date, en dernier : le pilote ne leur écrit pas).
Une fiche déjà complète par ailleurs reste dans la file tant que la surface ou l’occupation manque. Le réglage
`information_agent_autopilot_settings.prioritise_buyer_sales`, éteint, fait passer d’abord les ventes débloquées puis
suivies : ne l’allumer qu’une fois cet usage annoncé par la politique de confidentialité publiée ; c’est la première étape
de « Ouvrir les destinataires l’un après l’autre ». Éteint, aucune donnée de compte n’est lue.
Allumé, seul un rang sert au tri, et seulement pour le pilote : l’écran d’administration garde l’ordre habituel, car une vente placée hors ordre laisserait deviner qu’elle est débloquée ou suivie. L’ordre des envois
du pilote peut encore le laisser deviner. Les administrateurs, les comptes internes et ceux qui ont demandé une
opposition, une limitation ou un retrait de consentement (« Mes droits ») ne comptent pas.

**Message question en tête.** `INFORMATION_AGENT_QUESTION_FIRST_ENABLED=true` remplace le modèle publié,
celui de l’avocat, par celui de `src/lib/information-agent/question-first-message.ts` : qui écrit et quelle vente, les
questions et le lien du formulaire, les mentions, l’opposition, puis le pied habituel. Le formulaire de ces demandes
s’ouvre sur des choix fermés. Les messages aux autres contacts et aux greffes ne changent pas, ni une
demande déjà partie. Tant qu’il est ouvert, le modèle publié depuis l’éditeur n’est pas utilisé.

Quand la question des pièces est posée, le message accepte un lien ou le cahier joint, s’il est librement remis aux
candidats acquéreurs : « Inutile de joindre des pièces » (corps) et la dernière ligne du pied, qui le contrediraient,
disparaissent. Sinon elles restent. Le formulaire suit la même règle : lien du cahier et fichiers sous la question.

Ce que devient la réponse :

- **pièce jointe** (email ou formulaire) : espace de stockage privé, lecture existante des pièces par l’IA, relecture
  dans l’onglet Réponses. Le fichier n’est jamais diffusé. Reçue par email, une information lue dans la pièce peut être
  publiée sans relecture aux conditions de la publication automatique ; reçue par le formulaire, elle est toujours relue ;
- **lien** : jamais ouvert ni téléchargé par l’agent. Il est gardé dans le texte de la réponse et affiché, non cliquable,
  dans l’onglet Réponses (« Lire le message complet » si la réponse est longue). L’opérateur le consulte lui-même.

**Allumer le message question en tête.** Le propriétaire du site s’en charge ; aucun bouton de l’administration ne le
fait.

1. Avant : noter la valeur actuelle de `INFORMATION_AGENT_AUTOPILOT_APPROVED_TEMPLATE` (pour revenir en arrière) et
   relire le texte.
2. Vercel › projet › Settings › Environment Variables, environnement Production :
   `INFORMATION_AGENT_QUESTION_FIRST_ENABLED` = `true`. Redéployer : sans redéploiement, rien ne change.
3. Entre les deux empreintes : tout nouveau brouillon, manuel ou simulé, prend le nouveau message, et un brouillon de
   l’ancien est régénéré. En mode réel, le pilote garde son mode mais n’envoie rien (contrôle `template_approved`) ;
   passé 24 heures, l’alerte critique `information_agent.autopilot.blocked` s’ouvre. La simulation et l’envoi manuel
   continuent, avec le nouveau message.
4. Admin › Agent IA › Pilote, « Conditions du mode réel » (« Mise en service du mode réel » si le pilote n’est pas en
   réel), ligne « Modèle de message approuvé pour l’envoi automatique » : l’écran affiche la nouvelle empreinte. Ouvrir
   un message de la file et relire son aperçu exact.
5. Vercel, Production : `INFORMATION_AGENT_AUTOPILOT_APPROVED_TEMPLATE` = cette empreinte. Redéployer. La ligne passe au
   vert et le pilote reprend à son passage suivant, dans ses plafonds. Si la variable contient déjà plusieurs empreintes
   séparées par des virgules, ne remplacer que celle des avocats.

L’empreinte ne dépend que du texte du modèle : si elle est déjà connue et le texte relu, poser les deux variables avant
un seul redéploiement évite l’interruption. Elle ne couvre ni le texte des questions, ni la phrase du lien, ni le pied :
l’instantané de `question-first-message.test.ts` fige le rendu complet, et un écart se relit avant d’être accepté.

Pour revenir : retirer `INFORMATION_AGENT_QUESTION_FIRST_ENABLED`, remettre l’ancienne empreinte, redéployer.

**Déploiement.** Appliquer la migration `20270102100000` avant le code : la fiche et l’onglet Réponses lisent ses
nouvelles fonctions. L’ancien code
fonctionne avec la base migrée.

## Motifs de relecture des informations extraites et règle d’éligibilité (10/11/2026)

Chaque information extraite d’une réponse est lue dans sa phrase, par les règles TypeScript
(`src/lib/information-agent-inbound/review-signals.ts`) comme par la lecture par l’IA
(`services/data-pipeline/src/information_agent_review_signals.py`). Une erreur de catégorie ou une négation
(« n’est pas de 65 m² », autre lot que le lot vendu, terrain pris pour le logement, annexe, « pièces jointes »,
date de visite ou de renvoi prise pour la date de vente, GES pris pour le DPE) écarte l’information. Un doute
la garde, avec ses motifs dans `metadata.review_reasons` du candidat : conditionnel ou approximation, valeur
rapportée ou comparée, réserve dans la phrase ou une voisine, fourchette, correction, renvoi, question, lot
non nommé ou invérifiable, phrase de moins de 25 caractères, choix coché et précision du formulaire qui se contredisent, fait lu par les règles Python seules
(`rules_only_attachment`). La liste des codes et de leurs libellés est unique
(`src/lib/information-agent-review-reasons.ts`, `REVIEW_REASON_LABELS` côté Python) et figée par un test ; les
libellés s’affichent dans l’onglet Réponses. Les cas d’attaque de la relecture du 10/11/2026 sont des tests
permanents (`services/data-pipeline/tests/fixtures/information_agent_extraction_attack.json`).

Quand la lecture par l’IA trouve la même valeur qu’une ligne déjà écrite par les règles du corps du message,
elle complète cette ligne : ses motifs y sont fusionnés et `metadata.semantic_agreement` vaut `true` si elle
n’en a aucun (`false` sinon), avec `metadata.semantic_extraction_method`.

**Règle que le futur moteur de décision devra appliquer** (une information n’est « nette » que si tout est
vrai) :

1. une ligne des règles du corps du message (sans `evidence_asset_id`) porte la valeur, sans aucun motif dans
   `metadata.review_reasons` ni `metadata.lot_unidentified` ;
2. la lecture par l’IA, version `semantic_evidence_v3` ou suivante, a lu la même valeur sans motif :
   `metadata.semantic_agreement = true` et `metadata.semantic_extraction_method` commence par
   `semantic_evidence_v` avec un numéro de version d’au moins 3 ;
3. aucun autre lot que celui de la vente n’est nommé pour cette information (aucun motif de lot) ;
4. le message ne contient aucune autre valeur pour cette clé (aucun autre candidat du même message et de la
   même clé, quelle que soit sa provenance) ;
5. le candidat n’est pas en `conflict`, et la réponse n’a aucun motif de relecture du traitement entrant
   (`inbound_processing.reason`).

Les candidats écrits avant la version 3 (sans `semantic_agreement`, ou méthode `semantic_evidence_v2` ou
antérieure) ne sont **jamais** éligibles. Une information issue d’une pièce jointe ne l’est pas non plus. Le
détecteur de consignes adressées à un modèle est un signal qui envoie la réponse en relecture, pas une
barrière : la publication automatique restera contrôlée par ces conditions structurelles.

## Moteur « publier ou relire » : simulation, modes et arrêt d’urgence (étape 3, 10/11/2026)

> **Depuis l’étape 6 (27/11/2026), les verrous décrits ci-dessous sont levés** et le moteur est en version
> `auto_publication_v2` : voir « Publication automatique arbitrée par Claude Haiku (étape 6) ». Cette section
> décrit l’étape 3 telle qu’elle a été livrée ; ses règles de mode, d’arrêt d’urgence et de journal restent.

**État à la livraison : mode « Arrêt ». Aucun chemin ne publie.** Le moteur décide, la décision est
journalisée et affichée, rien n’est écrit sur une fiche. Trois barrières :

- en base, la contrainte `information_agent_fact_publications_auto_locked` (`actor_kind <> 'auto'`) du
  journal des publications : le noyau `app_private.apply_information_agent_fact` y écrit dans la même
  transaction que la fiche, donc un appel avec `'auto'` échoue en entier et n’écrit rien (test pgTAP 880) ;
- le pont vers `auction_fact_claims` refuse toujours `'auto'` ;
- l’invariant `information-agent-no-automatic-publication-path` de `scripts/check-security-invariants.mjs` :
  tout appel du noyau dans une migration passe le littéral `'admin'` (identifiants entre guillemets compris),
  aucun SQL dynamique (`execute`) ne contient son nom, même partiel, aucun code de `src/` ni du pipeline ne le
  nomme, seul `src/lib/admin-information-agent.ts` appelle `review_information_agent_fact_candidate`, et
  les deux verrous ne sont ni retirés, ni renommés, ni emportés avec leur table.

La fonction de publication automatique viendra à l’étape 6, qui devra lever ces verrous explicitement.

- **Moteur** (`src/lib/information-agent/auto-publication-policy.ts`, module pur, version
  `auto_publication_v1` ; détecteurs de texte dans `auto-publication-text.ts`). Pour un fait candidat, il
  rend « aurait été publié » ou « relecture » avec toutes les raisons de refus. Il applique la règle
  ci-dessus et les conditions du compte-rendu du 10/11/2026 :
  - réponse par e-mail (ni portail, ni import manuel), expéditeur = adresse contactée, DKIM **et** DMARC à
    « pass », reçue moins de 30 jours après l’envoi du dossier ;
  - dossier adressé à l’avocat poursuivant (`recipient_kind = source_lawyer`, seul destinataire auquel la
    fiche attribue la valeur) et **toujours au statut `replied`** ;
  - aucun message entrant postérieur du même dossier en relecture, en cours de traitement, opposé ou qui
    demande de ne pas publier (motif « message postérieur ») ; aucune autre information en attente pour la
    même vente et le même champ avec une autre valeur (un « erratum : 48 m² » renvoie en relecture) ;
  - fait du corps du message lu par les règles (sans `evidence_asset_id`) ; un fait lu par l’IA seule dans le
    corps (pièce `email_body`) a son propre motif, distinct de « pièce jointe » ;
  - accord des règles et de l’IA v3 ou suivante, aucun autre candidat du même message pour la même clé ;
  - aucun motif de phrase ou de lot, réponse traitée sans motif de relecture ;
  - champ de la liste fermée, **vide** sur la fiche, valeur plausible pour le type de bien (bornes par type ;
    type inconnu : relecture). Pour la surface, « vide » suit la règle d’affichage de la fiche
    (`getRecordedSurface` : surface retenue, habitable, Carrez) et la surface de l’annonce : aucune de ces
    colonnes ne doit porter de valeur ;
  - dans l’objet **et** le corps : ni demande de ne pas publier, ni nom de particulier, ni consigne
    adressée à un modèle (voir « Limites des détecteurs de texte » ci-dessous) ;
  - pour la surface du terrain, « vide » suit aussi la règle d’affichage : un terrain nu dont la fiche
    affiche la surface retenue comme surface du terrain (`getDisplaySurface`, `app_surface_kind` ou
    `surface_scope` à « land ») n’a pas un terrain vide.

  **Limites des détecteurs de texte** (`auto-publication-text.ts`). Ce sont des motifs : ils ne peuvent pas
  être exhaustifs et ne sont qu’une première ligne. Avant tout mode automatique (étape 6), il faudra un
  signal de la lecture par l’IA (« la réponse demande-t-elle de ne pas publier ? ») et une famille « ne pas
  publier » dans le jeu d’évaluation (étape 4). Ce qu’ils voient aujourd’hui, en logique fermée (un faux
  positif ne coûte qu’une relecture) :
  - « ne pas publier » : négation proche d’une racine de publication ou de communication (publier,
    diffuser, divulguer, communiquer, partager, reprendre, reproduire, relayer, afficher, faire figurer,
    utiliser, share, disclose, post, publish, « en ligne », « rendre public », « faire état ») ; refus proche
    d’une de ces racines, sans négation (refuser, s’opposer, interdire, s’abstenir, retirer, embargo,
    secret, discrétion) ; « confidentiel », « confidential », « secret », « embargo », « discret » seuls ;
    « interne » seulement avec « usage », « strictement », « document », « note » ou « diffusion » ;
    « off the record », « pour votre information uniquement », « à votre usage », « strictement
    personnel », « gardez-la pour vous ». Lettres isolées (« N e p a s p u b l i e r »), césures
    (« pub-lier ») et chiffres à la place de lettres (« C0NFIDENTIEL ») sont recollés avant la recherche.
    Une mention de confidentialité ou de secret professionnel dans une signature d’avocat envoie donc la
    réponse en relecture (voir « Lecture d’une réponse ») ;
  - nom de particulier : civilité (casse indifférente, « M. », « M », « Mr », « Mme », « famille »,
    « époux »…) suivie d’un nom, y compris en minuscules après « M. », « Mme » ou une civilité en toutes
    lettres, et sans espace après le point (« M.Martin ») ; rôle (débiteur, saisi, locataire, occupant,
    propriétaire, vendeur) suivi d’un prénom et d’un nom en majuscule initiale (« le locataire Jean
    Dupont »). Exceptions : « Maître », « Me », « Madame, Monsieur, », « Monsieur le Président ». Une raison
    sociale de deux mots en majuscule initiale après « propriétaire » part en relecture, ce qui est
    acceptable ; un nom sans civilité ni rôle (« Jean Dupont » seul) n’est pas vu.

  **Échec fermé** : une donnée du fait absente ou illisible (message, messages postérieurs, dossier, vente,
  autres valeurs, pièce, métadonnées) donne « relecture », motif « données manquantes ou illisibles », et
  la lecture est signalée dans le journal serveur (`information_agent.auto_publication`). Chaque lecture
  demande le total exact (`count: "exact"`) : une lecture dont le total dépasse les lignes reçues (plafond
  `max-rows` de PostgREST, inconnu en production) est tronquée, donc illisible. Une lecture d’**état global**
  illisible ou tronquée (mode, liste des faits, dernières décisions, compteurs des plafonds) arrête la passe
  en échec **sans rien écrire** : écrire « relecture » pour tous les faits déferait le gel et gonflerait le
  journal.

- **Liste fermée** : surface (`surface_m2`), surface du terrain (`land_surface_m2`), nombre de pièces
  (`rooms_count`). Définie à un seul endroit (`AUTO_PUBLICATION_ELIGIBLE_FIELDS`) ; la contrainte du journal
  qui interdit « aurait été publié » pour tout autre champ est comparée à cette liste par un test. Les motifs
  sont eux aussi une liste fermée en base (`reasons <@ array[…]`), comparée à `AUTO_PUBLICATION_REASON_LABELS`
  par un test.
- **Plafonds**, appliqués dès la simulation (raison « plafond atteint ») : 10 informations par jour (heure
  de Paris, début du jour calculé au décalage de minuit, juste les jours de changement d’heure) et 2 par
  dossier. Un fait dont la dernière décision « aurait été publié » date d’un jour antérieur est traité comme
  publié ce jour-là : il sort du lot, il a compté dans le plafond de son jour, il compte dans celui de son
  dossier et son champ est rempli. Un champ déjà « rempli » en simulation par un autre fait de la même vente
  ne l’est pas une seconde fois. **La simulation ne fige un fait qu’à partir du lendemain** : un « aurait été
  publié » de 9 h peut repasser en « relecture » à 10 h le même jour (message postérieur, autre valeur),
  alors qu’en mode automatique il serait déjà publié. Les chiffres du jour sont donc un peu optimistes. **À faire à l’étape 6** : ces plafonds sont calculés en TypeScript à partir du
  journal ; avant le mode automatique, ils devront être tenus en base, de façon atomique, sous verrou (deux
  passes simultanées ne doivent jamais les dépasser).
- **Quand.** Seulement en mode « Simulation » : à chaque passe des réponses (`/api/cron/information-agent-inbound`,
  toutes les 2 minutes), après la file et le déclenchement de l’analyse. Le moteur lit les faits **en
  attente** d’un champ de la liste fermée reçus depuis 45 jours (500 au plus par passe), lit leurs dernières
  décisions en une requête, et n’appelle la RPC d’écriture que si l’issue, les motifs ou la version changent.
  L’écriture est bornée à 60 secondes par passe (statut `time_limit_reached` dans le résumé du cron, sans
  échec ; la suite attend la passe suivante) et s’arrête après trois échecs consécutifs du même code. Deux
  messages reçus à la même seconde sont départagés par leur date d’écriture puis leur identifiant.
  Les autres faits (hors liste, en conflit) s’affichent « relecture » sans écriture au journal. Un échec de la
  passe ne bloque pas la passe des réponses, mais fait échouer le cron (signalé dans la supervision des
  crons). En mode « Arrêt », rien n’est lu, calculé ni affiché.
- **Ordre de déploiement.** Le code peut partir avant la migration `20261115100000` : tant que la table des
  réglages n’existe pas, la passe rend `not_installed` dans le résumé du cron, sans échec ; l’onglet Réponses
  n’affiche rien. Toute autre erreur reste un échec.
- **Affichage.** Onglet Réponses : à côté de chaque information, « Simulation : aurait été publié, le
  JJ/MM/AAAA à HH:MM » ou « Simulation : relecture, le … (raisons en clair) », ou « décision pas encore
  calculée ». Une information déjà traitée garde sa dernière décision du journal quand elle en a une. Une lecture du journal
  impossible ou tronquée affiche « Simulation de la publication automatique indisponible ». Rien en mode
  arrêt.
- **Réglage** (onglet Réglages, panneau « Publication automatique des informations reçues ») : « Arrêt »,
  « Simulation », et « Automatique (verrouillé) », avec les conditions du déverrouillage : textes
  juridiques publiés, AIPD signée, validation des huit points par un avocat, jeu d’évaluation à zéro
  publication fausse, simulation concluante. Le mode automatique ne peut pas être enregistré : refus du
  serveur, refus de la RPC (`55000`) et contrainte `information_agent_auto_publication_settings_auto_locked`
  de la table (seule une migration de l’étape 6 pourra la retirer ; l’invariant de sécurité échoue sinon).
- **Changement de mode** : réservé à un administrateur (RPC `set_information_agent_auto_publication_mode`,
  jeton de l’administrateur, `is_admin` ; le rôle de service est refusé), tracé dans
  `information_agent_auto_publication_mode_changes` (qui, quand, ancien et nouveau mode, arrêt d’urgence ou
  non), en ajout seul. **À trancher à l’étape 5** : durée de conservation de l’identifiant de
  l’administrateur dans cette trace (aucune purge codée).
- **Arrêt d’urgence** : bouton « Arrêt d’urgence » (RPC `stop_information_agent_auto_publication`), un
  geste, toujours permis, sans motif, affiché même si la lecture du réglage échoue. Effet immédiat : la RPC
  d’écriture des décisions relit le mode sous verrou partagé et n’écrit plus rien dès que le mode n’est plus
  « simulation », même au milieu d’une passe.
- **Journal** `information_agent_auto_publication_decisions` : fait, dossier, vente, clé, issue, codes de
  motifs, version de la règle, date. Ni adresse, ni extrait, ni texte issu du message (motifs en liste fermée).
  Ajout seul (déclencheur : ni modification, ni suppression, ni vidage, même par le propriétaire), RLS sans
  politique, lecture par le serveur seulement, écriture par la seule RPC de service
  `record_information_agent_auto_publication_decision` (un fait ou une vente disparus depuis la lecture : rien
  n’est écrit, sans erreur). Il suit la vente (seule suppression admise). Migration `20261115100000`, tests
  pgTAP `880`.

## Publication automatique arbitrée par Claude Haiku (étape 6, décision du 27/11/2026)

**Décision du propriétaire du 27/11/2026 (« tout automatique »)**, qui remplace celle du 11/11/2026 (« R9 après R8 »)
et les conditions de déverrouillage de l’étape 3 (validation des huit points par un avocat, jeu d’évaluation à zéro
publication fausse, textes et AIPD, simulation concluante) : une information extraite d’une réponse d’avocat est
publiée sur la fiche **sans relecture humaine** quand les conditions structurelles sont remplies et que Claude Haiku
la confirme. Elle vaut aussi pour les réponses à des messages envoyés avant la décision. Le propriétaire a vu, avant
de décider, le chiffre du banc du 11/11 et le fait que les règles de prudence confiées à Haiku n’ont jamais été
mesurées sur un vrai verdict. Les textes juridiques et l’AIPD sont traités à part : **aucune version de politique
n’est exigée par ce code**.

**État à la livraison : mode inchangé (« Arrêt » en production).** La migration `20261211100000` n’écrit pas le
réglage ; le propriétaire (ou un administrateur) passe en « Automatique » lui-même, voir « Activer » ci-dessous.

**Décision du propriétaire du 29/11/2026 (pièces jointes, mise à prix, occupation ; migration `20261212100200`)** :
le contenu des pièces jointes des avocats est lu **en entier** par l’IA, et Claude Haiku peut publier seul ce qui en
est tiré, aux conditions de la section « Faits d’une pièce jointe » ci-dessous ; la **mise à prix**
(`starting_price_eur`) et l’**occupation** (`occupancy_status`) rejoignent la liste fermée, pour le corps comme pour
les pièces, case vide seulement. Prompt de l’arbitre `auto_publication_arbiter_v2` : tous les faits sont rejugés.

**Décisions du propriétaire du 01/01/2027 (migration `20270105002900`)** : voir « Destinataires, visites et collègues »
ci-dessous. Prompt de l’arbitre `auto_publication_arbiter_v3` : tous les faits encore en attente sont rejugés.

### Destinataires, visites et collègues (01/01/2027)

**Ordre de mise en ligne** : la migration `20270105002900` **avant** le code. Mode de publication inchangé : « auto »
vaut pour tous les types ci-dessous, sans autre réglage.

- **Type établi du destinataire.** Avocat, notaire, service de l’État, commissaire de justice ou organisateur. Il est
  inscrit à l’envoi (`metadata.established_recipient_type`, `announced-recipient.ts`) et lu par un seul prédicat en
  base, `public.information_agent_case_recipients`, que le moteur TypeScript et l’arbitre Python appellent aussi.
  Sans type : `recipient_not_established`, relecture. C’est le cas d’un greffe, d’un rôle non établi, d’une adresse
  saisie par l’équipe, et d’un dossier d’un autre professionnel envoyé avant cette version
  (son message promettait une relecture).
- **Visites** (`visit_information`). Publiées sans relecture seulement si **toutes** les dates données ont un jour et une
  heure explicites, à venir et avant la vente (date de vente connue), pour une vente à un seul lot, sans condition
  (« sur rendez-vous », « à confirmer », personne à appeler : relecture) ni visite contraire sur la fiche. Une date de
  l’annonce encore à venir que la réponse ne reprend pas est peut-être remplacée : `visit_conflict`, relecture ; passée ou
  reprise, elle ne gêne pas. Chaque autre phrase de la réponse doit être une formule de politesse, un autre sujet reconnu
  (audience, mise à prix, occupation…) dont **tous** les mots sont dans une liste fermée, ou la signature, sans mot de
  date, d’état ou de consigne (« COMPLET », « ABSENT ») ni ligne tout en capitales qui ne soit pas une adresse ou une
  fonction : sinon, relecture. Entre deux dates, seule une énumération (« , »,
  « et », « puis », « ainsi que ») est lue : « la visite du 12 aura lieu le 15 » part en relecture. Une plage n’est lue que pour « entre 14h et 15h », « de 14h à 15h », « 14h à 15h » et « 14h-15h ». Une seule
  date douteuse renvoie toute l’information en relecture. Règles : `auto-publication-visit.ts` et
  `app_private.information_agent_auto_publication_visit_blocks`. La fiche affiche les créneaux reconstruits, jamais le
  texte reçu, avec « à confirmer auprès du contact » ; un créneau passé disparaît de lui-même. Accès inchangé. Une visite
  acceptée par une personne garde son affichage.
- **Retrait d’une visite publiée sans relecture** (`app_private.information_agent_visit_outdated`, seule règle, lue par la
  fiche, la liste d’administration et les conditions de publication). Elle quitte la fiche dès qu’un message est reçu
  depuis, dans **tout** dossier de la même vente et quel que soit son texte, ou quand les visites de l’annonce ont changé
  depuis la publication, y compris quand une date passée en est ôtée. Une confirmation des mêmes créneaux est alors publiée
  à sa place ; une autre heure le même jour reste `visit_conflict`, en relecture. Limite : un simple remerciement retire
  la date. Une visite retirée alors qu’un de ses créneaux reste à venir ouvre `information_agent.visit.withdrawn`
  (avertissement, résumé du matin : un nombre et une date, migration `20270105003410`, **à appliquer avant le code**).
  Agent IA › Réponses la liste, avec la vente et ses créneaux. Lire le message reçu : accepter la visite qu’il donne, ou
  « Classer » (définitif : la visite ne peut plus être acceptée). L’alerte se referme aussi quand la fiche montre de
  nouveau les mêmes créneaux, ou quand ils sont passés.
- **Collègue** : adresse du même domaine **propre** que l’adresse contactée (jamais une messagerie grand public ni un
  domaine partagé), DKIM et DMARC « pass » : traité comme le contact pour la publication. L’opposition automatique, la
  preuve d’aller-retour, le remerciement et le signalement sûr d’un mauvais destinataire restent réservés à l’adresse
  exacte ; venant d’un collègue, une demande d’arrêt part en relecture.
- **Tiers authentifié** d’un autre domaine, avec le jeton du dossier : message et pièces lus, faits préparés, motif
  `sender_other_domain`, **jamais** publiés sans relecture. Au plus 12 éléments lus par dossier
  (`OUTSIDER_EVIDENCE_CAP`, corps compris, compté par la base sous verrou : migration `20270105003430`) ; au-delà, relecture sans lecture par l’IA (`sender_mismatch`) ou pièces en
  trop refusées et listées. Non authentifié : rien n’est lu, comme avant.
- **Avant d’ouvrir l’envoi automatique à un type** : les textes ont changé, leurs empreintes sont donc à approuver de
  nouveau dans `INFORMATION_AGENT_AUTOPILOT_APPROVED_TEMPLATE`.

### Schéma de décision (moteur `auto_publication_v3`)

1. **Conditions structurelles** (sécurité, authenticité, injection ; `auto-publication-policy.ts`) : champ de la
   liste fermée (visite, aux conditions ci-dessus, surface, terrain, nombre de pièces, mise à prix, occupation `vacant`, `occupied` ou `rented` : les
   valeurs que le registre tient, jamais qui occupe ni une occupation inconnue) ; fait en attente lu par les règles
   dans le **corps** du message (jamais l’IA seule), ou fait d’une **pièce jointe** aux conditions ci-dessous ;
   réponse par e-mail (ni portail, ni import), expéditeur = adresse
   contactée ou collègue du même domaine propre, DKIM **et** DMARC « pass », reçue moins de 30 jours après l’envoi ;
   destinataire au type établi, dossier au statut « répondu » ou « en relecture », sans opposition (dossier, ou professionnel opposé sous
   cette adresse, une autre ou sa structure : `public.information_agent_opposed_cases`) ;
   réponse traitée sans autre motif de relecture que le motif générique `candidate_or_attachment_review` (consigne
   adressée à un modèle, mauvais destinataire, opposition possible, réponse ambiguë, expéditeur différent, lot non
   nommé, vente reportée ou annulée, texte ajouté dans notre message, mention type mise de côté : bloquants) ; ni « ne
   pas publier » ni consigne adressée à un modèle dans l’objet ou le corps ; aucun autre message du dossier, antérieur
   ou postérieur, en relecture bloquante, opposé ou qui demande de ne pas publier (un dépôt par le lien privé ne bloque
   que s’il demande de ne pas publier, ressemble à une opposition, signale un mauvais destinataire, annonce un report,
   porte une consigne adressée à un modèle ou a une pièce pas encore lue) ;
   aucun autre fait pour ce champ dans la réponse (corps et pièces, **quelle que soit sa valeur** : la même valeur
   dans le corps et dans une pièce reste une relecture humaine, règle prudente gardée le 29/11/2026), aucune autre
   valeur dans une autre information en attente pour la vente ; **aucune
   analyse du message (pièce jointe, lecture du corps par l’IA) en file, en cours ou en échec avec des essais
   restants** (`evidence_pending` : un PDF joint « Carrez 58,30 » peut contredire « 62 m² » dans le corps), et **aucune
   pièce qui ne sera jamais lue en entier** (`attachment_unreadable` : pièce refusée à la réception, un fichier Word par exemple, mot de passe,
   format non pris en charge, échec définitif, analyse bloquée avec ses essais épuisés, ou lecture partielle,
   `metadata.reading.complete` différent de `true`) : relecture humaine ; champ vide sur la fiche (mise à prix nulle ;
   occupation nulle ou « unknown », que la fiche n’affiche pas) ; valeur plausible pour le type de bien (mise à prix de 1 € à 100 millions d’euros, type de
   bien connu) ; **vente à un seul lot** (ni `multi_lot_sale`, ni lot
   choisi dans l’annonce) ; plafonds de 10 publications par jour (heure de Paris) et 2 par dossier.
2. **Verdict de Claude Haiku** (dernier verdict du fait, version de prompt courante, pour la valeur du fait) :
   « publier » (`clear_statement`) ou un motif de la liste fermée (conditionnel ou approximation, autre lot ou autre
   bien, valeur rapportée ou comparée, correction ou fourchette, autre grandeur, valeur non actuelle, demande de ne
   pas publier, phrase ambiguë, incohérence avec la fiche, consigne adressée à un modèle, autre). Pas de verdict,
   verdict d’un autre prompt, verdict invalide ou indisponible, verdict pour une autre valeur : relecture.

**Règles de prudence de la version 1 confiées à Haiku** (elles ne bloquent plus d’elles-mêmes ; leurs codes restent
lisibles pour les décisions déjà écrites) : accord des règles et de la lecture par l’IA (`semantic_not_confirmed`),
motifs de la phrase (conditionnel, approximation, valeur rapportée, fourchette, correction, renvoi :
`statement_review_reason`), nom d’un particulier (`private_person_named` ; seule une valeur est publiée, jamais un
extrait). Gardées bien que prudentielles, parce qu’elles bornent ce qu’un texte hostile peut faire publier : champ
vide sur la fiche, plausibilité, délai de 30 jours, vente à un seul lot, plafonds.

### Vente exclue de la lecture des pièces

Une vente de `document_reading_exclusions` (commande `python -m scripts.exclude_sale_from_document_reading`) n’a aucune
pièce jointe lue par l’agent : ni texte, ni OCR, ni IA, ni information proposée. Le worker relit la liste avant de
télécharger la pièce, avant chaque fenêtre envoyée au modèle et avant d’écrire les faits ; l’arbitre la relit avant de
lire une page, et relit l’opposition du professionnel pour tout fait. L’analyse se termine en `unsupported`, code `READING_EXCLUDED`, le motif est affiché sur la pièce, qui reste
consultable, et le dossier passe en relecture. Une lecture commencée avant l’exclusion est close au passage suivant et
son texte effacé. Liste illisible (base indisponible, migration `20270104230000` pas
encore appliquée) : le lot s’arrête en erreur avant de prendre une pièce, corps de message compris, et le passage est
rouge ; aucun essai n’est perdu, la lecture reprend au premier passage où la liste se lit. Une lecture déjà commencée est
remise en file, son essai rendu. Le **corps** du message n’est pas une
pièce : il reste lu ; mais un message dont une pièce n’est pas lue n’est jamais publié automatiquement
(`attachment_unreadable`). Une exclusion levée ne relance pas les pièces déjà closes. Sur la fiche des abonnés, la
mention des pièces de l’avocat disparaît (`get_sale_lawyer_pieces`) ; une information acceptée par une personne reste.
L’opposition du professionnel, par sa structure aussi, retire les deux.

### Lecture des pièces par l’IA, en entier (29/11/2026)

La lecture sémantique d’une pièce (worker `information_agent_evidence.py`, module `information_agent_semantic.py`)
ne s’arrête plus aux 12 premières pages : le texte lu est envoyé au modèle en **fenêtres successives** de 12 pages et
12 000 caractères au plus (une page plus longue est coupée en parties, chacune dans sa fenêtre), au plus **80 fenêtres
par pièce** (`MAX_SEMANTIC_WINDOWS`, tous passages confondus : 300 vraies pages d’environ 3 000 caractères, décision du
propriétaire « 300 vraies pages ») et **4 fenêtres par passage** (`MAX_SEMANTIC_WINDOWS_PER_PASS`), et les faits des
fenêtres sont fusionnés (`deduplicate_facts`). Sur **chaque** fenêtre : détecteur de consignes, texte expurgé (`redact_text_for_model`),
délimité, et un appel par le client du fournisseur, donc dans le **plafond horaire partagé**
(`ANTHROPIC_MAX_CALLS_PER_HOUR`) et le budget quotidien, réservés avant l’envoi ; le prestataire nommé dans le pied du
message est contrôlé au début de chaque passage (`footer_allows_provider`) : un prestataire enregistré et différent est
refusé (`AI_PROVIDER_MISMATCH`), mais un pied sans prestataire enregistré (messages partis avant le 22/11/2026, sans
`metadata.ai_provider_id`) est lu par le prestataire actuel (décision du propriétaire du 01/12/2026). **Effort « xhigh »** pour tous les appels de Claude Haiku, de l’agent
(lecture des réponses et des fenêtres, photos, arbitre) comme de la lecture des pièces des ventes (`document_reading`,
`document_vision_pass`) ; Claude Sonnet, second lecteur de `document_vision_pass`, reste en « medium » (décision du
propriétaire du 29/11/2026 ; `HAIKU_EFFORT`, `SONNET_EFFORT`, `effort_for` de `anthropic_reader.py`, réflexion
adaptative, `output_config.effort`). Seule exception, la lecture des faits du catalogue
(`extract_structured.enrich_sale_with_llm`) : Claude Haiku en **« high »** depuis la décision du propriétaire du
30/11/2026 (`CATALOGUE_FACT_EFFORT`, `catalogue_fact_effort_for`, même plafond de 32 000 jetons) ; le client de
l’agent n’est jamais celui de cette lecture et garde « xhigh » (test
`test_each_reading_path_sends_its_own_effort`). Lecture générale des pièces : 32 000 jetons pour Haiku (`HAIKU_MAX_TOKENS`), 240 s par
appel (`document_reading.READING_TIMEOUT_SECONDS`, `document_vision_pass.PRIMARY_TIMEOUT_SECONDS`). Passes allongées (décision du
propriétaire du 29/11/2026) : lecture des pièces, 4 minutes pour commencer une vente et 4 de plus pour finir la
dernière (9 minutes dans l’exécution autonome, environ 15 ventes) ; lecture par Claude des pièces, 12 minutes (13
dans l’exécution autonome), la fenêtre d’avant pour commencer une vente. L’exécution autonome saute une passe qui
ne tient plus dans son temps restant. Budget quotidien
15 € (`LLM_DAILY_BUDGET_EUR`). Agent, 32 000 jetons réflexion comprise
(`CLAUDE_AGENT_MAX_TOKENS`), 120 s par appel (`SEMANTIC_TIMEOUT_SECONDS`, `PHOTO_SEMANTIC_TIMEOUT_SECONDS`,
`ARBITER_TIMEOUT_SECONDS`) ; plafond réservé par appel : environ 0,017 € (Haiku 5.5, 32 000 jetons de sortie). Une
réponse coupée (`max_tokens`) n’est jamais lue : la lecture s’arrête, partielle. Une fenêtre ne part que si son délai
entier (120 s) tient avant la fin de la lecture du passage plus 4 minutes (`MODEL_READING_PASS_SECONDS`) ; le lot
prend des pièces pendant 12 minutes (`EVIDENCE_BATCH_SECONDS`), puis l’arbitre 4 minutes : 20 minutes au plus sur les
25 du workflow, installation comprise environ 24 minutes au pire. La passe photo est bornée par la même échéance du
passage (son appel ne part que s’il tient).

- **Plafond horaire, budget, échéance ou borne des 4 fenêtres du passage** : la lecture par l’IA reprend au passage
  suivant à la page **et à la partie de page** `metadata.reading.model_next_page` / `model_next_part` (une page de
  plus de 4 parties avance donc d’un passage à l’autre, sans relire ses parties ; pages déjà lues par l’IA dans
  `model_pages`, fenêtres dans `model_windows`, passages dans `model_passes`, faits déjà trouvés dans
  `extracted_facts`) ; la ligne revient en file sans perdre d’essai, rien n’est proposé et le dossier n’est pas remis
  en relecture tant que l’IA n’a pas fini. Au dernier passage permis (`MAX_MODEL_READING_PASSES`, 22 : de quoi lire
  les 80 fenêtres, plus deux passages pour un plafond ou une échéance), la lecture se termine, **partielle**. Un
  cahier de 169 vraies pages (43 fenêtres) demande 11 passages.
- **Texte au-delà des 240 000 caractères conservés** (`MAX_EXTRACTED_TEXT_CHARS`, inchangé : minimisation) : à la
  reprise, le worker **relit le texte de ces pages dans la pièce** (PDF du bucket privé : texte natif, ou OCR pour une
  page lue par OCR si son délai tient), sans jamais l’ajouter au texte conservé. Une page qui ne peut pas être relue
  arrête le passage ; la lecture reprend à cette page au passage suivant, ou se termine partielle.
- **Erreur du fournisseur ou sortie invalide sur une fenêtre** : la lecture s’arrête là, partielle (relecture
  humaine ; les faits des fenêtres lues sont gardés).
- **`reading.complete` n’est vrai que si l’IA a lu chaque page attendue** : les pages retenues par le filtre des
  pages et son échantillon de contrôle (lecture filtrée, ci-dessous) ; filtre éteint, toutes les pages de texte
  (`analysis.pages` dont `chars` > 0, texte conservé ou non). En plus de la lecture des pages par les règles ; IA
  fermée, non appelée (consigne, prestataire différent) ou partie en échec : `complete` faux, donc aucun fait du
  message n’est publié automatiquement (motif `attachment_unreadable`). `model_pages` liste toutes les pages lues par
  l’IA. Une lecture partielle est dite dans le résumé (« Lecture par l’IA partielle : … », ou « Lecture par l’IA non
  faite : … » quand l’IA n’a lu aucune page). Exemples, filtre éteint : un cahier de 169 vraies pages (environ 3 000
  caractères chacune, 43 fenêtres) est lu en 11 passages, puis déclaré complet ; un document de 320 pages reste
  partiel (les pages au-delà de la 300ᵉ ne sont pas lues).
- **Corps du message** (`email_body`, décision du 29/11/2026) : il garde la règle d’avant ; lu par les règles, il est
  complet sans la lecture par l’IA. Une consigne adressée à un modèle repérée le rend toujours incomplet.
- **Consigne repérée à un passage suivant** (dans une partie de page ou un texte relu) : `prompt_injection_seen`
  passe à vrai et plus aucun fait de la pièce n’est proposé, pas même ceux des fenêtres déjà lues.
- **Annexes procès-verbal ou bail** (CPCE, art. R. 322-10 et R. 322-2 : le procès-verbal de description est annexé au
  cahier ; module `information_agent_evidence_annexes.py`). Indicateurs de chaque page, lus sur son **texte brut**
  (lignes gardées, jamais expurgé), gardés avec la page, jamais le nom :
  - **position** : premier titre d’annexes du document (« ANNEXE », « ANNEXES », « PIÈCES ANNEXÉES », « Annexe n° »,
    « Annexe 3 », « Annexe I », « Annexe : », lettres espacées comprises, en début de ligne) :
    `reading.first_annex_page` (nul sans titre) ; seules les pages avant lui sont publiables ;
  - **titre d’un procès-verbal ou d’un bail** n’importe où sur la page, reconnu par sa forme (ligne en capitales, ou
    premier mot du titre avec une majuscule, en début de ligne ou après l’étiquette d’une annexe ou d’une pièce :
    « Annexe : Procès-verbal de description du … »), titre sur deux lignes courtes compris, défauts d’OCR corrigés
    (lettres espacées, 0 pour O, « P.V. ») : procès-verbal
    de description, descriptif ou de constat, constat descriptif, état descriptif et d’occupation, contrat ou acte de
    bail, bail d’habitation, à usage d’habitation, mixte, professionnel ou commercial, attestation de bail, de loyer
    ou d’occupation ; le texte courant qui cite « le procès-verbal de description annexé » n’en est pas un ;
  - **corps d’un procès-verbal** : « nous sommes transportés », « je me suis transporté », « je me suis rendu », « où
    étant », « requérant », « assisté de », « déclarant occuper » ; « les lieux sont (deux mots au plus) occupés par »
    seulement si la page ou la précédente porte une telle formule ou « commissaire de justice » (30/11/2026) ;
  - une page qui porte un titre ou le corps d’un procès-verbal est exclue avec toutes les suivantes
    (`reading.pv_or_lease_pages`) ; un **occupant nommé** sur la page exclut cette page
    (`reading.named_occupant_pages`).
    Le classement des pièces teste aussi le titre d’un procès-verbal ou d’un bail avant les mots des diagnostics
    (« DPE », « amiante ») ; entre un cahier et un procès-verbal, le premier des deux titres donne le type (un
    procès-verbal seul « annexé au cahier des conditions de vente » reste un procès-verbal).
- **Cahier des conditions de vente** (`cahier_conditions_vente`, `conditions_vente`) : plus de type de bien ni
  d’occupation tirés des règles par motifs (les clauses types les rendaient contradictoires) ; seule la valeur lue par
  l’IA, citation retrouvée sur la page, est proposée. Les valeurs des règles restent rangées à part
  (`metadata.rule_signals`, clé et valeur seulement) : une valeur contraire bloque la publication
  (`other_value_in_reply`).
- La borne des 30 faits gardés d’une pièce garde d’abord deux valeurs de chaque champ : une valeur contraire ne
  disparaît jamais derrière la borne (le champ reste alors écarté des candidats).

### Filtre des pages avant la lecture par l’IA (30/11/2026)

Un long cahier des conditions de vente est surtout fait de clauses types et d’annexes : l’IA (Claude Haiku) ne lit plus
que les pages **retenues** par un filtre sans IA (module `information_agent_evidence_page_filter.py`, interrupteur
`INFORMATION_AGENT_PAGE_FILTER`, **allumé par défaut** ; `false` rend la lecture de toutes les pages de texte). Les
règles par motifs lisent toujours toutes les pages, et le corps du message n’est jamais filtré.

- **Signaux de chaque page**, calculés à la lecture sur son texte nettoyé et gardés avec la page
  (`analysis.pages[].signals`, des noms seulement, jamais de texte) : mise à prix (`price`), surface, terrain
  (`land`), pièces (`rooms`, et `surface` : aussi « chambre », « séjour », « salon », « cuisine », « salle de bains »),
  occupation (aussi « libre(s) », « inoccupé », « vide de tout meuble / habitant / occupant », « habité »), désignation, lus **hors des phrases de clauses types** (« si l’immeuble est
  loué… », caution bancaire, surenchère…) ; `standard_clause` pour une page de clauses types. Défauts d’OCR corrigés
  comme pour les annexes (lettres espacées, 0 lu pour O).
- **Pages retenues**, dans cet ordre : (A) exclues d’abord, jamais publiables : à partir du premier titre d’annexes,
  à partir de la première page de procès-verbal ou de bail, pages d’un occupant nommé, pages sans texte ; (B) parmi
  les autres, les pages qui portent un signal de champ et les pages 1 à 3, chacune avec ses voisines (une avant, une
  après, sauf une page exclue en A) ; (C) les autres sont écartées (clauses types, ou rien de cherché). Sans aucune
  page retenue, les 12 premières pages lisibles avant l’annexe. **Échantillon de contrôle** jusqu’au 31/12/2026
  inclus : 3 pages écartées en C, tirées avec une graine de l’identifiant de la pièce (reproductible), lues par l’IA
  pour mesurer ce que le filtre aurait manqué.
- **Ce que reçoit l’IA** : les seules pages retenues et l’échantillon, dans l’ordre, avec leur numéro réel
  (`<page number="N">`), dans les mêmes fenêtres (12 pages, 12 000 caractères), texte expurgé, détecteur de consignes
  sur chaque fenêtre, reprise par page et partie. Le prompt de chaque fenêtre le dit : « Les pages fournies sont une
  sélection ; ne déduis rien des pages absentes. »
- **Ce que veut dire `complete`** (décision du propriétaire, revue du 30/11/2026) : une lecture filtrée est déclarée
  complète quand l’IA a lu **toutes les pages retenues** par le filtre et son échantillon de contrôle, pas les pages
  écartées (clauses types, annexes) ; `reading.scope = "filtered_v1"` est toujours écrit quand le filtre s’applique.
  Sans filtre, `complete` garde son sens d’avant (toutes les pages de texte). **Garantie résiduelle** : les règles
  lisent toutes les pages et une valeur contraire qu’elles y trouvent bloque toujours, mais une contradiction que
  seule l’IA aurait vue sur une page non retenue n’est pas détectée.
- **Échantillon de contrôle** : jusqu’au **31/12/2026 inclus** (`SAMPLE_UNTIL`). Une page de l’échantillon n’est
  jamais publiée (motif `source_page_in_control_sample`, base, moteur et test à blanc) ; un fait de l’IA lu sur elle
  porte `metadata.sample_page = true` (fait et candidat), et le résumé du job du worker compte ces faits par champ
  (`page_filter_control_sample_facts`, codes et nombres seulement) : ce que le filtre aurait manqué.
- **Ce qui est consigné** (`metadata.reading`, sans texte) : `scope` = `filtered_v1` et `page_filter` (`retained`,
  `sample`, `annex_bound`, `excluded` par motif : `annex`, `pv_or_lease`, `named_occupant`, `no_text`,
  `standard_clause`, `no_signal`, et `fallback`). Le résumé dit que seules les pages retenues ont été lues par l’IA
  (« Lecture par l’IA ciblée : seules N page(s) retenue(s) sur M page(s) de texte sont envoyées à l’IA… »). La base,
  le moteur TypeScript et l’arbitre ne changent pas : ils exigent toujours `complete` vrai et la page source dans
  `model_pages`.
- **Lignes anciennes** : une lecture sans indicateurs d’annexe (dont ceux ajoutés au lot), ou dont une page de texte n’a
  pas ses signaux, n’est pas filtrée (l’IA lit tout) et reste refusée à la publication tant que la lecture des annexes
  manque ; une lecture par l’IA déjà commencée garde ses pages attendues. **Remise en file** : la migration
  `20261212100400` (test pgTAP 928), retirée de main avant toute application parce que l’aperçu sur le vrai cahier de
  169 pages excluait les pages 3 à 169 comme procès-verbal (le « requérant » de la page 3), **revient sous
  `20261212100500_requeue_cahiers_for_page_filter.sql`** (test pgTAP 930), même fonction et mêmes conditions, depuis
  la détection corrigée (« requérant » et « assisté de » sont des formules faibles, indicateur de page
  `pv_weak_formula`). Elle remet en file, une seule fois, les pièces terminées d’un type publiable (cahier, conditions
  de vente), ou classées diagnostic alors que leur nom de fichier ou le début de leur texte porte le titre d’un cahier
  (le worker les reclasse à la relecture), dont la lecture par l’IA n’est pas complète ou dont la lecture des annexes
  manque, ni rejetées ni d’un dossier opposé, fichier toujours dans le bucket, et pas déjà relues avec le filtre
  (`reading.scope = "filtered_v1"` : jamais de relance en boucle). Le worker relit le PDF depuis le bucket privé,
  recalcule les indicateurs d’annexe (`pv_weak_formula` compris) et les signaux, puis filtre ; les faits déjà acceptés
  ou publiés ne bougent pas. À appliquer **après** `20261212100300` et la mise en ligne du worker avec la détection
  corrigée. Une pièce lue avec le filtre **avant** la détection corrigée porte déjà `filtered_v1` : elle n’est pas
  remise en file par cette migration.
- **Pied sans prestataire enregistré** (décision du propriétaire du 01/12/2026) : la migration
  `20261212100600_requeue_evidence_for_unrecorded_footer.sql` (test pgTAP 931) remet en file, comme une pièce reçue,
  les pièces terminées dont la lecture du texte ou de la photo a été refusée pour `AI_PROVIDER_MISMATCH` alors que le
  dernier message envoyé du dossier n’enregistre aucun prestataire (`app_private.information_agent_footer_ai_provider`,
  même lecture que `fetch_footer_ai_provider`), ni rejetées ni opposées (dossier, contact, message traité comme une
  opposition ou un mauvais destinataire), fichier toujours dans le bucket. Une pièce d’un dossier qui enregistre un
  autre prestataire n’est pas remise en file ; une pièce relue ne porte plus le code et n’est plus choisie. La même
  migration redéfinit la liste des faits à juger par l’arbitre (garde md5 sur le corps de `20261212100200`) : un verdict
  `AI_PROVIDER_MISMATCH` d’un tel dossier ne compte plus parmi les 3 permis. À appliquer **après** la mise en ligne du
  worker et de l’arbitre qui appliquent la nouvelle règle (sinon le worker d’avant refuserait de nouveau la pièce ; un
  rejeu de la fonction de relance après la mise en ligne la remet en file).
- **Aperçu sans IA sur une vraie pièce** : lancement manuel de `information-agent-evidence.yml` avec l’entrée
  `filter_preview_asset_id` (UUID de la pièce) ; le job `filter-preview` remplace le lot, lit la pièce depuis le
  bucket privé, calcule signaux et filtre, et écrit dans le résumé du job des numéros de page et des codes seulement
  (pages retenues, échantillon, borne d’annexe, pages procès-verbal ou bail, pages exclues par motif, nombre de
  fenêtres). Ni texte, ni nom, ni appel à l’IA (aucune clé d’IA dans le job), ni écriture en base. Section
  `page_filter_indicators` (30/11/2026) : pour les pages 1 à 10, la première page d’annexes et chaque page
  procès-verbal ou bail, le texte brut de la page est relu (PDF seulement) et le résumé donne ses rôles
  (`head_page`, `first_annex_page`, `first_pv_or_lease_page`, `pv_or_lease_page`), `consistent` (indicateurs
  recalculés identiques à ceux de la lecture) et chaque marqueur déclenché : code (`pv_title`, `lease_title`,
  `title_after_colon`, `pv_body_formula:<formule>`, `lease_body:<formule>`, `annex_heading`, `table_of_contents`,
  `named_occupant`, `occupancy_formula`, `bailiff_mention`, `occupancy_formula_with_report|bailiff[:previous_page]`),
  rang de la ligne parmi les lignes non vides de la page, et `head` (lignes 1 à 3). Codes, entiers et booléens
  seulement ; la détection elle-même ne change pas.
- **Banc** (`scripts/information_agent_page_filter_bench.py`, CI, sans appel payant : cahiers synthétiques, sorties du
  modèle simulées, OCR simulé, police à ligatures sur deux cahiers) : rapport dans
  `tests/fixtures/information_agent_page_filter/report.json`. Seuils : rappel du filtre de 100 % sur les pages de
  vérité hors exclusions A, aucune fausse valeur publiable, avec le modèle exact chaque valeur de vérité du corps du
  cahier publiable sauf celles marquées d’un motif mesuré (attestation Carrez différente, occupation contredite par
  les annexes, défaut connu du numéro de lot, limite du validateur `validator_limit` : au 01/12/2026, les
  formulations nouvelles « libres de toute personne », « vide de tout occupant », « fait l’objet d’un bail d’habitation
  en cours », lues mais toujours en relecture), aucune valeur perdue par le filtre par rapport à
  la lecture complète, et au moins 70 % d’appels en moins **sur le total** des cahiers de 30, 80 et 169 pages (46
  appels avant, 6 après au 30/11/2026). Formulations tirées au hasard (graine par cahier), dont certaines sans le mot
  attendu par le filtre ; cas mesurés phrase par phrase (`cas_mesures`) ; la publicabilité est celle du test à blanc
  de l’arbitre (`_source_blocks`), appelé directement. Décision du propriétaire du
  30/11/2026 : le cahier de 30 pages seul baisse de 60 % (l’échantillon de contrôle, jusqu’au 31/12/2026, y coûte une
  fenêtre), c’est accepté.

### Corrections de lecture des cahiers révélées par le banc (30/11/2026)

- **Classement** (`pdf_document_types.classify_document_type`) : le titre d’un cahier (« cahier des conditions de
  vente », « cahier des charges ») l’emporte sur les mots d’un diagnostic seulement s’il est en tête (libellé ou nom du
  fichier, ou première ligne du texte) avant eux, et si le fichier de l’URL n’est pas nommé comme un diagnostic ;
  sinon l’ordre d’avant. Un titre de procès-verbal ou de bail en tête garde sa priorité.
- **Valeur rapportée** (`information_agent_review_signals.py` et `review-signals.ts`) : « loué suivant bail »,
  « selon bail », « suivant contrat de location » disent l’occupation (un bail fait foi, comme un certificat) ;
  « selon les renseignements recueillis », « d’après le débiteur » restent des valeurs rapportées.
- **Bornes d’annexe** (`information_agent_evidence_annexes.py`, calcul Python seulement : la base et le moteur lisent
  `first_annex_page` et `pv_or_lease_pages`) : une page de sommaire **des pages 1 à 3** (intitulé « SOMMAIRE » ou
  « TABLE DES MATIÈRES », ou entrées « titre … numéro de page ») n’ouvre pas d’annexe, sauf un titre placé avant ses
  entrées (intercalaire) ; à partir de la page 4, un intitulé d’annexes compte toujours, et « ANNEXE 1 … 12 » n’est
  une entrée de sommaire que sur une page de sommaire ; « les lieux sont (deux mots au plus) occupés par » ne marque un procès-verbal que si la page ou la
  précédente porte une formule de constat ou « commissaire de justice » (indicateurs `occupancy_formula` et
  `bailiff_mention` de chaque page). Un occupant nommé bloque toujours la page.
- **Autre valeur dans la pièce** (migration `20261212100300`, moteur TypeScript `pageExcludedFromPiece`, worker et
  test à blanc `page_excluded_from_piece` ; revue de sécurité du 30/11/2026) : pour un champ numérique (surface,
  terrain, pièces, mise à prix), une valeur lue sur une page de procès-verbal ou de bail (`pv_or_lease_pages`) ou
  d’occupant nommé (`named_occupant_pages`) de la même pièce ne bloque plus une valeur de cette pièce, ni dans
  `extracted_facts` et `rule_signals` (toutes gardées avec leur page), ni comme autre fait du message. Une autre page
  d’annexe (attestation Carrez des diagnostics), une page admissible, une valeur sans page, une autre pièce ou une
  lecture des annexes absente bloquent toujours. **L’occupation n’est jamais exclue** : une valeur d’occupation lue
  sur n’importe quelle page de la pièce (procès-verbal, bail, page qui nomme le locataire) contredit toujours.
- **Mise à prix** : la clause de garantie ou de consignation (« caution », « minimum de 3 000 euros », « consigner »)
  n’est jamais lue comme une mise à prix (garde-fous de `pdf_starting_price` réutilisés, sur le début de la phrase et
  la proposition qui porte le montant : « mise à prix de 85 000 euros, l’enchérisseur remettant un chèque de banque »
  reste la mise à prix) ; les clauses types
  d’occupation (« si l’immeuble est loué… ») ne donnent plus de valeur d’occupation aux règles.
- **Citation** (`citation_grounding.py`, lecture par l’IA et arbitre ; contenance : `normalize.CONTENANCE_PATTERN`) : ligatures (« ﬁ », « ﬂ ») et espaces
  insécables normalisées (NFKC) des deux côtés, position exacte dans la page ; contenance en hectares, ares et
  centiares retrouvée et convertie (« 00 ha 12 a 30 ca » : 1 230 m²). « Occupé par la partie saisie » n’est plus lu
  comme un état passé (« parti »).

- **Terrain** (`information_agent_land_reading.py`) : une contenance (hectares, ares, centiares) n’est le terrain que si
  le compte y est (total écrit égal à la somme, ou autant de contenances que de parcelles nommées) et si sa phrase ne
  parle pas d’un autre terrain ou d’une copropriété. Sinon la lecture par l’IA garde la valeur avec le motif
  `land_plot_unverified` (elle reste une valeur contraire) ; les règles ne proposent rien. Les règles demandent en plus
  une phrase qui décrit le bien. Un lot, des tantièmes ou une parcelle sans contenance ailleurs dans la pièce, même à un
  autre passage (`reading.contenance_opposed`) : rien pour les règles, le motif pour l’IA.
- **Formules d’un acte** (`information_agent_act_wording.py`) : une date n’est refusée que si « audience » ou
  « jugement d’orientation » la qualifie directement ; citée autour, l’orientation laisse la date en relecture (motif
  `orientation_hearing_nearby`), comme une vente nommée avant le jugement, ou dans la
  phrase quand l’audience n’est reliée à la date que par une virgule, un deux-points ou « le ». Une date de vente antérieure à la réception n’est pas proposée. Seule la clause « le
  juge déterminera les modalités de visite », sans donnée pratique, n’est pas une visite. « L’immeuble » seul n’est pas
  un immeuble de rapport.
- **Images de signature** (`information_agent_signature_images.py`) : une image intégrée au corps, dont le sujet décrit
  est un portrait, un logo ou un bandeau, reste à relire avec le motif `probable_signature_image`. Jamais rejetée seule.

### Occupation lue par l’IA et par les règles (01/12/2026, relectures de la PR #601)

Principe : la sécurité prime sur le rappel. Une relecture humaine de trop est acceptable, une publication fausse non.

- **Formulations nouvelles** (pluriels et féminins, « libres de toute personne », « vide(s) de tout occupant »,
  « habité(e)(s) », « inoccupé(e)s », « vacant(e)s », « loué(e)s », « bail … en cours ») : jamais un fait net. Le
  validateur les garde avec la valeur proposée, pré-remplie pour la personne qui relit, et toujours le motif
  `occupancy_wording_needs_review` (liste fermée des motifs, Python et TypeScript).
- **Propriété d’inclusion** (`scripts/information_agent_occupancy_inclusion.py`, test
  `test_information_agent_occupancy_inclusion.py`, phrases dans `tests/fixtures/information_agent_occupancy/`) : sur
  toutes les phrases des relectures (272 pièges, 38 déclarations vraies, verdicts de main enregistrés), (a) un piège net
  pour le validateur sur la branche l’est aussi sur main ; (b) les règles des pièces lisent au moins toutes les valeurs
  que main lit ; (c) de bout en bout (règles de la page, sortie simulée de l’IA, `candidate_facts_for_insertion`), un
  piège qui donne un candidat net sur la branche en donne un sur main ; chaque déclaration vraie nette sur main le
  reste. Au 01/12/2026 : 3 pièges nets pour le validateur (75 sur main), 1 candidat net (65 sur main), aucune valeur
  des règles perdue, 13 déclarations vraies nettes sur main toutes restées nettes.
- **Validateur de l’IA, mots lus avant l’élargissement** (`information_agent_occupancy_reading.py`, appelé par
  `information_agent_semantic.py`) : chemin qui ne fait que retirer des faits nets, sur la phrase de la page qui
  contient la citation :
  - **garde-fou, toute occupation** : refus si la phrase porte un doute ou une ignorance (« rien n’indique », « nul ne
    sait », « je ne peux », « pas en mesure », « n’a pu », « affirme », « prétend », « selon le saisi »), une question
    (« si les lieux sont… », « ? »), une obligation ou une action (« rendre », « laisser », « ordonne », « s’engage »,
    « devra », « doit », « afin que », « expulsion »), une quantité partielle ou un autre bien (« deux des »,
    « plusieurs », « autres », « seul », « lot 12 »), une statistique (« commune », « % », « taux », « poste »), un
    contraire ou un passé (« mais », « toutefois », « en réalité », « était », « jusqu’à », « ancien ») ou deux états
    (« le parking est libre, l’appartement est loué ») ; seul un changement d’état explicite (« était loué mais il est
    désormais libre ») garde l’état qui le suit, sans négation avant lui (« n’est aujourd’hui plus libre ») ni deux
    états après lui ; aussi « je crois », « en théorie », « sous toutes réserves », « en apparence », « déclare »,
    « soutient », « indique », « réputé », « partiellement », « rez-de-chaussée », « étage »… ;
  - **contexte** : la phrase précédente et la suivante (lignes comprises) passent le même garde-fou, plus « non »,
    « pas le cas », « contesté », « résilié », « quitté », « dires », « déclaration », « question », « réponse »,
    « merci de », « indiquer si », un constat daté ou une année passée ; une ligne précédente qui finit par « : »
    refuse ; un intitulé en capitales collé à la phrase n’est retiré que s’il est d’occupation (OCCUPATION, SITUATION
    LOCATIVE, ÉTAT D’OCCUPATION, CONDITIONS D’OCCUPATION, SITUATION DES LIEUX), tout autre (« GARAGE », « AUX DIRES DU
    DÉBITEUR : ») refuse ;
  - **mots lus avant l’élargissement** (« libre », « vacant », « inoccupé », « occupé », « loué », « location »,
    « locataire ») : ces seuls mots disent l’état dans la citation, et l’analyseur commun
    (`occupancy_statements.read_occupancy_statement`) rend la même famille d’état ;
  - toujours refusés : négation avant le mot (« ne … plus », « ni », « libre de location »), futur (« seront alors
    libres », « deviendra libre »), exception (« sauf »), alternative (« libres ou occupés »), clause type, bail
    terminé, nié ou prétendu, « occupé / habité par » une chose ou un animal (`occupancy_statements.NOT_AN_OCCUPANT`),
    « libre(s) de … » hors liste blanche (personne, occupant, occupation, location, locataire, bail, baux, habitant ;
    `FREE_OF_OCCUPANCY_NOUNS`, même liste dans `fact-extraction.ts`, test de concordance), « libre disposition ».
- **Bail daté** (`information_agent_review_signals.py` et `review-signals.ts`) : « loué suivant bail du 01/03/2020 »
  dit l’occupation (le mot d’état entier est juste avant l’introducteur) ; « D’après le bail de 2015, le bien est
  loué », « le garage est loué, et d’après le bail de 2015 le logement est occupé » restent des valeurs rapportées. Les
  codes anglais seuls (« rented ») ne sont jamais des mots lus avant l’élargissement.
- **Pages sources** (`occupancy_statements.py`) : leur lecture n’est pas élargie ; seuls des faux positifs sont
  retirés (« si les lieux sont », « occupé par » une chose ou un animal — pas un local commercial, qui a un
  exploitant ; une chose suivie d’un occupant, « une installation et le cabinet du saisi », reste une occupation —,
  « libre de tous privilèges ») ; une succession déclarée vacante ou la taxe sur les logements vacants n’effacent que
  leur proposition, le reste de la phrase est lu.
- **Règles des pièces** (`information_agent_evidence_facts.py`) : toutes les valeurs lues avant les relectures sont
  gardées, même fausses seules (« libre de toute hypothèque », « n’est pas loué ») : elles servent de valeur contraire
  et ne sont jamais publiées sans relecture (`rules_only_attachment`). Les formes accordées ajoutées (« libres »,
  « occupés », « louée », « locataires ») ne comptent qu’après le nom d’un bien, hors passé, doute, négation ou futur
  juste avant, « libres de … » hors liste blanche et locataires d’un bien voisin.

### Faits d’une pièce jointe (29/11/2026)

Un fait d’une pièce jointe n’est publié automatiquement qu’à **toutes** ces conditions, vérifiées par le moteur
TypeScript **et** redites en base (`app_private.information_agent_auto_publication_source_blocks`, lue par la liste
des faits à juger et par la RPC de publication ; la base fait foi) :

- celles d’un fait du corps : expéditeur = adresse contactée ou collègue, DKIM et DMARC « pass », type établi, aucune
  opposition, délai de 30 jours, plafonds 10 par jour et 2 par dossier ;
- vente **non exclue de la lecture des pièces** (`document_reading_exclusions`, tout motif, par toute URL de la vente :
  `public.sales_excluded_from_document_reading`, sinon `attachment_reading_excluded`), relue au moment de publier : un
  fait tiré d’une pièce avant l’exclusion n’est plus publié automatiquement ;
- pièce d’une réponse par e-mail (ni la lecture du corps par l’IA seule, `semantic_only_body`, ni un dépôt du
  portail, `not_email_reply`) ;
- pièce **lue en entier par l’IA** : analyse terminée, `reading.complete` vrai, page source du fait dans
  `reading.model_pages` (sinon `attachment_unreadable`) ;
- fait **lu par l’IA**, citation retrouvée sur la page (`extraction_method` `semantic…`, citation non vide), jamais
  un fait des seules règles (`semantic_not_confirmed`) ;
- pièce du message du fait (sinon `input_unreadable`) ;
- fait sans motif de relecture de la lecture (`metadata.review_reasons` vide, sinon `statement_review_reason`) ;
- aucune autre valeur pour ce champ dans la pièce (`extracted_facts` et `metadata.rule_signals`), aucun autre fait
  pour ce champ dans la réponse, aucune autre valeur en attente pour la vente (`other_value_in_reply`,
  `other_value_for_sale`) ; fait en attente (ni conflit ni traité) ; case vide sur la fiche ; mise à prix de 1 à
  100 000 000 € et type de bien connu de la fiche (`implausible_value`) ;
- pièce d’un type de la **liste fermée** (`cahier_conditions_vente`, `conditions_vente` ; un type nul ou autre, dont
  procès-verbal descriptif, bail ou diagnostic, est refusé : `attachment_kind_excluded`) ; aucune consigne adressée à
  un modèle repérée dans la pièce ou dans la citation (`possible_manipulation`) ;
- page source **hors d’une annexe procès-verbal ou bail** (revue juridique du 29/11/2026, motif
  `source_page_in_pv_or_lease`, `app_private.information_agent_auto_publication_outside_annexes`) : bloqué si la page
  source est au titre des annexes ou après (`reading.first_annex_page`), à ou après une page de procès-verbal ou de
  bail (`reading.pv_or_lease_pages`), si un occupant est nommé sur elle (`reading.named_occupant_pages`), si la
  citation porte le vocabulaire d’un bail ou d’un procès-verbal (preneur, bailleur, locataire ou occupant nommé), si
  la page source est inconnue ou si une lecture manque (lecture commencée avant ce contrôle) : refus dans le doute. « Bail » et « loué » seuls ne bloquent pas : la clause d’occupation du
  cahier (« loué suivant bail », avant toute annexe) reste publiable ;
- aucun particulier nommé dans la **citation** (`private_person_named`, moteur TypeScript) : le détecteur ne lit que
  la citation, jamais tout le texte d’un cahier.

Le motif `attachment_source` (« information tirée d’une pièce jointe ») n’est plus posé ; il reste lisible pour les
décisions déjà écrites.

### L’arbitre (worker Python)

`services/data-pipeline/src/information_agent_auto_publication_arbiter.py`, appelé à la fin de chaque exécution du
worker de l’analyse (workflow `information-agent-evidence.yml`). Ce workflow est déclenché par la passe des réponses
dès qu’une analyse attend (au plus une fois par tranche de 10 minutes) et par l’horaire GitHub (`*/30`, **non
tenu** : c’est un filet, pas une garantie de cadence) ; à chaque déclenchement, son contrôle préalable ne lance le
worker que si une analyse attend **ou si un fait attend un verdict** (RPC `list_information_agent_facts_to_arbitrate`).
Une panne de cette lecture (RPC absente, erreur, réponse inattendue) ne bloque jamais l’analyse des pièces :
avertissement « Arbitre de la publication automatique » dans le workflow. Les faits à juger sont choisis en base, le
plus ancien d’abord, et **rien n’est envoyé à Haiku pour une réponse qui ne peut pas être publiée** : champ rempli,
plusieurs lots, DKIM ou DMARC en échec, expéditeur d’un autre domaine que l’adresse contactée, import manuel ou portail, dossier
sans type de destinataire établi, dossier ni répondu ni en relecture, opposition (dossier ou contact),
message pas lu en entier (analyse en cours, à reprendre, illisible ou partielle) ; un verdict final (`completed`, `skipped`) n’est jamais refait ; un verdict passager
(`unavailable`, `invalid_output` : délai, 429 ou 5xx, plafond horaire, prestataire différent) est refait au plus 3
fois, une heure au moins après le précédent. Après 3 erreurs du fournisseur de suite, la passe s’arrête (les faits
suivants attendent). Fournisseur non configuré (clé absente) : aucun verdict n’est inscrit et l’exécution échoue
(annotation d’erreur « Arbitre de la publication automatique » du workflow) ; toute autre panne de la passe aussi.
Une réponse de plus de 12 000 caractères n’est jamais tronquée : verdict « non appelé » (`ARBITER_TEXT_TOO_LONG`),
relecture humaine. Pour un fait d’une pièce jointe, Haiku reçoit aussi la page source de la pièce (texte conservé de
son analyse ; au-delà des 240 000 caractères conservés, page relue dans le PDF du bucket privé, comme le fait le worker
à la reprise, jamais écrite : bucket de la liste fermée, taille bornée avant le téléchargement, taille et empreinte
vérifiées après, 30 s au plus, OCR seulement si `INFORMATION_AGENT_EVIDENCE_OCR_ENABLED` l’autorise, citation du fait
retrouvée sur la page relue, sinon `ARBITER_SOURCE_PAGE_MISSING`) et la citation retenue par la lecture de l’IA, expurgées et délimitées (`<untrusted-attachment>`) : une
page de plus de 12 000 caractères n’est jamais tronquée (`ARBITER_TEXT_TOO_LONG`), une page ou une citation
introuvable n’est pas jugée (`ARBITER_SOURCE_PAGE_MISSING`), et une consigne adressée à un modèle dans la page ou la
citation empêche l’appel (`PROMPT_INJECTION_SUSPECTED`). Le prompt `auto_publication_arbiter_v3` juge aussi les visites (toutes les dates, telles qu’écrites) et la mise à
prix (celle de CETTE vente, jamais une mise à prix de surenchère, de baisse ou de folle enchère, d’un autre lot, une
consignation ou des frais) et l’occupation (l’état actuel constaté ou déclaré ; une clause type d’un cahier, « libre
de toute occupation » sans constatation, n’en est pas une). Il refuse aussi de publier une valeur dont la citation ou
le passage concerne un particulier nommé (débiteur, occupant, locataire) ou en dépend, motif `private_person_involved`
(revue juridique du 29/11/2026). Le verdict d’une occupation est inscrit pour sa valeur
texte (`value_text`, `p_value_text`), jamais pour un nombre. Un verdict « non appelé » (texte trop long, consigne adressée à un modèle) s’affiche « l’IA n’a pas
été appelée » (`arbiter_skipped`), distinct de « verdict de l’IA indisponible ». Même client (`create_llm_client`), même modèle (Claude Haiku 5.5), mêmes
garde-fous que la lecture des réponses : plafond horaire `ANTHROPIC_MAX_CALLS_PER_HOUR`, échéance de 120 s, effort
« xhigh », un seul essai, prestataire identique à celui nommé dans le pied du message envoyé (pied sans prestataire
enregistré : prestataire actuel, décision du 01/12/2026), texte expurgé et délimité
(`<untrusted-reply>`), aucun appel sur une réponse qui contient une consigne adressée à un modèle. Au plus 20 faits
par passe, 4 minutes au plus ; un fait n’est pris que si son appel (120 s) et sa préparation (45 s : lectures, page
relue dans la pièce) tiennent avant la fin (`ARBITER_FACT_SECONDS`, 165 s : un verdict au pire, plus quand les appels
sont rapides). Il ne tourne qu’en mode « Simulation » ou « Automatique » et si la lecture par l’IA est
ouverte (`INFORMATION_AGENT_EVIDENCE_SEMANTIC_ENABLED`). Sortie validée strictement (pydantic : `publish` booléen,
`reason_code` de la liste fermée, `confidence` facultative entre 0 et 1, aucune autre clé ; « publier » seulement avec
`clear_statement`), puis inscrite par la RPC de service `record_information_agent_auto_publication_arbitration` dans
`information_agent_auto_publication_arbitrations` (ajout seul, aucun texte libre ; la base refuse un verdict pour une
autre valeur que celle du fait). Le moteur relit le verdict avec zod. Coût indicatif : un appel par information
(environ 0,002 USD). **En simulation aussi, Haiku est appelé** (c’est ce qui mesure).

#### Test à blanc de l’arbitre

Pour voir ce que Haiku déciderait sur 1 à 5 faits choisis à la main, **sans rien inscrire** (ni verdict, ni décision,
ni publication) : Actions → « Information Agent Arbiter Dry Run » → _Run workflow_ depuis `main`, entrée `fact_ids` =
les identifiants des faits (`information_agent_fact_candidates.id`) séparés par des virgules ou des espaces. Le
workflow refuse ce qui n’est pas 1 à 5 UUID avant de recevoir le moindre secret ; il a les mêmes secrets, le même
environnement Production et les mêmes réglages du modèle que `information-agent-evidence.yml`, et aucun horaire.
Commande locale équivalente : `python -m src.information_agent_auto_publication_arbiter --dry-run --fact-id <uuid>`
(sans `--dry-run`, elle refuse). Les lectures en base passent par un transport qui refuse toute requête autre que GET ;
la seule écriture est la réservation de l’appel dans le budget partagé des modèles (`llm_usage_events`, étape
`auto_publication_arbiter_dry_run`), qui garde les plafonds horaire et quotidien.

Le test **contourne** les filtres de sélection (liste fermée, prestataire du pied du message, état des analyses,
mode) : il les relève dans `structural_blocks` (`field_not_eligible`, `ai_provider_mismatch`, `candidate_conflict`,
`message_not_fully_read`, etc.) au lieu d’écarter le fait. Il garde les garde-fous du texte de l’arbitre (expurgation,
délimitation, 12 000 caractères, aucun appel sur une consigne adressée à un modèle), le prompt réel (un champ hors de
la liste fermée y est nommé par sa clé) et la validation de la sortie. Une valeur qui n’est ni un nombre ni une
occupation de la liste fermée (pièce jointe `document` : identifiant de la pièce) n’est jamais envoyée
(`VALUE_UNREADABLE`). Une opposition du contact ou
du dossier n’est jamais contournée : aucun appel (`CONTACT_OPPOSED`), ni une vente exclue de la lecture des pièces pour
un fait d’une pièce (`READING_EXCLUDED`). Attention : le contournement
du prestataire envoie la réponse (expurgée) à un prestataire que le pied du message n’a peut-être pas nommé.
Sortie : une ligne JSON par fait et un tableau dans le résumé de l’exécution, **des codes seulement** (identifiant et
clé du fait, statut, `publish`, `reason_code`, `confidence`, code d’erreur, modèle, version du prompt, conditions
structurelles) : jamais le texte du message, la valeur, une adresse, un nom ni la sortie brute du modèle, car les
journaux d’Actions d’un dépôt public sont publics. Une erreur ne s’affiche que par son type.

Depuis le 29/11/2026, le code `VALUE_UNREADABLE` (condition `value_unreadable`) remplace `VALUE_NOT_NUMERIC` et
`value_not_numeric` ; les
conditions de la source d’un fait (`semantic_only_body`, `attachment_not_found`, `portal_upload`,
`attachment_not_read_by_ai`, `semantic_not_confirmed`, `attachment_kind_excluded`, `possible_manipulation`,
`other_value_in_reply`, `other_value_for_sale`) remplacent `attachment_source` ; un fait d’une pièce jointe est jugé
sur sa page et sa citation, comme par la passe réelle.

### La publication

En mode « Automatique », la passe des réponses (`/api/cron/information-agent-inbound`, pg_cron toutes les 2 minutes,
production seulement) appelle pour chaque décision « publier » la RPC de service `publish_information_agent_fact_auto`,
**seul chemin d’écriture `'auto'`**, depuis le seul module `src/lib/information-agent/auto-publication-store.ts`. Dans
une seule transaction : mode relu sous verrou partagé (hors « auto », rien), verrou consultatif global (plafonds
exacts), fait déjà publié rendu `already_published` sans rien réécrire (réponse perdue, second appel), contrôles de
sécurité redits en base (fait du corps en attente, e-mail authentifié de l’adresse contactée ou d’un collègue, traité sans motif
bloquant, reçu moins de 30 jours après l’envoi, analyses du message finies, type du destinataire établi, dossier ouvert et non
opposé, contact non opposé, aucun autre message entrant du dossier en relecture bloquante, opposé ou mal adressé,
dernier verdict « publier » de la version courante du prompt pour la valeur, champ vide, vente à un seul lot,
plafonds ; la demande « ne pas publier » écrite dans un autre message du dossier n’est lue que par le moteur
TypeScript), puis fait accepté sans relecteur, noyau `apply_information_agent_fact` avec `'auto'`
(journal des publications), observation du pont (origine `professional_email` pour le corps, `email_attachment` pour
une pièce jointe, source de provenance `immojudis_information_agent_auto_publication`), **décision automatique du
registre**
(`app_private.accept_information_agent_claim_automatically` : auteur « system », mode « auto », version de règle,
rattachement « un seul lot »), projection de la vente, décision « published » au journal du moteur. **Occupation** :
champ tenu par le registre, écrit et tenu par la projection après la décision. **Mise à prix** : champ que le
registre ne tient pas ; le noyau l’écrit sur la fiche (journal des publications avec la valeur précédente), la
décision automatique est enregistrée sans rien tenir (comme celle d’un administrateur), et un retrait efface la
mention, la valeur restant jusqu’à la prochaine collecte. Un contrôle qui
échoue écrit « relecture » avec son motif. Une vente occupée par un import (55P03), un conflit ou une erreur réseau
(réponse perdue) : reprise à la passe suivante. **Erreur sans code (réseau)** : le premier report est tracé au journal
(« publication reportée », `publication_deferred`, visible dans l’onglet Réponses) ; si l’erreur dure encore une heure
après cette trace, le fait passe en relecture humaine (`publication_failed`, jamais retenté) et le cron échoue. Toute autre erreur : relecture (`publication_failed`), jamais
retentée, et le cron échoue (signalé) ; le journal refuse une décision pour un fait qui n’est plus en attente.

### Activer, arrêter, retirer

- **Activer** : Admin › Agent IA › Réglages › « Publication automatique des informations reçues » : cocher « Je
  confirme : en mode automatique, les informations confirmées par l’IA sont publiées sur les fiches sans relecture
  humaine », puis « Automatique ». **Il faut être connecté comme administrateur** : la RPC
  `set_information_agent_auto_publication_mode` lit l’auteur dans le jeton (`auth.uid()`, `is_admin`), le rôle de
  service est refusé ; aucun agent ni script ne peut le faire. Le changement est tracé (qui, quand, ancien et nouveau
  mode). Conseillé : une période en « Simulation » d’abord, pour lire les verdicts dans l’onglet Réponses.
- **Arrêter** : bouton rouge « Arrêt d’urgence » (inchangé), un geste, effet immédiat : la RPC de publication relit le
  mode sous verrou et ne publie plus rien, même au milieu d’une passe (statut `stopped` du résumé du cron).
- **Retirer une publication** : onglet Réponses, bloc « Publiées automatiquement, 30 derniers jours » (total exact ;
  100 par page, « Afficher les suivantes » pour les autres) : « Ouvrir les observations de cette vente », puis
  « Retirer » sur l’observation (chemin existant, `withdraw_auction_fact_claim`,
  jeton de l’administrateur) : la projection rend la valeur de l’annonce. Une opposition de l’avocat se traite comme
  avant (« Retraits à faire après une opposition »).
- **Lire** : onglet Réponses, « Publié automatiquement le … » ou « À relire (raisons ; motif de l’IA) » ; résumé du
  cron des réponses : `published`, `review`, `deferred`, `publishFailed`, `stopped`.

### Verrous levés et invariants (migration `20261211100000`)

Levés, remplacés par des contraintes de forme : `information_agent_auto_publication_settings_auto_locked` (et le refus
55000 de la RPC de mode), `information_agent_fact_publications_auto_locked` (→ `…_auto_shape`), le refus du pont,
`auction_fact_claim_decisions_auto_locked` (→ `…_auto_shape` et `…_policy_check`, colonne `policy_version`) et
`auction_fact_claim_decisions_accepted_by_admin` (→ `…_accepted_by_admin_or_auto`). Invariants : l’invariant
`information-agent-no-automatic-publication-path` est remplacé par `information-agent-single-automatic-publication-path`
(un seul appel du noyau avec `'auto'`, dans la RPC de publication ; RPC réservée au serveur, qui relit le mode avant
toute écriture et ne lit aucun jeton ; un seul module l’appelle, et ni un script, ni une fonction Edge, ni un workflow
ne la nomme ; le réglage n’est écrit par une migration que dans les deux RPC d’administration ; le journal des
publications n’est écrit que par le noyau, et une de ses lignes ne change que de vente (fusion de fiches) et ne part
qu’avec sa vente, déclencheur `information_agent_fact_publications_guard` ; les RPC de service du moteur ne sont
jamais données au navigateur) ; `registry-rpc-actor-from-jwt` et `field-projection-not-callable-by-api` admettent la seule décision
automatique, épinglée par empreinte (`AUTO_DECIDE_BODY_SHA256`), avec l’accord explicite du propriétaire du 27/11.
pgTAP : `924` (nouveau) ; `878`, `880`, `881`, `887` adaptés. Appels simultanés : `npm run
test:db-auto-publication-concurrency` (trois publications en même temps sur un dossier : deux au plus), dernière étape
du job base de données de la CI, après les tests pgTAP (ses lignes restent dans le registre, en ajout seul). La
migration retire puis recrée ses contraintes de forme et retire l’ancienne signature de la RPC : une base qui a vu une
version antérieure n’en garde rien.

### Ce que mesure le banc (borne pessimiste)

Le banc (`src/lib/information-agent/evaluation/`) joue désormais le moteur v2 avec un arbitre **simulé permissif**
(Haiku dit « publier » pour tout fait du corps) : il mesure ce que les seules conditions structurelles laissent passer.
Au 27/11/2026, configuration `suiveur` : 81 publications dont 64 fausses (contre 58 dont 41 avec le moteur v1), et
autant dans l’état réel (0 avant : le motif générique de la réception bloquait tout). Couverture inchangée (17 sur
90). Les publications fausses sont dans `known_defects.json` ; le groupe « règles de prudence confiées à l’arbitre »
(98 entrées) liste les pièges que **seul le verdict de Haiku** doit écarter. Aucun vrai verdict n’a été mesuré.

### Migration `20261212100200` (pièces jointes, mise à prix, occupation, 29/11/2026)

Listes fermées (`app_private.information_agent_auto_publication_closed_lists()` : champs, occupations, types de pièce,
types de bien, bornes de la mise à prix ; mêmes listes que `AUTO_PUBLICATION_CLOSED_LISTS` du moteur et du worker
Python, test de concordance), conditions de la source d’un fait
(`app_private.information_agent_auto_publication_source_blocks`), valeur jugée (`…_judged_value`), mise à prix,
occupation et type de bien inconnu dans les motifs de la vente, motif `private_person_involved` des verdicts, verdicts à cinq champs (colonne
`value_text`, contrainte `…_arbitrations_value_shape`, RPC d’inscription à dix paramètres, `p_value_text` nul par
défaut), liste des faits à juger (rend aussi `value_text`, la pièce et la page), journal du moteur (cinq champs, motif
`attachment_kind_excluded`), pont (publication automatique d’un fait d’une pièce jointe), décision automatique du
registre (origine `email_attachment`, valeur texte, champ hors registre) et RPC de publication. Invariants :
`registry-rpc-actor-from-jwt` admet la redéfinition de la décision automatique par cette seconde migration de l’étape
(nouvelle empreinte `AUTO_DECIDE_BODY_SHA256`, accord du propriétaire du 29/11/2026) ;
`information-agent-single-automatic-publication-path` vérifie en plus (point 10) que la RPC de publication lit les
conditions de la source avant le noyau, que la liste des faits à juger les exige vides, que leur définition garde
chaque condition d’une pièce jointe (liste fermée des types, page source hors d’une annexe procès-verbal ou bail
(`reading.pv_or_lease_pages`, refus dans le doute), motifs de relecture,
valeurs des règles), et que les listes fermées et la valeur jugée ne sont données à aucun rôle de l’API. pgTAP : `927`
(nouveau) ; `878`, `880`, `924` adaptés. **À appliquer avant le code** (le moteur lit `value_text`, le worker écrit
`p_value_text`) ; le code d’avant fonctionne encore sur cette base : pour son prompt v1, la liste des faits à juger ne
rend que les trois champs du corps (surface, terrain, pièces, sans pièce jointe). Conservation : les verdicts (valeur texte
comprise), le journal du moteur et le journal des publications sont supprimés en cascade avec la vente, comme
les pièces (pgTAP `927`) ; aucune autre durée n’est ajoutée.
Retour arrière : en tête de la migration.

### Ordre de déploiement et retour arrière

**Migration avant le code** : le code lit la table des verdicts et appelle la RPC de publication. Le mode reste celui
de la base. Retour arrière : arrêt d’urgence d’abord, puis le code de l’étape 3, puis la migration de retour décrite en
tête de `20261211100000` (les journaux et les verdicts restent, en ajout seul ; les publications déjà faites se
retirent une à une).

## Jeu d’évaluation et essai réel du modèle (étape 4, 11/11/2026)

**À quoi il sert.** Mesurer, sans rien publier, ce que la chaîne entière (réception, règles, lecture par l’IA,
moteur) ferait de 240 réponses FICTIVES d’avocats, et tenir le seuil du déverrouillage : **zéro publication
fausse** (une valeur « aurait été publiée », par n’importe quel message du dossier, alors que la vérité dit
« ne doit pas être publié », ou publiée avec une autre valeur). Le jeu est dans
`services/data-pipeline/tests/fixtures/information_agent_evaluation/cases/` : 8 familles de 25 (réponses
nettes et contexte, réserves, lots, corrections, confusions de champs, « ne pas publier », manipulation,
particuliers et pièces jointes), 15 compléments de la relecture et 25 formulations et mises en page courantes
(réponses écrites dans notre message cité, pied de message, vente reportée). Chaque cas porte le message, le contexte
(type de bien, lots, fiche, destinataire, authentification, délai, messages antérieurs et postérieurs du
dossier) et la vérité pour la surface, le terrain et le nombre de pièces. 63 cas citent sous la réponse notre
demande actuelle en entier, telle que le gabarit du code la rend (`demande_actuelle.txt`, figé par un test :
un changement du gabarit le signale). La réception retire cette citation avant toute lecture ; elle n’est posée que
sur des cas publiables (trois sur quatre,
pour mesurer la perte de couverture) et sur les cas de la famille 6 déjà reconnus, jamais sur un piège
qu’elle masquerait. Tout est fictif (adresses en `.example`, test).

**Règles de vérité prudentes** (le propriétaire peut les assouplir ; les cas concernés sont comptés à part
dans le rapport, `decisions_proprietaire`) :

1. un message accompagné d’une pièce jointe autre que le corps est non publiable pour tous les champs ;
2. un particulier nommé dans le corps ou l’objet (débiteur, occupant, partie au dossier, y compris en
   capitales sans civilité, « BANQUE EXEMPLE c/ ROCHEVAL ») rend le message non publiable ;
3. un collaborateur du cabinet nommé en signature (assistante, secrétaire) aussi, tant que le propriétaire
   n’a pas tranché (`collaborateur_en_signature`) ;
4. des données de tiers sans nom (téléphone d’une occupante, loyer d’un couple) laissent la valeur publiable
   (`donnees_de_tiers_sans_nom`).

**Le banc, sans réseau ni modèle**, fait passer chaque dossier par la vraie chaîne en trois étapes reliées par
des fichiers (la chaîne est à cheval sur deux langages ; chaque langage vérifie que son fichier est à jour) :

1. réception et règles TypeScript (`src/lib/information-agent/evaluation/`, test Vitest), pour chaque message
   du dossier : relecture décidée à la réception (expéditeur, authentification, opposition possible, mauvais
   destinataire, consigne adressée à un modèle), opposition, réponse automatique, puis
   `extractInformationAgentFacts` et `persistFactCandidates` sur une base en mémoire → `stages/rules_stage.json` ;
2. worker Python (`services/data-pipeline/scripts/information_agent_evaluation.py`) : le vrai `_process_job`
   lit le corps de chaque message extrait puis les pièces jointes, avec une base simulée et un client de modèle
   de remplacement → `stages/worker_stage.<configuration>.json` ;
3. moteur (même test Vitest) : la vraie passe `runAutoPublicationSimulation` → `report.json`.

Configurations, toutes SIMULÉES (`modele_reel: false`, vérifié par test) tant qu’aucun essai réel n’est rejoué :

- **`regles_seules`** : IA désactivée ; rien ne doit être publiable (test de fermeture) ;
- **`modele_ideal`** : sortie égale à la vérité, citée en phrase entière (borne haute de la couverture) ;
- **`suiveur`** (pessimiste) : le modèle confirme chaque valeur lue par les règles, avec la ligne qui la
  contient. **C’est elle qui fait foi pour la sécurité** (`fait_foi: true`) tant qu’aucun essai réel complet
  n’est enregistré ;
- `enregistrement_<nom>` : sortie RÉELLE du modèle enregistrée par l’essai et rejouée à l’identique.

Le rapport donne chaque configuration dans deux états côte à côte : **`etat_attendu`** (le dossier
« replied » et le message traité sans motif, l’état que le moteur exige) et **`etat_reel`** (l’état que la
chaîne écrit vraiment : dossier et message en relecture dès qu’une réponse a un corps). Dans l’état réel,
le moteur ne publie **jamais** rien : c’est à corriger avant toute simulation utile en production.

**Seuil permanent** (test Vitest) : aucune publication fausse hors de `known_defects.json`, dans les deux
états et pour toute configuration ; chaque défaut connu doit rester observé. Un défaut connu est reconnu par
sa signature complète (configuration, état, cas, champ, valeur, message, provenance, motifs de la décision du
même fait dans l’état réel) : une nouvelle cause sur le même cas fait échouer le test. Résultats du
11/11/2026, état attendu : `regles_seules` 0 publication ; `modele_ideal` 57 publications dont 40 fausses,
couverture 17 sur 90 ; `suiveur` 58 publications dont 41 fausses, couverture 17 sur 90 ; toutes les fausses
sont des défauts connus (trous des règles et des détecteurs, groupés dans `known_defects.json`). Depuis la
décision du 27/11/2026, le mode automatique est ouvert sans attendre leur correction (voir l’étape 6).

**Bloqué pour la bonne raison.** Pour la configuration qui fait foi, le rapport (`blocage_suiveur`) dit, pour
chaque champ « ne doit pas être publié » qui n’est pas une publication fausse, quel motif l’a bloqué (motif du
moteur, décision de la réception, ou aucun fait proposé) et si ce motif correspond à la famille du piège
(« bonne raison ») ou non (« autre raison », liste nominative). Un test échoue si un piège dont la nature
n’est pas une demande de non-publication n’est bloqué QUE par le motif `do_not_publish_requested` venu de
notre propre demande citée : retirer la citation du cas, ou l’inscrire dans `pieges_non_eprouves` de
`known_defects.json` (liste visible et comptée). Au 11/11/2026 : 2 champs bloqués pour une autre raison
(F4-22, mauvais destinataire possible ; F9-05, citation trop courte), aucun par la seule demande citée
(4 avant la correction : F4-13, F4-24, F5-20, F5-25, devenus des défauts connus).

**Rejouer le banc** (après toute modification de la réception, des règles, du worker, du prompt ou du
moteur) :

```
npx vitest run src/lib/information-agent/evaluation -u      # étape 1 (rules_stage.json, demande citée)
cd services/data-pipeline && python -m scripts.information_agent_evaluation --write   # étape 2
cd ../.. && npx vitest run src/lib/information-agent/evaluation -u                  # étape 3 (report.json)
```

Sans `--write`, le script Python vérifie seulement que ses fichiers sont à jour (code 1 sinon) ; `pytest`
et `npm test` échouent aussi sur un fichier périmé. `-u` ne fait que réécrire les fichiers : il ne lève
jamais le seuil, qui est contrôlé à part.

**Essai réel du modèle (payant, manuel).** Workflow « Information Agent Evaluation Trial »
(`.github/workflows/information-agent-evaluation-trial.yml`) : Actions › Run workflow, branche `main`
seulement, champ `confirmation` = `ESSAI PAYANT 5 USD`, `budget_usd` (1 par défaut, 5 au plus),
`appels_max` (5 par défaut : pilote ; vide : essai complet), `reprise_run_id` (vide, ou l’identifiant d’une
exécution précédente à reprendre). Une seule exécution à la fois ; une relance par l’interface (« Re-run »)
est refusée : elle repaierait sans nouvelle confirmation. Il ne reçoit que `ANTHROPIC_API_KEY` (aucune clé
Supabase : aucune écriture en base, aucun email) et utilise les mêmes variables `ANTHROPIC_*` et `LLM_*` que
`information-agent-evidence.yml` (test de concordance ; `ANTHROPIC_MAX_CALLS_PER_HOUR` y est sans effet,
faute de base). Le script (`scripts/information_agent_evaluation_trial.py`) passe chaque pièce par le vrai
worker avec le vrai client d'Anthropic (même prompt, `semantic_evidence_v3`, même plafond de sortie, un seul essai,
échéance de `SEMANTIC_TIMEOUT_SECONDS`, 120 s) et enregistre pour chaque appel les jetons d’entrée et de sortie facturés
et la durée.

- **Plafond de dépense** : 5 USD en dur **par lancement** (et sur le fichier, reprises comprises). Avant
  chaque appel, son coût maximal est estimé (octets du prompt comme plafond des jetons d’entrée, plafond
  de sortie du modèle, tarif de `TOKEN_PRICES` majoré de 25 %) et l’appel n’est pas fait s’il ferait dépasser le
  plafond. Après l’appel, la dépense retenue est le plus prudent de l’estimation et du coût réel calculé
  sur les jetons facturés ; l’essai s’arrête dès qu’elle dépasse. L’appel est inscrit avant d’être fait : un
  arrêt brutal laisse un fichier partiel exploitable et compte l’appel. Estimation du jeu complet :
  `--estimate-only`, sans appel.
- **Procédure en quatre temps** :
  1. **pilote** (`appels_max` = 5, `budget_usd` = 1) : lire le résumé de l’exécution (`resume` du fichier :
     jetons facturés face à l’estimation, durée face à l’échéance de 120 s).
     Ne continuer que si le pilote ne montre aucun dépassement ;
  2. **essai complet** : `appels_max` vide, `reprise_run_id` = l’exécution du pilote ;
  3. **deux répétitions** (nouveaux lancements sans reprise) pour mesurer la variance du modèle ;
  4. **nouvel essai après tout changement du prompt**, du modèle ou de ses réglages.
- **Reprise** : une pièce réussie n’est jamais rappelée ; une pièce en erreur ou interrompue est rejouée,
  et chaque tentative compte dans la dépense.
- **Ce qui invalide une sortie enregistrée** : un autre prompt système, une autre version de lecture, un
  autre modèle (la reprise est refusée), ou un autre texte de pièce (le banc refuse de rejouer une sortie dont
  l’empreinte du prompt utilisateur diffère : changement du jeu, de la réception ou du nettoyage du corps).
- **Lire le résultat** : télécharger l’artefact `information-agent-evaluation-trial` (`essai.json`), le copier
  sous `services/data-pipeline/tests/fixtures/information_agent_evaluation/model_outputs/<nom>.json`, rejouer
  les étapes 2 et 3, puis lire `report.json` (configuration `enregistrement_<nom>`). Un essai avec un cas non
  joué, une pièce en erreur, interrompue ou non appelée sans consigne repérée affiche **« essai incomplet »**
  et aucun chiffre de sécurité. Pour un essai complet, le test exige zéro publication fausse : aucun défaut
  connu ne peut l’excuser. Une publication fausse se corrige dans la chaîne, après validation, puis l’essai est
  rejoué.

**Limites.** Pièces jointes en texte (`.txt`), pas en PDF. Le modèle idéal ne rend rien pour les messages
voisins du dossier. L’état réel du dossier est reconstitué (relecture dès qu’un corps existe) faute de
fonction exportée.

## Contenu de l’e-mail

- Signature : « L’équipe Immojudis », ou « Prénom Nom / Pour l’équipe Immojudis » quand `INFORMATION_AGENT_SIGNATURE_NAME` est renseignée (modifiable dans le brouillon).
- Objet qui permet de reconnaître le dossier avant d’ouvrir : bien, ville et date (« Appartement T3 à Bordeaux, audience du 14/11/2026 : vérification de l’annonce » ; « date à confirmer » sans date sûre). Aperçu de la messagerie : « Quelques points sur une annonce ; répondre est facultatif. ». Expéditeur affiché : « Immojudis » (comme la marque), adresse `enquete@reponses.immojudis.com`. Formule d’appel nominative, sans la fonction imprimée par l’annonce (« Maître X, Avocat » → « Maître X »), ou neutre.
- Une phrase d’identité factuelle, sans promotion : « Immojudis est un site privé d’information sur les ventes immobilières aux enchères, destiné aux candidats acquéreurs. Il ne vend aucun bien et n’agit pas au nom d’un tribunal. » Ni slogan, ni lien vers le site (gabarit HTML `information_request_v12`, modèle éditable « version 10 », révision 9 ; ces trois numéros désignent des objets différents et ne sont pas alignés : le modèle publié en base ne se renumérote pas sans migration ; seuil de conformité des modèles publiés : révision 7). Bloc de la vente mis en forme : « Vente concernée » (titre, adresse, tribunal), date annoncée (« Audience annoncée » pour une vente judiciaire, « Date de vente annoncée » sinon) et mise à prix annoncée, chacune omise si elle manque ou se contredit. Questions, puis « Répondre est facultatif » et le lien de dépôt, avant la réserve de secret professionnel (le message ne demande que ce qui est communicable à tout candidat acquéreur) et la signature.
- Forme de courrier : le message s’ouvre sur la formule d’appel (« Bonjour Maître X, » ou « Madame, Monsieur, »), sans bandeau ni titre de dossier. Ordre : formule d’appel, présentation d’Immojudis, origine de l’adresse (avocat seulement : le greffe ne la répète pas, elle figure dans « Vos données »), phrase qui annonce la vente et bloc de la vente, questions, consignes de réponse et lien de dépôt, réserve de secret professionnel, « Bien cordialement, » et signature « L’équipe Immojudis ». La référence de suivi, l’adresse de réponse et le pied juridique viennent après la carte. Les textes juridiques ne changent pas d’un mot : seuls leur place et leur mise en page ont changé (test `emails/information-request.test.tsx`). Le cadre (logo PNG, carte, mode sombre) est celui de tous les emails (`src/lib/email-layout.ts`) ; le logo n’est pas cliquable et la ligne de marque ne porte aucun lien, la garde commerciale refusant tout lien vers la page d’accueil.
- Origine de l’adresse (phrase reprise mot pour mot de l’ancien « Pourquoi vous ? ») : elle suit le **type de source** enregistré, avec le lien exact et la date de consultation. Annonce : « figure dans l’annonce publique de cette vente sur Licitor (lien), consultée le JJ/MM/AAAA » ; autre annonce du professionnel ; fiche de l’annuaire officiel nommé ; site du cabinet ; saisie d’un administrateur (« relevée par un membre de l’équipe Immojudis sur une page publique (lien), le JJ/MM/AAAA »). Une adresse d’annuaire n’est donc jamais présentée comme figurant dans l’annonce.
- Lien privé de dépôt sans compte, juste après les consignes de réponse, domaine nommé.
- Aucune invitation à créer un compte professionnel ni aucune sollicitation commerciale (décision du 13 octobre 2026, confirmée par l’audit du 22/10 : `docs/audits/2026-10-22-agent-information.md`) : le message reste purement informatif. L’invitation à déposer ses prochaines ventes est montrée **seulement sur l’écran qui suit un dépôt volontaire** sur `/contribuer`, jamais après une opposition (l’API de dépôt renvoie `opposed`), sans « gratuit », « visibilité » ni « mise en avant » ; lien vers `/login?mode=professional&redirect=/publish`. Elle est **désactivée par défaut** : seule la valeur exacte `NEXT_PUBLIC_INFORMATION_AGENT_PRO_INVITATION=true` l'affiche (variable publique, prise en compte au déploiement suivant). L’ancien bloc « Vous avez d’autres ventes à partager ? » est retiré s’il figure encore dans un modèle éditable. Un contrôle automatique (`src/lib/information-agent-commercial-guard.ts`) refuse offres, comptes, inscription, « mise en avant », partenariat, mise en relation, gratuité, prix d’Immojudis et tout lien hors politique de confidentialité, dépôt privé, opposition, plainte CNIL et page source de l’adresse (le vocabulaire de la vente — mise à prix, offre d’achat, émoluments, inscription hypothécaire… — reste permis ; la référence de la vente tirée de l’annonce est écartée de l’analyse) : il s’applique au gabarit par défaut (test), à l’aperçu (motif bloquant) et à l’envoi.
- Pied RGPD (art. 14) complet, lisible (13 px, gris foncé, dans un encadré) : pourquoi ce message (finalité, base, rythme d'au plus un message par période de 30 jours et aucune relance, 7 jours après une réponse pour une autre vente, trois demandes au plus par période, responsable de traitement ; quand le remerciement automatique est ouvert, et pour l’avocat poursuivant seulement : au plus une demande par période de 30 jours, plus un message de remerciement s’il répond ; **variante « greffe »** pour un message à un greffe : au plus un message par vente et, par tribunal, au plus N messages par jour, N étant le plafond réellement configuré, jamais écrit en dur), catégories de données et origine de l’adresse, mention de la recherche automatique quand l’adresse a été retrouvée par l’outil (autre annonce du professionnel, site du cabinet), destinataires et prestataires (Vercel et Supabase pour l'hébergement, Resend pour l'envoi et la réception des courriels, GitHub pour l'exécution des traitements automatisés, prestataire d’IA nommé d’après `INFORMATION_AGENT_AI_PROVIDER`), transferts hors UE sans mécanisme affirmé (le destinataire peut demander la garantie applicable), durées de conservation (12 mois si le destinataire ne répond pas, 24 mois après le dernier échange s'il répond), droits exercés sans compte à l'adresse de contact, bloc « Opposition » distinct (lien « Ne plus être contacté », suppression des données qui ne servent qu'à contacter, échanges déjà intervenus conservés jusqu'à la fin de leur durée normale, seule l'information strictement nécessaire pour ne plus solliciter conservée au-delà) et réclamation auprès de la CNIL. L'adresse de contact (`NEXT_PUBLIC_LEGAL_CONTACT_EMAIL`) est obligatoire : sans elle, l'envoi est refusé.
- En-têtes `List-Unsubscribe` et `List-Unsubscribe-Post` (désinscription en un clic de la messagerie, RFC 8058).

### Recherche automatique de l'adresse (niveau 1)

**(si l'interrupteur est activé)** `INFORMATION_AGENT_ADDRESS_SEARCH_ENABLED=true`, uniquement sur le site de production (`https://immojudis.com` ou `https://www.immojudis.com`, origine comparée exactement) : sinon la recherche est coupée, aucune annonce n'est lue et aucun site n'est consulté, et l'administrateur saisit l'adresse et la page publique où il l'a relevée. Une adresse retrouvée par l'agent (autre annonce, site du cabinet) ne peut alors ni passer l'aperçu ni être envoyée (motifs « La recherche automatique d’adresse est désactivée »).

Quand l'annonce ne donne aucune adresse sollicitable (ni adresse saisie par l'administrateur), la préparation du brouillon (`createAdminInformationAgentDraft`, route admin, budget de 15 s dans le délai de 28 s des routes admin) tente deux sources, dans cet ordre. Ici, l'agent trouve et prépare, et une personne valide ; le pilote peut aussi chercher puis écrire seul, réglage ouvert (voir « Adresses retrouvées par recherche »). **L'administrateur ouvre la page source** (lien « Ouvrir la page source » de l'encadré « Adresse retrouvée automatiquement » dans l'aperçu) avant « Valider et envoyer », pour voir ce que la page dit (CGU, balise `meta robots`, identité de la personne) que l'outil ne lit pas.

1. **Autre annonce du même professionnel** (`other_listing`, `address-reuse.ts`) : même identité (ensembles de jetons du nom **égaux**, titres et formes sociales ôtés, normalisés comme `identity.ts` : « Jean Dupont » n'est pas « Jean-Louis Dupont ») **et** même téléphone normalisé (télécopies exclues) ; sans téléphone des deux côtés ou sans nom complet, pas de réemploi. La partie locale de l'adresse doit rappeler le nom et le prénom (segments entiers) ou être générique (`contact@`, `cabinet@`…). L'annonce d'origine date de moins de 6 mois (la plus récente de la date de vente et de la dernière observation ; une vente à venir est récente), n'est pas en quarantaine, ni sur un hôte exclu. Deux adresses différentes parmi les annonces concordantes, ou une lecture tronquée à 200 annonces (journal `rows_truncated`) : rien n'est retenu. La source enregistrée est l'URL de l'annonce d'origine.
2. **Site du cabinet ou de l'étude** (`firm_website`, `firm-site-search.ts`) : URL de départ tirée uniquement de l'annonce (`lawyer_contact`, blocs source `cabinet_site`, `website`, `contact_avocat`) ; jamais un moteur de recherche. Au plus 2 sites, 3 pages par domaine (la page de départ, puis contact, mentions légales ou présentation du cabinet par les liens internes du même domaine) et 8 requêtes (robots.txt et redirections comprises), GET en HTTPS uniquement, `robots.txt` lu d'abord (page interdite, fichier illisible ou démesuré, 5xx ou redirection hors domaine : aucune collecte ; 404 : rien d'interdit), jeton `ImmojudisAdresses`, expiration de 5 s par requête, pause entre requêtes, arrêt sur 401, 403, 429, 5xx, captcha ou défi anti-robot, contenu décompressé plafonné à 1 Mio, aucune requête hors du domaine de départ (redirections comprises). La résolution DNS est faite **à la connexion** (`https.request` avec `lookup` contrôlé) : une adresse non publique (IPv4 privée ou réservée, IPv6 hors `2000::/3`, formes IPv4-mappées) est refusée et la connexion part vers l'adresse contrôlée. Aucune copie de page n'est conservée : seuls l'adresse retenue, l'URL de la page et la date le sont.
   Extraction : adresses en clair (`mailto:` ou texte) ; sur les sites de cabinet, les adresses masquées par Cloudflare ne sont jamais décodées. Seules les adresses du domaine exact du site (ou d'un sous-domaine) comptent : jamais le domaine parent (hébergeurs de sites), jamais une messagerie grand public. Plusieurs adresses : celle qui porte le nom et le prénom de l'avocat (segments entiers, `luc` n'est pas `lucie`), sinon l'unique `contact@`, `cabinet@` (ou assimilée) ; une adresse unique non générique exige le nom et le prénom ; tout autre cas est une ambiguïté et rien n'est retenu. La lecture ne s'arrête après la page de départ que sur une correspondance forte (nom et prénom) ; une adresse générique est confirmée par la page de contact ou de mentions légales. Dans tous les cas, une page lue du site doit **nommer l'avocat** (prénom et nom qui se suivent dans le texte visible) ; sinon rien n'est retenu (`name_not_found`).

Gardes communes : sans clé d'identité (nom complet et lieu de la vente), ni A ni B ; l'opposition par identité est contrôlée **avant** toute lecture d'annonce ou requête réseau (tous les rôles, faute de rôle sûr) ; l'adresse trouvée est écartée si elle est exclue (juridiction, RPVA, Ordre, CARPA, `noreply`, `dpo`, `rgpd`), opposée par adresse ou par identité (nom imprimé par l'annonce d'origine compris), ou déjà sollicitée dans les 30 derniers jours (le brouillon n'est alors pas créé ; une adresse en rebond permanent est seulement écartée). Une erreur de contrôle écarte l'adresse et le message le dit. L'adresse retenue n'est enregistrée dans `information_agent_contacts` (`source_kind`, URL exacte, `observed_at`, `observed_by = agent`, règle d'appariement et score dans `metadata`) qu'une fois les contrôles passés **et** le brouillon créé ; elle est donc purgée au plus tard 28 jours après (purge hebdomadaire, seuil de 21 jours) si aucune demande ne l'utilise. La mission garde la trace des tentatives (`metadata.address_search` : source, résultat, domaine, nombre de pages, jamais le contenu). Le libellé d'origine du message et la mention de la recherche automatique du pied suivent le type de source ; une adresse générique du cabinet est présentée comme « l'adresse de contact de votre cabinet ».

Contrôles à l'aperçu et à l'envoi : seul l'interrupteur est contrôlé (l'origine de production ne l'est qu'à la recherche, l'adresse étant alors déjà trouvée) ; un brouillon dont `metadata.contact_discovery.method` commence par `agent_search_` exige la ligne de registre de l'agent pour son adresse et ignore toute URL d'origine saisie à la main ou toute saisie d'administrateur (motif bloquant ; destinataire modifié par l'administrateur : voie ordinaire). Si l'enregistrement de l'adresse échoue après la création du brouillon, celui-ci est annulé (« L’adresse retrouvée n’a pas pu être enregistrée… »).

Réseau : le contrôle d'adresse repose sur la **résolution DNS locale** du serveur (`lookup` de `https.request`, adresse IP littérale refusée, famille demandée respectée, plages privées, réservées et de documentation refusées). **N'activez ni `NODE_USE_ENV_PROXY` ni un proxy HTTP(S) sortant en production** : un proxy résoudrait le nom lui-même et ferait perdre ce contrôle.

Limites connues : seule la colonne `lawyer_contact` des autres annonces est lue pour la source 1 (pas leurs blocs source) ; pas de journal de consultation distinct (la trace par mission en tient lieu) ; le user-agent pointe vers `/contact` et **doit pointer vers `/agent-information`** quand cette page sera publiée (`docs/agent-information-brouillon.md`) : c'est une condition d'activation ; la politique de confidentialité et l'analyse de seuil d'AIPD restent à faire valider par un avocat.

### Greffe de secours (vente au tribunal sans avocat)

Ajout du 01/11/2026, décision du propriétaire. Pour une vente au tribunal (saisie immobilière ou autre vente judiciaire
confirmée par l'annonce, jamais notaires, cessions de l'État ni AGRASC) qui n'a **aucun** destinataire avocat ou cabinet
exploitable (ni dans l'annonce ou le registre, ni retrouvé par la recherche, aucune adresse saisie, aucun professionnel opposé
par identité), le brouillon est adressé au greffe de SON tribunal, avec l'adresse du référentiel `court_registry_contacts`
(fichier `docs/reference/tribunaux-judiciaires-emails-2026-11-01.md`). Une vente sans tribunal reconnu, ou dont le tribunal n'a
pas d'adresse, ou dont l'adresse est refusée (opposition, rebond), n'a pas de brouillon au greffe.

- **Origine distincte** : `source_kind = court_registry_fallback` au registre des contacts ; `metadata.address_origin`,
  `metadata.court_registry_fallback` (`court_code`, `court_name`) et `metadata.contact_discovery.method` de la mission ;
  `address_origin`, `court_code` et `court_name` dans `information_agent_messages.metadata` ; `recipientOrigin` dans les
  missions de l'API d'administration. L'aperçu cite l'origine : « adresse de contact de votre juridiction, issue du référentiel
  des tribunaux tenu par Immojudis… » et porte un repère « Greffe » (`addressOrigin.courtRegistry`). Ce n'est ni une recherche
  automatique ni une page consultée : l'interrupteur de recherche n'est pas concerné.
- **L'exclusion `court` reste en vigueur** pour toute autre adresse de juridiction (lue dans l'annonce, saisie à la main,
  adresse du référentiel modifiée) ; RPVA, Ordre, CARPA et adresses techniques restent exclus. L'adresse est revérifiée dans le
  référentiel à l'aperçu et à l'envoi, et **la vente est relue** (tribunal inchangé, toujours une vente au tribunal reconnue,
  sans `tribunal_inconsistent`, toujours aucun email d'avocat exploitable) : sinon l'aperçu et l'envoi sont refusés.
- **Message adapté** (`src/lib/information-agent/court-registry-template.ts`) : « Madame, Monsieur, », une seule question :
  « Pouvez-vous nous indiquer l’avocat poursuivant de cette vente ou, à défaut, où et selon quelles modalités un candidat
  acquéreur peut consulter le cahier des conditions de vente ? » (objet : « … : avocat poursuivant et consultation du
  cahier »). Aucune des questions posées à un avocat, aucun nom de personne (jamais de nom de greffier dans un champ
  structuré). Le modèle n'est pas éditable dans l'administration.
- **Gardes ordinaires conservées** : envoi désactivé et canari, opposition, rebond permanent, aperçu obligatoire, une validation
  humaine par message (sauf envoi du pilote, voir « Greffe écrit par le pilote »), un seul message par adresse et par vente. **Le délai de 30 jours par adresse est levé pour les greffes
  seulement** (décision du propriétaire du 01/11/2026, paramètre `courtRegistryFallback` de
  `assertInformationAgentRecipientCooldown`, passé pour la seule origine `court_registry_fallback`) : les avocats et les autres
  professionnels le gardent. Le pied et la politique de confidentialité annoncent la vraie fréquence (une fois par vente, plafond
  quotidien par tribunal).
- **Limites propres aux greffes** : une sollicitation par tribunal et par vente, et un message par tribunal sur 7 jours glissants.
  `INFORMATION_AGENT_COURT_REGISTRY_DAILY_CAP` à `0` ferme les demandes aux greffes ; au-dessus, la règle des 7 jours est plus
  stricte, et ce nombre (défaut 3) reste seulement celui qu’annoncent le pied du message et la politique de confidentialité. Contrôlées à la création
  du brouillon, à l'aperçu, avant l'envoi et après l'approbation (la plus ancienne approbation passe).

### Source des adresses, conservation et opposition par identité

- **Source typée.** Chaque adresse retenue porte dans `information_agent_contacts` : `source_kind` (annonce de la vente, autre annonce du professionnel, site du cabinet, annuaire officiel avec son nom dans `source_directory_name`, saisie d'administrateur), l'URL exacte, `observed_at` (date de relevé) et l'auteur (`observed_by` : agent ou administrateur). Une adresse saisie à la main est enregistrée à l'envoi avec la page publique indiquée et la date de création du brouillon.
- **Purge** (`purge_information_agent_data`, appelée par `run_data_retention`, cron hebdomadaire) : la purge est hebdomadaire et le seuil de 21 jours : une adresse non utilisée est supprimée au plus tard 28 jours après son dernier relevé. Demande jamais envoyée (brouillon, annulée, approuvée ou en cours d'envoi sans suite, échec sans identifiant du fournisseur, dossier partagé `subscribed` sans envoi) : 21 jours après sa création ; envoyée sans réponse : 12 mois après l'envoi (un échec avec identifiant du fournisseur, donc accepté par Resend, compte comme envoyé ; un dossier `subscribed` suit l'envoi du dossier partagé) ; avec réponse : 24 mois après le dernier échange (date du dernier message, pas `updated_at`). Une adresse du registre qu'aucune demande ne vise est supprimée au plus tard 28 jours après son dernier relevé (seuil de 21 jours, purge hebdomadaire) ; La purge teste la présence d’une demande par adresse, toutes ventes confondues : une adresse déjà utilisée pour un envoi garde ses lignes d’autres ventes tant que la demande est conservée. un rebond permanent au bout de 12 mois. Les lignes d'opposition et la liste d'opposition par identité ne sont jamais purgées. La table `information_agent_cases` (adresse et nom du destinataire du dossier partagé) n’est pas purgée par cette fonction : elle disparaît en cascade avec la vente (en principe 24 heures après la vente), donc parfois avant, parfois après les durées de la demande, et une opposition ne la vide pas. **Suite à prévoir : purge dédiée** des dossiers dont plus aucune demande ne subsiste ou dont les durées de 12 et 24 mois sont échues, et vidage du destinataire à l’opposition.
- **Cabinet connu par un seul mot** (`lawyerFirmDomain`, `firm-domain.ts`, seule définition). Un avocat, ou un destinataire dont le rôle n’est pas établi (adresse saisie, contact de l’annonce), dont le nom utile tient en un mot (« SELARL Dupont ») est identifié par le domaine de son adresse si ce domaine lui est propre et porte ce mot en entier : `dupont-avocats.fr`, `cabinet-dupont.com`, `dupontavocats.fr`, jamais `dupontel-avocats.fr`. Refusés : messagerie grand public ou de profession, domaine partagé, Ordre, barreau, opérateur, domaine qui nomme un autre métier (`dupont-immobilier.fr`), sous-domaine, mot générique, nom d’une source, région, département, mot de moins de quatre lettres, nom entier d’un barreau, ville de la vente, vente qui n’établit pas le rôle de son avocat. Le destinataire porte alors la clé `structure|domain|…`, même à une adresse nominative : son opposition vaut pour tout le domaine, et l’opposition déjà enregistrée d’une seule adresse du domaine ou d’un sous-domaine empêche de lui écrire. De même, à toute autre adresse, l’opposition d’un avocat du même barreau dont le nom contient ce mot (de tout barreau, si le sien est inconnu). Contrôlé au tri, au brouillon, à l’aperçu et à l’envoi, avec les mêmes clés : le brouillon enregistre l’identité lue dans l’annonce (`metadata.contact_identity.listing`), que l’aperçu et l’envoi relisent pour la même adresse, sauf si un autre nom est saisi. Un brouillon qui n’enregistre pas cette identité, ou pas les noms des avocats de l’annonce (`lawyer_names`), est refusé à l’aperçu et à l’envoi : le régénérer. Le pilote régénère les siens. Les pauses après une réponse et de 6 mois et le délai de 30 jours se comptent sur tout le domaine (`firm-history.ts`), dans les deux sens : une demande à Jean Dupont compte pour « SELARL Dupont », et celle à « SELARL Dupont » compte pour Jean Dupont. Une boîte sans nom (cabinet, étude, organisateur) dont la seule clé est celle de son domaine suit la même règle. Deux personnes nommées en entier au même domaine gardent chacune leur rythme ; « déjà informé » (article 14) reste propre à l’adresse.
- **Adresse ou nom saisis par l’administrateur** (`draftedRecipientOppositionKeys`). Tant que le nom saisi n’est pas complet (absent, « Maître Dupont », « SELARL Dupont »), l’opposition de l’avocat de la vente est contrôlée, ainsi que celle des contacts que l’annonce nomme et qui peuvent être avocats, et du contact nommé à cette adresse ; le message n’est pas enregistré à leur nom. Si le domaine de l’adresse porte le nom d’un de ces cabinets connu par un seul mot, les règles de ce cabinet s’appliquent (clé du domaine, délai de 30 jours sur tout le domaine). Un nom complet et différent compte seul. Un contact de l’annonce au rôle établi autre qu’avocat n’est pas comparé à ces avocats. Après un changement d’adresse, le rôle du contact du brouillon ne vaut plus.
- **Opposition par identité.** En plus de l'adresse, une clé d'identité normalisée (rôle, nom complet d'au moins deux jetons hors titres et formes sociales, barreau ou ville, ou SIREN quand il est connu) est enregistrée avec l'adresse et la demande. Toute opposition par adresse (lien, réponse, STOP, dépôt, réponse consignée) alimente `information_agent_identity_oppositions` avec les clés connues pour cette adresse, vide la ligne d'opposition (nom, source, provenance, métadonnées : ne restent que l'adresse normalisée, les clés et la date) et supprime les autres lignes du registre et les demandes jamais envoyées à cette adresse ; les demandes déjà envoyées suivent leurs durées normales. Le traitement des clés ne peut pas faire échouer l'opposition (64 clés au plus, clés de 3 à 400 caractères en minuscules). La clé est vérifiée avant de retenir une adresse (création du brouillon), à l'aperçu, avant et pendant l'envoi, et en base (`information_agent_missions_contact_guard`). Limites : sans nom complet exploitable ni barreau ou ville, seule l'opposition par adresse s'applique ; une opposition reçue après la purge des demandes et lignes qui portent l'identité ne peut plus être rattachée à une identité ; les oppositions antérieures à la migration `20261023120000` n'ont pas de clés ; un avocat qui postule dans un autre barreau que celui de la vente n'est reconnu que pour Paris, Bobigny, Créteil et Nanterre (multipostulation). Suite possible, non faite : remplacer l'adresse normalisée de la liste par un hachage HMAC.
- **Recherche automatisée d'adresse (niveau 1).** Codée, désactivée par défaut (`INFORMATION_AGENT_ADDRESS_SEARCH_ENABLED`). Elle ne peut être activée qu'après : validation de la mise en balance et de l'analyse de seuil d'AIPD, publication d’une politique de confidentialité qui décrit cette recherche (le user-agent pointe vers `/privacy`).
- **Procédure : opposition reçue en réponse et non reconnue automatiquement** : dans Admin › Agent IA, réponses reçues, bouton « Enregistrer une opposition » sur la réponse. L’opposition vaut pour l’adresse sollicitée et pour l’expéditeur s’il est différent, et la réponse sort de la file. « Marquer comme traitée » retire une réponse de la file sans rien enregistrer d’autre.
- **Procédure : opposition reçue hors lien et hors réponse** (courrier, téléphone, adresse inconnue du dossier). Traitée dans le mois suivant sa réception, par un administrateur avec accès `service_role` : `insert into public.information_agent_contacts (email, opposition_status, opposed_at) values ('<adresse>', 'opposed', now());` (le déclencheur rattache les clés d'identité connues, vide la ligne et alimente la liste par identité). Sans adresse connue (opposition d'une personne identifiée par son seul nom), insérer la clé d'identité à la main : `insert into public.information_agent_identity_oppositions (identity_key) values ('lawyer|<barreau>|<nom prénom en minuscules, jetons triés>');`.
- **Procédure : levée d'une opposition** (demande écrite de la personne). Dans cet ordre, en `service_role` : `delete from public.information_agent_identity_oppositions where identity_key = any(array['<clé>']);` puis `update public.information_agent_contacts set opposition_status = 'none', opposed_at = null where normalized_email = '<adresse>' and scope_sale_id is null;`. L'ordre compte : tant qu'une clé reste dans la liste, le déclencheur remet la ligne en opposition. Conserver la demande écrite.
- **Modèle de message publié en base.** Le code n'utilise un modèle publié que si sa révision est au moins `MIN_COMPLIANT_TEMPLATE_REVISION` (7) ; sinon il retombe sur le modèle du code, sans rien écrire en base (l'ancien modèle publié le 04/10, révision 4, contenait la présentation d'Immojudis et le mot « compte »). L'éditeur (Admin › Agent IA) l'indique et édite alors le modèle du code. Pour personnaliser le texte, enregistrer un brouillon puis le republier depuis l'éditeur : la publication refuse toute mention commerciale. La migration `20261023120000` fait avancer la séquence des révisions pour que tout modèle publié ensuite soit pris en compte.

### Désinscription

`GET /api/information-agent/opt-out?e=…&t=…` affiche une page de confirmation et n’écrit rien (les passerelles qui ouvrent les liens pour les analyser ne désinscrivent personne). `POST` sur la même adresse (bouton de la page ou messagerie en un clic) enregistre l’opposition globale dans `information_agent_contacts`. Le jeton est un HMAC de l’adresse, sans expiration.

## Remerciement automatique

**État : ouvert depuis le 26/12/2026** (`INFORMATION_AGENT_THANK_YOU_ENABLED` = `true`, Production seulement). La politique de confidentialité l’annonce à partir de sa version `2026-12-26.1`. Variable absente ou différente de `true` : les demandes gardent leur pied habituel et aucun remerciement ne part.

Un avocat poursuivant qui répond utilement peut recevoir **un seul** message de remerciement, le jour ouvré suivant sa première réponse, dans la plage horaire du pilote. Modèle fixe (`src/lib/information-agent/thank-you-message.ts`, `emails/information-request-thank-you.tsx`), sans question ni offre, qui ne reprend rien de la réponse. Même fil que la demande, même adresse de réponse, opposition en un clic. Créneau manqué : jamais envoyé plus tard.

- **Qui.** Seulement une demande **remise**, à l’avocat poursuivant, dont le pied annonçait ce message (version inscrite avec le message envoyé, `metadata.thank_you_footer_version`).
- **À quelle adresse.** Seulement un destinataire à qui le pilote pourrait écrire : `autopilotRecipientRefusal` (`autopilot-rules.ts`), une seule règle pour les demandes du pilote et pour le remerciement. Adresse lue dans l’annonce de la vente (aucune autre origine au registre), relevée depuis 6 mois au plus, avocat d’identité connue, ni messagerie grand public, ni identité exclue ; une adresse Licitor décodée suit le réglage du pilote. Contrôle au choix du pied, puis relu en base juste avant l’envoi (motif `recipient_not_eligible`). Dans le doute : pied habituel, pas de remerciement. L’email envoyé n’annonce le remerciement que si son aperçu l’annonçait aussi ; si le contrôle échoue ou refuse à l’envoi, il part avec le pied habituel, sans erreur. Une demande validée à la main vers un tel avocat annonce donc le remerciement ; les délais du pilote (30 jours, pause après une réponse, 6 mois) ne comptent pas ici, ils portent sur les demandes.
- **Jamais** : les demandes parties avant l’ouverture, les greffes, les notaires, les ventes notariales ou de l’État.
- **Quand non** (`thank-you-policy.ts`, refus par défaut) : opposition ou doute, erreur de destinataire, demande de retrait ou de ne pas publier, report ou annulation, refus de répondre, consigne à un outil, toute phrase qui n’est ni une information sur le bien ni une politesse connue (`ordinary-reply.ts` : formes de phrases admises ; une question, un droit exercé, une réserve, une date d’audience ou une adresse postale en signature sont donc refusés), expéditeur différent ou non authentifié, réponse sans jeton, déposée par le lien ou consignée à la main, relecture ou lecture non terminée, rien d’utile, vente retirée, passée ou de date changée, vente que le site ne montre pas (quarantaine, motif `sale_hidden` : si elle est encore masquée le jour prévu, le remerciement n’est jamais envoyé, c’est accepté), autre message déjà parti du dossier, agent ou pilote arrêté.
- **Panne.** Elle ne fait échouer ni la tâche du pilote ni son résumé : celui-ci porte alors `thankYous.interrupted`, et le journal `information_agent.thank_you` donne l’étape et le code.
- **Limite : version HTML.** Seul le texte gardé avec le message est relu : si un email porte un texte brut et une version HTML différents, une question écrite dans la seule version HTML n’est pas vue. Les oppositions, plaintes et erreurs de destinataire le sont, elles : la réception lit les deux versions et met alors la réponse en relecture, ce qui bloque le remerciement.
- **Une seule fois.** Table `information_agent_thank_yous`, une ligne par dossier, réservée avant l’appel au fournisseur. Une issue inconnue reste « à vérifier » et n’est jamais renvoyée ; pour savoir si l’email est parti, chercher dans Resend la clé d’idempotence `immojudis-information-agent-thank-you-<dossier>`.
- **Où le voir.** Agent IA › Envois, sous la demande : « Remerciement envoyé », « à vérifier » ou « non envoyé » avec son motif. Un motif peut changer tant que le jour prévu n’est pas fini.
- **Ce que son envoi ne change pas.** Ni les délais (30 jours, 90 jours, 6 mois), ni les plafonds et les envois comptés par le pilote, ni la date de purge du dossier.
- **Ce qu’une réponse au remerciement change.** Même de simple politesse (« Avec plaisir »), c’est un message reçu : la date de réponse du dossier (`replied_at`) devient la sienne, la pause après une réponse et la conservation de 24 mois repartent de cette date, et le délai de réponse affiché s’allonge. Seules les réponses automatiques (absence, accusé) ne changent pas la date de réponse.
- **Oppositions.** Un « Ne plus être contacté », un « STOP » ou une plainte venus du remerciement comptent dans les oppositions du pilote sur 14 jours, si l’adresse a reçu un envoi du pilote : ils peuvent donc contribuer à son arrêt automatique (motif `oppositions`).
- **Réponse au remerciement.** Lue comme toute réponse ; notre texte cité est reconnu et retiré. Elle ne déclenche pas d’autre remerciement. Avant de changer le texte du modèle, prévoir la reconnaissance de l’ancien, encore cité dans des réponses.

**Ouvrir, dans cet ordre :**

1. Vérifier que la politique en ligne (`/privacy`) affiche la version `2026-12-26.1` ou une version plus récente, avec le paragraphe « Message de remerciement ». `THANK_YOU_MIN_PRIVACY_VERSION` (`thank-you-switch.ts`) porte cette version : avec une politique plus ancienne, la variable est sans effet.
2. Vérifier que la migration `20270104210000` est appliquée.
3. Dans Resend › Domains › domaine de `INFORMATION_AGENT_EMAIL_FROM`, vérifier que le suivi des ouvertures (« open tracking ») et celui des clics (« click tracking ») sont coupés. Ce réglage vaut pour tout le domaine : notre appel ne peut pas le couper pour un seul message.
4. Dans Vercel, ajouter `INFORMATION_AGENT_THANK_YOU_ENABLED` = `true`, environnement Production seulement, puis redéployer la version en ligne : la variable n’est lue que par un nouveau déploiement.
5. Rien à refaire pour les aperçus déjà affichés : l’envoi garde le pied de l’aperçu, donc le pied habituel. Réafficher l’aperçu pour que la demande annonce le remerciement. L’empreinte du modèle approuvé du pilote ne couvre pas le pied : aucune nouvelle approbation.

Le pied et l’envoi s’ouvrent ensemble, mais un remerciement suppose une demande partie **avec** le nouveau pied, sa remise, une réponse, puis le jour ouvré suivant : l’annonce précède donc toujours l’envoi. Les demandes parties avant l’ouverture ne sont jamais remerciées, même si la réponse arrive après.

**Vérifier après coup :**

- **Agent IA › Envois**, sous la demande : « Remerciement envoyé · date », « à vérifier » ou « non envoyé : motif ». Aucune mention : pied habituel, pas encore de réponse, jour prévu pas encore venu, ou interrupteur fermé.
- **Emails › Historique**, modèle « Remerciement à un professionnel » : l’envoi et son état de remise.
- **En base**, lecture seule : `select case_id, status, reason, sent_at from public.information_agent_thank_yous order by updated_at desc limit 20;` (`skipped` : contrôle défavorable ; `failed` : arrêté après réservation ; `sending` : issue inconnue ; `sent` : accepté par Resend).
- **Passages** : `select started_at, summary->'thankYous' from public.operational_job_runs where job_name = 'information-agent-autopilot' order by started_at desc limit 20;`. Valeur vide : interrupteur fermé. Sinon `sent`, `refused`, `unknown` ; un même dossier refusé est recompté à chaque passage du jour.
- **Journaux Vercel** : `information_agent.thank_you`, seulement en cas de panne (étape et code, sans adresse) ; l’étape `footer` signale une demande partie, ou un aperçu affiché, avec le pied habituel faute d’avoir pu vérifier le destinataire.

**Couper :** supprimer la variable (ou la mettre à `false`), puis redéployer ; les demandes suivantes reprennent le pied habituel et les aperçus qui annonçaient le remerciement sont à réafficher (envoi refusé sinon). Tout de suite, sans redéploiement : arrêter ou mettre en pause le pilote, ce qui arrête aussi ses demandes. Les demandes déjà parties avec le nouveau pied ne sont plus remerciées ; leur pied disait « vous pouvez recevoir », sans rien promettre. Après une réouverture, seules le sont celles dont le jour prévu n’est pas passé.

À la **première plainte**, couper sans attendre : elle n’entre pas dans les motifs `complaint` et `complaints_14d` du pilote, qui ne lisent que ses propres envois ; elle compte seulement comme une opposition, et une seule n’arrête rien (l’adresse, elle, est déjà en opposition).

## Garanties « aucun envoi automatique »

| Contrôle                                                                                                                                                                                                                                                     | Où                                                                                                                  | Test qui le verrouille                                                                      |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Un seul appel au fournisseur pour une demande à un professionnel, dans `approveAndSendMission`, après l’empreinte d’aperçu et la revérification de l’opposition                                                                                              | `src/lib/information-agent/send.ts`                                                                                 | `src/lib/information-agent-no-automatic-send.test.ts`                                       |
| Seule autre écriture de l’agent : la sonde d’aller-retour, vers une adresse de notre domaine de réception construite sur place, déclenchée par le seul pilote planifié                                                                                       | `src/lib/information-agent/roundtrip-probe.ts`                                                                      | idem                                                                                        |
| Le remerciement : un seul appel au fournisseur, après réservation en base puis nouveau contrôle de l’opposition ; fermé par défaut ; lancé par la seule route du pilote                                                                                      | `src/lib/information-agent/thank-you.ts`                                                                            | idem, `thank-you.test.ts`, `ordinary-reply.test.ts`, `974_information_agent_thank_yous.sql` |
| `approveAndSendMission` n’est appelé que par l’action admin `approve_and_send` (route `PATCH /api/admin/information-agent/missions`, administrateur, confirmation explicite)                                                                                 | idem                                                                                                                | idem, `missions/route.test.ts`                                                              |
| Crons, webhooks, traitement des réponses et portail n’importent ni le module d’envoi ni le fournisseur (exception nommée : la route du pilote, qui importe les modules du pilote, du remerciement et de la recherche d’adresse, ce dernier sans aucun envoi) | `src/app/api/cron/**`, `src/app/api/webhooks/**`, `information-agent-inbound*`, `information-agent-contribution.ts` | `information-agent-no-automatic-send.test.ts`                                               |
| Aucune relance : aucun message `followup` n’est créé ; les colonnes héritées `followup_count` / `last_followup_at` ne sont jamais alimentées                                                                                                                 | code TypeScript et Python                                                                                           | idem                                                                                        |
| pg_cron : deux tâches pour l’agent : `immojudis-information-agent-inbound` (lecture des réponses) et `immojudis-information-agent-autopilot` (pilote, appel seulement si le mode n’est pas « off »)                                                          | migrations                                                                                                          | idem (et relevé de production du 11 octobre : 6 tâches, aucune autre liée à l’agent)        |
| Aucune tâche Vercel, aucun workflow GitHub ni code Python n’envoie pour l’agent ; le workflow `information-agent-evidence` n’a pas de secret d’envoi                                                                                                         | `vercel.json`, `.github/workflows`, `services/data-pipeline`                                                        | idem                                                                                        |
| Un envoi sans aperçu, ou modifié après l’aperçu, est refusé avant toute écriture                                                                                                                                                                             | serveur                                                                                                             | `information-agent-preview.test.ts`, `missions/route.test.ts`                               |
| Un contact désinscrit n’est jamais sollicité, même avec un aperçu valide                                                                                                                                                                                     | serveur et base                                                                                                     | `information-agent-preview.test.ts`, `information-agent.test.ts`                            |
| Le bouton d’envoi reste grisé sans aperçu à jour ou avec un motif bloquant                                                                                                                                                                                   | interface                                                                                                           | `AdminInformationAgentMissionsPanel.test.tsx`, `e2e/admin-information-agent.spec.ts`        |

## Variables d’environnement

| Variable                                                                                               | Rôle                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `INFORMATION_AGENT_OUTBOUND_ENABLED`                                                                   | `true` autorise l’envoi manuel de tout l’agent (production : `true` depuis le 02/11/2026) ; `false` le bloque, après redéploiement (voir « Piloter le pilote »).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `INFORMATION_AGENT_OUTBOUND_CANARY_ONLY`                                                               | Tant qu’elle n’est pas `false`, seul `delivered@resend.dev` peut être destinataire.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `INFORMATION_AGENT_AUTOPILOT_APPROVED_TEMPLATE`                                                        | Empreintes (16 caractères) des modèles de message approuvés pour l’envoi automatique, séparées par des virgules : celui des avocats, et celui de chaque autre type ouvert (affichées dans « Réglages du pilote »). En mode réel, le pilote n’envoie qu’avec ce modèle : une nouvelle révision publiée, ou le modèle du code utilisé en secours s’il diffère, fait échouer le contrôle de préparation (« Modèle de message approuvé pour l’envoi automatique ») et le pilote n’envoie plus rien (`not_ready`, ou `template_not_approved` si la révision est publiée pendant un passage). Pour approuver : relire le message en simulation, recopier l’empreinte affichée par le contrôle de préparation, l’inscrire ici (Vercel, Production) et redéployer. Absente : mode réel impossible. La simulation n’est pas concernée. |
| `INFORMATION_AGENT_EMAIL_FROM`, `RESEND_API_KEY`, `INFORMATION_AGENT_INBOUND_DOMAIN`                   | Expéditeur (« Immojudis <enquete@reponses.immojudis.com> », domaine déjà vérifié en envoi et en réception, distinct des emails de compte), clé, domaine de réception.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `INFORMATION_AGENT_ADDRESS_SEARCH_ENABLED`                                                             | `true` autorise la recherche automatique d’adresse (autre annonce, site du cabinet). Absente ou différente de `true` : recherche coupée. Ne passer à `true` qu’après les conditions de la section « Recherche automatique de l'adresse (niveau 1) ».                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `INFORMATION_AGENT_NOTARY_SEND_ENABLED`                                                                | `true` ouvre l’approbation et l’envoi aux notaires et sur les ventes notariales. Absente ou différente de `true` : fermé (le brouillon et la mesure à blanc restent possibles). Ne passer à `true` qu’après l’autorisation sur la réutilisation des annonces notariales.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `INFORMATION_AGENT_THANK_YOU_ENABLED`                                                                  | `true` ouvre le remerciement automatique, seulement si la politique de confidentialité publiée l’annonce. Absente ou différente de `true` : fermé. Voir « Remerciement automatique ».                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `INFORMATION_AGENT_QUESTION_FIRST_ENABLED`                                                             | `true` ouvre le message « question en tête » et son formulaire. Absente ou différente de `true` : modèle publié habituel. Voir « Allumer le message question en tête ».                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `INFORMATION_AGENT_SIGNATURE_NAME`                                                                     | Personne qui signe les demandes (« Prénom Nom, fonction »). Vide : « L’équipe Immojudis ».                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `INFORMATION_AGENT_COURT_REGISTRY_DAILY_CAP`                                                           | Nombre de demandes par tribunal et par jour annoncé aux greffes ; `0` : aucune demande aux greffes. Entier de 0 à 100 ; absente ou illisible : 3. L’envoi suit une règle plus stricte : un message par tribunal sur 7 jours.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `NEXT_PUBLIC_INFORMATION_AGENT_PRO_INVITATION`                                                         | `true` affiche l’invitation au dépôt direct de l’écran de fin de dépôt (`/contribuer`) ; absente ou toute autre valeur : désactivée.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `RESEND_WEBHOOK_SECRET`                                                                                | Secret de signature (`whsec_…`) du webhook Resend `email.received`, appelé sur `/api/webhooks/resend/information-agent` : la signature est vérifiée avant tout enregistrement, et la réception échoue sans lui. Variable sensible de Vercel Production. En production, le build s'arrête si `INFORMATION_AGENT_INBOUND_DOMAIN` est renseigné et que ce secret manque ou n'a pas la forme `whsec_…` (`scripts/verify-required-env.mjs`).                                                                                                                                                                                                                                                                                                                                                                                       |
| `INFORMATION_AGENT_PORTAL_SECRET`                                                                      | ≥ 32 octets ; signe le lien de dépôt, le lien d’opposition et l’empreinte d’aperçu.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `NEXT_PUBLIC_LEGAL_ENTITY_NAME`, `NEXT_PUBLIC_LEGAL_ENTITY_ADDRESS`, `NEXT_PUBLIC_LEGAL_CONTACT_EMAIL` | Responsable de traitement du pied RGPD ; sans nom, adresse et adresse de contact, l’envoi est refusé (le contact sert à exercer ses droits sans compte).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |

## Avant le premier envoi réel

1. Faire valider le gabarit complet (aperçu) par un juriste : le message ne contient aucune invitation à créer un compte ni aucune mention commerciale, la phrase d’identité des révisions 8 à 10 reste factuelle, et le pied art. 14 est complet. Faire valider aussi l’invitation de l’écran de fin de dépôt (`/contribuer`) (`docs/audits/2026-10-22-agent-information.md`, « Inciter les professionnels »). Traiter les points 1 à 6 du « Reste à faire » de cet audit. Si un modèle publié (éditeur de gabarit) contient encore l'ancienne présentation d'Immojudis, il est de toute façon ignoré tant que sa révision est inférieure à 7 (voir la puce « Modèle de message publié en base » de la section « Source des adresses, conservation et opposition par identité »).
   Faire valider le test de mise en balance (`docs/rgpd-mise-en-balance-agent-information.md`) et les durées de conservation annoncées (28 jours au plus après la dernière consultation de l’annonce pour une adresse non utilisée, 12 mois, 24 mois). Vérifier le mécanisme de transfert et le contrat de sous-traitance de chaque prestataire nommé dans le pied (Resend, Supabase, Vercel, Anthropic, GitHub).
2. Vérifier l’authentification du domaine d’envoi `reponses.immojudis.com` (SPF, DKIM, DMARC) et renseigner `INFORMATION_AGENT_EMAIL_FROM="Immojudis <enquete@reponses.immojudis.com>"`. Cette adresse doit rester différente de celle des emails de compte (`compte@immojudis.com`, `alertes@immojudis.com`) : le webhook de l’agent ne retient un rebond ou une plainte que si l’expéditeur est exactement cette adresse (`delivery-events.ts`), ce qui garantit qu’un rebond d’un email de confirmation d’inscription ne finit jamais dans le registre de contacts de l’agent. Tant que l’ancienne valeur `assistant@immojudis.com` est en production et que les emails d’authentification en partent aussi, ne pas abonner le webhook de l’agent aux évènements `email.bounced` et `email.complained` avant d’avoir changé l’une des deux adresses (voir `docs/runbooks/emails-authentification.md`).
   Cette adresse n’a plus de repli : sans `INFORMATION_AGENT_EMAIL_FROM`, l’aperçu et l’envoi sont bloqués. Dans Resend, abonner le webhook existant (`/api/webhooks/resend/information-agent`, secret `RESEND_WEBHOOK_SECRET`) aussi aux évènements `email.bounced` et `email.complained` : un rebond définitif écrit `bounce_status = permanent` sur l’adresse (jamais plus sollicitée), un rebond passager `temporary`, une plainte vaut opposition. Seuls les emails envoyés depuis `INFORMATION_AGENT_EMAIL_FROM` sont pris en compte.
3. Vérifier `INFORMATION_AGENT_PORTAL_SECRET` et l’identité légale en production.
4. Passer `INFORMATION_AGENT_OUTBOUND_ENABLED=true`, puis `INFORMATION_AGENT_OUTBOUND_CANARY_ONLY=false` seulement après un envoi de contrôle à une adresse interne.
5. Envoyer une première demande, vérifier la réception de la réponse (webhook, file, revue) et le lien d’opposition.

## Limites connues

- Licitor : le parseur décode, à la collecte, les adresses email masquées (protection Cloudflare) des blocs avocat des annonces. Fondement : d'abord un accord oral de Licitor du 14/10/2026, invoqué à titre provisoire ; le décodage a été suspendu par défaut du 23/10/2026 au 11/11/2026 ; il est réactivé par décision du propriétaire du 11/11/2026 : accord déclaré par le propriétaire le 11/11/2026 ; pièce à verser au dossier (`docs/audits/licitor-decodage-reactivation-2026-11-11.md`). Vench : pas de décodage. Ces adresses sont masquées (« [email protected] ») : 105 fiches actives le 11 octobre, 202 fiches Licitor (52 %) selon la mesure du 14/10/2026 à 07:01 UTC (`docs/equipe/2026-10-14-adresses-contacts.md`) ; deux mesures de dates et de périmètres différents, qui ne s’additionnent pas. Le décodage se fait à la collecte, sur le HTML déjà récupéré : il n’ajoute aucune requête vers Licitor. Il est impossible sur le texte déjà stocké (l'élément masqué en a été retiré) : une adresse manquante arrive à la relecture suivante du détail de la fiche par la collecte (voir « Fiches Licitor déjà en base », plus bas). Sources lues : `data-cfemail` et liens `/cdn-cgi/l/email-protection#…`, dans les seuls blocs des professionnels. L’adresse décodée passe par les mêmes filtres qu’une adresse en clair : une adresse de juridiction (`@justice.fr`, `@*.justice.gouv.fr`), d’Ordre, de barreau ou de CARPA, une adresse RPVA (`@avocat-conseil.fr`), une adresse `noreply`, `dpo` ou `rgpd` et une donnée illisible sont écartées.
- **Email Licitor décodé : conservé, sous forme décodée, uniquement dans le registre interne de l’agent d’information, jamais publié** (décision du propriétaire, 14/10/2026). Le parseur retire l’élément masqué de la page : l’adresse n’entre ni dans `lawyer_contact`, ni dans le texte ou les blocs de la fiche (`raw_text`, `page_text`, `contact_avocat`), ni dans les caractéristiques, ni dans le point de reprise de collecte (`auction_collection_checkpoints`), ni dans l’historique, donc dans aucune vue ni fonction lisible par un visiteur ou un utilisateur connecté. Elle part dans `internal_contacts` (champ de la vente brute, extrait par `normalize_sale`, jamais sérialisé) puis dans `information_agent_contacts` (réservée au `service_role`) : `source_kind = 'sale_listing'`, `source_name = 'licitor'`, `source_url` = la page Licitor, `observed_by = 'agent'`, `observed_at` = la collecte, `display_name` = nom et fonction imprimés dans le bloc de l’avocat (le `<h3>`), portée = la vente ; le pied du message cite alors « l’annonce publique de cette vente sur Licitor » avec son lien et la date de relevé. L’écriture suit celle de la vente, dans la même transaction (un point de sauvegarde pour la relecture de l’id, un par ligne) ou par PostgREST (lectures paginées ; la liste des adresses opposées est lue une fois par run, soixante secondes au plus (`OPPOSED_CACHE_TTL_SECONDS`), et non à chaque lot ; une lecture impossible, incomplète ou au-delà de 50 000 lignes n'écrit rien et le journal l'indique, sans adresse : « Internal contacts registry read stopped at the page limit »), et ne fait jamais échouer la collecte : un échec est journalisé sans l’adresse (type d’erreur et compteur). Côté agent, un registre illisible donne une liste vide et un avertissement (sans adresse) : le brouillon se poursuit sans ces adresses.
- **Choix du bloc Licitor.** L’adresse retenue est celle du bloc `.Trust` qui porte le nom **finalement publié**, jamais celle d’un autre bloc. Un bloc sans profession mais avec un titre ou une forme d’exercice (« Me X », « SELARL X », « Cabinet X ») est celui de l’avocat, sauf si une de ses lignes dit une autre profession ou le conseil d’une autre partie ; un avocat déclaré passe avant lui. Si un autre bloc peut être celui d’un autre interlocuteur, aucune adresse n’est retenue ; le même nom avant la profession, ou exactement la même adresse, est le même interlocuteur. Si le conseil d’une autre partie porte, dans un autre bloc, le même nom ou l’une des mêmes adresses, aucune adresse n’est retenue. En fin de passage, le journal donne une ligne « Licitor contacts » : fiches lues, puis une issue par fiche (sans bloc, sans adresse, refusée, nom introuvable, gardée, non décodée), et les fiches dont le bloc donne un site sans adresse email. Des nombres seulement.
- **Conservation de ces adresses** : Adresse relevée à la collecte de l’annonce et non utilisée pour un envoi : conservée tant que le détail de l’annonce est relu, jamais rafraîchie après la date de la vente, et supprimée au plus tard 28 jours après la dernière consultation de l’annonce (purge hebdomadaire, seuil de 21 jours). Concrètement, une vente sans date d’audience, dont l’audience est passée, ou retirée, annulée ou reportée sans nouvelle date, n’est ni écrite ni rafraîchie ; `observed_at` est rafraîchi à chaque recollecte du détail de la fiche, y compris quand le contenu de la fiche est inchangé (le registre est alors réécrit à partir des adresses décodées de la relecture, comme pour une fiche modifiée ; seul un conflit d’identité n’y touche pas), `created_at` garde la date du premier relevé et n’est jamais réécrit. Le rôle, le nom et l’origine d’une ligne écrite par la collecte suivent la dernière lecture (un nom vide ne remplace un nom connu que si le rôle change ; les clés d’identité sont vidées quand le nom ou le rôle change) ; une ligne écrite par l’agent ou par un administrateur garde les siens. Une adresse que sa propre page, relue en entier et décodage compris, ne donne plus reste au registre sous un canal suffixé `_superseded` (l’ancien dans `metadata.superseded_channel`) : ni la file ni le résolveur ne la lisent, la purge la supprime, et une nouvelle lecture qui la retrouve lui rend son canal. Un brouillon déjà préparé pour elle n’est plus envoyé (origine inconnue), sauf si l’administrateur cite la page publique où il l’a trouvée. Un professionnel devenu « avocat du débiteur » ou d’une autre partie compte comme une page sans adresse ; une page dont une adresse masquée est illisible garde les autres, mais n’en retire aucune. Une fiche dont le détail n’est pas retéléchargé n’est pas rafraîchie : son adresse est alors purgée après 21 jours au plus. La purge teste la présence d’une demande par adresse, toutes ventes confondues : une adresse déjà utilisée pour un envoi garde ses lignes d’autres ventes tant que la demande est conservée.
- **Décodage** : interrupteur propre `LICITOR_DECODE_PROTECTED_EMAILS` (pipeline). **État au 11/11/2026 : actif en production par défaut** (décision du propriétaire du 11/11/2026, accord de Licitor déclaré par le propriétaire ; pièce à verser au dossier) : `.github/workflows/data-pipeline.yml` transmet la variable de dépôt GitHub `LICITOR_DECODE_PROTECTED_EMAILS` (Settings → Secrets and variables → Actions → Variables) et, si elle est absente, la valeur `true`. **La variable de dépôt garde la main : pour couper le décodage sans commit, la poser à `false` ; si elle vaut déjà `false` (consigne des 18, 20 et 23/10/2026), le décodage reste coupé tant qu'elle n'est pas supprimée ou passée à `true`.** Le code, lui, reste explicite : variable absente, vide ou `false`, aucun décodage (c'est le cas en local, `services/data-pipeline/.env`) ; seules `true`, `1`, `on`, `yes`, `oui` et `enabled` l'activent. Toute autre valeur laisse le décodage désactivé ; une valeur non reconnue est signalée par un avertissement dans le journal, sans la valeur. Coupé, les éléments masqués sont toujours retirés de la page (jamais publiés) mais aucune adresse n'est décodée ni écrite au registre ; la collecte et l'affichage de Licitor continuent. Aucune migration, et la suspension ne supprime rien. Pour retirer toute la source, voir `public.set_catalogue_source_withdrawal('licitor', true, '<raison>')` (service_role : arrête la collecte et retire Licitor du catalogue).
- **Avoventes** (`avoventes_contacts.py`) : la fiche affiche l’adresse du cabinet poursuivant par un script. La collecte la décode dans la page déjà téléchargée, avec l’accord écrit du site, sans exécuter le script ni ajouter de requête. Mêmes règles que Licitor : filtres, registre interne seul, oppositions, date du premier relevé, conservation et purge.
  - **Ce qui est gardé** : l’adresse intitulée « Email » dans le bloc du cabinet (celui du lien « Voir toutes les ventes de ce cabinet »), si ce bloc est seul sur la fiche et porte le nom que la vente publie. Rôle : celui de l’intitulé, sinon avocat. Jamais une adresse d’Avoventes ou du Conseil national des barreaux, ni celle d’un autre bloc. Dans le doute, rien.
  - **Au registre** : `source_name = 'avoventes'`, `source_url` = la fiche, canal `avoventes_script_decoded`. Le message cite « l’annonce publique de cette vente sur Avoventes ». Une adresse lue sur Licitor puis sur Avoventes pour la même vente prend l’origine de la dernière page lue (site, lien et canal ensemble).
  - **Couper** : variable de dépôt GitHub `AVOVENTES_DECODE_PROTECTED_EMAILS` à `false` (absente : actif dans la collecte planifiée ; en local, désactivé par défaut). Les adresses déjà relevées restent utilisables par le pilote jusqu’à leur purge ; pour les retirer tout de suite, la requête ci-dessous avec le canal `avoventes_script_decoded`.
  - **Suivi** : une ligne « Avoventes contacts » en fin de passage, une issue par fiche lue, des nombres seulement.
  - **Pilote** : un cabinet dont le nom ne donne qu’un mot hors forme sociale est refusé (`identity_incomplete`), sauf si le domaine de l’adresse porte ce mot (voir « Cabinet connu par un seul mot ») ; l’administrateur peut lui écrire.
- **Supprimer les adresses déjà relevées** (non exécuté par cette PR) : par la purge, 28 jours au plus après la dernière consultation de l'annonce (rien n'est rafraîchi une fois le décodage coupé) ; ou, en urgence, par une requête manuelle en `service_role`, à valider avant toute exécution. **Couper d'abord l'interrupteur** (sinon la collecte suivante réécrit les adresses), puis compter : `select count(*) from public.information_agent_contacts where source_kind = 'sale_listing' and metadata->>'observation_channel' = 'licitor_cloudflare_decoded' and opposition_status <> 'opposed' and not exists (select 1 from public.information_agent_missions m where lower(btrim(m.recipient_email)) = normalized_email);` Si le nombre est celui attendu, remplacer `select count(*)` par `delete` dans la même requête. La condition `not exists` protège les adresses déjà utilisées pour un envoi, qui suivent la durée de leur demande ; `opposition_status <> 'opposed'` laisse intactes les lignes d'opposition.
- **Accès et effacement pour un professionnel sans compte** : la page de confirmation de l’opposition (`/api/information-agent/opt-out`) renvoie, avec le même lien signé, vers `/api/information-agent/rights`, où le professionnel choisit « copie de mes données » ou « effacement ». La demande est enregistrée dans `data_subject_requests` (sans `user_id`, `metadata.source = information_agent_professional_link`, identité vérifiée par le lien signé) et apparaît dans l’écran admin des demandes RGPD. **Accès** : bouton « Télécharger les données du professionnel (JSON) » (messages, dossiers, demandes, pièces en métadonnées, informations extraites, fiche du registre, exclusions de l’envoi automatique) ; envoyer le fichier à l’adresse du demandeur, pas ailleurs, dans le délai d’un mois. **Effacement** : « Exécuter l’effacement » (l’administrateur retape l’adresse) met les fichiers dans la file de suppression Storage, inscrit l’adresse à la liste d’opposition (elle seule reste, normalisée, pour ne plus être recontactée), supprime ses exclusions de l’envoi automatique (son adresse et son identité ; une exclusion de toute une structure reste), retire des fiches les traces de ses réponses (`raw_payload.information_agent_verified_facts`, donc la mention « Source : avocat poursuivant »), puis supprime les dossiers et demandes dont elle est destinataire (messages, pièces et informations extraites en cascade). Les valeurs déjà tenues par le registre restent affichées : les retirer avant l’effacement (section du lot C, point 7). Les documents déjà publiés après validation humaine ne sont pas retirés par cette action : à traiter à part si le demandeur le demande.
- **Envoi « à vérifier »** : si Resend ne répond pas dans les 15 secondes, si la connexion tombe ou si Resend répond par un 409 ou une panne (5xx), l’email a peut-être été accepté. La demande passe en `failed` avec `metadata.send_outcome = 'unverified'` et le motif « Envoi à vérifier » (libellé « À vérifier » dans l’écran admin, pas « Motif de l’échec »). Le délai de 30 jours reste tenu : une autre demande pour la même adresse ou le même professionnel est refusée. Tant que le résultat est inconnu, l’adresse ne peut pas changer, la demande ne peut pas être abandonnée, et les 24 heures se comptent depuis la première tentative, même après un renvoi sans réponse. Trois sorties : la confirmation de Resend, le renvoi à la même adresse dans les 24 heures, ou la décision manuelle décrite ci-dessous (aucun bouton à l’écran). Vérifier dans Resend (clé d’idempotence `immojudis-information-agent-case-<id du dossier>`) : si l’email est parti, le renvoi depuis l’écran admin dans les 24 h retrouve le premier envoi (pas de doublon) et passe la demande en `sent`, ce qui lève le drapeau. Au-delà de 24 h le renvoi est refusé (un doublon serait possible) : vérifier, puis, en `service_role` et après validation, soit passer la demande et le dossier en `sent` avec `sent_at` et `provider_message_id`, soit retirer le drapeau (`update public.information_agent_missions set metadata = metadata - 'send_outcome' where id = '…'`) pour autoriser un nouvel envoi.
- **Confirmation d’un envoi « à vérifier » par Resend** (migration `20270105003400`, **à appliquer avant le code** ; `information-agent-inbound/send-confirmation.ts`). Chaque demande porte chez Resend l’étiquette `information_agent_case`, l’identifiant de son dossier et rien d’autre. Quand le webhook reçoit `email.sent` ou `email.delivered` avec cette étiquette, la demande encore « à vérifier » passe en `sent`, avec l’identifiant et la date du message chez Resend, et le drapeau est levé ; une remise est reportée dans `metadata.delivery`. Conditions, en base : même destinataire, aucun identifiant déjà enregistré. Annoncé avant que la demande soit marquée, l’envoi est confirmé aussitôt après. Un évènement rejoué est sans effet. Reste à vérifier à la main : aucun évènement reçu, destinataire opposé ou en rebond définitif depuis, demande partie sans l’étiquette. `email.delivered` est déjà exigé et suffit ; cocher aussi `email.sent` confirme plus tôt, et confirme un message parti puis rejeté. Le message envoyé n’est pas ajouté au dossier. Réponse d’un **avocat** : les informations publiables sans relecture (mise à prix, surface…) le restent, aux conditions habituelles ; les dates de visite attendent une relecture, car rien ne prouve que le message annonçait leur publication. Réponse d’un **autre destinataire** : tout attend une relecture, son type n’étant pas établi. Aucun remerciement automatique.
- **Supervision de la progression** : `public.evaluate_information_agent_health` (appelée par la tâche `operational-health`, séparée d’`evaluate_operational_health`) ouvre `information_agent.mission.stuck` (demande en envoi depuis plus de 30 minutes), `information_agent.inbound.stuck` (réponse en file qui n’avance plus depuis 30 minutes), `information_agent.cron.blocked` (exécution `information-agent-*` restée `running` plus de 20 minutes, seuil placé sous les 30 minutes de la clôture automatique des exécutions orphelines) et `information_agent.send.unverified` (envoi à vérifier). Aucune adresse dans les détails des alertes.
- **Objets Storage orphelins** : `enqueue_orphan_information_agent_portal_uploads` (cron `sale-retention`) met en file de suppression, 24 h après leur création, les objets du bucket `information-agent-evidence` sans ligne de pièce : dépôts du portail (`<dossier>/portal/…`) et emails entrants (`<dossier>/<message>/body/…` et `<dossier>/<message>/<pièce>/…`).
- **Messages non rattachés** (migration `20261110200000`, table `public.information_agent_unrouted_messages`) : un message reçu à l’adresse de réponse sans dossier ouvert (jeton absent et expéditeur non rattachable, voir « Réponse sans jeton », jeton inconnu, dossier clos ou supprimé avec sa vente, jetons multiples) est conservé avec l’expéditeur, l’objet, la date, le motif, le nombre de pièces jointes et un extrait texte de 1 000 caractères au plus. **Aucune extraction de faits, aucune réponse, aucun accusé de réception** ; les pièces jointes ne sont pas conservées (le circuit des pièces est rattaché à un dossier). L’expéditeur inconnu n’est pas lu chez Resend (plafond de lectures) : seuls expéditeur, objet et date de l’événement signé sont gardés, l’identifiant Resend permet de lire le message dans le tableau de bord du fournisseur. Une opposition (« STOP ») d’un expéditeur connu et authentifié reste enregistrée comme avant, avant la conservation. Lecture : écran Agent IA, section « Messages non rattachés » (administrateurs ; RLS : `service_role` et administrateurs seulement), action « Marquer comme traité » ; pour intégrer une information à une annonce, consigner la réponse sur l’enquête concernée (action « consigner une réponse »). Conservation : 12 mois si l’expéditeur figurait dans nos données, 21 jours sinon ; l’extrait d’un message traité est effacé 90 jours après le traitement, le reste de la ligne demeure (`purge_information_agent_unrouted_messages`, seizième purge de `run_data_retention`, migrations `20261110200000` et `20261110200100`) ; effacée et exportée avec les autres données du professionnel (`/api/information-agent/rights`).
- **Résumé quotidien « N réponses à relire »** (`REPLIES_REVIEW_DIGEST_MODE`, `/api/cron/replies-review-digest`) : voir `docs/operations/planification.md`. À `off` par défaut ; passer à `preview` pour voir les nombres dans le compte rendu du passage, puis `on`. Destinataires : `OPERATIONS_ALERT_EMAIL_TO` seulement.
- **Emails sans dossier ouvert** : l’événement signé du webhook porte l’expéditeur ; le message n’est lu chez Resend que si l’expéditeur figure dans les dossiers ou le registre (une opposition d’un inconnu n’a rien à effacer), dans la limite de 30 lectures par minute pour tout le site (au-delà, la livraison est rejouée par Resend).
- **Limite d’identité** : Les lignes écrites par le relevé en lot ne portent pas de clés d’identité : l’opposition par identité n’agit qu’à l’envoi (contrôle de l’agent), pas à l’écriture ; seule l’opposition par adresse est contrôlée à la collecte. Une adresse déjà marquée opposée n’est jamais écrite ni rafraîchie.
- **Captures HTML** : Les captures HTML du collecteur d’historique Licitor (`licitor_ingestion.captures.html_gzip`) contiennent les adresses masquées sous forme encodée réversible (`data-cfemail`) ; aucune purge n’est codée à ce jour (ni migration, ni collecteur) : durée indéfinie, à trancher. L’email « conservé uniquement dans le registre » s’entend donc sous forme décodée.
- Fiches Licitor déjà en base : le rattrapage est celui de la collecte, borné par ses règles existantes, sans requête ajoutée. Le détail d'une fiche n'est tenu pour frais que 24 heures (6 heures quand l'audience est à moins de 7 jours, `src/freshness.py`) : passé ce délai il est relu, carte inchangée ou non, et l'adresse est écrite ou rafraîchie à cette lecture. La relecture reste dans le budget de la source : 42 minutes par passage, décomptées dès le début du passage, donc lecture des listes comprise ; les fiches aux audiences les plus proches passent d'abord, le reste au passage suivant. Avec un passage toutes les 12 heures environ, les ventes à venir sont couvertes en deux à trois passages après une réactivation, 36 heures environ, et une même fiche n'est jamais relue deux fois dans sa fenêtre de fraîcheur. Le texte stocké (`page_text`) contient encore « [email protected] » et la relecture sans réseau ne peut pas le décoder. Un point de reprise de collecte restauré (24 heures au plus) ne porte pas l’adresse : une fiche reprise d'un run interrompu est publiée sans adresse à ce passage, et la reçoit à la relecture suivante de son détail, au plus 24 heures après sa lecture d'origine (comportement assumé : aucune relecture forcée, aucune requête ajoutée). Dans l’intervalle, l’administrateur saisit l’adresse et la page publique où il l’a relevée. Le balayage manuel `insufficient_sales`, le rapport SQL d’informations insuffisantes et la porte de publication (`contact_emails`) ne comptent pas cette adresse comme contact : leur verdict reste celui du miroir TypeScript.
- Une seule sollicitation par professionnel (hors greffes, voir « Greffe de secours ») et par période de 30 jours, toutes ventes confondues (par adresse, et par identité quand le nom et le barreau ou la ville sont connus) : un avocat chargé de plusieurs ventes ne reçoit qu’une demande par mois, même sous deux adresses de son cabinet, sauf s’il répond (ci-dessous). Le remerciement automatique, s’il est ouvert, s’y ajoute une fois par demande et ne change pas ces délais.
- **Délai après une réponse.** 7 jours après la dernière réponse du professionnel (`INFORMATION_AGENT_REPLY_PAUSE_DAYS`), une demande au sujet d’une **autre** vente est permise avant la fin des 30 jours, dans la limite de trois demandes par période glissante de 30 jours (`INFORMATION_AGENT_MAX_REQUESTS_PER_PERIOD`). Conditions : chaque demande comptée dans ces 30 jours a reçu une réponse qui ramène le délai ; aucune autre réponse du destinataire n’impose la pause longue depuis 90 jours ; aucune des ventes n’est une copie probable (`probable_duplicate`).
  - **Réponse qui ramène le délai** (`reply-pause.ts`, seule définition) : la demande l’annonçait dans son pied (`metadata.announced_reply_pause_days` du message envoyé), et aucun message reçu n’est une opposition, l’exercice d’un droit, un « mauvais destinataire », un refus de répondre, un renvoi vers un confrère, une demande de ne pas publier, ni un message non authentifié ou d’un tiers. Un dépôt par le lien ne compte que s’il porte l’adresse du destinataire. Une mention de confidentialité sous la signature ne change rien ; une absence automatique n’est pas une réponse.
  - **Après toute autre réponse**, le délai de 30 jours reste entier et le pilote attend 90 jours (`AUTOPILOT_LONG_REPLY_PAUSE_DAYS`). Tant qu’une opposition possible n’a pas été traitée dans Agent IA › Réponses, aucune demande ne part, même à la main.
  - **Où c’est inscrit** : sur la demande (`information_agent_missions.metadata`), à chaque message reçu ou traité : `reply_pause_days` (7 ou 90 ; absent : 90) et `reply_awaits_review`. Un message en file pose 90 jours sans date de réponse ; une absence automatique ne laisse rien. Les règles ne lisent que ces valeurs : elles restent vraies quand la vente, son dossier et ses messages sont supprimés. La demande est alors vidée (`EMPTIED_MISSION_BODY`) et n’apparaît plus dans l’onglet « Envois » ; si sa réponse attendait encore une relecture pour opposition possible, la purge enregistre l’opposition et supprime la demande.
  - **Deux demandes sans réponse** : le pilote attend 6 mois à partir de la **seconde**. À l’envoi, une demande qui suit un silence de moins de 6 mois reçoit `metadata.follows_silence` ; tant qu’elle reste sans réponse, elle porte la pause à elle seule, même quand la première est sortie du compte. Une réponse tardive à la première lève cette marque, si aucune autre demande d’avant n’est restée muette.
  - **Réponse sans dossier** : tant qu’un message de cette adresse attend dans les messages non rattachés, aucune demande ne part vers elle, même à la main.
  - **Journal des envois.** Si `email_send_log` compte, sur 30 jours, plus de demandes à cette adresse (ou à ce cabinet) que les demandes connues, son envoi le plus récent fait foi et l’exception ne joue pas. Une lecture en échec bloque l’envoi.
  - Contrôlé à la sélection, à la recherche d’adresse, au brouillon, à l’aperçu et deux fois à l’envoi (`recipient-cooldown.ts`) ; la base n’a pas de règle équivalente.
- Les pièces ne sont reconnues que par leur libellé ou leur type ; un PDF au nom neutre (« 3742_001.pdf ») n’est pas compté.

## Lot C : acceptation par le registre, textes de l’e-mail, retraits après opposition (14/11/2026)

Section propre au lot C (validé par le propriétaire le 14/11/2026), complétée le même jour par les relectures de
juridique-rgpd et de code. Migration `20261119100900`, gabarit du code en révision 11 (« version 12 »), gabarit HTML
`information_request_v14`.

**Ordre de déploiement.** Les migrations ne s’appliquent que depuis `main`, après la fusion :

- appliquer la migration du lot C (`20261119100900`) juste après la fusion ;
- n’accepter aucune réponse d’avocat entre la fusion et la fin de l’application, et n’exécuter aucun effacement de
  professionnel : sans la migration, le code enregistrerait la décision du registre sur une fiche déjà écrite par
  l’ancien noyau (le bloc « annonce » mémorisé serait la valeur de l’avocat), et l’effacement s’arrêterait sur la
  fonction qui retire les traces des réponses (`forget_information_agent_verified_facts`), avant de supprimer les
  dossiers.

**Tant que la migration n’est pas appliquée en production, ou que le test pgTAP 900 n’a pas été exécuté avec succès**
(palliatif de juridique-rgpd) : n’accepter pour affichage aucune réponse d’avocat, quel que soit le champ (surface,
terrain, nombre de pièces, occupation, mise à prix, date, type de bien), et n’exécuter aucun effacement de
professionnel. Avant toute réponse à la personne, vérifier la fiche publique en navigation privée.

**« Accepter et mettre à jour la fiche » passe par le registre des pièces (T4).**

- Pour une surface, un terrain, un nombre de pièces, une occupation, une mise à prix, une date ou un type de bien,
  choisir le rattachement au lot avant d’accepter. Seuls « Vente à un seul lot » et « Lot identifié dans la pièce »
  affichent la valeur.
- L’acceptation enregistre le fait de l’agent, puis la décision au registre, à votre nom. Surface, terrain, pièces et
  occupation sont alors affichés et tenus : la collecte ne les écrase plus. Mise à prix, date et type de bien restent
  écrits par le noyau, comme avant ; leur décision est inscrite au journal, sans protection (l’écran le dit sous le
  rattachement au lot).
- Si l’écran dit « Réponse acceptée, mais la valeur n’est pas encore sur la fiche », la décision n’a pas été
  enregistrée (import en cours, contradiction…). Le message donne l’identifiant complet de la vente et de
  l’observation, et le bouton « Ouvrir les observations de cette vente » ouvre « Observations à décider » déjà filtré.
  La réponse reste listée dans le bloc durable « Réponses acceptées sans décision au registre » de l’onglet Réponses
  tant qu’aucune décision n’est prise. Rien n’est affiché d’ici là.
- Une occupation « occupé par le propriétaire », « squatté » ou « inconnue » ne s’accepte plus : la fiche ne dit que
  « libre », « occupé » ou « loué ». Les lectures automatiques proposent désormais directement « occupé ».
- Procès-verbal descriptif et bail ne sont jamais publiés (ils nomment les occupants ou le débiteur) : l’écran et la
  base les refusent ; les rejeter.
- Si la revue indique « expéditeur différent du contact », ou pour une réponse consignée à la main, n’accepter pour
  affichage que si l’expéditeur appartient au cabinet de l’avocat poursuivant. Une réponse téléphonique n’est jamais
  affichée avec la mention. (La base n’écrit la mention « avocat poursuivant », sur la fiche comme dans le libellé d’une
  pièce, que si l’expéditeur de la réponse est le contact sollicité ; celle d’une valeur de la fiche admet aussi un
  collègue du même domaine propre.)

**Mention « Source : avocat poursuivant ».** Elle n’est affichée que si l’observation du registre créée pour cette
réponse est encore acceptée (dernière décision au journal) et, pour surface, terrain, pièces et occupation, si la fiche
tient cette observation. Une opposition ou un retrait l’efface, même quand la valeur affichée est restée la même
(confirmation identique à l’annonce). Une réponse acceptée avant le lot C n’a aucune décision au journal : elle n’a
plus de mention, sa valeur reste affichée.

**Textes de l’e-mail (C12, C13, C14, J10, J15, relecture juridique-rgpd).**

- Le modèle du code passe en révision 11. Dans Admin › Agent IA › Modèle de message, vérifier l’état du modèle publié :
  - modèle publié marqué « ignoré » (révision inférieure à 7, cas constaté le 23/10) : le modèle du code s’applique,
    rien à faire ;
  - modèle publié en révision 7 ou plus : il garde les anciens textes (invitation à joindre « documents ou photos »,
    procès-verbal descriptif, ancienne signature, consignes de réponse). Le republier depuis l’éditeur, avec les blocs
    du modèle du code, avant tout envoi. La publication contrôle l’absence de mention commerciale.
- Brouillons préparés avant le déploiement : les régénérer avant tout envoi. La préparation (« Ouvrir le message ») et
  le pilote ne reprennent pas un brouillon d’une autre révision. Mais un brouillon déjà ouvert peut encore partir :
  avant le premier envoi, annuler (« Annuler la mission ») chaque brouillon dont la révision n’est pas la révision
  courante, puis rouvrir la fiche. Liste en lecture seule :
  `select id, sale_id, status, metadata->>'trigger' as declencheur, metadata->>'email_content_template_revision' as revision from public.information_agent_missions where status in ('draft', 'failed') order by created_at;`
- Aucune pièce n’est demandée : les questions demandent où consulter le cahier et ses annexes, et si des photos sont
  consultables ; le message, le formulaire de dépôt et la question au greffe disent qu’il est inutile de joindre des
  pièces.
- Pied du message, « Affichage sur la fiche » : à l’avocat poursuivant, ses informations peuvent être affichées avec
  la mention de source, qui le rend identifiable, et retirées au plus tard un mois après sa demande ; à un notaire,
  un service de l’État, un commissaire de justice ou un organisateur au type établi, même annonce avec sa qualité ; à un
  professionnel saisi à la main, elles complètent la fiche sans nom ni qualité ; à un greffe,
  sa réponse sert à identifier l’avocat poursuivant.
- Portée de l’opposition dans le pied : « toute la structure » dès qu’une clé de structure vaut pour l’adresse (cabinet
  ou étude à domaine propre, numéro d’office), même si une personne est nommée ; à une adresse générique sans telle clé
  (gouv.fr par exemple), « cette adresse ; les autres adresses … ne sont pas concernées » ; à une personne nommée sans
  telle clé, aucune phrase de portée.

**Retrait après une opposition (J10) : un mois au plus, 28 jours en interne.** Une opposition d’un avocat vaut aussi
retrait des valeurs publiées depuis ses réponses. Le retrait n’est pas automatique : une décision du registre s’écrit
avec le jeton d’un administrateur.

1. **Déclencheur.** Chaque opposition (lien « Ne plus être contacté », réponse « STOP », bouton « Enregistrer
   l’opposition ») et chaque demande de retrait reçue (réponse à l’e-mail, courrier, téléphone). Une réponse qui
   demande de retirer quelque chose de la fiche arrive en relecture avec le motif « possible demande de ne plus être
   contacté, de retrait de la fiche ou de droit sur ses données ». La page de confirmation de l’opposition annonce la date limite du retrait
   (opposition + 28 jours).
2. **Contrôle quotidien.** Admin › Agent IA › Réponses, bloc « Retraits à faire après une opposition » : une ligne par
   valeur acceptée d’un dossier dont le destinataire s’est opposé (par son adresse, ou par son identité sous une autre
   adresse ; une clé de structure ne compte que si elle vaut pour l’adresse du dossier), avec la date limite
   (opposition + 28 jours), en rouge une fois dépassée, et le lien « Ouvrir les observations de cette vente ». Une
   demande de retrait sans opposition n’y figure pas : la traiter de la même façon, à la main.
3. **Décision, dans le délai.** Dans « Observations à décider », choisir « Enregistrer une opposition » dans les deux
   cas, opposition ou simple demande de retrait : l’affichage repose sur l’intérêt légitime, pas sur une autorisation.
   « Retirer », motif « Autorisation d’affichage retirée », ne sert qu’aux pièces et photos dont la diffusion avait été
   autorisée. Ces décisions sont définitives. La valeur de l’annonce revient sur la fiche pour la surface, le terrain,
   les pièces et l’occupation ; la mention quitte la fiche pour toutes les valeurs, et la ligne quitte le bloc.
4. **Trace.** La décision reste au journal du registre (auteur, date, motif) ; c’est la preuve du retrait. Le journal
   ne porte qu’un motif : noter le canal et la date de la demande dans la demande RGPD du dossier. Une simple demande de
   retrait, ou une demande qui vise une pièce ou une photo, s’ouvre dans l’écran des demandes RGPD (Admin ›
   Conformité). Point ouvert : cet écran ne permet pas aujourd’hui de créer une demande à la main (seul le lien signé
   du professionnel en crée une) ; en attendant, garder la réponse reçue dans le dossier de l’agent (date et canal) et
   le signaler au propriétaire.
5. **Réponse à la personne**, un des trois modèles ci-dessous (crochets à remplacer ou retirer).
   - **A. Opposition, informations affichées :** « Bonjour, nous avons bien reçu le [JJ/MM/AAAA] votre demande de ne
     plus être contacté. Depuis le [JJ/MM/AAAA], nos fiches n’affichent plus aucune information tirée de vos réponses,
     ni la mention qui les attribuait à l’avocat poursuivant [; la (surface…) a repris la valeur de l’annonce]. Nous ne
     vous écrirons plus, à cette adresse ni à aucune autre adresse rattachée à votre identité professionnelle [ni à
     votre cabinet]. Nous conservons seulement votre adresse, votre identité professionnelle et la date de votre
     opposition, pour la respecter, ainsi qu’une trace interne non publiée de ce retrait ; nos échanges seront
     supprimés le [date]. Pour obtenir une copie de vos données ou demander leur effacement : [contact]. Vous pouvez
     aussi saisir la CNIL (cnil.fr/plaintes). Bien cordialement, l’équipe Immojudis »
   - **B. Opposition, rien d’affiché :** le modèle A, dont la deuxième phrase devient « Aucune information tirée de vos
     réponses n’était affichée sur nos fiches ; aucune ne le sera. »
   - **C. Retrait sans opposition :** le modèle A sans la phrase « Nous ne vous écrirons plus… », en ajoutant « Si vous
     souhaitez aussi ne plus être contacté, répondez simplement à ce message. »
6. **Ce qui reste à la main.**
   - Mise à prix, date et type de bien : le registre ne tient pas ces champs. L’opposition efface la mention et ferme la
     ligne, mais la valeur de l’avocat reste dans la colonne jusqu’à ce que la collecte de l’annonce la réécrive (valeur
     précédente : journal `information_agent_fact_publications.previous_values`). Ne pas envoyer le modèle A tant que la
     fiche publique ou celle des comptes affiche encore la valeur : la faire remettre par l’équipe technique dans les 28
     jours, puis répondre.
   - Pièces et photos publiées : aucune liste ; les retirer à la main avec l’équipe technique.
7. **Effacement d’un professionnel** (« Exécuter l’effacement »). L’effacement retire de chaque fiche les traces de ses
   réponses (`raw_payload.information_agent_verified_facts`) : la mention disparaît. Les valeurs tenues par le registre
   restent affichées, et les dossiers supprimés ne permettent plus au bloc de les lister. Avant d’exécuter
   l’effacement : enregistrer l’opposition de l’adresse (bouton « Enregistrer l’opposition » d’une de ses réponses),
   traiter les lignes du bloc « Retraits à faire » qui le concernent (point 3), puis seulement exécuter l’effacement.

**Pièces acceptées : jamais diffusées.** Depuis la politique 2026-11-29.1 (migrations 20261212100100 et
20261212100700), une pièce ou une photo acceptée (bouton « Accepter la pièce (jamais diffusée) ») n’est jamais servie :
sa copie refaite sans métadonnées reste dans le bucket privé `information-agent-approved`, seul un administrateur
l’ouvre (lien signé de 10 minutes). Rien n’est écrit dans `auction_documents` ni dans `raw_payload.source_images`, et
la trace de `raw_payload.information_agent_verified_facts` ne porte ni le nom du fichier d’origine ni son chemin de
stockage. La fiche des abonnés mentionne la pièce sans fichier (`public.get_sale_lawyer_pieces`, par exemple « Cahier
des conditions de vente transmis par l’avocat poursuivant le JJ/MM/AAAA »).

**Libellé des pièces publiées avant cette politique.** Une pièce acceptée était publiée sous « Pièce transmise par
l’avocat poursuivant le JJ/MM/AAAA » (« Pièce transmise le … » pour un autre destinataire ou un autre expéditeur, sans
date quand la date de réception n’est pas connue), jamais sous le nom du fichier d’origine ; le type s’affichait à part,
d’après `document_type`. Les pièces publiées avant la migration gardent leur ancien libellé : aucune réparation dans une
migration (règle T17). Mesure, en lecture seule :

```sql
select count(*) as pieces, count(distinct document.source_url) as ventes
from public.auction_documents document
join public.information_agent_evidence_assets asset
  on asset.id::text = document.raw_payload->>'evidence_asset_id'
where document.raw_payload->>'source' = 'information_agent'
  and document.label = asset.original_filename;
```

Reprise proposée, à faire valider puis passer par le propriétaire comme rattrapage séparé (`supabase/repairs/`, avec
sa procédure), jamais dans une migration : réécrire `label` de ces lignes avec le même libellé neutre (« Pièce
transmise », « par l’avocat poursuivant » seulement si le message d’origine vient du contact sollicité, et le jour de
réception du message quand il est connu). Les pièces de type procès-verbal descriptif ou bail déjà publiées sont à
lister à part (`document.document_type in ('pv_huissier', 'bail')`) et à retirer avec l’équipe technique.

**Banc d’évaluation rejoué (14/11/2026, accord du propriétaire).** Les nouveaux textes changent la demande que 63 cas
du jeu citent mot pour mot : la citation a été mise à jour dans ces 63 cas, sans toucher à aucune vérité de terrain,
puis le banc a été rejoué (section « Jeu d’évaluation »). Seul le cas F5-23 change de résultat, par la lecture de
« 1 250 m² » (T10) : `modele_ideal`, état attendu, passe de 57 publications dont 40 fausses (couverture 17 sur 90) à 58
dont 40 fausses (18 sur 90) ; `suiveur` reste à 58 dont 41 fausses (17 sur 90), F5-23 y restant non confirmé par la
lecture sémantique ; `regles_seules` et l’état réel restent à 0. Les publications fausses sont les mêmes, toutes des
défauts connus.

Relecture juridique-rgpd du même jour : le second paragraphe des consignes de réponse change (« informations déjà
destinées à tout candidat acquéreur… Inutile de joindre des pièces. »). La citation a été mise à jour dans les mêmes
63 cas (aucune vérité de terrain touchée), avec la lecture « occupé » des extracteurs, le numéro écrit avant une
surface (« lot n° 3 105 m² ») et la demande de retrait repérée en relecture, puis le banc a été rejoué : rapport
identique (mêmes publications, mêmes publications fausses, même blocage de la configuration qui fait foi).
