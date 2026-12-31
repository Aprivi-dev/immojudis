-- Aucune empreinte de carte bancaire n'est enregistrée : ni table, ni fonction.
begin;

select plan(2);

select hasnt_table('app_private', 'trial_card_fingerprints', 'no table keeps a card fingerprint');
select hasnt_function('public', 'claim_trial_card', 'no function records one');

select * from finish();
rollback;
