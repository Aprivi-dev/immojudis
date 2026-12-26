import os

import pytest
from fake_publication import inside_publication
from sale_table_columns import MODEL_COLUMN_TYPES, add_model_columns

from src import base_reads
from src.normalize import normalize_sale
from src.publication_identity import (
    _in_page_order,
    ensure_room_bedroom_consistency,
    merge_revision,
    resolve_publication_identities,
)
from src.reviewed_aliases import registry_from_rows
from src.storage.supabase_client import _postgres_connect


@pytest.fixture(autouse=True)
def isolate_reviewed_alias_registry(monkeypatch):
    monkeypatch.setattr("src.publication_identity.load_reviewed_aliases", lambda _connection: registry_from_rows([]))


def sale(url, price=100000, checked='2026-09-12T10:00:00+00:00'):
    result = normalize_sale({'source_name': 'licitor', 'source_url': url,
        'address': '12 rue Victor Hugo', 'postal_code': '33000', 'city': 'Bordeaux',
        'starting_price_eur': price, 'sale_date': '2026-10-01T10:00:00+00:00'})
    result.raw_payload['source_checks'] = {url: {'checked_at': checked}}
    return result


def test_old_checkpoint_cannot_regress_newer_source_price():
    current = sale('https://example.test/a', 200000, '2026-09-12T12:00:00Z')
    old = sale('https://example.test/a', 100000, '2026-09-12T11:00:00+00:00')
    result = merge_revision(current, old)
    assert result.starting_price_eur == 200000
    assert result.raw_payload['source_checks'] == current.raw_payload['source_checks']


def test_same_url_cross_source_keeps_canonical_source_and_source_evidence():
    existing = sale('https://example.test/shared')
    existing.source_name = 'agrasc'
    existing.primary_source = 'agrasc'
    existing.raw_payload['source_checks']['https://example.test/shared']['source_name'] = 'agrasc'
    incoming = sale('https://example.test/shared', price=125000, checked='2026-09-12T12:00:00Z')
    incoming.source_name = 'notaires'
    incoming.raw_payload['source_checks']['https://example.test/shared']['source_name'] = 'notaires'

    result = merge_revision(existing, incoming)

    assert result.source_name == 'agrasc'
    assert result.primary_source == 'agrasc'
    assert result.starting_price_eur == 125000
    assert {row.get('source_name') for row in result.observations} == {'agrasc', 'notaires'}
    assert result.raw_payload['source_checks']['https://example.test/shared']['checked_at'] == '2026-09-12T12:00:00Z'
    assert result.raw_payload['source_checks_by_source']['agrasc']['https://example.test/shared']['source_name'] == 'agrasc'
    assert result.raw_payload['source_checks_by_source']['notaires']['https://example.test/shared']['checked_at'] == '2026-09-12T12:00:00Z'


def test_a_cross_source_merge_reads_the_partial_rights_again():
    existing = sale('https://example.test/rights')
    existing.source_name = existing.primary_source = 'agrasc'
    existing.description = "Une maison et la moitié indivise d'une cour"
    existing.raw_payload['property_rights'] = {'kinds': ['undivided_share'], 'evidence': []}
    incoming = sale('https://example.test/other', checked='2026-09-12T12:00:00Z')

    result = merge_revision(existing, incoming)

    assert 'property_rights' not in result.raw_payload


def test_same_url_cross_source_keeps_newer_canonical_check_when_incoming_is_old():
    existing = sale('https://example.test/shared-old', checked='2026-09-12T13:00:00Z')
    existing.source_name = 'agrasc'
    existing.raw_payload['source_checks']['https://example.test/shared-old']['source_name'] = 'agrasc'
    incoming = sale('https://example.test/shared-old', checked='2026-09-12T12:00:00Z')
    incoming.raw_payload['source_checks']['https://example.test/shared-old']['checked_at'] = '2026-09-12T12:00:00Z'
    incoming.source_name = 'notaires'
    incoming.raw_payload['source_checks']['https://example.test/shared-old']['source_name'] = 'notaires'

    result = merge_revision(existing, incoming)

    assert result.raw_payload['source_checks']['https://example.test/shared-old']['source_name'] == 'agrasc'
    assert result.raw_payload['source_checks_by_source']['notaires']['https://example.test/shared-old']['source_name'] == 'notaires'


