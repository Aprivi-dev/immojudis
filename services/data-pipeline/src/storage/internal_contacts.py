"""Écriture des adresses internes (``AuctionSale.internal_contacts``) dans le registre de l'agent.

Y vont l'adresse e-mail décodée d'un professionnel (avocat sur Licitor, cabinet poursuivant sur Avoventes), et celle de
la personne qui suit la vente quand l'annonce ne donne aucun autre contact (notaires, AGRASC). Chacune est conservée uniquement dans
``public.information_agent_contacts`` (service_role, aucun grant pour anon ni authenticated) et n'est jamais publiée.
Aucune colonne de ``auction_sales`` ne la porte.

Règles (écriture dans la transaction de publication, seul chemin) :

* ligne typée ``source_kind = 'sale_listing'``, ``source_url`` = page de l'annonce, ``observed_by = 'agent'``,
  ``observed_at`` = maintenant, portée ``scope_sale_id`` = la vente ;
* une adresse déjà marquée ``opposed`` (par adresse) n'est jamais écrite ni rafraîchie ; l'opposition par
  identité reste contrôlée à l'envoi par l'agent ;
* une ligne écrite par la collecte (``sale_listing`` et l'un de ses canaux) suit la dernière lecture : rôle, nom et
  origine entière (site, page, provenance, canal), ensemble ; le message ne cite jamais un site avec le lien d'un autre.
  Un nom vide ne remplace pas un nom connu, sauf si le rôle change : il désignait alors quelqu'un d'autre. Les clés
  d'identité décrivent le nom et le rôle enregistrés : l'un des deux change, elles sont vidées (l'agent recalcule
  celles d'un destinataire à chaque brouillon et à chaque envoi, et l'opposition lit aussi celles des demandes) ;
* une ligne ``sale_listing`` écrite par l'agent garde son contenu ; relue sur le même site, ses dates et sa page sont
  rafraîchies. Une ligne d'un autre type (saisie d'administrateur, annuaire…) n'est jamais réécrite ;
* une adresse que sa propre page, relue en entier (``src.internal_contact_readings``), ne donne plus n'est plus
  utilisable par l'agent : son canal prend le suffixe ``_superseded``, l'ancien reste dans ``superseded_channel``, et la
  purge ordinaire fait le reste. Relue plus tard, elle retrouve son canal ;
* ce rafraîchissement repousse la purge de 21 jours ; une adresse non recollectée et non utilisée est purgée ;
* ni écriture ni rafraîchissement pour une vente sans date d'audience, dont l'audience est passée, ou
  retirée, annulée ou reportée sans nouvelle date (``registers_internal_contacts``) : l'adresse n'est donc plus entretenue
  après la vente et la purge de 21 jours (hebdomadaire) la supprime au plus tard 28 jours après la
  dernière consultation de l'annonce ;
* ``created_at`` n'est jamais réécrit : il garde la date du premier relevé ;
* aucune adresse n'est journalisée : l'appelant ne consigne que des compteurs et le type de l'erreur.
"""

from __future__ import annotations

import logging
from typing import Any

from src.admission import is_catalogue_expired
from src.models import AuctionSale
from src.storage.fact_claim_rows import _sale_ids_for_connection

try:
    from psycopg.types.json import Jsonb
except ModuleNotFoundError:  # pragma: no cover - same guard as supabase_client.
    Jsonb = None

LOGGER = logging.getLogger(__name__)
OBSERVATION_CHANNEL = "licitor_cloudflare_decoded"
# RÈGLE LIÉE : ``INFORMATION_AGENT_AVOVENTES_CHANNEL`` (``contact-resolution.ts``) et le filtre SQL de la file de l'agent.
AVOVENTES_CHANNEL = "avoventes_script_decoded"
# Personne qui suit la vente, seul contact de l'annonce (``src.sources.named_person_contact``). RÈGLE LIÉE :
# ``INFORMATION_AGENT_NAMED_PERSON_CHANNEL`` (``contact-resolution.ts``), qui ne la retient que sans autre adresse.
NAMED_PERSON_CHANNEL = "listing_named_person"
# Ce que chaque source envoie au registre : (canal d'observation, champ de la page) ; à défaut, le bloc avocat de Licitor.
_LICITOR_OBSERVATION = (OBSERVATION_CHANNEL, "source_blocks.avocats")
_NAMED_PERSON_OBSERVATION = (NAMED_PERSON_CHANNEL, "contact")
_OBSERVATION_BY_SOURCE = {
    "avoventes": (AVOVENTES_CHANNEL, "cabinet"),
    "notaires": _NAMED_PERSON_OBSERVATION,
    "agrasc": _NAMED_PERSON_OBSERVATION,
}

