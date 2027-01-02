"""Ce qui est gardé d'un verdict : phrase filtrée, détail fermé (textes inventés)."""

from __future__ import annotations

from typing import Any

import pytest

from src.document_findings import Opinion, Page, Piece, Verdict
from src.document_findings_rows import MAX_PROOFS, findings_payload


def _opinion(
    subject: str, sentence: str, *, state: str = "present", quote: str | None = None, number: int = 1, **fields: Any
) -> Opinion:
    piece = Piece(1, "autre", label="Procès-verbal", document_type="pv_huissier", url="https://pieces.example/1.pdf")
    return Opinion(subject, state, Page(piece, number, sentence), quote=quote or sentence, sentence=sentence, **fields)


def _finding(subject: str, sentence: str, *, state: str = "present", **fields: Any) -> dict[str, Any]:
    opinion = _opinion(subject, sentence, state=state, **fields)
    return findings_payload({subject: Verdict(state, "doubt" if state == "to_check" else None, (opinion,))})[0]


@pytest.mark.parametrize(
    "subject,sentence",
    [
        ("occupation", "Le bien est occupé par Monsieur Jean DUPONT et son épouse."),
        ("occupation", "Le logement est habité par le débiteur et ses deux enfants."),
        ("occupation", "L'occupante, hospitalisée, est absente."),
        ("desordres", "Mme D. nous signale une fuite sous l'évier."),
        ("copropriete", "Le compte du copropriétaire présente un débit de 7 812 euros."),
        ("occupation", "Bien loué, joindre le gardien au 06 00 00 00 00."),
        ("copropriete", "Le copropriétaire saisi est débiteur de 4 512 € envers le syndicat des copropriétaires."),
        ("copropriete", "Impayés du vendeur envers la copropriété : 4 512 €."),
        ("occupation", "Les lieux sont occupés par trois personnes."),
        ("occupation", "Un étudiant occupe la chambre."),
        ("occupation", "Des enfants mineurs vivent dans le logement."),
        ("occupation", "Une famille de réfugiés occupe la maison."),
        ("occupation", "Le terrain est occupé par des gens du voyage."),
        ("occupation", "Le preneur a déposé un dossier de surendettement."),
        ("occupation", "La société locataire est en liquidation judiciaire."),
        ("occupation", "Le preneur est en redressement judiciaire."),
        ("occupation", "Une procédure d'expulsion est en cours."),
        ("occupation", "Le locataire a été expulsé."),
        ("desordres", "Une plainte a été déposée pour les dégradations."),
        ("occupation", "Le locataire ne règle plus son loyer."),
        ("occupation", "Loyers impayés depuis janvier, bail en cours."),
        ("occupation", "Le bien est occupé par le saisi."),
    ],
)
def test_a_sentence_about_a_person_is_withheld_and_says_so(subject, sentence):
    [proof] = _finding(subject, sentence)["proofs"]
    assert (proof["quote"], proof["quote_withheld"], proof["page"]) == (None, True, 1)


@pytest.mark.parametrize(
    "subject,sentence,state",
    [
        ("electricite", "Deux fils dénudés sont accessibles dans le garage : danger.", "present"),
        ("desordres", "L'escalier étant condamné, le grenier n'a pas été vu.", "to_check"),
        ("copropriete", "Impayés de charges de la copropriété : 48 000 euros.", "present"),
        ("copropriete", "Aucun impayé de charges n'est signalé par le syndic.", "absent"),
        ("occupation", "Le bien est occupé par un locataire.", "present"),
        ("occupation", "Personne n'était présent lors de la visite.", "to_check"),
        ("desordres", "Fissures dans les parties communes et travaux mineurs à prévoir.", "present"),
        ("desordres", "Redressement de la charpente à prévoir.", "present"),
        ("electricite", "Anomalies pouvant nuire à la sécurité des personnes.", "present"),
    ],
)
def test_a_sentence_about_the_property_is_kept(subject, sentence, state):
    assert _finding(subject, sentence, state=state)["proofs"][0]["quote"] == sentence


def test_a_name_in_an_element_or_a_place_is_dropped():
    [proof] = _finding("desordres", "Mur fissuré.", element="mur", place="chambre de Mme Durand")["proofs"]
    assert (proof["element"], proof["place"]) == ("mur", None)


def test_a_long_sentence_leaves_only_its_quote():
    quote = "Le mur du garage est fissuré."
    [proof] = _finding("desordres", f"{'Salon en état. ' * 30}{quote}", quote=quote)["proofs"]
    assert proof["quote"] == quote


