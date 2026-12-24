begin;

set local lock_timeout = '5s';

-- Le jour de l'audience ne fait plus disparaître une pépite : la fin de sa vente est celle du catalogue.
--
-- get_public_sale_pepite exigeait sale_date > now(). Une vente annoncée sans heure est enregistrée à minuit UTC :
-- elle perdait son repère dès la première heure du jour de l'audience, alors que l'annonce reste au catalogue
-- jusqu'à la fin de ce jour. Même écart pour une vente en ligne encore ouverte aux offres après son ouverture. La
-- seule règle de fin est désormais celle du catalogue (app_private.auction_sale_is_publicly_visible). Une vente
-- d'outre-mer finit à l'instant de sa séance ; annoncée sans heure, elle finit à minuit de Paris, comme au catalogue.
--
-- L'âge de l'évaluation peut faire sortir la pépite plus tôt. Le traitement ne prolonge plus une évaluation une fois
-- la date de la vente passée ; elle expire alors 60 heures au plus après avoir été faite (36 heures, comptées à la
-- date de la vente pendant les 24 heures qui la suivent). Une vente en ligne ouverte plus longtemps perd donc son
-- repère avant sa clôture.
--
-- list_public_pepite_sale_ids et list_public_pepite_flood_exposed_ids appellent cette fonction et suivent. Signature,
-- droits, SECURITY DEFINER et search_path vide inchangés (create or replace garde les droits).
--
-- Compatible avec le code en ligne avant elle. Retour arrière : une nouvelle migration avec l'ancien corps.

create or replace function app_private.get_public_sale_pepite(p_sale_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $function$
  select coalesce(
    (
      select true
      from public.auction_sale_pepites p
      join public.auction_sales s on s.id = p.sale_id
      where p.sale_id = p_sale_id
        and p.is_pepite
        and app_private.sale_pepite_mode() = 'on'
        -- La fin de la vente est celle du catalogue : l'heure de l'audience ou la clôture des offres, sinon la fin
        -- du jour annoncé.
        and app_private.auction_sale_is_publicly_visible(s.id)
        and s.status = 'upcoming'
        and s.sale_date is not null
        -- Le prix n'a pas changé depuis l'évaluation.
        and s.starting_price_eur is not null
        and s.starting_price_eur = p.input_starting_price_eur
        -- L'estimation est celle de l'évaluation : jamais recalculée (même computed_at) ; un rafraîchissement
        -- en cours (pending, processing) garde l'ancienne estimation lisible, comme sur la fiche, mais une
        -- estimation en échec ou indisponible masque la pépite.
        and exists (
          select 1
          from public.auction_sale_market_estimates e
          where e.auction_sale_id = s.id
            and e.status in ('ready', 'pending', 'processing')
            and e.computed_at is not null
            and e.computed_at = p.input_estimate_computed_at
        )
        -- L'évaluation est récente (PEPITE_MAX_EVALUATION_AGE_HOURS). Une fois la date de la vente passée, elle n'est
        -- plus prolongée : son âge se compte à cette date, puis avec 24 heures de retard. Elle expire donc 60 heures
        -- au plus après avoir été faite, même si la vente en ligne est encore ouverte.
        and p.evaluated_at > greatest(
          least(pg_catalog.now(), s.sale_date),
          pg_catalog.now() - interval '24 hours'
        ) - interval '36 hours'
      limit 1
    ),
    false
  );
$function$;

comment on function app_private.get_public_sale_pepite(uuid) is
  'Vrai seulement si le mode des pépites est « on » et que la vente est une pépite publiable AU MOMENT DE L''APPEL : publique (fin de vente du catalogue), au statut à venir et datée, mise à prix inchangée, estimation inchangée (prête ou en cours de rafraîchissement), évaluation de moins de 36 h avant la date de la vente ; après cette date, elle expire 60 h au plus après avoir été faite. Jamais un montant.';

commit;