# Une ligne du registre qui porte l'un de ces canaux a été écrite ici.
_COLLECTION_CHANNELS = sorted({channel for channel, _ in (_LICITOR_OBSERVATION, *_OBSERVATION_BY_SOURCE.values())})
# Canal d'une adresse que sa page ne donne plus : inconnu du résolveur et de la file, qui ignorent donc la ligne.
# RÈGLE LIÉE : ``INFORMATION_AGENT_SUPERSEDED_CHANNEL_SUFFIX`` (``contact-resolution.ts``), lu à l'envoi.
_SUPERSEDED_SUFFIX = "_superseded"

_INSERT_SQL = """
insert into public.information_agent_contacts as known
  (sale_id, scope_sale_id, email, display_name, role, provenance, verification_status,
   source_name, source_url, source_kind, observed_at, observed_by, last_seen_at, metadata)
select %(sale_id)s::uuid, %(sale_id)s::uuid, %(email)s::text, %(name)s::text, %(role)s::text,
       %(provenance)s::jsonb, 'source_observed', %(source_name)s::text, %(source_url)s::text,
       'sale_listing', %(now)s::timestamptz, 'agent', %(now)s::timestamptz, %(metadata)s::jsonb
where not exists (
  select 1 from public.information_agent_contacts opposed
  where opposed.normalized_email = lower(btrim(%(email)s::text)) and opposed.opposition_status = 'opposed'
)
on conflict (scope_sale_id, normalized_email) do update
  set observed_at = excluded.observed_at,
      last_seen_at = excluded.last_seen_at,
      source_name = excluded.source_name,
      source_url = excluded.source_url,
      role = case when {collected} then excluded.role else known.role end,
      display_name = case when {collected} then {name} else known.display_name end,
      provenance = case when {collected} then excluded.provenance else known.provenance end,
      metadata = case when {collected} then (known.metadata - 'superseded_channel') || excluded.metadata else known.metadata end,
      identity_keys = case
        when {collected} and (known.role, known.display_name) is distinct from (excluded.role, {name})
        then '{{}}'::text[] else known.identity_keys end
  where known.source_kind = 'sale_listing'
    and known.opposition_status <> 'opposed'
    and ({collected} or known.source_name = excluded.source_name)
""".format(
    collected="coalesce(known.metadata ->> 'observation_channel' in ({}), false)".format(
        ", ".join(f"'{channel}{suffix}'" for channel in _COLLECTION_CHANNELS for suffix in ("", _SUPERSEDED_SUFFIX))
    ),
    name="case when excluded.role = known.role then coalesce(excluded.display_name, known.display_name) "
    "else excluded.display_name end",
)

# Une instruction pour tout le lot. Seule l'origine exacte de la lecture est visée : même vente, source, page et canal.
_SUPERSEDE_SQL = f"""
update public.information_agent_contacts known
set metadata = known.metadata || jsonb_build_object(
  'observation_channel', reading.channel || '{_SUPERSEDED_SUFFIX}', 'superseded_channel', reading.channel)
from jsonb_to_recordset(%s::jsonb)
  as reading(sale_id uuid, source_name text, source_url text, channel text, emails jsonb)
where known.scope_sale_id = reading.sale_id
  and known.source_kind = 'sale_listing'
  and known.opposition_status <> 'opposed'
  and known.source_name = reading.source_name
  and known.source_url = reading.source_url
  and known.metadata ->> 'observation_channel' = reading.channel
  and not reading.emails ? known.normalized_email
"""


def _channel_and_field(source_name: str | None) -> tuple[str, str]:
    return _OBSERVATION_BY_SOURCE.get(source_name or "", _LICITOR_OBSERVATION)


def reading_rows(sales: list[AuctionSale], sale_ids: dict[str, str]) -> list[dict[str, Any]]:
    """Pages lues pendant ce passage, une ligne par vente et par page, avec toutes les adresses qu'elle donne."""
    emails: dict[tuple[str, str, str], set[str]] = {}
    for sale in sales:
        if sale_id := sale_ids.get(sale.source_url):
            for reading in sale.internal_contact_readings:
                page = (sale_id, reading["source_name"], reading["source_url"])
                emails.setdefault(page, set()).update(reading["emails"])
    return [
        {
            "sale_id": sale_id,
            "source_name": source_name,
            "source_url": source_url,
            "channel": _channel_and_field(source_name)[0],
            "emails": sorted(found),
        }
        for (sale_id, source_name, source_url), found in emails.items()
    ]


