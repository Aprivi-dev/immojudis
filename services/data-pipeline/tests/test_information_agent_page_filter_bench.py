"""Banc du filtre des pages (``scripts/information_agent_page_filter_bench.py``) : rapport à jour et seuils du lot
(rappel du filtre de 100 %, aucune fausse valeur publiable, au moins 70 % d'appels en moins), sans appel payant."""

from __future__ import annotations

import json

import pytest

from scripts import information_agent_page_filter_bench as bench


@pytest.fixture(scope="module")
def report() -> dict:
    return bench.build_report()


def test_the_bench_report_is_up_to_date(report: dict) -> None:
    assert bench.REPORT_FILE.read_text("utf-8") == bench.serialize(report), (
        "relancer python -m scripts.information_agent_page_filter_bench --write"
    )


def test_the_page_filter_meets_the_thresholds_of_the_lot(report: dict) -> None:
    assert bench.threshold_failures(report) == []
    for model in bench.MODELS:
        assert report["cahiers_principaux"][model]["reduction_appels"] >= bench.MIN_CALL_REDUCTION
        for name in bench.MAIN_DOCUMENTS:
            filtered = report["cahiers"][name]["modeles"][model]["filtre"]
            assert filtered["rappel_filtre"] == 1.0 and filtered["complete"] is True
    # Modèle exact : chaque valeur de vérité du corps du cahier devient publiable, filtre ou non (30/11/2026).
    for entry in report["cahiers"].values():
        for mode in bench.MODES:
            ideal = entry["modeles"]["modele_ideal"][mode]
            assert ideal["valeurs_publiables_trouvees"] == ideal["valeurs_publiables_attendues"]
    # Revue de sécurité du 30/11/2026 : l'attestation Carrez différente des diagnostics bloque la surface du cahier de
    # 80 pages ; le bail et le procès-verbal annexés contredisent l'occupation du cahier de 169 pages ; le numéro de
    # lot sans le mot copropriété (défaut connu, mesuré) envoie ses pièces en relecture.
    for name, key, reason in (
        ("cahier_80", "surface_m2", "diagnostic_carrez_different"),
        ("cahier_169", "occupancy_status", "annex_occupancy_contradiction"),
        ("cahier_169", "rooms_count", "lot_unverified_known_defect"),
    ):
        for mode in bench.MODES:
            field = report["cahiers"][name]["modeles"]["modele_ideal"][mode]["champs"][key]
            assert field["attendu"] == reason and field["publiable_vraie"] is False, (name, key, mode)
    assert "lot_unverified" in (
        report["cahiers"]["cahier_169"]["modeles"]["modele_ideal"]["filtre"]["champs"]["rooms_count"][
            "motifs_relecture_ia"
        ]
    )
    # La page 16 « SITUATION DES LIEUX / Les lieux sont libres… » du cahier de 169 pages est retenue.
    assert 16 in report["cahiers"]["cahier_169"]["modeles"]["modele_ideal"]["filtre"]["page_filter"]["retained"]
    assert report["cas_mesures"]["loue_suivant_bail"] == [] and report["cas_mesures"]["loue_selon_bail"] == []
    assert report["cas_mesures"]["selon_les_renseignements"] == ["reported_or_comparison"]
    # Revue du 01/12/2026 : « libres de toute personne » est lu par le validateur, avec la valeur pré-remplie, mais
    # toujours en relecture (formulation nouvelle, contrôle aveugle de la PR #601).
    assert report["cas_mesures"]["libres_de_toute_personne"] == ["occupancy_wording_needs_review"]
    # Le sommaire n'ouvre plus les annexes : la borne est le vrai titre d'annexes.
    assert report["cahiers"]["cahier_30_sommaire"]["modeles"]["modele_ideal"]["filtre"]["page_filter"]["annex_bound"] == 15