@pytest.mark.parametrize(
    "subject,state,sentence,detail",
    [
        ("amiante", "present", "Dalles contenant de l'amiante, matériau dégradé.", "degraded"),
        ("amiante", "present", "Dalles contenant de l'amiante, matériau non dégradé.", "good_condition"),
        ("amiante", "present", "Dalles contenant de l'amiante.", None),
        ("plomb", "present", "Unités de classe 1 : 4, classe 2 : 2, classe 3 : 0.", "class_2"),
        ("gaz", "present", "Anomalie de type A2 sur la chaudière.", "a2"),
        ("electricite", "present", "Anomalies relevées, sans danger immédiat.", None),
        ("occupation", "present", "Occupé par le propriétaire, sans bail.", "owner"),
        ("occupation", "present", "Occupé par le propriétaire, et par un locataire au premier étage.", "occupied"),
        ("occupation", "present", "Le bien est occupé, le bail a été résilié par jugement.", "occupied"),
        ("occupation", "present", "Le bien est occupé, bail expiré depuis 2024.", "occupied"),
        ("occupation", "present", "Congé a été donné au locataire, qui habite encore les lieux.", "occupied"),
        ("occupation", "present", "Bail résilié, l'occupant est sans droit ni titre.", "without_title"),
        ("occupation", "present", "Loyers impayés depuis janvier, bail en cours.", "rented"),
        ("occupation", "absent", "Le bien est libre de toute occupation.", "free"),
        ("copropriete", "present", "Impayés de charges de la copropriété : 48 000 euros.", "building_arrears"),
        ("copropriete", "present", "Ravalement voté par l'assemblée des copropriétaires.", "works_voted"),
        ("copropriete", "present", "Le copropriétaire saisi est débiteur envers le syndicat des copropriétaires.", None),
        ("copropriete", "present", "Procédure contre Mme Durand, compte du lot débiteur.", None),
        ("inondation", "present", "Parcelle en zone rouge du plan de prévention.", "red_zone"),
        ("copropriete", "to_check", "Procédure en cours contre le syndicat.", None),
        ("termites", "present", "Présence de termites vivants.", None),
    ],
)
def test_the_detail_is_a_closed_value_written_in_the_quote(subject, state, sentence, detail):
    assert _finding(subject, sentence, state=state)["detail"] == detail


def test_the_detail_of_the_energy_class_is_its_letter():
    assert _finding("dpe", "Logement en classe D.", state="absent", element="D")["detail"] == "D"


def test_a_quote_longer_than_the_base_accepts_is_cut_at_the_end_of_a_word():
    sentence = "mur fissuré " * 50
    [proof] = _finding("desordres", sentence, quote=sentence)["proofs"]
    assert len(proof["quote"]) <= 400 and proof["quote"].endswith(("mur", "fissuré"))


def test_proofs_are_distinct_and_bounded():
    repeated = [_opinion("desordres", "Mur fissuré.")] * 2
    others = [_opinion("desordres", "Plafond taché.", number=number) for number in range(2, 5)]
    [finding] = findings_payload({"desordres": Verdict("present", None, (*repeated, *others))})
    assert [proof["page"] for proof in finding["proofs"]] == [1, 2] and MAX_PROOFS == 2


def test_a_finding_of_the_listing_has_neither_page_nor_number_nor_link():
    listing = Piece(0, "annonce", label="Annonce", document_type="annonce_vente")
    sentence = "Maison à rénover entièrement."
    opinion = Opinion("desordres", "present", Page(listing, 1, sentence), quote=sentence, sentence=sentence)
    [finding] = findings_payload({"desordres": Verdict("present", None, (opinion,))})
    assert finding["proofs"] == [{
        "element": None, "place": None, "quote": sentence, "quote_withheld": False, "document_index": None,
        "document_type": "annonce_vente", "document_label": "Annonce", "document_url": None, "page": None,
        "document_date": None,
    }]  # fmt: skip


def test_a_contradiction_shown_from_one_side_only_is_a_doubt():
    [finding] = findings_payload({"gaz": Verdict("to_check", "contradiction", (_opinion("gaz", "Une anomalie."),))})
    assert finding["reason"] == "doubt"


def test_an_announced_subject_has_no_proof():
    [finding] = findings_payload({"gaz": Verdict("to_check", "announced", ())})
    assert finding == {
        "subject": "gaz", "state": "to_check", "reason": "announced", "detail": None, "scope": "property", "proofs": [],
    }  # fmt: skip
