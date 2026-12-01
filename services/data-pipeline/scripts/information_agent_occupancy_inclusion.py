"""Propriété d'inclusion de la lecture d'une occupation par l'IA (relectures de la PR #601, 01/12/2026).

Sur toutes les phrases connues des relectures (pièges et déclarations vraies, avec le verdict de main enregistré), les
pièges qui donnent un fait net sur la branche doivent tous donner un fait net sur main aussi : l'élargissement des
formules ne crée aucun fait net faux. Le script compte aussi combien de déclarations vraies nettes sur main le restent.

Usage :

- ``python -m scripts.information_agent_occupancy_inclusion`` : comptes et pièges en défaut (code 1 s'il y en a) ;
- ``python -m scripts.information_agent_occupancy_inclusion --write --main-root CHEMIN fichier…`` : relit les fichiers
  de phrases (``valeur|page|citation[|T…|V]`` ; sans 4e colonne, piège sauf ``true.txt``), calcule le verdict de main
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
_OUTCOME = """
import json, sys
sys.path.insert(0, ".")
from src.information_agent_semantic import validate_semantic_facts

FIELD = "occupancy_status"

def outcome(value, page, excerpt):
    facts = validate_semantic_facts(
        [{"fact_key": FIELD, "proposed_value": {"value": value}, "evidence_excerpt": excerpt,
          "source_page": 1, "confidence": 0.9}],
        [{"page": 1, "text": page}],
    )
    return (",".join(facts[0].review_reasons) or "NET") if facts else "REJ"

print(json.dumps([outcome(*row) for row in json.load(sys.stdin)]))
"""


def outcomes(rows: list[dict[str, object]], root: Path = PIPELINE_ROOT) -> list[str]:
    """Verdict du validateur (``NET``, ``REJ`` ou les motifs de relecture) avec le pipeline de ``root``."""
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


def measure(rows: list[dict[str, object]], branch: list[str]) -> dict[str, object]:
    traps = [(row, verdict) for row, verdict in zip(rows, branch, strict=True) if row["trap"]]
    truths = [(row, verdict) for row, verdict in zip(rows, branch, strict=True) if not row["trap"]]
    return {
        "pieges": len(traps),
        "pieges_nets_main": sum(row["main"] == NET for row, _ in traps),
        "pieges_nets_branche": sum(verdict == NET for _, verdict in traps),
        "pieges_nets_branche_hors_main": [
            row["page"] for row, verdict in traps if verdict == NET and row["main"] != NET
        ],
        "vraies": len(truths),
        "vraies_nettes_main": sum(row["main"] == NET for row, _ in truths),
        "vraies_nettes_main_restees_nettes": sum(row["main"] == NET and verdict == NET for row, verdict in truths),
        "vraies_nettes_branche": sum(verdict == NET for _, verdict in truths),
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--write", action="store_true")
    parser.add_argument("--main-root", type=Path)
    parser.add_argument("files", nargs="*", type=Path)
    args = parser.parse_args(argv)
    if args.write:
        rows = read_phrases(args.files)
        for row, verdict in zip(rows, outcomes(rows, args.main_root), strict=True):
            row["main"] = verdict
        PHRASES_FILE.parent.mkdir(parents=True, exist_ok=True)
        PHRASES_FILE.write_text(json.dumps(rows, ensure_ascii=False, indent=1) + "\n", "utf-8")
    rows = json.loads(PHRASES_FILE.read_text("utf-8"))
    report = measure(rows, outcomes(rows))
    print(json.dumps(report, ensure_ascii=False, indent=1))
    return 1 if report["pieges_nets_branche_hors_main"] else 0


if __name__ == "__main__":
    raise SystemExit(main())
