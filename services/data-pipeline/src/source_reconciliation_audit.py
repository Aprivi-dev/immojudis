"""Read-only public-page evidence for the remaining unexplained inventory URLs."""
from __future__ import annotations

import argparse
import hashlib
import json
from collections.abc import Sequence
from datetime import UTC, datetime
from pathlib import Path

import httpx

from src.config import DEFAULT_USER_AGENT, load_settings
from src.models import INTERNAL_CONTACTS_KEY
from src.public_log import public_log
from src.source_audit_report import error_code, outcome_counts, parse_audit_args, write_json
from src.sources.cessions_etat import cessions_tls_context
from src.sources.common import PoliteHttpClient, is_allowed_origin_url, parse_html

TARGETS = Path(__file__).resolve().parents[1] / 'config/reconciliation-remaining-20260912.json'
ORIGINS = {'avoventes':'https://avoventes.fr', 'cessions_etat':'https://cessions.immobilier-etat.gouv.fr',
           'agrasc':'https://www.agorastore-immo.fr', 'info_encheres':'https://www.info-encheres.com'}


def audit(source: str, output: Path, *, details: Path | None = None) -> None:
    rows = [{**r,'status':'not_attempted'} for r in json.loads(TARGETS.read_text()) if r['source_name']==source]
    if source not in ORIGINS or not rows:
        raise ValueError('Source outside the frozen reconciliation scope')
    base = ORIGINS[source]
    client = PoliteHttpClient(base_url=base,user_agent=DEFAULT_USER_AGENT,
        delay_seconds=load_settings()["request_delay_seconds"],timeout_seconds=20,
        tls_context=cessions_tls_context() if source == 'cessions_etat' else None)

    def save():
        write_json(output, {'source':source, **outcome_counts(rows)})
        if details is not None:
            write_json(details, {'source':source,'scope':'Read-only public pages; no automatic admission or expiration decision',
                'rows':rows})

    save()
    denied = 0
    for row in rows:
        if denied >= 2:
            row.update(status="unverified", reason="source_access_denied_circuit_open")
            save()
            continue
        row.update(status='in_progress_or_interrupted',checked_at=datetime.now(UTC).isoformat())
        save()
        try:
            if not is_allowed_origin_url(row['source_url'],(base,)):
                raise ValueError('Unexpected source origin')
            body = client.get(row['source_url'])
            if source == 'agrasc':
                from src.sources.agrasc_operators import parse_agora_operator_detail
                # Le rapport est un fichier : les adresses réservées au registre interne n'y entrent pas.
                row['operator_details'] = {key: value for key, value in
                    parse_agora_operator_detail(body, row['source_url']).items() if key != INTERNAL_CONTACTS_KEY}
            soup = parse_html(body,'html.parser')
            for node in soup(['script','style','select','nav','footer']):
                node.decompose()
            row.update(status='review_required',response_sha256=hashlib.sha256(body.encode()).hexdigest(),
                title=soup.title.get_text(' ',strip=True) if soup.title else None,
                source_text=soup.get_text('\n',strip=True)[:60000])
        except Exception as exc:
            if isinstance(exc, httpx.HTTPStatusError) and exc.response.status_code in (401, 403):
                denied += 1
            row.update(status='unverified',reason=error_code(exc),error=str(exc)[:1000])
        save()
    print(json.dumps({'source':source, **outcome_counts(rows)}))


@public_log
def main(argv: Sequence[str] | None = None) -> int:
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source',required=True,choices=list(ORIGINS))
    args=parse_audit_args(parser,argv)
    audit(args.source,args.output,details=args.details)
    return 0


if __name__=='__main__':
    raise SystemExit(main())
