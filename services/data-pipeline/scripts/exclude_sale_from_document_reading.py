"""Exclut une vente de toute lecture automatique de ses pièces (opposition, correction, autre motif).

    python -m scripts.exclude_sale_from_document_reading --source-url URL --reason opposition [--request-id UUID]

Commande opérateur (lots V3b-0 et V3b-1). Elle inscrit l'URL source de la vente dans
``public.document_reading_exclusions`` par la connexion directe (``SUPABASE_DB_URL``) : dès lors, aucun
modèle ne lit plus ses pièces (``src.document_reading_exclusions``). Une vente déjà exclue garde son inscription ; pour une
opposition, le motif de l'inscription existante passe à « opposition », ce qui efface l'instantané d'estimation de la vente,
et la sortie donne le nombre d'instantanés effacés (``snapshots_erased``).

L'inscription est validée d'abord, seule : aucun effacement en échec ne l'annule. Viennent ensuite, chacun dans sa
transaction, la suppression de la lecture des pièces servie aux abonnés (``auction_document_readings``), l'effacement de la
référence cadastrale (``src.document_parcels_pass``) et des constats (``src.document_findings_pass``) lus dans les pièces, puis
le retrait des valeurs que la lecture des pièces par Claude avait écrites sur la fiche (``src.document_vision_pass.withdraw``,
sous le verrou d'écriture du catalogue, attendu jusqu'à 10 minutes), et la réécriture des risques et de la note sans ces constats
(``src.sale_risk_readings``, même verrou). Cette réécriture suit la vente, pas ``DOCUMENT_FINDINGS_ENABLED`` : des risques tirés
des constats sont retirés même si la variable manque sur le poste. Dans la sortie, ``risks`` compte les ventes : ``rewritten``
(risques et note retirés), ``unchanged`` (déjà sans risque des constats), ``by_words`` (risques tirés des mots, laissés), et
``left`` (à reprendre).

La commande sort en erreur (code 1) si un effacement a échoué (compte à ``null``), si une vente n'a pas pu être traitée ou si
une écriture de retrait a été écartée (nombre de ventes à reprendre dans la sortie) : il suffit de la relancer. La sortie ne
reprend que des comptes et un type d'erreur, jamais l'URL.
"""

from __future__ import annotations

import argparse
import json
import sys
from collections.abc import Callable, Sequence
from pathlib import Path
from typing import Any
from uuid import UUID

PIPELINE_ROOT = Path(__file__).resolve().parents[1]
if str(PIPELINE_ROOT) not in sys.path:
    sys.path.insert(0, str(PIPELINE_ROOT))

from src.config import load_settings  # noqa: E402
from src.document_findings_pass import forget_findings_of_excluded_sales  # noqa: E402
from src.document_parcels_pass import forget_references_of_excluded_sales  # noqa: E402
from src.document_reading_exclusions import (  # noqa: E402
    REASONS,
    exclude_sale_from_document_reading,
    forget_readings_of_excluded_sales,
    record_opposition_on_existing_exclusion,
)
from src.document_vision_pass import withdraw, withdrawal_complete  # noqa: E402
from src.sale_risk_readings import rewrite_risks_of_sale  # noqa: E402

_REWRITE_SECONDS = 600.0


def _source_url(text: str) -> str:
    value = text.strip()
    if not value.startswith(("https://", "http://")) or not 8 <= len(value) <= 2000:
        raise argparse.ArgumentTypeError("URL source http(s) attendue (8 à 2000 caractères)")
    return value


def parse_args(argv: Sequence[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--source-url", type=_source_url, required=True, help="URL source de la vente")
    parser.add_argument("--reason", choices=REASONS, required=True)
    parser.add_argument("--request-id", type=UUID, default=None, help="demande d'exercice des droits, s'il y en a une")
    return parser.parse_args(argv)


def _erased[Result](db_url: str, forget: Callable[[Any], Result]) -> Result | None:
    """Ce que ``forget`` a effacé dans sa propre transaction ; ``None`` s'il a échoué."""
    from src.storage.supabase_client import connect

    try:
        with connect(db_url) as connection:
            return forget(connection)
    except Exception as exc:
        print(f"Erasure failed: {type(exc).__name__}", file=sys.stderr)
        return None


def main(argv: Sequence[str] | None = None) -> int:
    args = parse_args(argv)
    db_url = load_settings().get("supabase_db_url")
    if not db_url:
        print("SUPABASE_DB_URL est requise.", file=sys.stderr)
        return 2
    from src.storage.supabase_client import connect

    with connect(str(db_url)) as connection:
        added = exclude_sale_from_document_reading(
            connection, args.source_url, reason=args.reason, request_id=args.request_id
        )
        # Déjà exclue (autre motif, ou opposition déjà inscrite) : l'opposition passe quand même.
        snapshots_erased = (
            record_opposition_on_existing_exclusion(connection, args.source_url, request_id=args.request_id)
            if not added and args.reason == "opposition"
            else None
        )
    readings_removed = _erased(str(db_url), forget_readings_of_excluded_sales)
    references_removed = _erased(str(db_url), forget_references_of_excluded_sales)
    findings_removed = _erased(str(db_url), forget_findings_of_excluded_sales)
    # Exclue d'abord : la passe ne peut plus réécrire ce que le retrait enlève.
    withdrawn = withdraw(str(db_url), source_url=args.source_url)
    risks = _erased(
        str(db_url),
        lambda connection: rewrite_risks_of_sale(connection, str(db_url), args.source_url, seconds=_REWRITE_SECONDS),
    )
    pending = withdrawn.get("pending")
    counts = {key: value for key, value in withdrawn.items() if key != "pending"}
    report: dict[str, object] = {
        "excluded": True,
        "already_excluded": not added,
        "readings_removed": readings_removed,
        "parcel_references_removed": references_removed,
        "findings_removed": findings_removed,
        "risks": risks,
        "withdrawn": counts,
        # Ventes dont les valeurs n'ont pas été retirées (verrou pas venu, échec, écriture écartée).
        "sales_not_withdrawn": len(pending) if isinstance(pending, list) else 0,
    }
    if snapshots_erased is not None:
        report["snapshots_erased"] = snapshots_erased
    print(json.dumps(report))
    # Exclusion gardée ; effacement ou retrait incomplet : en erreur, pour relancer la commande.
    erased = None not in (readings_removed, references_removed, findings_removed, risks) and "left" not in (risks or {})
    return 0 if erased and withdrawal_complete(withdrawn) else 1


if __name__ == "__main__":
    raise SystemExit(main())