def test_cross_source_operational_revision_preserves_facts():
    existing = sale('https://example.test/canonical-operational')
    existing.raw_payload.update(
        llm_display_description='Ancienne synthèse suffisamment longue pour être remplacée.',
        llm_fact_extraction={'rooms_count': 3, 'display_description': 'Ancien texte'},
        llm_fact_coverage={'complete': True},
        investment_analysis={'price': 100000},
    )
    incoming = sale(
        'https://example.test/secondary-operational',
        price=125000,
        checked='2026-09-12T12:00:00Z',
    )
    incoming.source_name = 'notaires'
    incoming.raw_payload.update(
        source_content_changed=True,
        source_operational_changed=True,
        source_content_change_reason='source_operational_changed',
    )

    result = merge_revision(existing, incoming)

    assert result.raw_payload['source_content_changed'] is True
    assert result.raw_payload['source_operational_changed'] is True
    assert result.raw_payload['source_content_change_reason'] == 'source_operational_changed'
    assert 'superseded_analysis' not in result.raw_payload
    assert result.raw_payload['llm_fact_extraction']['rooms_count'] == 3
    assert result.raw_payload['llm_fact_extraction']['display_description'] is None
    assert result.raw_payload['llm_fact_extraction']['summary'] is None
    assert result.raw_payload['llm_fact_extraction']['investor_notes'] is None
    assert result.raw_payload['llm_fact_coverage'] == {'complete': True}
    assert 'llm_display_description' not in result.raw_payload


def test_cross_source_operational_revision_does_not_certify_unknown_pending_flag():
    existing = sale('https://example.test/canonical-unknown')
    existing.raw_payload.update(
        source_content_changed=True,
        llm_fact_extraction={'rooms_count': 3},
    )
    incoming = sale(
        'https://example.test/secondary-unknown',
        checked='2026-09-12T12:00:00Z',
    )
    incoming.source_name = 'notaires'
    incoming.raw_payload.update(
        source_content_changed=True,
        source_operational_changed=True,
        source_content_change_reason='source_operational_changed',
    )

    result = merge_revision(existing, incoming)

    assert result.raw_payload['source_operational_changed'] is True
    assert result.raw_payload['source_content_change_reason'] != 'source_operational_changed'
    assert 'llm_fact_extraction' not in result.raw_payload


def test_source_detail_revision_keeps_documentary_invalidation_through_write_and_enqueue(monkeypatch):
    from copy import deepcopy

    from src import sale_finalization, source_detail
    from src.freshness import record_source_checks
    from src.normalize import normalize_sale
    from src.storage import supabase_client as storage

    source_url = 'https://example.test/documentary-pending'
    base = {
        'source_name': 'avoventes',
        'source_url': source_url,
        'raw_text': 'Appartement documenté à Bordeaux.',
        'address': '12 rue Victor Hugo',
        'postal_code': '33000',
        'city': 'Bordeaux',
        'starting_price_eur': 100000,
        'sale_date': '2099-11-01',
        'status': 'upcoming',
        'documents': [{'label': 'Cahier des conditions de vente', 'url': 'https://example.test/ccv.pdf'}],
    }
    record_source_checks([base], {})
    base.pop('source_content_changed', None)
    base.pop('source_content_change_reason', None)
    base.pop('source_operational_changed', None)
    base.pop('llm_display_status', None)
    existing = normalize_sale(base)
    existing.raw_payload.update(
        source_content_changed=True,
        source_content_change_reason='source_content_changed',
        llm_display_status='pending',
    )

    monkeypatch.setattr(sale_finalization, 'finalize_sale_for_app', lambda sale, **kwargs: None)
    revised = source_detail.prepare_source_revision(existing, {
        **base,
        'starting_price_eur': 90000,
    })

    assert revised.starting_price_eur == 90000
    assert revised.raw_payload['source_content_changed'] is True
    assert revised.raw_payload['source_operational_changed'] is True
    assert revised.raw_payload['source_content_change_reason'] == 'source_content_changed'

    events = []
    monkeypatch.setattr(storage, 'tribunal_reference_rows', lambda _: [])
    inside_publication(
        monkeypatch,
        on_write=lambda table, rows, _conflict: (
            events.append(('write', deepcopy(rows[0]['raw_payload']))) if table == 'auction_sales' else None
        ),
    )
    monkeypatch.setattr(storage, '_write_fact_claims_postgres', lambda *args, **kwargs: 0)
    monkeypatch.setattr(storage, '_sync_normalized_sale_tables', lambda *args, **kwargs: None)
    monkeypatch.setattr(storage, '_upsert_asset_tables', lambda *args, **kwargs: None)
    monkeypatch.setattr(
        storage,
        '_enqueue_due_enrichment',
        lambda rows, *_args: events.append(('enqueue', deepcopy(rows[0].raw_payload)),),
    )

    assert storage._write_sale_revisions([revised], refresh_last_seen=False) == 1
    assert [kind for kind, _payload in events] == ['write', 'enqueue']
    for _kind, payload in events:
        assert payload['source_content_changed'] is True
        assert payload['source_operational_changed'] is True
        assert payload['source_content_change_reason'] == 'source_content_changed'
        assert payload['llm_display_status'] == 'pending'


