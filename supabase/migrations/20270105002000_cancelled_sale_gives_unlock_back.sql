begin;

set local lock_timeout = '5s';

-- Une vente annulée rend son déblocage, comme une vente retirée.
--
-- RÈGLE. app_private.sale_is_withdrawn dit seule quelles ventes rendent leur déblocage : statut « withdrawn » ou
-- « cancelled ». Ses lecteurs suivent sans changer : sale_unlocks_used (le déblocage gratuit redevient disponible) et
-- sale_unlock_credit_purchases (l'achat à l'unité devient un crédit). Le déclencheur de suppression, qui relisait le statut
-- de son côté, passe par la même fonction. Une vente reportée, passée ou adjugée ne rend rien, comme avant.
--
-- UN SEUL CRÉDIT. Un crédit est l'achat lui-même (payé, non remboursé, non déduit, sans déblocage qui compte), pas une ligne
-- ajoutée : une vente annulée puis retirée n'en donne qu'un, un achat remboursé n'en donne aucun.
--
-- EFFET À L'APPLICATION. Les ventes déjà annulées et encore en base rendent aussitôt leur déblocage. Une vente annulée déjà
-- supprimée ne rend rien : son statut n'est plus connu.
--
-- ORDRE DE DÉPLOIEMENT : avant le code, qui ne change que des textes. VERROU : remplacement de deux fonctions, aucune table
-- verrouillée, aucune ligne écrite. RETOUR ARRIÈRE : rejouer sale_is_withdrawn (20261120100000) et
-- release_unlocks_of_withdrawn_sale (20261122100000).

create or replace function app_private.sale_is_withdrawn(p_sale_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (
      select sale.status in ('withdrawn', 'cancelled')
      from public.auction_sales sale
      where sale.id = p_sale_id
    ),
    false
  );
$$;

revoke all on function app_private.sale_is_withdrawn(uuid)
  from public, anon, authenticated;
grant execute on function app_private.sale_is_withdrawn(uuid)
  to authenticated, service_role;

comment on function app_private.sale_is_withdrawn(uuid) is
  'True when the sale exists and will not take place: status withdrawn or cancelled (false otherwise). The single rule of the sales that give their unlock back; read by sale_unlocks_used, sale_unlock_credit_purchases and release_unlocks_of_withdrawn_sale. Boolean only.';

create or replace function app_private.release_unlocks_of_withdrawn_sale()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if app_private.sale_is_withdrawn(old.id) then
    delete from public.user_sale_unlocks unlock_row
    where unlock_row.sale_id = old.id;
  end if;
  return old;
end;
$$;

revoke all on function app_private.release_unlocks_of_withdrawn_sale()
  from public, anon, authenticated;

comment on function app_private.release_unlocks_of_withdrawn_sale() is
  'Before a withdrawn or cancelled sale (app_private.sale_is_withdrawn) is deleted, deletes its unlock rows so that they stay given back: the free unlock stays available, a bought or credit unlock leaves its purchase a credit.';

commit;
