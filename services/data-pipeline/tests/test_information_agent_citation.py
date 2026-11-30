"""Citation retrouvée dans la page (``information_agent_citation``) : ligatures et espaces insécables normalisées des
deux côtés, position exacte dans le texte d'origine, contenance en hectares, ares et centiares."""

from __future__ import annotations

from src.information_agent_citation import contenance_span, grounded_span
from src.information_agent_semantic import validate_semantic_facts

PAGE = (
    "DÉSIGNATION. Un appartement d’une superﬁcie privative de 47,80 m² au sens de la loi Carrez, avec un "
    "ﬂeuron en plafond. L'ensemble est cadastré section ZC numéro 45 pour une contenance de 00 ha 12 a 30 ca. Fin."
)


def test_a_citation_is_found_whatever_the_ligatures_and_non_breaking_spaces_and_its_span_is_exact() -> None:
    for citation in (
        "Un appartement d’une superficie privative de 47,80 m² au sens de la loi Carrez",
        "Un appartement d’une superﬁcie privative de 47,80 m² au sens de la loi Carrez",
        "un  APPARTEMENT d’une superficie privative de 47,80 m² au sens de la loi carrez",
    ):
        span = grounded_span(PAGE, citation)
        assert span is not None, citation
        assert PAGE[span[0] : span[1]] == (
            "Un appartement d’une superﬁcie privative de 47,80 m² au sens de la loi Carrez"
        )
    # Après plusieurs ligatures, la position reste juste (aucun décalage d'un caractère par ligature).
    span = grounded_span(PAGE, "un fleuron en plafond")
    assert span is not None and PAGE[span[0] : span[1]] == "un ﬂeuron en plafond"
    assert grounded_span(PAGE, "une superficie de 48 m²") is None


def test_a_contenance_in_hectares_ares_and_centiares_is_read_and_converted() -> None:
    span = contenance_span(PAGE, 1230)
    assert span is not None and PAGE[span[0] : span[1]] == "00 ha 12 a 30 ca"
    assert contenance_span(PAGE, 123) is None and contenance_span("12 A 50 CA", 1250) == (0, 10)


def _fact(key: str, value: object, citation: str) -> dict[str, object]:
    return {
        "fact_key": key,
        "proposed_value": {"value": value},
        "display_value": str(value),
        "evidence_excerpt": citation,
        "source_page": 1,
        "confidence": 0.9,
    }


def test_the_reading_by_the_model_keeps_a_ligature_citation_and_a_contenance_land_surface() -> None:
    pages = [{"page": 1, "text": PAGE}]
    surface = validate_semantic_facts(
        [_fact("surface_m2", 47.8, "Un appartement d’une superficie privative de 47,80 m² au sens de la loi Carrez")], pages
    )
    land = validate_semantic_facts(
        [_fact("land_surface_m2", 1230, "L'ensemble est cadastré section ZC numéro 45 pour une contenance de 00 ha 12 a 30 ca")],
        pages,
    )
    assert [fact.value for fact in surface] == [47.8]
    assert surface[0].evidence_excerpt.endswith("loi Carrez")
    assert [fact.value for fact in land] == [1230]
    # Une autre contenance que la valeur proposée ne la prouve pas.
    assert validate_semantic_facts(
        [_fact("land_surface_m2", 1300, "L'ensemble est cadastré section ZC numéro 45 pour une contenance de 00 ha 12 a 30 ca")],
        pages,
    ) == []