def test_source_detail_operational_revision_of_a_sale_without_documents_is_settled_at_write(monkeypatch):
    from copy import deepcopy

    from src import sale_finalization, source_detail
    from src.config import load_settings
    from src.freshness import record_source_checks
    from src.normalize import normalize_sale
    from src.storage import supabase_client as storage

    settings = load_settings()
    source_url = 'https://example.test/operational-revision'
    base = {
        'source_name': 'avoventes',
        'source_url': source_url,
        'raw_text': 'Appartement de trois pièces à Bordeaux.',
        'address': '12 rue Victor Hugo',
        'postal_code': '33000',
        'city': 'Bordeaux',
        'property_type': 'apartment',
        'starting_price_eur': 100000,
        'sale_date': '2099-11-01',
        'status': 'upcoming',
        'documents': [],
    }
    record_source_checks([base], {})
    base.pop('source_content_changed', None)
    base.pop('source_content_change_reason', None)
    base.pop('source_operational_changed', None)
    base.pop('llm_display_status', None)
    existing = normalize_sale(base)
    existing.raw_payload.update(
        llm_display_description='Synthèse courante fondée sur les informations vérifiées du dossier. ' * 3,
        llm_fact_extraction={'rooms_count': 3, 'display_description': 'Ancien texte'},
        llm_fact_coverage={'complete': True},
        llm_fact_input_key='proof',
        document_facts_version='current',
        investment_analysis={'price': 100000},
        llm_display_status='accepted',
        llm_prompt_version=settings['llm_prompt_version'],
    )

    monkeypatch.setattr(sale_finalization, 'finalize_sale_for_app', lambda sale, **kwargs: None)
    revised = source_detail.prepare_source_revision(existing, {
        **base,
        'starting_price_eur': 90000,
    })

    assert revised.raw_payload['source_operational_changed'] is True
    assert revised.raw_payload['source_content_change_reason'] == 'source_operational_changed'
    assert 'superseded_analysis' not in revised.raw_payload
    assert 'llm_display_description' not in revised.raw_payload

    events = []
    monkeypatch.setattr(storage, 'tribunal_reference_rows', lambda _: [])
    inside_publication(
        monkeypatch,
        on_write=lambda table, rows, _conflict: (
            events.append(('write', deepcopy(rows[0]['raw_payload']))) if table == 'auction_sales' else None
        ),
    )
    monkeypatch.setattr(storage, '_write_fact_claims_postgres', lambda *args, **kwargs: 0)
    monkeypatch.setattr(storage, '_sync_normalized_sale_tables', lambda *args, **kwargs: None)
    monkeypatch.setattr(storage, '_upsert_asset_tables', lambda *args, **kwargs: None)
    monkeypatch.setattr(
        storage,
        '_enqueue_due_enrichment',
        lambda rows, *_args: events.append(('enqueue', deepcopy(rows[0].raw_payload)),),
    )

    assert storage._write_sale_revisions([revised], refresh_last_seen=False) == 1
    assert [kind for kind, _payload in events] == ['write', 'enqueue']
    for _kind, payload in events:
        assert 'llm_display_origin' not in payload
        assert 'llm_display_description' not in payload
        assert 'source_content_changed' not in payload
        assert 'source_operational_changed' not in payload
        assert payload['llm_fact_coverage'] == {'complete': True}


def test_same_source_refresh_can_remove_a_fact_from_the_source():
    existing = sale('https://example.test/revision')
    existing.address = '12 rue Victor Hugo'
    incoming = sale('https://example.test/revision', checked='2026-09-12T12:00:00Z')
    incoming.address = None

    result = merge_revision(existing, incoming)

    assert result.address is None


def test_same_source_refresh_replaces_stale_embedded_observation():
    existing = sale('https://example.test/observation')
    existing.observations = [{
        'source_name': 'licitor',
        'source_url': existing.source_url,
        'external_id': 'lot-1',
        'raw_payload': {'title': 'old'},
    }]
    incoming = sale(existing.source_url, checked='2026-09-12T12:00:00Z')
    incoming.observations = [{
        'source_name': 'licitor',
        'source_url': existing.source_url,
        'external_id': 'lot-1',
        'raw_payload': {'title': 'new'},
    }]

    result = merge_revision(existing, incoming)

    [observation] = result.observations
    # Les faits lus sur la page accompagnent la vente brute.
    assert observation.pop('reading')['facts']['title'] == 'new'
    assert observation == incoming.observations[0]


