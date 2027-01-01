"""Adresses email qu'un site masque et que la collecte décode avec son accord écrit (Licitor, Avoventes).

Communs aux sources autorisées : l'interrupteur, le filtre des adresses et le rôle écrit au registre. La lecture de la
page reste propre à chaque source. Une adresse décodée ne part que dans ``internal_contacts``, donc dans le seul
registre interne de l'agent (:mod:`src.storage.internal_contacts`), jamais dans un champ publié de la vente.
"""

from __future__ import annotations

import logging
import os

from src.information_sufficiency import excluded_contact_reason
from src.sources.common import is_plausible_email
from src.sources.professional_contact import clear_email

LOGGER = logging.getLogger(__name__)

_DECODE_OFF = frozenset({"false", "0", "off", "no", "non", "disabled"})
_DECODE_ON = frozenset({"true", "1", "on", "yes", "oui", "enabled"})
_warned_values: set[tuple[str, str]] = set()


def decoding_enabled(variable: str) -> bool:
    """Interrupteur du décodage d'une source (désactivé par défaut, lu à chaque fiche).

    Activé seulement par une valeur explicitement vraie (``true``, ``1``, ``on``, ``yes``, ``oui`` ou
    ``enabled``, espaces et casse ignorés). Absent, vide, faux (``false``, ``0``, ``off``, ``no``, ``non``,
    ``disabled``) ou inconnu : désactivé. Une valeur inconnue est signalée par un avertissement journalisé une
    fois (sans la valeur). La collecte planifiée pose la variable (``.github/workflows/data-pipeline.yml``).
    """
    value = (os.getenv(variable) or "").strip().lower()
    if value in _DECODE_ON:
        return True
    if value and value not in _DECODE_OFF and (variable, value) not in _warned_values:
        _warned_values.add((variable, value))
        LOGGER.warning("%s a une valeur non reconnue : le décodage reste désactivé (utiliser « true » pour l'activer)", variable)
    return False


def keeps_professional_email(email: str) -> bool:
    """Adresse de professionnel gardée : mêmes filtres pour une adresse décodée et une adresse en clair.

    Plausible, lue par ``clear_email`` (la messagerie RPVA ``@avocat-conseil.fr`` est écartée) et
    jamais celle d'une juridiction, de l'Ordre, d'un barreau ou d'une CARPA (``excluded_contact_reason``).
    """
    return (
        is_plausible_email(email)
        and clear_email(email) is not None
        and excluded_contact_reason(email) is None
    )


_REGISTRY_ROLES = {
    "commissaire_de_justice": "commissaire_de_justice",
    "notaire": "notary",
    "unestablished": "source_contact",
}


def registry_role(quality: str | None) -> str | None:
    """Rôle du registre pour la qualité de l'intitulé ; ``None`` pour le conseil d'une autre partie, jamais écrit.

    Sans qualité dite, le professionnel du bloc est l'avocat de la vente.
    """
    return None if quality == "party_counsel" else _REGISTRY_ROLES.get(quality or "", "lawyer")
