"""Ce qu'une citation permet de garder, et l'état d'un sujet quand plusieurs pièces en parlent (textes inventés)."""

from __future__ import annotations

from collections import Counter
from dataclasses import replace
from typing import Any

import pytest

from src.document_findings import SUBJECTS, Opinion, Page, Piece, SoldProperty
from src.document_findings_ai import Answer
from src.document_findings_checks import checked_opinions, energy_class
from src.document_findings_decision import decided
from src.sold_lot import SoldLot


def _checked(text: str, *, sold: SoldProperty | None = None, **finding: Any) -> tuple[list[Opinion], dict[str, int]]:
    rejected: Counter[str] = Counter()
    full = {"bien": "ce_bien", "verdict": "present", "citation": text, **finding}
    answer = Answer((full,), (), frozenset())
    opinions = checked_opinions(answer, [Page(Piece(1, "autre"), 1, text)], sold or SoldProperty(), rejected)
    return opinions, dict(rejected)


# --- contrôles -------------------------------------------------------------------------------------------------------


def test_a_quote_is_found_whatever_its_spaces_accents_and_case_and_copied_from_the_page():
    text = "Cave. Présence  de\ntermites vivants dans la poutre."
    [opinion], rejected = _checked(text, sujet="termites", citation="presence de TERMITES vivants")
    assert (opinion.state, opinion.quote) == ("present", "Présence  de\ntermites vivants")
    assert opinion.sentence == "Présence  de\ntermites vivants dans la poutre."
    assert rejected == {}


@pytest.mark.parametrize(
    "quote", ["Présence de termites dans la cave.", "termites", "", "Présence de termites […] poutre"]
)
def test_a_quote_that_is_not_in_the_page_leaves_the_subject_open(quote):
    [opinion], rejected = _checked("Présence de termites vivants dans la poutre.", sujet="termites", citation=quote)
    assert (opinion.state, rejected) == ("lost", {"quote_not_found": 1})
    assert _verdict(opinion) == ("to_check", "partial_reading")


def test_an_unknown_verdict_leaves_the_subject_open_and_an_unknown_subject_is_dropped():
    [opinion], rejected = _checked("Présence de termites vivants.", sujet="termites", verdict="oui")
    assert (opinion.state, rejected) == ("lost", {"value": 1})
    assert _checked("Présence de radon dans la cave.", sujet="radon") == ([], {"value": 1})


def _packet(*pages: Page) -> Opinion:
    quote = {"sujet": "desordres", "verdict": "present", "bien": "ce_bien", "citation": "les marches sont descellées"}
    [opinion] = checked_opinions(Answer((quote,), (), frozenset()), pages, SoldProperty(), Counter())
    return opinion


def test_a_sentence_cut_by_a_page_break_is_found_at_the_page_where_it_starts():
    report = Piece(1, "autre")
    opinion = _packet(Page(report, 4, "Dans l'escalier, les marches"), Page(report, 5, "sont descellées. Cave saine."))
    assert (opinion.state, opinion.page.number) == ("present", 4)
    assert " ".join(opinion.sentence.split()) == "Dans l'escalier, les marches sont descellées."


@pytest.mark.parametrize(
    "following", [Page(Piece(2, "autre"), 5, "sont descellées."), Page(Piece(1, "autre"), 6, "sont descellées.")]
)
def test_a_sentence_is_not_rebuilt_from_two_pieces_or_two_distant_pages(following):
    assert _packet(Page(Piece(1, "autre"), 4, "Dans l'escalier, les marches"), following).state == "lost"


@pytest.mark.parametrize(
    "subject,text,quote",
    [
        ("amiante", "Il n'a pas été repéré de matériaux contenant de l'amiante.", "matériaux contenant de l'amiante"),
        ("termites", "Absence de traces de termites dans le logement visité.", "traces de termites dans le logement"),
        ("amiante", "État mentionnant la présence ou l'absence de matériaux contenant de l'amiante.", None),
        ("electricite", "L'installation ne comporte aucune anomalie.", None),
    ],
)
def test_a_sentence_that_denies_the_problem_never_proves_it(subject, text, quote):
    [opinion], rejected = _checked(text, sujet=subject, citation=quote or text)
    assert (opinion.state, opinion.reason, rejected) == ("to_check", "doubt", {"denied_present": 1})