def test_room_bedroom_merge_conflict_is_null_and_recorded():
    existing = sale('https://example.test/rooms')
    existing.rooms_count = 3
    existing.bedrooms_count = 2
    incoming = sale('https://example.test/rooms', checked='2026-09-12T12:00:00Z')
    incoming.rooms_count = 3
    incoming.bedrooms_count = 4

    result = merge_revision(existing, incoming)

    assert result.rooms_count is None
    assert result.bedrooms_count is None
    assert 'rooms_bedrooms_conflict' in result.quality_flags
    evidence = result.raw_payload['rooms_bedrooms_conflict_evidence']
    assert evidence['rooms_count'] == 3
    assert evidence['bedrooms_count'] == 4
    assert any(item['bedrooms_count'] == 2 for item in evidence['source_values'])


def test_room_bedroom_consistency_clears_invalid_direct_sale():
    invalid = sale('https://example.test/direct-rooms')
    invalid.rooms_count = 3
    invalid.bedrooms_count = 4

    ensure_room_bedroom_consistency(invalid)

    assert invalid.rooms_count is None
    assert invalid.bedrooms_count is None
    assert invalid.raw_payload['source_conflicts'][0]['code'] == 'rooms_below_bedrooms'


def test_room_bedroom_consistency_clears_rooms_when_they_equal_bedrooms():
    """05/11/2026 : Avoventes « 3 pièces 3 chambres » ; le PV décrit une pièce à vivre et trois chambres."""
    invalid = sale('https://example.test/equal-rooms')
    invalid.rooms_count = 3
    invalid.bedrooms_count = 3

    ensure_room_bedroom_consistency(invalid)

    assert invalid.rooms_count is None
    assert invalid.bedrooms_count == 3
    assert 'rooms_bedrooms_conflict' in invalid.quality_flags
    assert invalid.raw_payload['source_conflicts'][0]['code'] == 'rooms_equal_bedrooms'


def test_room_bedroom_consistency_keeps_a_one_room_one_bedroom_dwelling_and_valid_counts():
    for rooms, bedrooms in ((1, 1), (4, 3), (2, 0)):
        valid = sale(f'https://example.test/valid-{rooms}-{bedrooms}')
        valid.rooms_count = rooms
        valid.bedrooms_count = bedrooms

        ensure_room_bedroom_consistency(valid)

        assert (valid.rooms_count, valid.bedrooms_count) == (rooms, bedrooms)
        assert 'rooms_bedrooms_conflict' not in valid.quality_flags


def test_targeted_alias_publication_reuses_existing_identity_under_lock():
    url = os.getenv('PIPELINE_TEST_DB_URL')
    if not url:
        pytest.skip('Requires disposable PostgreSQL')
    with _postgres_connect(url) as db:
        try:
            db.execute("""create table auction_sales(id uuid default gen_random_uuid(),source_url text primary key,
                source_urls jsonb,source_name text,postal_code text,content_hash text,
                address text,city text,starting_price_eur numeric,sale_date timestamptz,raw_payload jsonb default '{}')""")
            add_model_columns(db)
            original_id = db.execute("""insert into auction_sales(source_url,source_urls,source_name,postal_code,address,city,starting_price_eur,sale_date)
                values ('https://example.test/canonical','["https://example.test/alias"]','avoventes','33000',
                '12 rue Victor Hugo','Bordeaux',100000,'2026-10-01T10:00:00+00:00') returning id""").fetchone()[0]
            alias = sale('https://example.test/alias', 120000)
            result = resolve_publication_identities(db, [alias])
            assert len(result) == 1
            assert result[0].source_url == 'https://example.test/canonical'
            assert result[0].id == str(original_id)
            assert result[0].starting_price_eur == 120000
            assert result[0].raw_payload['source_conflicts'][0]['selected_source'] == 'https://example.test/alias'
            # A newly discovered URL for the same precise property uses that row too.
            fresh = sale('https://example.test/new-alias')
            assert resolve_publication_identities(db, [fresh])[0].source_url == 'https://example.test/canonical'
        finally:
            db.rollback()


def test_checkpoint_stream_publishes_first_batch_before_source_finishes(monkeypatch):
    from src import source_checkpoint

    monkeypatch.setattr(source_checkpoint, '_context', lambda: None)
    published = []
    source_checkpoint.configure_publisher(lambda rows: published.append(rows))
    try:
        rows = source_checkpoint.CheckpointSales()
        for index in range(25):
            rows.append({'source_url': f'https://example.test/{index}'})
        assert len(published) == 1 and len(published[0]) == 25
        rows.append({'source_url': 'https://example.test/last'})
        assert len(published) == 1
        source_checkpoint.flush_publications()
        assert [len(batch) for batch in published] == [25, 1]
    finally:
        source_checkpoint.configure_publisher()


def test_alias_does_not_replace_primary_source_external_identity():
    primary = sale('https://example.test/primary')
    primary.external_id = 'primary-123'
    alias = sale('https://example.test/alias')
    alias.external_id = 'alias-456'
    result = merge_revision(primary, alias)
    assert result.external_id == 'primary-123'
    assert 'https://example.test/alias' in result.source_urls


