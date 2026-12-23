begin;

set local lock_timeout = '5s';

-- La demande « Me prévenir de l'ouverture » garde la page où elle a été faite.
--
-- Le bouton est aussi sur l'accueil, la fiche d'une vente, la page du compte et les statistiques, mais
-- consent_source n'acceptait que 'offers_page'. Les demandes déjà enregistrées gardent cette valeur : leur page
-- réelle n'est pas connue. La liste va avec OFFER_OPENING_CONSENT_SOURCES (src/lib/offer-opening-consent.ts).
--
-- Compatible avec le code en ligne avant elle : il écrit 'offers_page', toujours accepté.
alter table public.offer_opening_notifications
  drop constraint offer_opening_notifications_consent_source_check;
alter table public.offer_opening_notifications
  add constraint offer_opening_notifications_consent_source_check
  check (consent_source in (
    'offers_page', 'home_page', 'sale_page', 'account_page', 'statistics_page'
  ));

comment on column public.offer_opening_notifications.consent_source is
  'Page où la demande a été faite. offers_page avant la migration 20270103190000 : page réelle inconnue.';

commit;
