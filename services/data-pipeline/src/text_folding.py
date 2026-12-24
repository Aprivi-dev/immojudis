"""Repli du texte français pour comparer des libellés : accents, ASCII, ponctuation.

Trois briques, que chaque module compose avec sa propre règle de casse ou d'espaces :

- ``strip_accents`` retire les accents et garde les autres caractères non ASCII (« œ », « ’ », « ß »,
  l'alphabet cyrillique…) ;
- ``to_ascii`` retire les accents puis tout caractère non ASCII restant (« cœur » devient « cur ») ;
- ``ascii_alnum_words`` remplace par un séparateur chaque suite de caractères autres que ``a-z0-9``.

Les deux replis passent par NFKD : les ligatures typographiques (« ﬁ ») et les exposants (« m² »)
deviennent leurs lettres et chiffres ordinaires, l'espace insécable devient une espace.
"""

from __future__ import annotations

import re
import unicodedata

# Lettres cyrilliques et grecques dessinées comme une lettre latine.
_LATIN_LOOKALIKES = dict(zip(
    "АВЕЅІЈКМНОРСТУХаеѕіјорсухЁЇёїΑΒΕΖΗΙΚΜΝΟΡΤΥΧο",
    "ABESIJKMHOPCTYXaesijopcyxËÏëïABEZHIKMNOPTYXo",
    strict=True,
))
_LETTERS = re.compile(r"[^\W\d_]+")
_NOT_ASCII_ALNUM = re.compile(r"[^a-z0-9]+")
_WHITESPACE = re.compile(r"\s+")


def with_latin_letters(text: str) -> str:
    """Rend leur lettre latine aux sosies d'un autre alphabet glissés dans un mot latin (« SETЕ » au Е cyrillique).

    Un mot écrit en entier dans un autre alphabet, ou qui en porte une lettre sans sosie (« SQLтест »), n'est pas une
    coquille : il ne change pas.
    """

    def repaired(match: re.Match[str]) -> str:
        word = match.group(0)
        foreign = [char for char in word if not unicodedata.name(char, "").startswith("LATIN ")]
        if len(foreign) == len(word) or any(char not in _LATIN_LOOKALIKES for char in foreign):
            return word
        return "".join(_LATIN_LOOKALIKES.get(char, char) for char in word)

    return text if text.isascii() else _LETTERS.sub(repaired, text)


def strip_accents(text: str) -> str:
    """NFKD puis suppression des marques combinantes ; les autres caractères non ASCII restent."""
    return "".join(char for char in unicodedata.normalize("NFKD", text) if not unicodedata.combining(char))


def to_ascii(text: str) -> str:
    """NFKD puis suppression de tout caractère non ASCII : accents, « œ », « ’ », « ß », autres alphabets."""
    return unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode("ascii")


def ascii_lower_single_spaced(text: str) -> str:
    """``to_ascii`` en minuscules, chaque suite d'espaces réduite à une espace, sans espace aux bords."""
    return _WHITESPACE.sub(" ", to_ascii(text).lower()).strip()


def ascii_alnum_words(lowered: str, separator: str = " ") -> str:
    """Chaque suite de caractères autres que ``a-z0-9`` devient ``separator``, retiré aux deux bouts.

    Le texte reçu est déjà replié et mis en minuscules : une majuscule restante compte comme séparateur.
    """
    return _NOT_ASCII_ALNUM.sub(separator, lowered).strip(separator)
