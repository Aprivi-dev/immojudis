"""Manual, read-only inventory audit: no database, documents, or LLM calls."""
from __future__ import annotations

import argparse
import hashlib
import importlib
import inspect
import json
import os
import time
from collections import Counter
from collections.abc import Sequence
from contextlib import ExitStack
from datetime import UTC, datetime
from pathlib import Path
from unittest.mock import patch
from urllib.parse import urljoin

import httpx

from src import source_withdrawal
from src.catalogue_proof import canonical, certify_catalogue, public_page_proof, record_id
from src.config import load_settings, require_encheres_publiques_access
from src.public_log import public_log
from src.source_audit_report import error_code, parse_audit_args, write_json
from src.sources.agrasc_urls import classify_agrasc_operator_url
from src.sources.cloud_transport import relay_url
from src.sources.common import parse_html

SOURCES = ('avoventes', 'licitor', 'vench', 'info_encheres', 'encheres_publiques',
           'petites_affiches', 'cessions_etat', 'agrasc', 'encheres_immobilieres', 'notaires')


def _derive_catalogue_exclusions(source: str, proofs: list[dict]) -> dict[str, str]:
    """Derive only safe source-specific exclusions from traced public URLs.

    The audit recalculates its certificate independently from the collector's
    coverage output.  In particular, an AGRASC seller catalogue can be visible
    to the public-card proof while the source parser intentionally emits no
    property row for it.  Keep that URL handled without trusting a collector
    supplied exclusion list.
    """
    if source != "agrasc":
        return {}
    public_urls = {
        canonical(str(url))
        for proof in proofs
        for url in proof.get("public_urls", [])
        if url
    }
    return {
        url: "operator_seller_catalogue_without_listing_identity"
        for url in sorted(public_urls)
        if classify_agrasc_operator_url(url) == "agorastore_seller"
    }


def page_evidence(body: str, url: str) -> dict:
    try:
        data = json.loads(body)
    except ValueError:
        data = None
    if isinstance(data, dict) and 'nbTotalAnnonces' in data:
        return {'kind': 'api', 'advertised_total': data.get('nbTotalAnnonces'),
                'advertised_pages': data.get('nbPages'), 'page': data.get('page'),
                'raw_rows': len(data.get('annonceResumeDto') or [])}
    soup = parse_html(body, 'html.parser')
    pagination = []
    for a in soup.select('a[href]'):
        href = str(a['href'])
        if ('next' in (a.get('rel') or []) or any(marker in href for marker in ('?page=', '&page=', '?p=', '&p=', 'snr=', 'debut_', '/page/'))):
            pagination.append(urljoin(url, href))
    return {'kind': 'html', 'pagination_links': sorted(set(pagination)),
            'title': soup.title.get_text(' ', strip=True) if soup.title else None,
            'body_text_preview': soup.get_text(' ', strip=True)[:300]}


#: Repris tels quels du détail : nombres, booléens et codes fixes du code.
PUBLIC_REPORT_KEYS = ('source', 'utc', 'audit_status', 'fatal_error', 'inventory_certified', 'error_count',
                      'budgets', 'budget_exhausted', 'duration_seconds', 'listings_emitted', 'unique_listing_urls',
                      'details_skipped', 'location_details_requested')
#: Listes d'une partition dont seul le nombre d'éléments est publié.
PARTITION_LISTS = ('omitted_urls', 'extra_urls', 'unhandled_urls', 'excluded_urls', 'missing_page_indices')
PARTITION_NUMBERS = ('public_unique_urls', 'parsed_unique_urls', 'outside_scope_count', 'unlinked_public_card_count')


def report_counts(report: dict) -> dict:
    """Le bilan public ; les partitions sont additionnées, sans leur nom, qui peut venir d'une adresse lue."""
    partitions = report['certificate']['partitions']
    requests = report['requests']
    return {
        **{key: report[key] for key in PUBLIC_REPORT_KEYS},
        'requests': len(requests),
        'http_statuses': Counter(str(entry['status']) for entry in requests if 'status' in entry),
        'request_errors': Counter(entry['error_code'] for entry in requests if 'error_code' in entry),
        'partitions': {
            'count': len(partitions),
            'certified': sum(partition['certified'] for partition in partitions),
            **{key: sum(partition[key] for partition in partitions) for key in PARTITION_NUMBERS},
            **{key: sum(len(partition[key]) for partition in partitions) for key in PARTITION_LISTS},
            'reasons': Counter(reason for partition in partitions for reason in partition['reasons']),
        },
    }


