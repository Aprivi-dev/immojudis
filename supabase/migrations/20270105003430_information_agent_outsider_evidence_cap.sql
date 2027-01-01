begin;

set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- Pièces reçues d'un tiers sur un dossier de l'agent : le plafond par dossier est garanti par la base.
--
-- L'application compte les pièces du dossier avant de lire le message (outsiderEvidenceRoom,
-- src/lib/information-agent-inbound/attachments.ts) ; deux messages lus au même moment voient chacun la place libre. Une
-- pièce d'un tiers porte donc son plafond (metadata.outsider_evidence_cap) : elle prend un verrou propre au dossier, puis
-- est refusée (54000) si le dossier a déjà ce nombre de pièces. Les pièces du professionnel contacté et de ses collègues,
-- sans plafond, ne sont pas concernées.
--
-- DÉPLOIEMENT : appliquer AVANT le code. Verrou : bref, sur information_agent_evidence_assets, le temps de créer le
-- déclencheur. Aucune ligne écrite.
-- Retour arrière, par une nouvelle migration, APRÈS le retour du code : supprimer le déclencheur, puis la fonction.

create function app_private.enforce_information_agent_outsider_evidence_cap()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_cap integer := (new.metadata ->> 'outsider_evidence_cap')::integer;
begin
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('information-agent:outsider-evidence:' || new.case_id::text, 0)
  );
  if (
    select pg_catalog.count(*) from public.information_agent_evidence_assets asset where asset.case_id = new.case_id
  ) >= v_cap then
    raise exception using errcode = '54000', message = 'Information-agent outsider evidence cap reached.';
  end if;
  -- Consigne pour la base, pas une donnée de la pièce.
  new.metadata := new.metadata - 'outsider_evidence_cap';
  return new;
end;
$$;

revoke all on function app_private.enforce_information_agent_outsider_evidence_cap()
  from public, anon, authenticated, service_role;

create trigger information_agent_evidence_assets_outsider_cap
before insert on public.information_agent_evidence_assets
for each row
when (new.metadata ? 'outsider_evidence_cap')
execute function app_private.enforce_information_agent_outsider_evidence_cap();

commit;
