"""robots.txt : une règle vaut quelle que soit l'écriture du chemin, et quel que soit l'encodage du fichier."""

from __future__ import annotations

import codecs
import itertools
import random
import re
import time
import unicodedata
from urllib.parse import quote, urlsplit

import httpx
import pytest

from src import document_politeness, pdf_enrichment
from src.normalize import normalize_sale
from src.sources import common
from src.sources.common import RobotsRules
from src.sources.robots_paths import decode_robots, rule_matches

BOT = "ImmojudisBot/1.0 (+https://immojudis.com/contact)"
ORIGIN = "https://source.example.test"
NFC, NFD = (unicodedata.normalize(form, "pièce") for form in ("NFC", "NFD"))
#: Les écritures d'un même mot accentué : brute ou encodée, casse des « %xx », accent composé ou décomposé, Latin-1.
SPELLINGS = [NFC, NFD, quote(NFC), quote(NFD), quote(NFC).lower(), quote(NFD).lower(), "pi%E8ce", "pi%e8ce"]


def _allowed(rules: str, path: str) -> bool:
    return RobotsRules.parse(f"User-agent: *\n{rules}\n", BOT).can_fetch(ORIGIN + path)


@pytest.mark.parametrize("url", SPELLINGS)
@pytest.mark.parametrize("rule", SPELLINGS)
def test_a_rule_applies_to_every_spelling_of_its_path(rule: str, url: str) -> None:
    assert not _allowed(f"Disallow: /docs/{rule}.pdf", f"/docs/{url}.pdf")
    assert not _allowed(f"Disallow: /{rule}s/", f"/{url}s/a.pdf")
    assert not _allowed(f"Disallow: /*{rule}*.pdf$", f"/docs/{url}-1.pdf")
    assert _allowed(f"Disallow: /docs/\nAllow: /docs/{rule}.pdf", f"/docs/{url}.pdf")
    # Les autres pièces restent permises, ou interdites par la règle générale.
    assert _allowed(f"Disallow: /docs/{rule}.pdf", "/docs/piece.pdf")
    assert _allowed(f"Disallow: /docs/{rule}.pdf", f"/docs/annexe-{url}.pdf")
    assert _allowed(f"Disallow: /*{rule}.pdf$", f"/docs/{url}.pdf?v=2")
    assert not _allowed(f"Disallow: /docs/\nAllow: /docs/{rule}.pdf", "/docs/piece.pdf")


def test_the_most_specific_rule_is_chosen_whatever_the_spelling() -> None:
    encoded, raw = quote("/pièces/"), "/pièces/privé/"
    assert not _allowed(f"Allow: {encoded}\nDisallow: {raw}", quote("/pièces/privé/a.pdf"))
    assert _allowed(f"Allow: {encoded}\nDisallow: {raw}", quote("/pièces/a.pdf"))
    assert _allowed(f"Disallow: {encoded}\nAllow: {raw}", quote("/pièces/privé/a.pdf"))
    # Même chemin des deux côtés : la règle la moins restrictive l'emporte (RFC 9309 §2.2.2).
    assert _allowed("Disallow: /pièces/\nAllow: " + encoded, encoded + "a.pdf")


@pytest.mark.parametrize(
    ("rule", "path"),
    [
        ("/docs/a%2Fb.pdf", "/docs/a/b.pdf"),
        ("/docs/a/b.pdf", "/docs/a%2Fb.pdf"),
        ("/docs/a%3Fb", "/docs/a?b"),
        ("/docs/a%2Ab", "/docs/a-b"),
        ("/docs/a%24", "/docs/a"),
        ("/docs/100%25", "/docs/100"),
        ("/docs?a%26b=1", "/docs?a&b=1"),
    ],
)
def test_an_encoded_separator_or_wildcard_is_not_the_plain_character(rule: str, path: str) -> None:
    assert _allowed(f"Disallow: {rule}", path)


@pytest.mark.parametrize(
    ("rule", "path"),
    [
        ("/docs/a%2fb.pdf", "/docs/a%2Fb.pdf"),
        ("/docs/a%2Ab", "/docs/a*b"),
        ("/docs/a%24", "/docs/a$"),
        ("/docs/a%24b", "/docs/a$b"),
        ("/docs/a$b", "/docs/a%24b"),
        ("/docs/%7Eleo", "/docs/~leo"),
        ("/docs/plan (1).pdf", "/docs/plan%20%281%29.pdf"),
        ("/docs/plan%20(1).pdf", "/docs/plan%20(1).pdf"),
        ("/*?pièce=", "/docs?" + quote("pièce") + "=1"),
        ("/100%", "/100%25/a"),
    ],
)
def test_equivalent_spellings_of_plain_characters_are_recognised(rule: str, path: str) -> None:
    assert not _allowed(f"Disallow: {rule}", path)


