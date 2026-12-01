"""Propriété d'inclusion de la lecture d'une occupation (relectures de la PR #601, 01/12/2026).

Sur toutes les phrases connues des relectures (pièges et déclarations vraies ; verdicts de main enregistrés) :

a. validateur de l'IA : un piège net sur la branche l'est aussi sur main ;
b. règles des pièces : toutes les valeurs d'occupation que main lit sur la page, la branche les lit aussi (elles servent
   de valeur contraire) ;
c. de bout en bout (règles de la page, plus la sortie simulée de l'IA : la valeur proposée et sa citation, puis
   ``candidate_facts_for_insertion``) : un piège qui donne un candidat net sur la branche en donne un sur main aussi.

Le script compte aussi combien de déclarations vraies nettes sur main le restent.

Usage :

- ``python -m scripts.information_agent_occupancy_inclusion`` : comptes et écarts (code 1 s'il y en a) ;
- ``python -m scripts.information_agent_occupancy_inclusion --write --main-root CHEMIN fichier…`` : relit les fichiers
  de phrases (``valeur|page|citation[|T…|V]`` ; sans 4e colonne, piège sauf ``true.txt``), calcule les verdicts de main
  avec le pipeline de ``CHEMIN`` (copie de main) et réécrit le jeu de phrases.
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
from pathlib import Path

PIPELINE_ROOT = Path(__file__).resolve().parents[1]
if str(PIPELINE_ROOT) not in sys.path:
    sys.path.insert(0, str(PIPELINE_ROOT))

PHRASES_FILE = PIPELINE_ROOT / "tests" / "fixtures" / "information_agent_occupancy" / "phrases.json"
NET = "NET"
# Exécuté dans le pipeline examiné (branche ou copie de main) : verdict du validateur, valeurs des règles de la page,
# candidat net de bout en bout.
_OUTCOME = """
import json, sys
sys.path.insert(0, ".")
from src.information_agent_evidence_facts import EvidenceFact, deduplicate_facts, extract_evidence_facts
from src.information_agent_fact_candidates import _candidate_review_reasons, candidate_facts_for_insertion
from src.information_agent_semantic import validate_semantic_facts

FIELD = "occupancy_status"

def read(value, page, excerpt):
    facts = validate_semantic_facts(
        [{"fact_key": FIELD, "proposed_value": {"value": value}, "evidence_excerpt": excerpt,
          "source_page": 1, "confidence": 0.9}],
        [{"page": 1, "text": page}],
    )
    verdict = (",".join(facts[0].review_reasons) or "NET") if facts else "REJ"
    rules = [fact for fact in extract_evidence_facts([{"page": 1, "text": page}]) if fact.fact_key == FIELD]
    semantic = [
        EvidenceFact(fact.fact_key, fact.value, fact.display_value, fact.evidence_excerpt, fact.confidence,
                     fact.source_page, extraction_method=fact.extraction_method, review_reasons=fact.review_reasons)
        for fact in facts
    ]
    candidates = candidate_facts_for_insertion(deduplicate_facts([*rules, *semantic]))
    candidate_net = any(fact.fact_key == FIELD and not _candidate_review_reasons(fact) for fact in candidates)
    return {"verdict": verdict, "rules": sorted({str(fact.value) for fact in rules}), "candidate_net": candidate_net}

print(json.dumps([read(*row) for row in json.load(sys.stdin)]))
"""


def outcomes(rows: list[dict[str, object]], root: Path = PIPELINE_ROOT) -> list[dict[str, object]]:
    """Verdict du validateur (``NET``, ``REJ`` ou motifs), valeurs des règles et candidat net, avec le pipeline de
    ``root``."""
    payload = json.dumps([[row["value"], row["page"], row["excerpt"]] for row in rows])
    result = subprocess.run(
        [sys.executable, "-c", _OUTCOME], input=payload, capture_output=True, text=True, cwd=root, check=True
    )
    return json.loads(result.stdout)


def read_phrases(paths: list[Path]) -> list[dict[str, object]]:
    rows: list[dict[str, object]] = []
    seen: set[tuple[str, str, str]] = set()
    for path in paths:
        for line in path.read_text("utf-8").splitlines():
            if not line.strip() or line.startswith("#"):
                continue
            parts = line.split("|")
            page = parts[1].replace("\\n", "\n")
            excerpt = parts[2].replace("\\n", "\n") if len(parts) > 2 and parts[2] else page.strip().rstrip(".")
            label = parts[3].strip() if len(parts) > 3 else ""
            trap = label.startswith("T") if label else path.name != "true.txt"
            key = (parts[0], page, excerpt)
            if key in seen:
                continue
            seen.add(key)
            rows.append({"source": path.name, "value": parts[0], "page": page, "excerpt": excerpt, "trap": trap})
    return rows


def measure(rows: list[dict[str, object]], branch: list[dict[str, object]]) -> dict[str, object]:
    pairs = list(zip(rows, branch, strict=True))
    traps = [(row, result) for row, result in pairs if row["trap"]]
    truths = [(row, result) for row, result in pairs if not row["trap"]]
    return {
        "pieges": len(traps),
        "pieges_nets_main": sum(row["main"] == NET for row, _ in traps),
        "pieges_nets_branche": sum(result["verdict"] == NET for _, result in traps),
        "pieges_nets_branche_hors_main": [
            row["page"] for row, result in traps if result["verdict"] == NET and row["main"] != NET
        ],
        "valeurs_des_regles_de_main_perdues": [
            row["page"] for row, result in pairs if not set(row["main_rules"]) <= set(result["rules"])
        ],
        "pieges_candidats_nets_main": sum(bool(row["main_candidate_net"]) for row, _ in traps),
        "pieges_candidats_nets_branche": sum(bool(result["candidate_net"]) for _, result in traps),
        "pieges_candidats_nets_branche_hors_main": [
            row["page"] for row, result in traps if result["candidate_net"] and not row["main_candidate_net"]
        ],
        "vraies": len(truths),
        "vraies_nettes_main": sum(row["main"] == NET for row, _ in truths),
        "vraies_nettes_main_restees_nettes": sum(
            row["main"] == NET and result["verdict"] == NET for row, result in truths
        ),
        "vraies_nettes_branche": sum(result["verdict"] == NET for _, result in truths),
    }


def failures(report: dict[str, object]) -> bool:
    return bool(
        report["pieges_nets_branche_hors_main"]
        or report["valeurs_des_regles_de_main_perdues"]
        or report["pieges_candidats_nets_branche_hors_main"]
    )


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--write", action="store_true")
    parser.add_argument("--main-root", type=Path)
    parser.add_argument("files", nargs="*", type=Path)
    args = parser.parse_args(argv)
    if args.write:
        rows = read_phrases(args.files)
        for row, result in zip(rows, outcomes(rows, args.main_root), strict=True):
            row["main"] = result["verdict"]
            row["main_rules"] = result["rules"]
            row["main_candidate_net"] = result["candidate_net"]
        PHRASES_FILE.parent.mkdir(parents=True, exist_ok=True)
        PHRASES_FILE.write_text(json.dumps(rows, ensure_ascii=False, indent=1) + "\n", "utf-8")
    rows = json.loads(PHRASES_FILE.read_text("utf-8"))
    report = measure(rows, outcomes(rows))
    print(json.dumps(report, ensure_ascii=False, indent=1))
    return 1 if failures(report) else 0


if __name__ == "__main__":
    raise SystemExit(main())