@pytest.mark.parametrize(
    "subject,text",
    [
        ("amiante", "Aucun matériau contenant de l'amiante, hormis un conduit en fibres-ciment en cave."),
        ("amiante", "Il a été repéré des dalles de sol contenant de l'amiante en cuisine."),
        ("electricite", "L'installation comporte une ou plusieurs anomalies pour lesquelles il faut agir."),
    ],
)
def test_a_real_finding_is_kept(subject, text):
    assert _checked(text, sujet=subject)[0][0].state == "present"


def test_an_absence_with_a_reservation_is_to_check():
    text = "Aucun indice de termites constaté, sauf dans la cave qui n'a pas pu être visitée."
    [opinion], _ = _checked(text, sujet="termites", verdict="absent", citation="Aucun indice de termites constaté")
    assert (opinion.state, opinion.reason) == ("to_check", "no_conclusion")


def test_the_spaces_added_or_lost_by_the_scan_do_not_hide_a_quote():
    text = "Il a été repéré des dal les de sol contenant del'amiante en cuisine."
    [opinion], _ = _checked(text, sujet="amiante", citation="des dalles de sol contenant de l'amiante en cuisine")
    assert opinion.quote == "des dal les de sol contenant del'amiante en cuisine"


@pytest.mark.parametrize(
    "text,state,reason",
    [
        ("[ ] absence d'anomalie [X] présence d'anomalies sur l'installation", "present", None),
        ("☒ Aucune anomalie ☐ Une ou plusieurs anomalies constatées", "to_check", "doubt"),
        ("☐ Aucune anomalie ☐ Une ou plusieurs anomalies constatées", "to_check", "no_conclusion"),
    ],
)
def test_only_a_ticked_box_counts(text, state, reason):
    [opinion], _ = _checked(text, sujet="electricite")
    assert (opinion.state, opinion.reason) == (state, reason)


def test_a_table_row_is_read_alone():
    row = "Cave | néant, aucun indice de termites"
    [opinion], _ = _checked(
        f"{row}\nGrenier | non visité, sauf la trappe", sujet="termites", verdict="absent", citation=row
    )
    assert opinion.state == "absent"


def test_a_problem_of_another_building_is_to_check_and_the_rest_is_ignored():
    text = "Arrêté de mise en sécurité du 3 mars 2026 visant la tour C."
    [opinion], _ = _checked(text, sujet="peril", bien="autre_batiment")
    assert (opinion.state, opinion.reason) == ("to_check", "other_building")
    for verdict in ("absent", "a_verifier"):
        assert _checked(text, sujet="peril", bien="autre_batiment", verdict=verdict)[0] == []


@pytest.mark.parametrize(
    "element,quote,letter",
    [
        ("G", "Classe énergie du logement : G", "G"),
        ("", "Logement classé D pour l'énergie", "D"),
        ("F", "Logement classé D pour l'énergie", None),
        ("G", "Échelle de A B C D E F G", None),
        ("G", "Diagnostic de performance énergétique réalisé", None),
        ("", "Appartement du bâtiment G, DPE : classe D", "D"),
        ("classe f", "DPE : classe f, à rénover", "F"),
        ("f", "DPE : classe f, à rénover", "F"),
        ("Classe D", "Consommation : D. Émissions de gaz : F", "D"),
        ("F", "Consommation : D. Émissions de gaz : F", None),
        ("", "Étiquette D au premier étage, étiquette F au second", None),
        ("", "Le logement est classé à rénover", None),
    ],
)
def test_the_energy_class_is_written_alone_and_outside_a_scale(element, quote, letter):
    assert energy_class(element, quote) == letter


@pytest.mark.parametrize("letter,state", [("D", "absent"), ("F", "present")])
def test_the_letter_decides_the_state_of_the_energy_class(letter, state):
    text = f"Le logement est en classe {letter} pour l'énergie."
    [opinion], _ = _checked(text, sujet="dpe", verdict="present", element=letter)
    assert (opinion.state, opinion.element) == (state, letter)


@pytest.mark.parametrize(
    "text,element",
    [("Le bien est une passoire thermique selon son DPE.", None), ("Consommation : D. Émissions de gaz : F.", "D")],
)
def test_an_energy_class_without_a_sure_letter_is_to_check(text, element):
    [opinion], rejected = _checked(text, sujet="dpe", verdict="present", element=element)
    assert (opinion.state, opinion.reason, opinion.element, rejected) == ("to_check", "doubt", None, {"energy_class": 1})


