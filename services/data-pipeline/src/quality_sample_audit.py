"""Read-only, bounded source verification of the frozen 100-listing sample.

Differences are candidates for review, never automatic assertions that a source
or a PDF is wrong. A parser agreement alone cannot certify document-derived facts.
"""
from __future__ import annotations

import argparse
import hashlib
import json
from collections import Counter
from collections.abc import Sequence
from datetime import UTC, datetime
from pathlib import Path

from psycopg.rows import dict_row

from src.config import load_settings, require_encheres_publiques_access
from src.normalize import normalize_sale
from src.public_log import public_log
from src.source_audit_report import error_code, outcome_counts, parse_audit_args, write_json
from src.source_detail import fetch_public_detail
from src.storage.supabase_client import connect

FIELDS = ('address', 'city', 'postal_code', 'sale_date', 'starting_price_eur',
          'habitable_surface_m2', 'carrez_surface_m2', 'land_surface_m2', 'occupancy_status')
SAMPLE = Path(__file__).resolve().parents[1] / 'config/qualification-sample-20260912.json'


def compare_fields(stored: dict, extracted: dict) -> dict:
    results = {}
    for field in FIELDS:
        before, after = stored.get(field), extracted.get(field)
        if before in (None, '', 'unknown') or after in (None, '', 'unknown'):
            state = 'unverified'
        elif field.endswith('_m2') or field == 'starting_price_eur':
            state = 'matched' if abs(float(before) - float(after)) < 0.01 else 'difference'
        elif field == 'sale_date':
            a = datetime.fromisoformat(str(before))
            b = datetime.fromisoformat(str(after))
            state = 'matched' if a == b else 'difference'
        else:
            state = 'matched' if str(before).casefold().strip() == str(after).casefold().strip() else 'difference'
        results[field] = {'state': state, 'stored': before, 'source_extraction': after}
    return results


def report_counts(source: str, records: list[dict]) -> dict:
    states = {field: Counter(record['checks'][field]['state'] for record in records if 'checks' in record)
              for field in FIELDS}
    return {'source': source, 'checked_at': datetime.now(UTC).isoformat(), **outcome_counts(records), 'fields': states}


def audit_source(source: str, output: Path, sample: Path = SAMPLE, *, details: Path | None = None) -> None:
    if source == "encheres_publiques":
        # Refuse before reading the sample or opening the read-only DB session;
        # the source access gate belongs to the fetch boundary, not the sample.
        require_encheres_publiques_access(load_settings())
    targets = [row for row in json.loads(sample.read_text()) if row['source_name'] == source]
    if not targets:
        raise ValueError('Source outside the frozen sample')
    settings = load_settings()
    # Fail closed: this connection cannot write even if future audit code changes.
    with connect(str(settings['supabase_db_url'])) as db:
        db.execute('set transaction read only')
        with db.cursor(row_factory=dict_row) as cursor:
            cursor.execute('select * from public.auction_sales where id=any(%s::uuid[])', ([row['id'] for row in targets],))
            stored = {str(row['id']): row for row in cursor.fetchall()}
    clients = {}
    records = [{**target, 'status': 'unverified', 'reason': 'not_attempted'} for target in targets]
    def save_report():
        write_json(output, report_counts(source, records))
        if details is None:
            return
        write_json(details, {'source': source, 'sample_file': sample.name, 'checked_at': datetime.now(UTC).isoformat(), 'scope':
            'Frozen sample; read-only source fetch and comparison. PDF evidence is stored provenance, not independently revalidated here.',
            'rows': records})
    save_report()
    for target, record in zip(targets, records, strict=True):
        record.update(checked_at=datetime.now(UTC).isoformat(), reason='verification_in_progress_or_interrupted')
        save_report()
        row = stored.get(target['id'])
        if row is None:
            # Retention evidence must be checked separately.
            record['reason'] = 'not_in_current_catalogue'
            save_report()
            continue
        record['stored_status'] = row.get('status')
        payload = row.get('raw_payload') or {}
        record['known_conflicts'] = payload.get('source_conflicts') or []
        record['procedure_issues'] = (row.get('sale_procedure') or {}).get('verification', {}).get('issues', [])
        record['document_evidence'] = {key: payload.get(key) for key in
            ('document_analysis', 'surface_extraction', 'land_surface_extraction', 'starting_price_extraction')}
        record['documents'] = row.get('documents') or []
        try:
            endpoint, body, raw = fetch_public_detail(source, target['source_url'], settings, clients)
            extracted = normalize_sale({**raw, 'source_name': source, 'source_url': target['source_url']}).to_storage_dict()
            record.update(status='review_required', endpoint=endpoint,
                response_sha256=hashlib.sha256(body.encode()).hexdigest(),
                source_text=str(raw.get('raw_text') or raw.get('description') or '')[:30000],
                source_lots=raw.get('source_lots'), source_documents=raw.get('documents'),
                checks=compare_fields(row, extracted))
            record.pop('reason', None)
        except Exception as exc:
            record.update(reason=error_code(exc), error=str(exc)[:1200])
        save_report()
    print(json.dumps(report_counts(source, records)))


@public_log
def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source', required=True)
    parser.add_argument('--sample', type=Path, default=SAMPLE)
    args = parse_audit_args(parser, argv)
    audit_source(args.source, args.output, args.sample, details=args.details)
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