def contact_rows(sales: list[AuctionSale], sale_ids: dict[str, str], now: str) -> list[dict[str, Any]]:
    """Lignes du registre pour les ventes dont l'id est connu (une par vente et par adresse)."""
    rows: list[dict[str, Any]] = []
    for sale in sales:
        sale_id = sale_ids.get(sale.source_url)
        if not sale_id:
            continue
        for contact in sale.internal_contacts:
            email = contact["email"]
            # La source de l'adresse peut différer de celle de la vente survivante d'une fusion.
            source_name = contact.get("source_name") or sale.source_name
            source_url = contact.get("source_url") or sale.source_url
            channel, field = _channel_and_field(source_name)
            rows.append(
                {
                    "sale_id": sale_id,
                    "email": email,
                    "name": (contact.get("name") or "")[:180] or None,
                    "role": contact.get("role") or "lawyer",
                    "source_name": source_name,
                    "source_url": source_url,
                    "now": now,
                    "provenance": [
                        {
                            "kind": "source_block",
                            "field": field,
                            "source_name": source_name,
                            "source_url": source_url,
                        }
                    ],
                    "metadata": {"observation_channel": channel, "confidence": "high"},
                }
            )
    return rows


_CLOSED_STATUSES = frozenset({"cancelled", "withdrawn", "past", "adjudicated"})


def registers_internal_contacts(sale: AuctionSale) -> bool:
    """Vente dont l'adresse est encore entretenue : audience datée et à venir, ni retirée ni annulée.

    Sans date d'audience, ou reportée sans nouvelle date, rien n'est écrit ni rafraîchi (strict minimum) ;
    une audience passée non plus (``is_catalogue_expired`` : même règle que le catalogue, heure ou jour de
    l'audience).
    """
    status = (sale.status or "").lower()
    if sale.sale_date is None or status in _CLOSED_STATUSES:
        return False
    return not is_catalogue_expired(sale)


def sales_with_internal_contacts(sales: list[AuctionSale]) -> list[AuctionSale]:
    """Ventes entretenues dont une adresse, ou l'absence d'adresse, vient d'être lue."""
    return [
        sale
        for sale in sales
        if (sale.internal_contacts or sale.internal_contact_readings) and registers_internal_contacts(sale)
    ]


def write_internal_contacts_connection(connection: Any, sales: list[AuctionSale], now: str) -> int:
    """Écrit dans la transaction de publication, un point de sauvegarde par ligne (jamais d'échec propagé).

    La relecture des ids et chaque ligne ont leur propre point de sauvegarde : une erreur annule seulement
    ce point ; la transaction de publication (la vente et le reste) n'est jamais abandonnée. Les erreurs
    sont comptées et journalisées par type, sans adresse.
    """
    eligible = sales_with_internal_contacts(sales)
    if not eligible or Jsonb is None:
        return 0
    try:
        with connection.transaction():
            sale_ids = _sale_ids_for_connection(connection, eligible)
    except Exception as exc:  # noqa: BLE001 - la vente reste publiée
        LOGGER.warning("Internal contacts registry lookup skipped: error=%s sales=%s", type(exc).__name__, len(eligible))
        return 0
    written = failed = 0
    last_error = ""
    for row in contact_rows(eligible, sale_ids, now):
        try:
            with connection.transaction():
                connection.execute(
                    _INSERT_SQL,
                    {**row, "provenance": Jsonb(row["provenance"]), "metadata": Jsonb(row["metadata"])},
                )
            written += 1
        except Exception as exc:  # noqa: BLE001 - une ligne en échec n'arrête ni les autres ni la collecte
            failed += 1
            last_error = type(exc).__name__
    _supersede_unconfirmed(connection, reading_rows(eligible, sale_ids))
    if failed:
        LOGGER.warning("Internal contacts registry rows skipped: error=%s failed=%s written=%s", last_error, failed, written)
    return written


def _supersede_unconfirmed(connection: Any, readings: list[dict[str, Any]]) -> None:
    """Rend inutilisables par l'agent les adresses que leur propre page, relue, ne donne plus."""
    if not readings:
        return
    try:
        with connection.transaction():
            connection.execute(_SUPERSEDE_SQL, (Jsonb(readings),))
    except Exception as exc:  # noqa: BLE001 - la vente reste publiée
        LOGGER.warning("Internal contacts supersession skipped: error=%s pages=%s", type(exc).__name__, len(readings))


def write_safely(sales: list[AuctionSale], now: str, connection: Any) -> int:
    """Adresses internes des ventes vers le registre de l'agent, jamais vers la vente.

    Écrit après l'écriture de la vente, dans la transaction de publication (point de sauvegarde). Un échec
    n'interrompt jamais la collecte : il est journalisé sans adresse (type de l'erreur et compteur seulement).
    """
    eligible = sales_with_internal_contacts(sales)
    if not eligible:
        return 0
    try:
        return write_internal_contacts_connection(connection, eligible, now)
    except Exception as exc:  # noqa: BLE001 - jamais d'échec de collecte pour un registre interne
        LOGGER.warning("Internal contacts registry write skipped: error=%s sales=%s", type(exc).__name__, len(eligible))
        return 0