def test_ambiguous_alias_is_set_aside_alone_and_the_published_rows_stay_visible():
    url = os.getenv('PIPELINE_TEST_DB_URL')
    if not url:
        pytest.skip('Requires disposable PostgreSQL')
    with _postgres_connect(url) as db:
        try:
            db.execute("""create table auction_sales(id uuid default gen_random_uuid(),source_url text primary key,
                source_urls jsonb,source_name text,postal_code text,content_hash text,
                address text,city text,starting_price_eur numeric,raw_payload jsonb default '{}',
                status text default 'active',quality_flags jsonb default '[]',updated_at timestamptz)""")
            add_model_columns(db)
            db.execute("""insert into auction_sales(source_url,source_urls,source_name,postal_code,address,city)
                values ('https://example.test/a','["https://example.test/alias"]','licitor','33000',
                        '12 rue Victor Hugo','Bordeaux'),
                       ('https://example.test/b','["https://example.test/alias"]','avoventes','33000',
                        '12 rue Victor Hugo','Bordeaux')""")
            incoming = sale('https://example.test/alias')
            unrelated = sale('https://example.test/unrelated')
            unrelated.address = '42 rue Pasteur'
            result = resolve_publication_identities(db, [incoming, unrelated])
            assert [row.source_url for row in result] == [unrelated.source_url]
            assert incoming.status == 'quarantined'
            assert db.execute("select count(*) from auction_sales where status='quarantined'").fetchone()[0] == 0
            assert db.execute("select count(*) from auction_sales").fetchone()[0] == 2
        finally:
            db.rollback()


def test_a_new_listing_joins_the_same_sale_while_two_stored_rows_are_left_as_they_are():
    url = os.getenv('PIPELINE_TEST_DB_URL')
    if not url:
        pytest.skip('Requires disposable PostgreSQL')

    def listing(source, page, city):
        return normalize_sale({'source_name': source, 'source_url': f'https://example.test/{page}',
            'address': '3 rue Haute, 11990 Montréal', 'postal_code': '11990', 'city': city,
            'starting_price_eur': 9000, 'sale_date': '2027-01-05T08:30:00+00:00'})

    with _postgres_connect(url) as db:
        try:
            db.execute("""create table auction_sales(id uuid default gen_random_uuid(),source_url text primary key,
                source_urls jsonb,source_name text,postal_code text,content_hash text,
                address text,city text,starting_price_eur numeric,sale_date timestamptz,raw_payload jsonb default '{}',
                status text default 'upcoming',quality_flags jsonb default '[]',updated_at timestamptz)""")
            add_model_columns(db)
            store = """insert into auction_sales(source_url,source_urls,source_name,postal_code,address,city,
                starting_price_eur,sale_date) values (%s,'[]',%s,'11990','3 rue Haute, 11990 Montréal',%s,9000,
                '2027-01-05T08:30:00Z')"""
            db.execute(store, ('https://example.test/stored', 'licitor', 'Montréal'))
            joined, = resolve_publication_identities(db, [listing('info_encheres', 'new', 'Montreal')])
            assert joined.source_url == 'https://example.test/stored'
            assert joined.source_urls == ['https://example.test/new', 'https://example.test/stored']

            # Déjà enregistrées à part : la collecte ne réunit ni ne supprime, c'est le travail du balayage manuel.
            db.execute(store, ('https://example.test/twin', 'info_encheres', 'Montreal'))
            apart, = resolve_publication_identities(db, [listing('info_encheres', 'twin', 'Montreal')])
            assert apart.source_url == 'https://example.test/twin'
            assert db.execute("select count(*) from auction_sales").fetchone()[0] == 2
        finally:
            db.rollback()


def test_legacy_alias_cannot_merge_different_numbered_addresses():
    from src.publication_identity import conflicting_identity

    original = sale('https://example.test/a')
    alias = sale('https://example.test/b')
    alias.address = '42 rue Pasteur'
    assert conflicting_identity(original, alias)
    alias.address = original.address
    assert not conflicting_identity(original, alias)
    alias.raw_payload['lot_number'] = '2'
    original.raw_payload['lot_number'] = '1'
    assert conflicting_identity(original, alias)


@pytest.mark.parametrize('address', ['94250 Gentilly', '10 000 €', None])
def test_same_city_date_price_without_precise_address_is_not_identity(address):
    from src.dedupe import merge_duplicate_sales

    first = sale('https://example.test/lot-1')
    second = sale('https://example.test/lot-2')
    first.address = second.address = address
    first.city = second.city = 'Gentilly'
    first.postal_code = second.postal_code = '94250'
    second.source_name = 'vench'
    assert len(merge_duplicate_sales([first, second])) == 2