def run_audit(source: str, output: Path, *, details: Path | None = None, max_pages: int = 100,
              max_requests: int = 300, max_seconds: int = 600, resolve_missing_locations: bool = False) -> None:
    if source not in SOURCES or not 1 <= max_pages <= 150 or not 1 <= max_requests <= 500 or not 1 <= max_seconds <= 900:
        raise ValueError('Invalid source or audit budget')
    # Source retirée du catalogue : aucun audit réseau. L'audit ne lit la base que si SUPABASE_DB_URL est
    # fourni (identifiants effacés plus bas) : sans lui, l'état par défaut (aucune source retirée) s'applique.
    source_withdrawal.require_source_active(source, load_settings().get('supabase_db_url'))
    if source == "encheres_publiques":
        # Guard before importing the collector or installing the audit send
        # hook, so an unauthorized audit cannot reach the provider at all.
        require_encheres_publiques_access(load_settings())
    # Configuration is read after clearing credentials. No enrichment runner is imported.
    for key in ('SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'SUPABASE_DB_URL', 'REPLICATE_API_TOKEN'):
        os.environ[key] = ''
    os.environ.update(LLM_ENABLED='false', TARGET_DEPARTMENTS='all', REQUEST_TIMEOUT_SECONDS='30')
    module = importlib.import_module('src.sources.' + source)
    collector = getattr(module, 'scrape_' + source + '_aquitaine_result')
    started = time.monotonic()
    trace: list[dict] = []
    proofs: list[dict] = []
    parsed: dict[str, set[str]] = {}
    parsed_records: dict[str, set[str]] = {}
    skipped_details = 0
    location_details = 0
    in_detail = False
    original_detail = getattr(module, "_enrich_sale_from_detail", None)
    budget_exhausted = False
    original_send = httpx.Client.send

    def send(client, request, **kwargs):
        nonlocal budget_exhausted
        # The outer request represents the source response. Counting the inner
        # relay request too duplicates pages and assigns them a Supabase URL.
        if str(request.url) == relay_url():
            return original_send(client, request, **kwargs)
        if len(trace) >= max_requests or time.monotonic() - started >= max_seconds:
            budget_exhausted = True
            raise RuntimeError('AUDIT_BUDGET_EXHAUSTED')
        entry = {'url': str(request.url), 'method': request.method}
        trace.append(entry)
        try:
            response = original_send(client, request, **kwargs)
            entry['status'] = response.status_code
            entry['response_headers'] = {key: response.headers[key] for key in
                                         ('server', 'cf-mitigated', 'content-type', 'retry-after', 'x-sb-edge-region') if key in response.headers}
            if response.status_code in {401, 403, 429} and not kwargs.get('stream'):
                block = parse_html(response.text, 'html.parser')
                entry['refusal_title'] = block.title.get_text(' ', strip=True) if block.title else None
                entry['refusal_text'] = block.get_text(' ', strip=True)[:350]
            if not kwargs.get('stream'):
                entry['sha256'] = hashlib.sha256(response.content).hexdigest()
                entry['bytes'] = len(response.content)
                if response.status_code == 200 and not request.url.path.endswith('/robots.txt') and not in_detail:
                    evidence_html = response.text
                    if source == 'avoventes':
                        evidence_html = module.compact_avoventes_catalogue_html(evidence_html)
                        entry['evidence_html_chars'] = len(evidence_html)
                    entry['evidence'] = page_evidence(evidence_html, str(request.url))
                    proof = public_page_proof(source, evidence_html, str(request.url))
                    entry['catalogue_proof'] = proof
                    proofs.append(proof)
            return response
        except Exception as exc:
            entry.update(error_code=error_code(exc), error=str(exc)[:250])
            raise

    def skip_detail(*args, **kwargs):
        nonlocal skipped_details, location_details, in_detail
        if resolve_missing_locations and source == 'avoventes' and len(args) > 1 and not args[1].get('department'):
            location_details += 1
            in_detail = True
            try:
                return original_detail(*args, **kwargs)
            finally:
                in_detail = False
        skipped_details += 1
        return True

    def observe_parser(original):
        def wrapper(*args, **kwargs):
            rows = original(*args, **kwargs)
            if proofs:
                partition = proofs[-1]['partition']
                parsed.setdefault(partition, set()).update(canonical(str(r['source_url'])) for r in rows if r.get('source_url'))
                parsed_records.setdefault(partition, set()).update(
                    record_id(str(r['source_url']), lot['raw_text']) for r in rows
                    for lot in r.get('source_lots', []) if r.get('source_url') and lot.get('raw_text'))
            return rows
        return wrapper

    result = None
    fatal = None
    with ExitStack() as stack:
        stack.enter_context(patch.object(httpx.Client, 'send', send))
        for name in ('_enrich_sale_from_detail', 'enrich_agrasc_operator'):
            if hasattr(module, name):
                stack.enter_context(patch.object(module, name, skip_detail))
        parser_names = {
            'avoventes': 'parse_avoventes_html', 'licitor': 'parse_licitor_list_sales',
            'vench': 'parse_vench_list_html', 'info_encheres': 'parse_info_encheres_list_html',
            'agrasc': 'parse_agrasc_html', 'petites_affiches': 'parse_petites_affiches_html',
            'cessions_etat': 'parse_cessions_etat_html', 'encheres_immobilieres': 'parse_encheres_immobilieres_html',
        }
        if source in parser_names:
            name = parser_names[source]
            stack.enter_context(patch.object(module, name, observe_parser(getattr(module, name))))
        arguments = {'max_pages': max_pages} if 'max_pages' in inspect.signature(collector).parameters else {}
        if source == 'licitor':
            arguments['fetch_details'] = False
        try:
            result = collector(**arguments)
        except Exception as exc:
            fatal = exc
    sales = result.sales if result else []
    coverage = result.coverage if result else {}
    errors = result.errors if result else [str(fatal)[:500]]
    exclusions = _derive_catalogue_exclusions(source, proofs)
    certificate = certify_catalogue(source, proofs, parsed,
                                    {canonical(str(s['source_url'])) for s in sales},
                                    errors, budget_exhausted, coverage, parsed_records,
                                    exclusions=exclusions)
    report = {
        'certificate': certificate,
        'parser_record_ids': {key: sorted(value) for key, value in parsed_records.items()},
        'source': source, 'utc': datetime.now(UTC).isoformat(),
        'scope': 'national configured inventory; listing pages and optional missing-location details; no DB, PDF or AI',
        'location_details_requested': location_details,
        'budgets': {'pages_per_partition': max_pages, 'requests': max_requests, 'seconds': max_seconds},
        'budget_exhausted': budget_exhausted, 'duration_seconds': round(time.monotonic() - started, 2),
        'listings_emitted': len(sales), 'unique_listing_urls': len({s.get('source_url') for s in sales}),
        'details_skipped': skipped_details, 'coverage': coverage,
        'audit_status': 'budget_exhausted' if budget_exhausted else 'source_error' if errors else 'inspected',
        'fatal_error': error_code(fatal) if fatal else None,
        'inventory_certified': certificate['all_discovered_announcements_emitted'],
        'error_count': len(errors), 'errors': errors[:20], 'requests': trace,
        'inventory': [{'url': s.get('source_url'), 'external_id': s.get('external_id'),
                       'department': s.get('department'), 'sale_date': s.get('sale_date'),
                       'status': s.get('status'), 'source_sale_schedule': s.get('source_sale_schedule')} for s in sales],
    }
    counts = report_counts(report)
    write_json(output, counts)
    if details is not None:
        write_json(details, report)
    print(json.dumps(counts))


@public_log
def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source', choices=SOURCES, required=True)
    parser.add_argument('--resolve-missing-locations', action='store_true')
    parser.add_argument('--max-pages', type=int, default=100)
    parser.add_argument('--max-requests', type=int, default=300)
    parser.add_argument('--max-seconds', type=int, default=600)
    args = parse_audit_args(parser, argv)
    try:
        run_audit(args.source, args.output, details=args.details, max_pages=args.max_pages,
                  max_requests=args.max_requests, max_seconds=args.max_seconds,
                  resolve_missing_locations=args.resolve_missing_locations)
    except source_withdrawal.SourceWithdrawn as exc:
        print(f'Audit ignoré : {exc}')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