def test_a_threshold_not_met_is_reported() -> None:
    report = json.loads(bench.REPORT_FILE.read_text("utf-8"))
    filtered = report["cahiers"]["cahier_169"]["modeles"]["suiveur"]["filtre"]
    filtered["rappel_filtre"] = 0.5
    filtered["fausses_valeurs_publiables"] = 1
    report["cahiers"]["cahier_169"]["modeles"]["modele_ideal"]["filtre"]["valeurs_publiables_trouvees"].remove(
        "surface_m2"
    )
    report["cahiers_principaux"]["suiveur"]["reduction_appels"] = 0.6
    assert bench.threshold_failures(report) == [
        "cahier_169 / modele_ideal / filtre : valeurs non publiables ['surface_m2']",
        "cahier_169 / modele_ideal : valeurs perdues par le filtre ['surface_m2']",
        "cahier_169 / suiveur : rappel du filtre 0.5",
        "cahier_169 / suiveur / filtre : 1 fausse(s) valeur(s) publiable(s)",
        "cahiers principaux / suiveur : baisse des appels 0.6",
    ]


def test_the_synthetic_cahiers_cover_the_cases_of_the_lot() -> None:
    documents = {document.name: document for document in bench.documents()}
    assert {name: max(document.pages) for name, document in documents.items()} == {
        "cahier_30": 30,
        "cahier_30_sommaire": 30,
        "cahier_80": 80,
        "cahier_169": 169,
    }
    # Une police à ligatures, une contenance en hectares, ares et centiares, la clause de garantie.
    assert documents["cahier_80"].ligatures and documents["cahier_169"].ligatures
    assert "00 ha 12 a 30 ca" in documents["cahier_80"].pages[6]
    assert any("minimum de 3 000 euros" in text for text in documents["cahier_169"].pages.values())
    # Formulations tirées au hasard (graine du cahier) : reproductibles.
    assert {name: document.variants for name, document in documents.items()} == {
        name: document.variants for name, document in {d.name: d for d in bench.documents()}.items()
    }
    # Une valeur à cheval sur deux pages, des pages scannées (l'une porte une valeur), des valeurs absentes.
    assert any(len(truth.pages) == 2 for truth in documents["cahier_30"].truths)
    assert all(document.scanned for document in documents.values())
    assert any(truth.source_page in documents["cahier_169"].scanned for truth in documents["cahier_169"].truths)
    assert all(document.absent for document in documents.values())
    # Un sommaire qui contient « ANNEXES », des clauses types pièges, un procès-verbal et un bail en annexe.
    assert "\nANNEXES ...." in documents["cahier_30_sommaire"].pages[3]
    text = "\n".join(documents["cahier_169"].pages.values())
    assert "si l'immeuble est loué" in text and "PROCÈS-VERBAL DE DESCRIPTION" in text and "CONTRAT DE BAIL" in text
    # Aucune donnée réelle : commune et banque inventées.
    assert "Exempleville" in text and "BANQUE EXEMPLE" in text


def test_the_publishable_mirror_refuses_an_annex_page_and_another_value_of_an_admissible_page() -> None:
    reading = {
        "complete": True,
        "model_pages": [3, 40],
        "prompt_injection_seen": False,
        "first_annex_page": 30,
        "pv_or_lease_pages": [31],
        "named_occupant_pages": [],
    }
    fact = {
        "fact_key": "surface_m2",
        "proposed_value": {"value": 64.35},
        "evidence_excerpt": "superficie privative de 64,35 m²",
        "source_page": 3,
        "extraction_method": "semantic_evidence_v3",
    }
    row = {
        "status": "completed",
        "document_kind": "cahier_conditions_vente",
        "metadata": {"reading": reading},
        "extracted_facts": [fact],
    }
    assert bench.publishable(row, fact) is True
    assert bench.publishable(row, {**fact, "source_page": 40}) is False
    # Une autre valeur de la pièce bloque, sauf lue sur une de ses pages exclues (annexe, procès-verbal).
    other = {**fact, "proposed_value": {"value": 70.1}, "extraction_method": "document_ocr_v1", "source_page": 5}
    assert bench.publishable({**row, "extracted_facts": [fact, other]}, fact) is False
    assert bench.publishable({**row, "extracted_facts": [fact, {**other, "source_page": 31}]}, fact) is True