def test_monetary_address_is_reserved_without_rejecting_the_listing():
    result = normalize_sale({'source_name': 'encheres_immobilieres', 'source_url': 'https://example.test/asset',
        'address': '10 000 €', 'city': 'Nice', 'starting_price_eur': 10000})
    assert result.address is None
    assert result.city == 'Nice'
    assert 'address_unverified' in result.quality_flags
    assert result.raw_payload['invalid_address_evidence']['value'] == '10 000 €'


def test_hectares_are_not_lost_when_reading_cadastral_area():
    from src.asset_normalization import normalize_asset_features
    result = normalize_sale({'source_name':'vench','source_url':'https://example.test/land',
        'property_type':'land','description':'Propriété cadastrée BE 429 pour une surface de 01 ha 00 a 30 ca.'})
    normalize_asset_features(result)
    assert result.land_surface_m2 == 10030


def test_several_parcel_areas_do_not_become_one_uncertain_total():
    from src.asset_normalization import normalize_asset_features
    result = normalize_sale({'source_name':'licitor','source_url':'https://example.test/land',
        'property_type':'land','description':'Section AO 91 pour 5a 71ca ; AO 95 pour 10a 5ca ; jardin AO 88 pour 5a 62ca.'})
    normalize_asset_features(result)
    assert result.land_surface_m2 is None
    assert 'parcel_surface_scope_unverified' in result.quality_flags


def test_different_sale_lots_are_explicitly_reserved():
    result = normalize_sale({'source_name':'avoventes','source_url':'https://example.test/lots',
        'title':'Appartement / local commercial (vente en 2 lots)',
        'description':'PREMIER LOT DE VENTE : surface loi Carrez totale de 51,82 m². SECOND LOT DE VENTE : superficie loi Carrez de 42,90 m².'})
    assert 'multi_lot_sale' in result.quality_flags
    assert str(result.carrez_surface_m2) == '51.82'


def test_notarial_opening_is_not_an_expiration_deadline():
    import json
    from datetime import UTC, datetime

    from src.admission import is_expired, retention_deadline
    from src.sources.notaires import parse_notaires_json

    payload = {'annonceResumeDto':[{'annonceId':1,'typeTransaction':'VNI',
        'urlDetailAnnonceFr':'https://example.test/1','dateDebutEncheres':'2026-09-10T10:00:00Z',
        'dateFinEncheres':'2026-09-15T10:00:00Z'}]}
    raw = parse_notaires_json(json.dumps(payload))[0]
    sale = normalize_sale(raw)
    assert sale.sale_date == datetime(2026,9,15,10,tzinfo=UTC)
    assert not is_expired(sale,datetime(2026,9,12,12,tzinfo=UTC))
    assert is_expired(sale,datetime(2026,9,16,11,tzinfo=UTC))
    payload['annonceResumeDto'][0].pop('dateFinEncheres')
    incomplete = normalize_sale(parse_notaires_json(json.dumps(payload))[0])
    assert retention_deadline(incomplete) is None


def test_verified_closing_clears_only_its_temporary_reservation():
    before = sale('https://example.test/online')
    before.raw_payload['source_conflicts'] = [
        {'code':'closing_time_unverified','field':'sale_date','selected_source':before.source_url},
        {'field':'carrez_surface_m2','selected_source':before.source_url}]
    incoming = sale(before.source_url,checked='2026-09-12T12:00:00Z')
    incoming.raw_payload['source_sale_schedule'] = {'opens_at':'2026-09-14T10:00:00Z','closes_at':'2026-09-15T10:00:00Z'}
    result = merge_revision(before,incoming)
    assert result.raw_payload['source_conflicts'] == [{'field':'carrez_surface_m2','selected_source':before.source_url}]


# --- Registre des pièces, étape PA : liste de colonnes explicite et garde d'écho -------------------------------------------

LOCKED_ID = '99900000-1000-4000-8000-000000000001'


class _Rows:
    def __init__(self, rows):
        self._rows = rows

    def fetchall(self):
        return self._rows


class _RecordingConnection:
    """Base simulée d'une seule ligne : garde les requêtes et rend la ligne telle qu'elle est à chaque lecture."""

    def __init__(self, row):
        self.row = row
        self.statements = []

    def execute(self, statement, params=None):
        self.statements.append(statement)
        if 'for no key update' in statement:
            return _Rows([(self.row['id'],)])
        if 'select to_jsonb(s)' in statement:
            return _Rows([(dict(self.row),)])
        return _Rows([])


