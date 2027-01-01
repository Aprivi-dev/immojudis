"""Ce qu'une page lue a donné comme adresses internes, y compris aucune.

Une liste d'adresses vide ne dit pas si la page n'en donne plus ou si personne ne l'a lue. Un lecteur de détail pose donc
``INTERNAL_CONTACTS_KEY`` dans la vente brute, même vide, seulement quand il a lu les contacts de la page en entier,
décodage compris. Clé absente (carte de liste, détail en échec ou repris, décodage coupé) : rien n'est prouvé.
Une page qui donne une adresse lisible et une illisible marque ses adresses (``partially_read``) : elles sont écrites, mais
la page ne prouve l'absence d'aucune autre. Comme les adresses, ces lectures ne sont jamais sérialisées.
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from src.models import INTERNAL_CONTACTS_KEY

# Posée sur une adresse de ``INTERNAL_CONTACTS_KEY``, que ``normalize_sale`` ne recopie pas dans la vente.
PARTIAL_READING_KEY = "partially_read"


def partially_read(contacts: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Les adresses lues sur une page dont une autre est restée illisible."""
    return [{**contact, PARTIAL_READING_KEY: True} for contact in contacts]


def internal_contact_readings(raw_sale: Mapping[str, Any], source_url: str) -> list[dict[str, Any]]:
    """La lecture de la page (source, adresse de la page, e-mails trouvés), ou une liste vide si rien n'est prouvé."""
    contacts = raw_sale.get(INTERNAL_CONTACTS_KEY)
    if not isinstance(contacts, list) or not raw_sale.get("source_name"):
        return []
    contacts = [contact for contact in contacts if isinstance(contact, dict)]
    if any(contact.get(PARTIAL_READING_KEY) for contact in contacts):
        return []
    emails = [str(contact.get("email") or "").strip().lower() for contact in contacts]
    return [{"source_name": str(raw_sale["source_name"]), "source_url": source_url, "emails": emails}]
