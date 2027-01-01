"""Personne qui suit la vente (négociateur d'une étude, responsable chez l'opérateur), seul contact d'une annonce.

L'agent d'information écrit d'abord à l'étude ou au service : une adresse nominative n'est relevée que si la page déjà
lue ne donne aucune autre adresse utilisable. Elle part dans ``internal_contacts``, donc dans le seul registre interne
(:mod:`src.storage.internal_contacts`), jamais dans un champ publié de la vente.

Seuls le nom et l'adresse sont relevés : le registre ne garde aucun téléphone. Un contact sans nom est écarté (rien ne
dit à qui est l'adresse), comme un particulier : civilité sans profession (:func:`keep_professional`), partie à la
vente, parenté ou « particulier » dans l'intitulé.
"""

from __future__ import annotations

import re

from src.information_sufficiency import excluded_contact_reason, extract_emails, normalized_email
from src.normalize import clean_text
from src.sources.professional_contact import fold, keep_professional

_PARTY_RE = re.compile(
    r"\b(?:vende(?:ur|resse)|(?:co|nu-?)?proprietaire|usufruiti(?:er|ere)|bailleur|bailleresse|occupante?|locataire"
    r"|preneu(?:r|se)|debit(?:eur|rice)|saisie?|heriti(?:er|ere)|indivisaire|epou(?:x|se)|consorts?|succession"
    r"|gardien(?:ne)?|concierge|adjudicataire|particuli(?:er|ere)|hoir|indivision|defunte?|legataire|ayants? droit"
    r"|veu(?:f|ve)|fils|fille|conjointe?)s?\b"
    # Aussi des noms de famille : lus comme un lien de parenté après une ponctuation ou devant « de ».
    r"|(?:[(,:;/]\s*|-\s+){kin}\b|\b{kin}\s+(?:du|des?|d')".format(
        kin="(?:(?:beau|belle|grand)[ -])?(?:pere|mere|frere|soeur|oncle|tante|neveu|niece|cousine?|parente?|mari|enfant)s?"
    )
)
# Le repli en ASCII perdrait ces signes.
_BEFORE_FOLD = str.maketrans({"œ": "oe", "Œ": "OE", "–": "-", "—": "-", "’": "'"})


def sole_named_person(
    *, name: object, email: object, role: str, source_name: str, published_text: str | None
) -> list[dict[str, str]]:
    """Contact interne de la personne nommée, ou liste vide ; ``published_text`` : texte de l'annonce lue."""
    person = keep_professional(name)
    address = normalized_email(clean_text(email))
    if not person or _PARTY_RE.search(fold(person.translate(_BEFORE_FOLD))) or not address or excluded_contact_reason(address):
        return []
    if any(excluded_contact_reason(other) is None for other in extract_emails(published_text)):
        return []
    return [{"email": address, "name": person, "role": role, "source_name": source_name}]