def _stored_row(url, **values):
    return {'id': LOCKED_ID, 'source_name': 'licitor', 'source_url': url, 'source_urls': [url],
            'address': '12 rue Victor Hugo', 'postal_code': '33000', 'city': 'Bordeaux',
            'starting_price_eur': 100000, 'sale_date': '2026-10-01T10:00:00+00:00',
            'surface_m2': None, 'app_surface_m2': None, 'app_surface_kind': None, 'surface_source': None,
            'surface_confidence': None, 'land_surface_m2': None, 'rooms_count': None, 'occupancy_status': None,
            'visit_dates': [], 'raw_payload': {}, **values}


def _locked(url, rooms):
    """La ligne verrouillée, après deux lectures qui montrent que la base a bougé (3 pièces lues, puis ``rooms``)."""
    base_reads.note(_stored_row(url, rooms_count=3))
    base_reads.note_locked(_stored_row(url, rooms_count=rooms))
    existing = sale(url)
    existing.id = LOCKED_ID
    existing.rooms_count = rooms
    return existing


def test_locked_rows_are_read_by_a_column_list_that_is_exactly_the_model():
    from src.models import AuctionSale
    from src.publication_identity import LOCKED_SALE_SELECT

    columns = LOCKED_SALE_SELECT.split(',')
    assert len(columns) == len(set(columns))
    assert set(columns) == {name for name, field in AuctionSale.model_fields.items() if not field.exclude}
    # Les tables minimales des tests PostgreSQL portent les mêmes colonnes.
    assert set(MODEL_COLUMN_TYPES) == set(columns)


def test_the_locked_read_names_its_columns_and_never_asks_for_the_whole_row():
    from src.publication_identity import LOCKED_SALE_SELECT

    url = 'https://example.test/explicit-columns'
    connection = _RecordingConnection(_stored_row(url))
    resolve_publication_identities(connection, [sale(url)])

    reads = [statement for statement in connection.statements if 'select to_jsonb(s)' in statement]
    assert len(reads) == 1
    flattened = ' '.join(reads[0].split())
    assert f'select {LOCKED_SALE_SELECT} from public.auction_sales where id=any(%s::uuid[])' in flattened
    assert '*' not in flattened
    assert 'from public.auction_sales s' not in flattened
    assert 'held_fields' not in flattened


def test_a_column_outside_the_model_never_leaves_the_database():
    url = os.getenv('PIPELINE_TEST_DB_URL')
    if not url:
        pytest.skip('Requires disposable PostgreSQL')

    class Recording:
        def __init__(self, db):
            self.db = db
            self.rows = []

        def execute(self, statement, params=None):
            result = self.db.execute(statement, params)
            if isinstance(statement, str) and 'select to_jsonb(s)' in statement:
                fetched = result.fetchall()
                self.rows.extend(row[0] for row in fetched)
                return _Rows(fetched)
            return result

    with _postgres_connect(url) as db:
        try:
            db.execute("""create table auction_sales(id uuid default gen_random_uuid(),source_url text primary key,
                held_fields jsonb, internal_note text)""")
            add_model_columns(db)
            db.execute("""insert into auction_sales(source_url,source_urls,source_name,postal_code,address,city,
                starting_price_eur,sale_date,held_fields,internal_note)
                values ('https://example.test/internal','["https://example.test/internal"]','licitor','33000',
                '12 rue Victor Hugo','Bordeaux',100000,'2026-10-01T10:00:00+00:00',
                '{"property.rooms_count":{"value":3}}','ne sort pas')""")
            recording = Recording(db)
            result = resolve_publication_identities(recording, [sale('https://example.test/internal', 120000)])
            assert len(result) == 1 and result[0].starting_price_eur == 120000
            assert len(recording.rows) == 1
            assert set(recording.rows[0]) == set(MODEL_COLUMN_TYPES)
            assert 'held_fields' not in recording.rows[0] and 'internal_note' not in recording.rows[0]
        finally:
            db.rollback()


def test_same_source_revision_does_not_write_back_a_value_read_before_the_base_moved():
    url = 'https://example.test/echo-same-source'
    existing = _locked(url, rooms=4)
    incoming = sale(url, checked='2026-09-12T12:00:00+00:00')
    incoming.rooms_count = 3  # recopiée de la ligne lue avant le changement

    result = merge_revision(existing, incoming)

    assert result.rooms_count == 4
    assert incoming.rooms_count == 3  # l'entrant de l'appelant n'est pas modifié
    assert base_reads.suppressed_count() == 1


def test_same_source_revision_still_replaces_when_the_base_did_not_move():
    """Sans mouvement de la base, un rafraîchissement de la même source remplace comme avant."""
    url = 'https://example.test/no-move'
    base_reads.note(_stored_row(url, rooms_count=3))
    base_reads.note_locked(_stored_row(url, rooms_count=3))
    existing = sale(url)
    existing.id = LOCKED_ID
    existing.rooms_count = 3
    incoming = sale(url, checked='2026-09-12T12:00:00+00:00')
    incoming.rooms_count = None  # la source ne donne plus le nombre de pièces

    assert merge_revision(existing, incoming).rooms_count is None
    incoming.rooms_count = 3
    assert merge_revision(existing, incoming).rooms_count == 3
    assert base_reads.suppressed_count() == 0


