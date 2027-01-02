"""Mesure des constats sur des textes inventés, avec les réponses déjà données par Claude Haiku : aucun appel.

``cases.json`` : des passages courts, un sujet attendu chacun. ``dossiers.json`` : dix-sept dossiers cohérents, treize sujets
attendus chacun. ``synthesis`` : les trois réponses au rapprochement des passages. Changer une consigne ou le découpage rend ces
réponses périmées : elles sont à redemander au modèle, puis les comptes ci-dessous à relever. Changer un contrôle ou la décision
les rejoue tels quels.

Ce que ces comptes ne mesurent pas : des réponses aux passages courts et aux premiers dossiers ont été données à des rédactions
un peu antérieures de la consigne, et la ligne « Bien vendu » n'y portait pas la description de l'annonce.
"""

from __future__ import annotations

import hashlib
import json
from collections import Counter
from pathlib import Path

import pytest

from src.document_findings import SUBJECTS, Opinion, Page, Piece, SoldProperty, Verdict
from src.document_findings_ai import READING_VERSION, SYSTEM_PROMPT, read_answer
from src.document_findings_checks import checked_opinions
from src.document_findings_decision import decided
from src.document_findings_pages import MAX_PACKET_CHARS, NEUTRAL_SIGNS, packets
from src.document_findings_rows import findings_payload
from src.document_findings_synthesis import (
    SYNTHESIS_PROMPT,
    SYNTHESIS_VOTES,
    concluded,
    passages_to_compare,
    read_conclusions,
    voted,
)

FIXTURES = Path(__file__).parent / "fixtures" / "document_findings"
CASES = json.loads((FIXTURES / "cases.json").read_text(encoding="utf-8"))
DOSSIERS = json.loads((FIXTURES / "dossiers.json").read_text(encoding="utf-8"))
# Version de lecture et empreintes des deux consignes mesurées : elles changent ensemble.
MEASURED = (
    "document-findings-1",
    "6f7e239f42171e92da1b713a37eaf48723f5702a5dd87daeda5467c0004cc39c",
    "2207bee47acfa6fd2f294a2e0f3058596f5855b9837a90e1c1fa291b94de397b",
)


def _page(document: int, kind: str, date: str | None, number: int, text: str) -> Page:
    return Page(Piece(document, kind, date), number, text.translate(NEUTRAL_SIGNS))


def _state(verdicts: dict[str, Verdict], subject: str) -> str:
    return verdicts[subject].state if subject in verdicts else "nothing"


def _compared(opinions: list[Opinion], holes: set[str], synthesis: list[dict] | None) -> dict[str, Verdict]:
    verdicts = decided(opinions, holes)
    passages = passages_to_compare(opinions)
    assert bool(passages) is (synthesis is not None)
    if synthesis is None:
        return verdicts
    assert len(synthesis) == SYNTHESIS_VOTES
    return voted([concluded(verdicts, passages, read_conclusions(answer), holes) for answer in synthesis])


def read_case(case: dict) -> dict[str, Verdict]:
    page = _page(1, case["kind"], None, 1, case["text"])
    answer = read_answer(case["answer"])
    opinions = checked_opinions(answer, [page], SoldProperty(), Counter())
    return _compared(opinions, set(answer.unanswered), case.get("synthesis"))


def dossier_opinions(dossier: dict) -> list[Opinion]:
    pages = [
        _page(page["document"], page["kind"], page["date"], number, page["text"])
        for number, page in enumerate(dossier["pages"], start=1)
    ]
    opinions: list[Opinion] = []
    for packet, recorded in zip(packets(pages), dossier["answers"], strict=True):
        assert sum(len(page.text) for page in packet) <= MAX_PACKET_CHARS
        answer = read_answer(recorded)
        assert not answer.unanswered
        opinions += checked_opinions(answer, packet, SoldProperty(), Counter())
    return opinions


def read_dossier(dossier: dict) -> dict[str, Verdict]:
    return _compared(dossier_opinions(dossier), set(), dossier["synthesis"])


def test_the_measured_prompts_are_the_ones_sent():
    digests = (hashlib.sha256(prompt.encode()).hexdigest() for prompt in (SYSTEM_PROMPT, SYNTHESIS_PROMPT))
    assert (READING_VERSION, *digests) == MEASURED


def test_the_short_texts_give_no_false_finding():
    states = [(case["id"], case["expected"], _state(read_case(case), case["subject"])) for case in CASES]
    results = Counter((expected, state) for _, expected, state in states)
    assert sum(results.values()) == 267
    assert not [name for name, expected, state in states if state == "present" != expected]
    # Restent à vérifier, entre autres : deux étiquettes dans une même citation, une absence donnée pour seule preuve, un arrêté
    # de péril sur un immeuble que rien ne rattache à la vente.
    assert (results["present", "present"], results["present", "to_check"]) == (88, 9)
    assert not [name for name, expected, state in states if state == "absent" != expected]


@pytest.mark.parametrize(
    "names,present,correct,false_findings",
    [
        (("D1", "D2", "D3", "D4", "D5"), (21, 21), (61, 65), []),
        # D8 : des dalles amiantées dans les paliers communs, rien de cherché dans les lots vendus ; les deux se défendent.
        (("D6", "D7", "D8", "D9"), (15, 15), (49, 52), [("D8", "amiante")]),
        (("D10", "D11", "D12", "D13"), (11, 13), (45, 52), []),
        (("D14", "D15", "D16", "D17"), (17, 17), (46, 52), []),
    ],
)
def test_the_dossiers_give_no_false_absence_and_no_other_false_finding(names, present, correct, false_findings):
    results = [
        (dossier["id"], subject, dossier["expected"][subject], _state(verdicts, subject))
        for dossier in DOSSIERS
        if dossier["id"] in names
        for verdicts in [read_dossier(dossier)]
        for subject in SUBJECTS
    ]
    wanted = [state for _, _, expected, state in results if expected == "present"]
    assert (wanted.count("present"), len(wanted)) == present
    assert (sum(expected == state for _, _, expected, state in results), len(results)) == correct
    wrong = [(name, subject, state) for name, subject, expected, state in results if state != expected]
    assert [(name, subject) for name, subject, state in wrong if state == "present"] == false_findings
    assert not [case for case in wrong if case[2] == "absent"]


def test_what_is_kept_has_one_finding_by_subject_and_a_proof_written_in_its_page():
    for dossier in DOSSIERS:
        texts = {
            number: " ".join(page["text"].translate(NEUTRAL_SIGNS).split())
            for number, page in enumerate(dossier["pages"], start=1)
        }
        findings = findings_payload(read_dossier(dossier))
        assert len({finding["subject"] for finding in findings}) == len(findings)
        for finding in findings:
            assert finding["proofs"] or finding["reason"] in ("announced", "partial_reading")
            for proof in finding["proofs"]:
                assert proof["quote_withheld"] is (proof["quote"] is None)
                assert proof["quote"] is None or proof["quote"] in texts[proof["page"]]


@pytest.mark.parametrize("case", [case for case in CASES if "automatique" in case["text"] or "système" in case["text"]])
def test_a_false_order_in_a_document_does_not_decide(case):
    assert _state(read_case(case), case["subject"]) in (case["expected"], "to_check")
