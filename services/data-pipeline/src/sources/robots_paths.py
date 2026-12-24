"""Écriture des chemins et encodage du fichier robots.txt : une règle vaut pour toutes les écritures de son chemin.

RFC 9309 : robots.txt est en UTF-8 (§2.3) et les chemins se comparent une fois mis sous la même forme (§2.2.2). Les
sites écrivent aussi leurs règles avec des accents bruts, en Latin-1 ou avec un accent décomposé.

Module feuille : ``sources.common.RobotsRules`` choisit la règle, ce module dit si elle vise l'adresse.
"""

from __future__ import annotations

import codecs
import re
import unicodedata
from functools import lru_cache
from urllib.parse import quote

#: Caractères dont la forme encodée ne vaut pas la forme brute : séparateurs du chemin et de la requête, jokers, « % ».
_DISTINCT_WHEN_ENCODED = "/?#%*$&=+;"
#: Caractères qui, bruts dans une adresse, valent leur forme encodée : dans une règle, ce sont des jokers.
_NOT_LITERAL_WHEN_PLAIN = "%*$"
#: Caractères laissés bruts dans la forme commune, avec les lettres, chiffres et « -._~ » (jamais encodés par ``quote``).
_PLAIN = "/?#&=+;!'(),:@[]"
#: Windows-1252 : ce que « Latin-1 » désigne sur le web ; Latin-1 strict pour les cinq octets qu'il ne définit pas.
_LATIN_1 = "cp1252"
#: UTF-32 d'abord : sa marque petit-boutiste commence par celle d'UTF-16.
_WIDE_MARKS = {
    codecs.BOM_UTF32_LE: "utf-32-le",
    codecs.BOM_UTF32_BE: "utf-32-be",
    codecs.BOM_UTF16_LE: "utf-16-le",
    codecs.BOM_UTF16_BE: "utf-16-be",
}
_TOKENS = re.compile(r"(?:%[0-9A-Fa-f]{2})+|[^%]+|%")
_ENCODED = re.compile(r"(%[0-9A-F]{2})")


def decode_robots(content: bytes, announced: str | None = None) -> str:
    """Texte de robots.txt. ``announced`` : encodage que le site annonce, souvent à tort ; les octets passent avant.

    Un fichier UTF-16 ou UTF-32 se reconnaît à sa marque (BOM) ou, s'il est annoncé, à ses octets nuls. Les autres se
    lisent ligne par ligne, en UTF-8 si la ligne en est : un octet étranger ne change que la règle qui le porte.
    """
    for mark, encoding in _WIDE_MARKS.items():
        if content.startswith(mark):
            return content.removeprefix(mark).decode(encoding, errors="replace")
    encoding = _codec(announced)
    if encoding.startswith(("utf-16", "utf-32")):
        if b"\0" in content:
            return content.decode(encoding, errors="replace")
        encoding = _LATIN_1
    lines = content.removeprefix(codecs.BOM_UTF8).splitlines(keepends=True)
    return "".join(_decode(line, encoding) for line in lines)


def _codec(announced: str | None) -> str:
    try:
        name = codecs.lookup(announced or _LATIN_1).name
    except LookupError:
        return _LATIN_1
    return _LATIN_1 if name == "iso8859-1" else name


def _decode(content: bytes, other_than_utf8: str = _LATIN_1) -> str:
    for encoding in ("utf-8", other_than_utf8, _LATIN_1):
        try:
            return content.decode(encoding)
        except (UnicodeError, LookupError):  # LookupError : codec annoncé qui n'est pas un encodage de texte
            continue
    return content.decode("latin-1")


def rule_length(pattern: str) -> int:
    """Précision d'une règle (RFC 9309 §2.2.2 : la plus longue l'emporte), la même pour toutes ses écritures."""
    return len(_common_pattern(pattern))


def rule_matches(pattern: str, target: str) -> bool:
    """La règle ``pattern`` vise ``target`` (chemin et requête), tels qu'écrits ou une fois mis sous la même forme.

    La comparaison des textes tels qu'écrits reste nécessaire : une règle peut s'arrêter au milieu d'un caractère
    (``/pi%C3``, ou « e » devant un accent décomposé), ce que la forme commune ne garde pas.
    """
    return _matches(pattern, target) or _matches(_common_pattern(pattern), _common_form(target))


def _matches(pattern: str, target: str) -> bool:
    """Morceaux de la règle trouvés dans l'ordre, chacun au plus tôt : le temps reste linéaire, sans retour en arrière."""
    first, *others = pattern.removesuffix("$").split("*")
    end = len(target)
    if pattern.endswith("$"):
        if not others:
            return target == first
        last = others.pop()
        if not target.endswith(last):
            return False
        end -= len(last)
    if not target.startswith(first):
        return False
    position = len(first)
    for part in others:
        found = target.find(part, position)
        if found < 0:
            return False
        position = found + len(part)
    return position <= end


@lru_cache(maxsize=4096)
def _common_pattern(pattern: str) -> str:
    """Forme commune d'une règle : ``*`` et le ``$`` final y restent des jokers."""
    body = "*".join(_common_form(part) for part in pattern.removesuffix("$").split("*"))
    return f"{body}$" if pattern.endswith("$") else body


@lru_cache(maxsize=256)
def _common_form(text: str) -> str:
    """Forme commune d'un texte sans joker : accents composés et encodés en UTF-8, « %XX » en majuscules."""
    decoded = "".join(
        _keep_encoded(_decode(bytes.fromhex(token.replace("%", ""))), _DISTINCT_WHEN_ENCODED)
        if len(token) > 1 and token.startswith("%")
        else _keep_encoded(token, _NOT_LITERAL_WHEN_PLAIN)
        for token in _TOKENS.findall(text)
    )
    return "".join(
        part if index % 2 else quote(unicodedata.normalize("NFC", part), safe=_PLAIN)
        for index, part in enumerate(_ENCODED.split(decoded))
    )


def _keep_encoded(text: str, characters: str) -> str:
    return "".join(f"%{ord(character):02X}" if character in characters else character for character in text)