@pytest.mark.parametrize('incoming_url', ['https://example.test/echo-other-url', 'https://example.test/echo-canonical'])
def test_cross_source_stale_value_neither_refills_a_released_column_nor_records_a_conflict(incoming_url):
    """Les deux branches entre sources : autre URL, ou même URL lue par un autre collecteur."""
    existing = _locked('https://example.test/echo-canonical', rooms=None)
    incoming = sale(incoming_url, checked='2026-09-12T12:00:00+00:00')
    incoming.source_name = 'avoventes'
    incoming.rooms_count = 3

    result = merge_revision(existing, incoming)

    assert result.rooms_count is None
    assert not [c for c in result.raw_payload.get('source_conflicts', []) if c.get('field') == 'rooms_count']


@pytest.mark.parametrize('incoming_url', ['https://example.test/echo-other-url', 'https://example.test/echo-canonical'])
def test_cross_source_stale_value_is_not_opposed_to_the_value_that_replaced_it(incoming_url):
    existing = _locked('https://example.test/echo-canonical', rooms=4)
    incoming = sale(incoming_url, checked='2026-09-12T12:00:00+00:00')
    incoming.source_name = 'avoventes'
    incoming.rooms_count = 3

    result = merge_revision(existing, incoming)

    assert result.rooms_count == 4
    assert not [c for c in result.raw_payload.get('source_conflicts', []) if c.get('field') == 'rooms_count']


def test_cross_source_merge_is_unchanged_when_nothing_was_read_from_the_base():
    """Témoin : sans lecture mémorisée, la fusion entre sources remplit la colonne vide et inscrit le désaccord."""
    existing = sale('https://example.test/witness')
    existing.id = LOCKED_ID
    incoming = sale('https://example.test/witness-other', checked='2026-09-12T12:00:00+00:00')
    incoming.source_name = 'avoventes'
    incoming.rooms_count = 3
    assert merge_revision(existing, incoming).rooms_count == 3

    existing.rooms_count = 4
    result = merge_revision(existing, incoming)
    assert [c['field'] for c in result.raw_payload['source_conflicts']] == ['rooms_count']


def test_rows_read_under_the_lock_are_remembered_for_the_next_write_of_the_run():
    url = 'https://example.test/locked-rows-noted'
    connection = _RecordingConnection(_stored_row(url, rooms_count=3))
    incoming = sale(url, checked='2026-09-12T12:00:00+00:00')
    incoming.rooms_count = 3
    assert resolve_publication_identities(connection, [incoming])[0].rooms_count == 3

    connection.row['rooms_count'] = 4  # un autre écrivain change la ligne avant l'écriture suivante du passage
    again = sale(url, checked='2026-09-12T13:00:00+00:00')
    again.rooms_count = 3

    assert resolve_publication_identities(connection, [again])[0].rooms_count == 4
    assert again.rooms_count == 4  # la vente de l'appelant suit la ligne résolue
    assert base_reads.suppressed_count() == 1


@pytest.mark.parametrize(
    ("value", "page", "keys"),
    [
        ({"a": 1, "bb": 2, "ccc": 3}, {"ccc": 0, "a": 0, "bb": 0}, ["ccc", "a", "bb"]),
        ({"a": 1, "bb": 2, "seulement_en_base": 3}, {"seulement_sur_la_page": 0, "bb": 0, "a": 0},
         ["bb", "a", "seulement_en_base"]),
        ({"a": 1, "bb": 2}, None, ["a", "bb"]),
        ({"a": 1, "bb": 2}, ["bb", "a"], ["a", "bb"]),
    ],
)
def test_the_page_gives_the_key_order_and_nothing_else(value, page, keys):
    ordered = _in_page_order(value, page)
    assert ordered == value
    assert list(ordered) == keys


def test_the_page_key_order_reaches_nested_values():
    value = {"liste": [{"a": 1, "bb": 2}, {"a": 3, "bb": 4}], "autre": [{"a": 1, "bb": 2}]}
    page = {"autre": [{"bb": 0, "a": 0}, {}], "liste": [{"bb": 0, "a": 0}, "texte"]}
    ordered = _in_page_order(value, page)
    assert ordered == value
    assert [list(item) for item in ordered["liste"]] == [["bb", "a"], ["a", "bb"]]
    # Listes de longueurs différentes : rien ne dit quel élément correspond à quel autre.
    assert list(ordered["autre"][0]) == ["a", "bb"]
