"""Images de la signature d'un email (portrait, logo, bandeau du cabinet), qui ne sont pas des photos du bien.

Une photo du bien collée dans le corps du message arrive comme une image de signature : intégrée (``inline``) et citée
par le corps (``content_id``). Seule la description de l'image les départage. L'image reste toujours proposée ; reconnue, elle porte
le motif ``probable_signature_image`` pour la personne qui relit.
"""

from __future__ import annotations

import re

from src.information_agent_semantic import PhotoSemanticAnalysis

# Le sujet de l'image : « Logo d'un cabinet… », « L'image montre le portrait d'une femme… ». « Photo au format
# portrait », « Plan avec le logo du géomètre » et « Bandeau de tuiles » n'en sont pas.
_SIGNATURE_SUBJECT_RE = re.compile(
    r"^\W*(?:(?:l['’]\s*|cette\s+|une\s+)?(?:image|photo(?:graphie)?|visuel)\s+(?:montre|repr[ée]sente|pr[ée]sente|affiche)\s+"
    r"|il\s+s['’]agit\s+d['’]\s*)?(?:(?:une?|la|le)\s+)?(?:petit\s+|simple\s+)?"
    r"(?:logos?\b|logotype\b|photo\s+d['’]identit[ée]\b|carte\s+de\s+visite\b|signature\s+(?:d['’]\s*)?e-?mail\b"
    r"|portrait\s+(?:professionnel\s+)?d['’]\s*(?:une?\s+)?(?:jeune\s+)?(?:homme|femme|personne|avocate?)\b"
    r"|(?:banni[èe]re|bandeau)\s+(?!de\b|d['’]))",
    re.IGNORECASE,
)
# Un élément d'un bien, où qu'il soit dans la description ou les observations : photo du bien, sans motif.
_PROPERTY_ELEMENT_RE = re.compile(
    r"\b(?:maisons?|villas?|pavillons?|appartements?|immeubles?|b[âa]timents?|b[âa]tisses?|habitations?|logements?|studios?"
    r"|fa[çc]ades?|toits?|toitures?|fen[êe]tres?|volets?|portes?|portails?|cl[ôo]tures?|balcons?|terrasses?|jardins?"
    r"|cours?|piscines?|terrains?|parcelles?|garages?|parkings?|hangars?|granges?|caves?|greniers?|combles"
    r"|pi[èe]ces?|chambres?|cuisines?|s[ée]jours?|salons?|salles?|sanitaires?|wc|toilettes|lavabos?|[ée]viers?|douches?"
    r"|baignoires?|bureaux?|couloirs?|entr[ée]es?|escaliers?|parquets?|carrelages?|plafonds?|sols?|chemin[ée]es?"
    r"|radiateurs?|commerces?|boutiques?|devantures?|vitrines?|enseignes?|rues?|int[ée]rieurs?|ext[ée]rieurs?)\b",
    re.IGNORECASE,
)


def is_signature_image(asset_metadata: object, photo: PhotoSemanticAnalysis) -> bool:
    """Image intégrée au corps du message, que l'analyse décrit comme un portrait, un logo ou un bandeau, sans aucun
    élément d'un bien."""
    if not isinstance(asset_metadata, dict) or not asset_metadata.get("content_id"):
        return False
    if str(asset_metadata.get("content_disposition") or "").strip().lower().startswith("attachment"):
        return False
    if photo.status != "completed" or not photo.description:
        return False
    described = " ".join([photo.description, *(observation.text for observation in photo.observations or [])])
    return bool(_SIGNATURE_SUBJECT_RE.search(photo.description)) and not _PROPERTY_ELEMENT_RE.search(described)
