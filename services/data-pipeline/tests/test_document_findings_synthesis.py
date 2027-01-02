"""Le rapprochement des passages d'un même sujet, et ce qu'il peut changer à la décision par règle (textes inventés)."""

from __future__ import annotations

from dataclasses import replace

import pytest

from src.document_findings import Opinion, Page, Piece, Verdict
from src.document_findings_decision import decided
from src.document_findings_synthesis import (
    CONTEXT_CHARS,
    MAX_PASSAGES,
    concluded,
    passages_to_compare,
    read_conclusions,
    synthesis_prompt,
    voted,
)
from src.document_model_exchange import InvalidAnswer

QUOTE = "Une anomalie est relevée."
NO_ANOMALY = "Aucune anomalie n'est relevée."


def _said(
    state: str, *, date: str | None = None, piece: int = 1, reason: str | None = None, text: str | None = None
) -> Opinion:
    quote = NO_ANOMALY if state == "absent" else QUOTE
    page = Page(Piece(piece, "diagnostics_techniques", date), 3, text or quote)
    return Opinion("gaz", state, page, reason=reason, quote=quote, sentence=quote)


def _concluded(
    *opinions: Opinion, verdict: str, proofs: object = (), motif: str = "", incomplete: tuple[str, ...] = ()
) -> tuple[str, str | None] | None:
    answer = {"sujets": [{"sujet": "gaz", "verdict": verdict, "motif": motif, "preuves": list(proofs)}]}
    final = concluded(decided(opinions), passages_to_compare(opinions), read_conclusions(answer), incomplete)
    return (final["gaz"].state, final["gaz"].reason) if "gaz" in final else None


def test_only_subjects_with_a_problem_or_a_doubt_are_compared():
    for states, compared in (
        (["absent"], 0),
        (["announced", "lost"], 0),
        (["absent", "to_check"], 2),
        (["present"], 1),
    ):
        passages = passages_to_compare([_said(state) for state in states])
        assert len(passages.get("gaz", ())) == compared


def test_the_latest_passages_are_given_from_the_oldest_to_the_latest():
    dates = [f"2026-01-{day:02}" for day in range(1, MAX_PASSAGES + 3)]
    [passages] = passages_to_compare([_said("present", date=day) for day in reversed(dates)]).values()
    assert [opinion.page.piece.date for opinion in passages] == dates[-MAX_PASSAGES:]


def test_a_problem_is_always_among_the_passages_sent():
    later = [_said("absent", date=f"2026-01-{day:02}") for day in range(1, MAX_PASSAGES + 1)]
    [passages] = passages_to_compare([_said("present"), *later]).values()
    assert [opinion.state for opinion in passages] == ["present", *["absent"] * (MAX_PASSAGES - 1)]


@pytest.mark.parametrize(
    "text", [f"{NO_ANOMALY} Hormis une fuite au robinet.", f"{NO_ANOMALY} Une fuite est constatée au compteur."]
)
def test_an_absence_that_seems_to_deny_itself_is_compared_and_stays_open_without_an_answer(text):
    absence = _said("absent", text=text)
    assert _concluded(absence, verdict="absent", proofs=[1]) == ("absent", None)
    assert _concluded(absence, verdict="inconnu") == ("to_check", "doubt")


def test_nothing_is_said_absent_or_silent_when_a_part_of_the_pieces_gave_no_answer():
    absence, doubt = _said("absent"), _said("to_check", reason="doubt")
    assert _concluded(absence, doubt, verdict="absent", proofs=[1], incomplete=("gaz",)) == ("to_check", "partial_reading")
    assert _concluded(doubt, verdict="rien", incomplete=("gaz",)) == ("to_check", "partial_reading")
    assert _concluded(doubt, verdict="present", proofs=[1], incomplete=("gaz",)) == ("present", None)


def test_a_passage_is_sent_with_what_surrounds_it():
    opinion = _said("present", date="2026-05-12", text=f"{'a' * 500} {QUOTE} {'b' * 500}")
    prompt = synthesis_prompt("maison, tour A", {"gaz": (opinion,)})
    assert "Bien vendu : maison, tour A\n" in prompt
    assert '<passage n="1" piece="diagnostics_techniques" document="1" date="2026-05-12" page="3">' in prompt
    assert f"\n… {'a' * (CONTEXT_CHARS - 1)} >>> {QUOTE} <<< {'b' * (CONTEXT_CHARS - 1)} …\n" in prompt


def test_a_problem_needs_a_passage_that_shows_it():
    doubt = _said("to_check", reason="doubt")
    assert _concluded(doubt, verdict="present", proofs=[1]) == ("present", None)
    for proofs in ([], [2], ["1"]):
        assert _concluded(doubt, verdict="present", proofs=proofs) == ("to_check", "doubt")


def test_the_problem_of_another_building_never_becomes_one_of_the_property():
    tower = _said("to_check", reason="other_building")
    assert _concluded(tower, verdict="present", proofs=[1]) == ("to_check", "other_building")


def test_an_absence_or_an_unspecified_lot_never_shows_a_problem():
    doubt, absence = _said("to_check", reason="doubt"), _said("absent", piece=2)
    assert _concluded(doubt, absence, verdict="present", proofs=[2]) == ("to_check", "doubt")
    unclear = _said("to_check", reason="lot_unclear")
    assert _concluded(unclear, verdict="present", proofs=[1]) == ("to_check", "lot_unclear")


