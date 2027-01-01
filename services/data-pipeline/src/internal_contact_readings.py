"""Ce qu'une page lue a donné comme adresses internes, y compris aucune.

Une liste d'adresses vide ne dit pas si la page n'en donne plus ou si personne ne l'a lue. Un lecteur de détail pose donc
``INTERNAL_CONTACTS_KEY`` dans la vente brute, même vide, seulement quand il a lu les contacts de la page en entier,
décodage compris. Clé absente (carte de liste, détail en échec ou repris, décodage coupé) : rien n'est prouvé.
Comme les adresses, ces lectures ne sont jamais sérialisées.
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from src.models import INTERNAL_CONTACTS_KEY


def internal_contact_readings(raw_sale: Mapping[str, Any], source_url: str) -> list[dict[str, Any]]:
    """La lecture de la page (source, adresse de la page, e-mails trouvés), ou une liste vide si rien n'est prouvé."""
    contacts = raw_sale.get(INTERNAL_CONTACTS_KEY)
    if not isinstance(contacts, list) or not raw_sale.get("source_name"):
        return []
    emails = [str(contact.get("email") or "").strip().lower() for contact in contacts if isinstance(contact, dict)]
    return [{"source_name": str(raw_sale["source_name"]), "source_url": source_url, "emails": emails}]
