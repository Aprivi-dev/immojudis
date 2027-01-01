begin;

set local lock_timeout = '5s';

-- Rôle « commissaire de justice » au registre des contacts de l'agent d'information, distinct de l'avocat, du notaire
-- et de l'organisateur : il a ses propres questions et son propre message (src/lib/information-agent/recipient-questions.ts).
-- La liste des rôles est plus large que l'ancienne : aucune ligne existante ne peut la contredire, aucune n'est modifiée.
--
-- Verrous : ACCESS EXCLUSIVE bref sur information_agent_contacts (registre de petite taille), gardé jusqu'au commit.
-- ORDRE : avant le déploiement du code et avant la collecte, qui écrivent ce rôle. Compatible avec le code précédent.
-- RETOUR ARRIÈRE, après le retour du code précédent : passer les lignes « commissaire_de_justice » à « source_contact »,
-- puis recréer la contrainte sans cette valeur.

alter table public.information_agent_contacts
  drop constraint if exists information_agent_contacts_role_check;
alter table public.information_agent_contacts
  add constraint information_agent_contacts_role_check check (
    role in (
      'lawyer', 'notary', 'commissaire_de_justice', 'organizer', 'source_contact', 'manual_professional'
    )
  ) not valid;
alter table public.information_agent_contacts
  validate constraint information_agent_contacts_role_check;

commit;