@pytest.mark.parametrize("numbers", [[], [7]])
def test_a_wrong_number_does_not_lose_the_problem_a_passage_states(numbers):
    found, absence = _said("present"), _said("absent", piece=2)
    opinions = (found, absence)
    answer = {"sujets": [{"sujet": "gaz", "verdict": "present", "preuves": numbers}]}
    final = concluded(decided(opinions), passages_to_compare(opinions), read_conclusions(answer))
    assert final["gaz"] == Verdict("present", None, (found,))


def test_a_problem_proved_by_an_absence_stays_open():
    leased, free = _said("present", date="2019-01-01"), _said("absent", date="2026-01-01", piece=2)
    opinions = (leased, free)
    passages = passages_to_compare(opinions)
    answer = {"sujets": [{"sujet": "gaz", "verdict": "present", "preuves": [passages["gaz"].index(free) + 1]}]}
    final = concluded(decided(opinions), passages, read_conclusions(answer))
    assert final["gaz"] == Verdict("to_check", "contradiction", (leased, free))


def test_a_danger_order_on_an_uncertain_building_stays_open():
    order = replace(_said("to_check", reason="lot_unclear"), subject="peril")
    answer = {"sujets": [{"sujet": "peril", "verdict": "present", "preuves": [1]}]}
    assert concluded(decided([order]), passages_to_compare([order]), read_conclusions(answer))["peril"].state == "to_check"


@pytest.mark.parametrize("element,state", [("F", "present"), (None, "to_check")])
def test_an_energy_class_is_a_problem_only_with_its_letter(element, state):
    text = f"Logement classé {element}." if element else "DPE : une passoire thermique."
    doubt = replace(_said("to_check", reason="doubt"), subject="dpe", quote=text, sentence=text, element=element)
    answer = {"sujets": [{"sujet": "dpe", "verdict": "present", "preuves": [1]}]}
    assert concluded(decided([doubt]), passages_to_compare([doubt]), read_conclusions(answer))["dpe"].state == state


def test_an_absence_needs_a_passage_already_checked_as_an_absence():
    found, repaired = _said("present", date="2025-01-01"), _said("absent", date="2026-01-01", piece=2)
    assert _concluded(found, repaired, verdict="absent", proofs=[2]) == ("absent", None)
    assert _concluded(found, verdict="absent", proofs=[1]) == ("to_check", "doubt")


def test_a_finding_is_never_erased_but_a_doubt_can_be():
    assert _concluded(_said("present"), verdict="rien") == ("to_check", "doubt")
    assert _concluded(_said("to_check", reason="doubt"), verdict="rien") is None


@pytest.mark.parametrize(
    "motif,reason", [("non_visite", "not_visited"), ("attente", "pending"), ("", "doubt"), ("autre", "doubt")]
)
def test_an_open_question_keeps_a_closed_reason(motif, reason):
    assert _concluded(_said("present"), verdict="a_verifier", motif=motif, proofs=[1]) == ("to_check", reason)


@pytest.mark.parametrize("item", [{}, "gaz", {"sujet": "gaz"}, {"sujet": "gaz", "verdict": "oui"}])
def test_a_subject_without_a_usable_conclusion_keeps_the_rule(item):
    opinions = [_said("present")]
    final = concluded(decided(opinions), passages_to_compare(opinions), read_conclusions({"sujets": [item]}))
    assert final == decided(opinions)


def test_a_conclusion_on_a_subject_that_was_not_given_is_ignored():
    opinions = [_said("absent")]
    answer = {"sujets": [{"sujet": "gaz", "verdict": "a_verifier"}, {"sujet": "plomb", "verdict": "present"}]}
    assert concluded(decided(opinions), passages_to_compare(opinions), read_conclusions(answer)) == decided(opinions)


@pytest.mark.parametrize("answer", [{}, {"sujets": {}}, {"sujets": None}])
def test_an_answer_without_its_list_is_a_failed_attempt(answer):
    with pytest.raises(InvalidAnswer):
        read_conclusions(answer)


def _vote(*states: str | None) -> Verdict | None:
    """Chaque réponse a sa propre preuve, reconnaissable à sa pièce."""
    return voted([
        {"gaz": Verdict(state, None, (_said(state, piece=rank),))} if state else {}
        for rank, state in enumerate(states, start=1)
    ]).get("gaz")  # fmt: skip


@pytest.mark.parametrize(
    "states,state,piece",
    [
        (("to_check", "present", "present"), "present", 2),
        (("absent", None, "absent"), "absent", 1),
        (("present", "to_check", "to_check"), "to_check", 2),
    ],
)
def test_the_majority_decides_with_the_proofs_of_its_first_answer(states, state, piece):
    verdict = _vote(*states)
    assert (verdict.state, verdict.proofs[0].page.piece.index) == (state, piece)


def test_a_subject_most_answers_say_nothing_of_is_left_out():
    assert _vote(None, "to_check", None) is None


@pytest.mark.parametrize("states,piece", [(("present", "absent", "to_check"), 3), ((None, "present", "absent"), 2)])
def test_without_a_majority_the_question_stays_open(states, piece):
    verdict = _vote(*states)
    assert (verdict.state, verdict.reason, verdict.proofs[0].page.piece.index) == ("to_check", "doubt", piece)
