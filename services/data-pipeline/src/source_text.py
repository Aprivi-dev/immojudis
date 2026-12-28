"""Texte d'une vente vue par plusieurs sources : celui de la source principale, puis une section par autre page."""

from __future__ import annotations

import hashlib
import re
from collections.abc import Iterable, Mapping
from typing import Any

from src.normalize import clean_text

_SECTION = re.compile(r"--- SOURCE ([A-Z0-9_]+(?: [0-9A-F]{8})?) ---")


def _sections(text: str | None) -> tuple[str, dict[str, str]]:
    head, *rest = _SECTION.split(text or "")
    # Une source empilée plusieurs fois par d'anciennes fusions : sa dernière lecture seule compte.
    return head, dict(zip(rest[::2], rest[1::2], strict=True))


def section_name(
    source_url: str, source_name: str, observations: Iterable[Mapping[str, Any]], main_url: str
) -> str:
    """Le nom de la section d'une page : sa source, suivie d'un repère si une page de cette source l'a précédée.

    Le repère n'est pas l'adresse : le texte est fouillé (villes, surfaces, tribunaux), et une adresse y mentirait.
    """
    pages = (item.get("source_url") for item in observations if item.get("source_name") == source_name)
    first = next((url for url in pages if url != main_url), source_url)
    name = source_name.upper()
    return name if first == source_url else f"{name} {hashlib.sha256(source_url.encode()).hexdigest()[:8].upper()}"


def with_source_text(text: str | None, section: str, source_text: str | None, *, reread: bool) -> str | None:
    """``text`` où ``section`` (et celles que ``source_text`` porte déjà) est la dernière lue.

    Une page relue sans texte perd sa section ; une page non relue (``reread`` faux) n'en dit rien.
    """
    head, sections = _sections(text)
    own, carried = _sections(source_text)
    updates = {**carried, section: own}
    return _joined(head, {**sections, **{name: body for name, body in updates.items() if reread or body.strip()}})


def with_main_text(text: str | None, main_text: str | None) -> str | None:
    """``text`` dont le texte de la source principale est remplacé par sa nouvelle lecture."""
    head, sections = _sections(text)
    own, carried = _sections(main_text)
    return _joined(own if own.strip() else head, {**sections, **carried})


def without_section(text: str | None, section: str) -> str | None:
    """``text`` sans ce que la page de ``section`` y a mis."""
    head, sections = _sections(text)
    return _joined(head, {name: body for name, body in sections.items() if name != section})


def _joined(head: str, sections: dict[str, str]) -> str | None:
    # Un texte vide, ou déjà présent dans celui de la source principale, n'a pas de section.
    told = {name: body for name, body in sections.items() if body.strip() and body.strip() not in head}
    return clean_text(head + "".join(f"\n\n--- SOURCE {name} ---\n{body}" for name, body in told.items()))