def _literal_match(pattern: str, path: str) -> bool:
    expression = re.escape(pattern.removesuffix("$")).replace(r"\*", ".*") + ("$" if pattern.endswith("$") else "")
    return re.match(expression, path) is not None


def _literal_verdict(rules: list[tuple[str, str]], path: str) -> bool:
    """Comparaison littérale."""
    longest = {"allow": 0, "disallow": 0}
    for key, pattern in rules:
        if _literal_match(pattern, path):
            longest[key] = max(longest[key], len(pattern))
    return longest["allow"] >= longest["disallow"]


def test_no_forbidden_address_becomes_allowed_without_an_allow_rule_for_it() -> None:
    patterns = [
        "/", "/docs/", "/docs/pi", "/docs/pie", "/docs/pi%C3", "/docs/pi%", "/docs/%70i", "/docs/*.pdf$", "/*%CC",
        "/docs/a%2F", "/docs/a%2f", "/docs/a/", "/docs/$", "/*?", *(f"/docs/{word}" for word in SPELLINGS),
        *(f"/docs/{word}.pdf$" for word in SPELLINGS),
    ]
    paths = [
        "/", "/docs/", "/docs/a/b", "/docs/a%2Fb", "/docs/a%2fb", "/docs/piece.pdf", "/docs/%70iece.pdf", "/docs/pi%",
        *(f"/docs/{word}.pdf" for word in SPELLINGS), *(f"/docs/{word}?a=1" for word in SPELLINGS),
    ]
    for disallow, allow, path in itertools.product(patterns, [None, *patterns], paths):
        rules = [("disallow", disallow)] + ([("allow", allow)] if allow else [])
        if _literal_verdict(rules, path) or not RobotsRules(tuple(rules)).can_fetch(ORIGIN + path):
            continue
        assert allow is not None and not RobotsRules((("disallow", allow),)).can_fetch(ORIGIN + path), (rules, path)


def test_wildcards_give_the_verdicts_of_the_literal_comparison() -> None:
    draw = random.Random(4)
    # Sans accent ni code, la forme commune ne change rien : les deux comparaisons doivent s'accorder.
    pieces = ["a", "b", "ab", ".pdf", "/", "?", "=", "&", "-"]
    matched = 0
    for _ in range(40_000):
        body = "".join(draw.choice([*pieces, "*", "*"]) for _ in range(draw.randint(0, 6)))
        pattern = "/" + body + draw.choice(["", "$"])
        path = "/" + "".join(draw.choice(pieces) for _ in range(draw.randint(0, 8)))
        expected = _literal_match(pattern, path)
        assert rule_matches(pattern, path) is expected, (pattern, path)
        matched += expected
    assert matched > 5_000


def test_many_wildcards_are_compared_in_linear_time() -> None:
    started = time.process_time()
    assert not rule_matches("/" + "*a" * 60 + "*X$", "/" + "a" * 2_000)
    assert rule_matches("/" + "*a" * 60 + "$", "/" + "a" * 2_000)
    assert time.process_time() - started < 1


# --- encodage du fichier --------------------------------------------------------

RULES = "User-agent: *\r\nDisallow: /docs/pièce.pdf\r\n"
FILES = {
    "utf-8": RULES.encode(),
    "utf-8 avec BOM": b"\xef\xbb\xbf" + RULES.encode(),
    "latin-1": RULES.encode("latin-1"),
    "utf-16": RULES.encode("utf-16"),
    "utf-8 décomposé": unicodedata.normalize("NFD", RULES).encode(),
}
CONTENT_TYPES = ["text/plain", "text/plain; charset=utf-8", "text/plain; charset=iso-8859-1"]


@pytest.mark.parametrize("content", FILES.values(), ids=FILES)
def test_the_file_is_read_in_its_real_encoding(content: bytes) -> None:
    rules = RobotsRules.parse(decode_robots(content), BOT)
    assert not rules.can_fetch(f"{ORIGIN}/docs/pi%C3%A8ce.pdf")
    assert rules.can_fetch(f"{ORIGIN}/docs/piece.pdf")


def test_windows_punctuation_and_unknown_bytes_never_lose_the_other_rules() -> None:
    assert decode_robots(b"Disallow: /c\x9cur") == "Disallow: /cœur"
    rules = RobotsRules.parse(decode_robots(b"User-agent: *\nDisallow: /a\x81\nDisallow: /b\n"), BOT)
    assert not rules.can_fetch(f"{ORIGIN}/b")


def test_one_foreign_byte_changes_only_its_own_line() -> None:
    content = "# règles\n".encode("latin-1") + "User-agent: *\nDisallow: /pièces/\n".encode() + b"Disallow: /priv\xe9/\n"
    rules = RobotsRules.parse(decode_robots(content), BOT)
    assert rules.rules == (("disallow", "/pièces/"), ("disallow", "/privé/"))