def test_what_is_copied_is_bounded_at_the_end_of_a_word():
    words = "dalles de sol de la cuisine, du couloir, du cellier et de la salle d'eau"
    text = f"Amiante repéré : {words.replace(' ', '    ')}."
    [opinion], _ = _checked(text, sujet="amiante", citation=f"Amiante repéré : {words}.", element=words)
    assert opinion.element == "dalles de sol de la cuisine, du couloir, du cellier et de la"


def test_a_finding_on_an_uncertain_or_unspecified_lot_is_to_check():
    text = "Il a été repéré des dalles contenant de l'amiante."
    for sold, good in ((SoldProperty(), "incertain"), (SoldProperty(lot_is_unclear=True), "ce_bien")):
        [opinion], _ = _checked(text, sujet="amiante", bien=good, sold=sold)
        assert (opinion.state, opinion.reason) == ("to_check", "lot_unclear")


def test_a_sentence_that_names_another_lot_is_dropped():
    sold = SoldProperty(lot=SoldLot("1", 2))
    opinions, rejected = _checked("Le lot 2 est occupé par un locataire.", sujet="occupation", sold=sold)
    assert (opinions, rejected) == ([], {"another_lot": 1})


def test_an_element_that_the_quote_does_not_contain_is_dropped():
    text = "Amiante repéré dans les dalles de sol de la cuisine."
    [opinion], _ = _checked(text, sujet="amiante", element="DALLES de sol", endroit="salon")
    assert (opinion.element, opinion.place) == ("dalles de sol", None)


# --- décision --------------------------------------------------------------------------------------------------------


def _said(
    state: str, subject: str = "amiante", *, kind: str = "diagnostics_techniques", date: str | None = None, piece: int = 1
) -> Opinion:  # fmt: skip
    return Opinion(
        subject, state, Page(Piece(piece, kind, date), 1, ""), reason="doubt" if state == "to_check" else None
    )


def _verdict(*opinions: Opinion, holes: tuple[str, ...] = ()) -> tuple[str, str | None]:
    [verdict] = decided(opinions, holes).values()
    return verdict.state, verdict.reason


def test_a_subject_nobody_speaks_of_has_no_verdict():
    assert decided([], SUBJECTS) == {}


def test_a_hole_opens_an_absence_but_not_a_finding():
    assert _verdict(_said("absent"), holes=("amiante",)) == ("to_check", "partial_reading")
    assert _verdict(_said("present"), holes=("amiante",)) == ("present", None)


def test_an_announced_report_is_to_check_until_its_result_is_read():
    assert _verdict(_said("announced")) == ("to_check", "announced")
    assert _verdict(_said("announced"), _said("absent")) == ("absent", None)


def test_two_pieces_of_the_same_rank_and_day_contradict_each_other():
    assert _verdict(_said("present"), _said("absent", piece=2)) == ("to_check", "contradiction")
    assert _verdict(_said("present"), _said("absent")) == ("present", None)


def test_a_declaration_does_not_contradict_a_report():
    assert _verdict(_said("present"), _said("absent", piece=2, kind="annonce")) == ("present", None)


def test_the_latest_conclusion_replaces_what_can_be_repaired():
    old = _said("present", "gaz", date="2024-01-01")
    assert _verdict(old, _said("absent", "gaz", date="2026-01-01", piece=2)) == ("absent", None)
    # Une pièce moins bien placée ne remplace pas.
    listing = _said("absent", "gaz", date="2026-01-01", piece=2, kind="annonce")
    assert _verdict(old, listing) == ("to_check", "contradiction")
    # L'amiante ne se répare pas de la même façon : un désaccord reste une question.
    old = _said("present", date="2024-01-01")
    assert _verdict(old, _said("absent", date="2026-01-01", piece=2)) == ("to_check", "contradiction")


def test_a_later_doubt_on_the_occupation_reopens_it():
    lease = _said("present", "occupation", kind="bail", date="2025-01-01")
    doubt = _said("to_check", "occupation", kind="annonce", date="2026-01-01", piece=2)
    assert _verdict(lease, doubt) == ("to_check", "contradiction")
    assert _verdict(lease, replace(doubt, reason="not_visited")) == ("present", None)
    earlier = _said("to_check", "occupation", kind="annonce", date="2024-01-01", piece=2)
    assert _verdict(lease, earlier) == ("present", None)


def test_a_damage_in_one_place_is_not_contradicted_by_another_place():
    assert _verdict(_said("present", "desordres"), _said("absent", "desordres", piece=2)) == ("present", None)
