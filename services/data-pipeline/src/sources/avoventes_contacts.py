"""Adresse email du cabinet poursuivant d'une fiche Avoventes, pour le seul registre interne de l'agent.

La fiche remplace l'adresse par « [javascript protected email address] » et un script la reconstitue : chaque caractère
de ``c`` a dans l'alphabet mélangé ``a`` le rang de son vrai caractère dans ``a`` trié. Le script n'est jamais exécuté :
ses deux chaînes sont lues dans la page déjà téléchargée, avec l'accord écrit du site.

La page n'est pas modifiée : son texte garde la mention de remplacement, et le contenu d'un script n'entre dans aucun
champ de la vente.
"""

from __future__ import annotations

import logging
import re
from collections import Counter
from urllib.parse import urlparse

from bs4 import BeautifulSoup, Tag

from src.internal_contact_readings import partially_read
from src.normalize import clean_text
from src.sources.licitor_extraction import title_quality
from src.sources.protected_emails import decoding_enabled, keeps_professional_email, registry_role
from src.text_folding import ascii_lower_single_spaced

LOGGER = logging.getLogger(__name__)
DECODE_ENV = "AVOVENTES_DECODE_PROTECTED_EMAILS"

_MASKED_EMAIL_RE = re.compile(
    r'var a=\\"(?P<alphabet>[\w.+@-]+)\\";var b=a\.split\(\\"\\"\)\.sort\(\)\.join\(\\"\\"\);'
    r'var c=\\"(?P<masked>[\w.+@-]+)\\";.*?getElementById\(\\"(?P<target>\w+)\\"\)\.innerHTML=.*?mailto:',
    re.ASCII | re.DOTALL,
)
_PLACEHOLDER_RE = re.compile(r"\[javascript protected email address\]", re.I)
_EMAIL_LABEL_RE = re.compile(r"\be-?mail\b[\s.:]*$", re.I)
# Le site et son éditeur (Conseil national des barreaux) ne sont pas le cabinet de la vente.
_SITE_DOMAIN_RE = re.compile(r"@(?:[\w-]+\.)*(?:avoventes\.fr|cnb\.avocat\.fr)$", re.I)


def _decode(alphabet: str, masked: str) -> str | None:
    if len(set(alphabet)) != len(alphabet) or not set(masked) <= set(alphabet):
        return None
    return masked.translate(str.maketrans(alphabet, "".join(sorted(alphabet)))).lower()


def _cabinet_blocks(soup: BeautifulSoup) -> list[Tag]:
    """Blocs du cabinet qui vend : ceux du lien « Voir toutes les ventes de ce cabinet » (``/cabinet/<nom>``)."""
    parents = [
        link.find_parent("div")
        for link in soup.find_all("a", href=True)
        if urlparse(str(link["href"])).path.startswith("/cabinet/")
    ]
    return list({id(block): block for block in parents if block is not None}.values())


def _masked_emails(block: Tag) -> list[re.Match[str]]:
    """Scripts du bloc qui remplissent un emplacement intitulé « Email »."""
    found = []
    for script in block.find_all("script"):
        match = _MASKED_EMAIL_RE.search(script.string or "")
        target = block.find(id=match["target"]) if match else None
        if target is not None and _EMAIL_LABEL_RE.search(str(target.find_previous(string=True) or "")):
            found.append(match)
    return found


def cabinet_contacts(
    soup: BeautifulSoup, published_name: str | None, counts: Counter[str] | None = None
) -> list[dict[str, str]] | None:
    """Contact interne du cabinet dont la vente publie le nom, ou liste vide au moindre doute.

    ``None`` : la page ne prouve rien (``src.internal_contact_readings``), le décodage est coupé, le bloc du cabinet
    est introuvable ou l'une de ses adresses masquées est illisible.
    ``counts`` reçoit l'issue de la fiche : la vente, enregistrée, ne doit pas la porter.
    """
    contacts, outcome = _read_cabinet(soup, published_name)
    if counts is not None:
        counts["read"] += 1
        counts[outcome] += 1
    return contacts


def _read_cabinet(soup: BeautifulSoup, published_name: str | None) -> tuple[list[dict[str, str]] | None, str]:
    nothing = [] if decoding_enabled(DECODE_ENV) else None
    blocks = _cabinet_blocks(soup)
    if not blocks:
        return None, "without_block"
    masked = [match for block in blocks for match in _masked_emails(block)]
    if not masked:
        unread = any(_PLACEHOLDER_RE.search(block.get_text(" ")) for block in blocks)
        return None if unread else nothing, "without_address"
    name = clean_text(next(blocks[0].stripped_strings, None))
    if len(blocks) > 1 or not name or ascii_lower_single_spaced(name) != ascii_lower_single_spaced(published_name or ""):
        return nothing, "name_not_confirmed"
    if nothing is None:
        return None, "not_decoded"
    role = registry_role(title_quality(name))
    emails = dict.fromkeys(_decode(match["alphabet"], match["masked"]) for match in masked)
    contacts = [
        {"email": email, "name": name, "role": role, "source_name": "avoventes"}
        for email in emails
        if role and email and keeps_professional_email(email) and not _SITE_DOMAIN_RE.search(email)
    ]
    if contacts:
        return partially_read(contacts) if None in emails else contacts, "kept"
    return None if None in emails else nothing, "refused"


def log_contact_counts(counts: Counter[str]) -> None:
    """Une ligne par passage, des nombres seulement : ni nom, ni adresse, ni URL."""
    LOGGER.info(
        "Avoventes contacts : %d fiche(s) lue(s), %d sans bloc cabinet, %d bloc sans adresse, %d nom non confirmé, "
        "%d adresse refusée par le filtre, %d adresse gardée, %d non décodée (décodage coupé)",
        *(
            counts[key]
            for key in (
                "read", "without_block", "without_address", "name_not_confirmed", "refused", "kept", "not_decoded",
            )
        ),
    )