@pytest.mark.parametrize("encoding", ["utf-16", "utf-16-le", "utf-16-be", "utf-32", "iso-8859-15", "cp1250", "utf-8"])
def test_an_announced_encoding_is_followed(encoding: str) -> None:
    rules = "User-agent: *\nDisallow: /śr/\n" if encoding == "cp1250" else "User-agent: *\nDisallow: /cœur/\n"
    word = rules.split("/")[1]
    parsed = RobotsRules.parse(decode_robots(rules.encode(encoding), encoding), BOT)
    assert not parsed.can_fetch(f"{ORIGIN}/{quote(word)}/a.pdf") and parsed.can_fetch(f"{ORIGIN}/a.pdf")


@pytest.mark.parametrize("bom", [codecs.BOM_UTF16_LE, codecs.BOM_UTF16_BE, codecs.BOM_UTF32_LE, codecs.BOM_UTF32_BE])
def test_a_byte_order_mark_is_enough_to_read_the_file(bom: bytes) -> None:
    wide = "utf-32" if len(bom) == 4 else "utf-16"
    order = "le" if bom in (codecs.BOM_UTF16_LE, codecs.BOM_UTF32_LE) else "be"
    assert decode_robots(bom + RULES.encode(f"{wide}-{order}")) == RULES


@pytest.mark.parametrize("announced", ["utf-16", "inconnu", "hex", "ascii", "iso-8859-1", None])
def test_a_wrong_announcement_never_loses_the_rules(announced: str | None) -> None:
    content = "User-agent: *\nDisallow: /pièces/\n".encode() + b"Disallow: /c\x9cur/\n"
    assert RobotsRules.parse(decode_robots(content, announced), BOT).rules == (
        ("disallow", "/pièces/"), ("disallow", "/cœur/"),
    )


@pytest.mark.parametrize("content_type", CONTENT_TYPES)
@pytest.mark.parametrize("content", FILES.values(), ids=FILES)
def test_no_request_leaves_for_a_forbidden_document(monkeypatch, tmp_path, content: bytes, content_type: str) -> None:
    sent: list[str] = []
    monkeypatch.setattr(document_politeness, "POLITENESS_ENABLED", True)
    politeness = document_politeness.DocumentPoliteness(
        user_agent=lambda: BOT,
        fetch_robots=lambda _url: httpx.Response(200, content=content, headers={"content-type": content_type}),
        sleep=lambda _seconds: None,
    )
    monkeypatch.setattr(pdf_enrichment, "_DOCUMENT_POLITENESS", politeness)

    def send(url: str, **_kwargs: object) -> httpx.Response:
        sent.append(urlsplit(url).path)
        return httpx.Response(404, request=httpx.Request("GET", url))

    monkeypatch.setattr(pdf_enrichment, "_send_pinned_document_request", send)
    urls = [f"{ORIGIN}/docs/{name}.pdf" for name in ("pi%C3%A8ce", "annexe")]
    sale = normalize_sale({
        "source_name": "licitor",
        "source_url": "https://www.licitor.com/annonce/1.html",
        "documents": [{"label": "Procès-verbal", "url": url, "type": "pdf"} for url in urls],
    })
    stats = pdf_enrichment.PdfEnrichmentStats()

    pdf_enrichment.download_documents(sale, output_root=tmp_path, stats=stats)

    assert set(sent) == {"/docs/annexe.pdf"}
    assert {item["url"]: item["reason"] for item in stats.permanent_document_failures} == {
        urls[0]: "robots_disallowed", urls[1]: "not_found",
    }


@pytest.mark.parametrize("content_type", CONTENT_TYPES)
@pytest.mark.parametrize("content", FILES.values(), ids=FILES)
def test_no_request_leaves_for_a_forbidden_page(monkeypatch, content: bytes, content_type: str) -> None:
    sent: list[str] = []

    def answer(request: httpx.Request) -> httpx.Response:
        sent.append(request.url.path)
        if request.url.path == "/robots.txt":
            return httpx.Response(200, content=content, headers={"content-type": content_type})
        return httpx.Response(200, text="page")

    real_client = httpx.Client
    monkeypatch.setattr(
        common.httpx, "Client", lambda **_kwargs: real_client(transport=httpx.MockTransport(answer))
    )
    client = common.PoliteHttpClient(base_url=ORIGIN, user_agent=BOT, delay_seconds=0, timeout_seconds=1)

    with pytest.raises(RuntimeError, match="does not allow"):
        client.get(f"{ORIGIN}/docs/pi%C3%A8ce.pdf")
    assert client.get(f"{ORIGIN}/docs/annexe.pdf") == "page"
    assert sent == ["/robots.txt", "/docs/annexe.pdf"]
