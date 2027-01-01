import json

import pytest

from src import source_detail
from src.config import EncheresPubliquesAccessNotAuthorized

SETTINGS = {'user_agent': 'Immojudis source verification', 'request_delay_seconds': 1.5}


@pytest.mark.parametrize('scenario', ['current', 'reclaimed', 'expired_lease', 'newer_revision', 'deleted', 'write_failure', 'reused_attempt'])
def test_source_publication_checks_lease_version_and_atomicity(monkeypatch, scenario):
    import os
    from contextlib import contextmanager
    from datetime import timedelta

    from src.models import AuctionSale
    from src.storage import supabase_client as storage

    url = os.getenv('PIPELINE_TEST_DB_URL')
    if not url:
        pytest.skip('Requires disposable PostgreSQL')
    with storage._postgres_connect(url) as db:
        try:
            db.execute('create table auction_sales(source_url text primary key,updated_at timestamptz default now(),status text)')
            db.execute('''create table auction_enrichment_jobs(id text primary key,source_url text,job_type text,
              status text,attempt_count int,locked_at timestamptz,last_error text,completed_at timestamptz,updated_at timestamptz,next_attempt_at timestamptz)''')
            version = db.execute("insert into auction_sales values('existing',now(),'upcoming') returning updated_at").fetchone()[0]
            db.execute("insert into auction_enrichment_jobs(id,source_url,job_type,status,attempt_count,locked_at) values('job','existing','source_detail','running',1,now())")
            sale = AuctionSale.model_construct(source_url='existing',updated_at=version,status='past')
            lease = version
            if scenario == 'reused_attempt':
                db.execute("update auction_enrichment_jobs set locked_at=now()+interval '1 second'")
            elif scenario == 'reclaimed':
                db.execute("update auction_enrichment_jobs set attempt_count=2")
            elif scenario == 'expired_lease':
                lease = version - timedelta(minutes=31)
                db.execute("update auction_enrichment_jobs set locked_at=now()-interval '31 minutes'")
            elif scenario == 'newer_revision':
                sale.updated_at = version - timedelta(seconds=1)
            elif scenario == 'deleted':
                db.execute('delete from auction_sales')

            @contextmanager
            def connect(_):
                with db.transaction():
                    yield db

            writes = []

            def write(sales, *, refresh_last_seen):
                assert refresh_last_seen is False
                assert storage._PUBLICATION_CONNECTION.get() is db
                writes.append(sales[0].source_url)
                db.execute("update auction_sales set status='past'")
                if scenario == 'write_failure':
                    raise RuntimeError('child table failed')
                return 1

            monkeypatch.setattr(storage, '_postgres_connect', connect)
            monkeypatch.setattr(storage, '_write_sale_revisions', write)
            if scenario == 'write_failure':
                with pytest.raises(RuntimeError, match='child table failed'):
                    source_detail.publish_source_revision(sale, {'id':'job','attempt_count':1,'locked_at':lease}, {'supabase_db_url':url})
                assert db.execute('select status from auction_sales').fetchone()[0] == 'upcoming'
                assert db.execute('select status from auction_enrichment_jobs').fetchone()[0] == 'running'
            else:
                assert source_detail.publish_source_revision(sale, {'id':'job','attempt_count':1,'locked_at':lease}, {'supabase_db_url':url}) is (scenario == 'current')
                assert writes == (['existing'] if scenario == 'current' else [])
                expected = 'completed' if scenario == 'current' else 'cancelled' if scenario == 'deleted' else 'queued' if scenario == 'newer_revision' else 'running'
                assert db.execute('select status from auction_enrichment_jobs').fetchone()[0] == expected
                if scenario == 'newer_revision':
                    assert db.execute('select attempt_count,next_attempt_at<=now()+interval \'5 minutes\' from auction_enrichment_jobs').fetchone() == (0,True)
            assert storage._PUBLICATION_CONNECTION.get() is None
        finally:
            db.rollback()


def test_detail_uses_existing_licitor_parser_after_robots_check(monkeypatch):
    requests = []

    class Client:
        def __init__(self, **kwargs):
            pass

        def get(self, url):
            requests.append(url)
            if url.endswith('/robots.txt'):
                return 'User-agent: *\nAllow: /'
            return '<h1>Une maison</h1><p>jeudi 10 septembre 2026 à 14h</p><p>Vente non requise</p>'

    monkeypatch.setattr(source_detail, 'PoliteHttpClient', Client)
    url = 'https://www.licitor.com/annonce/109001.html'
    endpoint, body, raw = source_detail.fetch_public_detail('licitor', url, SETTINGS, {})
    assert requests == ['https://www.licitor.com/robots.txt', url]
    assert endpoint == raw['source_url'] == url
    assert raw['status'] == 'withdrawn'
    assert 'Vente non requise' in body


def test_a_reread_page_waits_the_configured_delay(monkeypatch):
    built = []

    class Client:
        def __init__(self, **kwargs):
            built.append(kwargs['delay_seconds'])

        def get(self, url):
            return 'User-agent: *\nAllow: /' if url.endswith('/robots.txt') else '<h1>Une maison</h1><p>jeudi 10 septembre 2026 à 14h</p>'

    monkeypatch.setattr(source_detail, 'PoliteHttpClient', Client)
    settings = {**SETTINGS, 'request_delay_seconds': 4.5}
    source_detail.fetch_public_detail('licitor', 'https://www.licitor.com/annonce/109001.html', settings, {})

    assert built == [4.5]


@pytest.mark.parametrize('source', ['licitor','notaires'])
def test_detail_rejects_other_origin_before_any_request(monkeypatch, source):
    monkeypatch.setattr(source_detail, 'PoliteHttpClient', lambda **kwargs: pytest.fail('Unexpected HTTP client'))
    with pytest.raises(ValueError, match='Unsupported source endpoint'):
        source_detail.fetch_public_detail(source, 'https://example.test/annonce/1', SETTINGS, {})


def test_encheres_publiques_detail_refuses_before_import_or_http(monkeypatch):
    monkeypatch.setattr(source_detail, 'PoliteHttpClient', lambda **kwargs: pytest.fail('Unexpected HTTP client'))
    with pytest.raises(EncheresPubliquesAccessNotAuthorized):
        source_detail.fetch_public_detail(
            'encheres_publiques',
            'https://www.encheres-publiques.com/encheres/immobilier/lot_1',
            SETTINGS,
            {},
        )


@pytest.mark.parametrize('body,should_succeed', [('{}',False), ('{"id":2}',False), ('{"id":1,"typeTransaction":"VAE","vae":{"descriptions":[{"langue":"fr","descCourte":"Appartement"}]}}',True)])
@pytest.mark.parametrize('origin', ['https://www.immobilier.notaires.fr','https://www.immo-interactif.fr'])
def test_notarial_detail_keeps_requested_identity_and_rejects_empty_payload(monkeypatch, body, should_succeed, origin):
    class Client:
        def __init__(self, **kwargs):
            pass

        def get(self, url):
            return body

    monkeypatch.setattr(source_detail, 'PoliteHttpClient', Client)
    url = origin + '/fr/annonce-immo/1'
    if not should_succeed:
        with pytest.raises(ValueError):
            source_detail.fetch_public_detail('notaires', url, SETTINGS, {})
    else:
        _, _, raw = source_detail.fetch_public_detail('notaires', url, SETTINGS, {})
        assert raw['source_url'] == url
        assert raw['source_name'] == 'notaires'


def test_trocadero_agrasc_detail_uses_the_static_operator_parser(monkeypatch):
    from src.sources.agrasc_operators import parse_trocadero_operator_detail

    requested = []
    url = 'https://lesnotairesdutrocadero.fr/appel_d_offre/domaine-dexception-antibes/'

    class Client:
        def __init__(self, **kwargs):
            pass

        def get(self, endpoint):
            requested.append(endpoint)
            return ('<main><h1>Domaine d’exception</h1><p>Bien situé à Antibes (06160), '
                    '41 avenue des Pins du Cap.</p></main>')

    monkeypatch.setattr(source_detail, 'PoliteHttpClient', Client)
    endpoint, _, raw = source_detail.fetch_public_detail('agrasc', url, SETTINGS, {})

    assert requested == [url]
    assert endpoint == url
    assert raw['source_url'] == url
    assert raw['source_name'] == 'agrasc'
    assert raw['city'] == 'Antibes'
    assert parse_trocadero_operator_detail('<main></main>', url) == {}


def test_agora_marketplace_product_follows_known_redirect_and_checks_product_id(monkeypatch):
    url = (
        'https://www.agorastore.fr/vente-occasion/immobilier/appartement/'
        'appartement-115-m-paris-75-407453.aspx'
    )
    observed = {}
    props = {
        'ficheProduitModel': {
            'productPageWrapper': {'productPageModel': {
                'product': {'id': 407453, 'realEstateInformation': {}},
                'descriptifs': [{'descriptifs': [
                    {'descriptifLibelle': 'Surface Carrez', 'value': '117,31 m²'},
                ]}],
                'documents': [], 'images': [],
            }},
            'saleState': {'productId': 407453},
        }
    }
    body = '<script>React.createElement(FicheProduitApp, ' + json.dumps(props) + ');</script>'

    class Client:
        def __init__(self, **kwargs):
            observed.update(kwargs)

        def get(self, endpoint):
            assert endpoint == url
            return body

    monkeypatch.setattr(source_detail, 'PoliteHttpClient', Client)
    endpoint, _, raw = source_detail.fetch_public_detail('agrasc', url, SETTINGS, {})

    assert endpoint == url
    assert observed['base_url'] == 'https://www.agorastore.fr'
    assert observed['allowed_redirect_origins'] == ('https://www.agorastore-immo.fr',)
    assert raw['external_id'] == '407453'
    assert raw['carrez_surface_m2'] == '117.31'


def test_agora_seller_catalogue_is_rejected_without_network_request(monkeypatch):
    monkeypatch.setattr(source_detail, 'PoliteHttpClient', lambda **kwargs: pytest.fail('Unexpected HTTP client'))
    with pytest.raises(ValueError, match='seller catalogue'):
        source_detail.fetch_public_detail(
            'agrasc',
            'https://www.agorastore.fr/ventes-occasions/vendeur/agrascimmo',
            SETTINGS,
            {},
        )


@pytest.mark.parametrize('detail_city,expected_mismatch', [('Cannes', False), ('Pineuilh', True)])
def test_petites_affiches_detail_refuses_redirected_other_property(monkeypatch, detail_city, expected_mismatch):
    from src.sources import petites_affiches

    legacy_url = (
        'https://www.petitesaffiches.fr/encheres-immobilieres/vente/immobiliere/'
        'judiciaire/une-cave-a-cannes-59033.html'
    )

    class Client:
        def __init__(self, **kwargs):
            pass

        def get(self, url):
            assert url == legacy_url
            return '<html></html>'

    monkeypatch.setattr(source_detail, 'PoliteHttpClient', Client)
    monkeypatch.setattr(
        petites_affiches,
        'parse_petites_affiches_detail_html',
        lambda body, url: {'title': 'Une cave', 'city': detail_city},
    )
    if expected_mismatch:
        with pytest.raises(ValueError, match='identity mismatch'):
            source_detail.fetch_public_detail('petites_affiches', legacy_url, SETTINGS, {})
    else:
        _, _, raw = source_detail.fetch_public_detail('petites_affiches', legacy_url, SETTINGS, {})
        assert raw['city'] == 'Cannes'


def test_robots_refusal_prevents_detail_request(monkeypatch):
    requests = []

    class Client:
        def __init__(self, **kwargs):
            pass

        def get(self, url):
            requests.append(url)
            assert url.endswith('/robots.txt')
            return 'User-agent: *\nDisallow: /annonce/'

    monkeypatch.setattr(source_detail, 'PoliteHttpClient', Client)
    with pytest.raises(ValueError, match='Robots access refused'):
        source_detail.fetch_public_detail('licitor', 'https://www.licitor.com/annonce/1', SETTINGS, {})
    assert len(requests) == 1


@pytest.mark.parametrize(
    ('robots', 'allowed'),
    [
        # Un groupe « bot » ne vise pas ImmojudisBot (le parseur propre à Licitor le croyait).
        ('User-agent: bot\nDisallow: /\n\nUser-agent: *\nDisallow: /private', True),
        # Le groupe d'ImmojudisBot, séparé de ses règles par une ligne vide, s'applique (RFC 9309).
        ('User-agent: ImmojudisBot\n\nDisallow: /annonce\n\nUser-agent: *\nAllow: /', False),
    ],
)
def test_the_licitor_detail_check_reads_robots_txt_like_the_client(monkeypatch, robots, allowed):
    requests = []

    class Client:
        def __init__(self, **kwargs):
            pass

        def get(self, url):
            requests.append(url)
            if url.endswith('/robots.txt'):
                return robots
            return '<h1>Une maison</h1><p>jeudi 10 septembre 2026 à 14h</p>'

    monkeypatch.setattr(source_detail, 'PoliteHttpClient', Client)
    url = 'https://www.licitor.com/annonce/109001.html'
    settings = {**SETTINGS, 'user_agent': 'ImmojudisBot/1.0 (+https://immojudis.com/contact)'}
    if allowed:
        source_detail.fetch_public_detail('licitor', url, settings, {})
        assert requests == ['https://www.licitor.com/robots.txt', url]
    else:
        with pytest.raises(ValueError, match='Robots access refused'):
            source_detail.fetch_public_detail('licitor', url, settings, {})
        assert requests == ['https://www.licitor.com/robots.txt']


def test_changed_detail_invalidates_analysis_and_preserves_catalogue_identity(monkeypatch):
    from datetime import UTC, datetime

    from src import sale_finalization
    from src.normalize import normalize_sale

    monkeypatch.setattr(sale_finalization, 'finalize_sale_for_app', lambda sale, **kwargs: None)
    existing = normalize_sale({'source_name': 'licitor', 'source_url': 'https://www.licitor.com/annonce/1',
                               'sale_date': '2099-01-01', 'starting_price_eur': 10000})
    existing.updated_at = datetime(2026, 9, 12, tzinfo=UTC)
    existing.raw_payload['qualification_previous_review'] = {'reason': 'retained proof'}
    existing.raw_payload['llm_display_description'] = 'Old analysis'
    revised = source_detail.prepare_source_revision(existing, {
        'source_name': 'licitor', 'source_url': existing.source_url, 'sale_date': '2099-01-01',
        'starting_price_eur': 20000, 'raw_text': 'New source facts'})
    assert revised.id == existing.id
    assert revised.updated_at == existing.updated_at
    assert revised.raw_payload['source_checks'][existing.source_url]['checked_at']
    assert not revised.raw_payload.get('llm_display_description')
    assert revised.raw_payload['source_content_changed'] is True
    assert revised.raw_payload['qualification_previous_review'] == {'reason': 'retained proof'}


def test_failed_detail_does_not_advance_freshness():
    from src.normalize import normalize_sale

    existing = normalize_sale({'source_name': 'licitor', 'source_url': 'https://www.licitor.com/annonce/1'})
    with pytest.raises(ValueError, match='not verified'):
        source_detail.prepare_source_revision(existing, {'source_url': existing.source_url, '_detail_fetch_failed': True})
    assert 'source_checks' not in existing.raw_payload


def test_unchanged_source_preserves_later_documentary_qualification(monkeypatch):
    from copy import deepcopy
    from decimal import Decimal

    from src import sale_finalization
    from src.freshness import record_source_checks
    from src.normalize import normalize_sale

    monkeypatch.setattr(sale_finalization, 'finalize_sale_for_app', lambda sale, **kwargs: None)
    raw = {'source_name':'licitor','source_url':'https://www.licitor.com/annonce/1',
           'raw_text':'Appartement 50 m²','starting_price_eur':10000,'habitable_surface_m2':50,
           'source_detail_status':'complete'}
    first = deepcopy(raw)
    record_source_checks([first], {})
    existing = normalize_sale(first)
    existing.habitable_surface_m2 = None
    existing.carrez_surface_m2 = Decimal('48')
    existing.quality_flags = ['surface_type_unverified']
    existing.raw_payload['qualification_surface'] = {'document':'PV','page':3,'carrez':48}
    existing.raw_payload['source_detail_status'] = 'failed'
    revised = source_detail.prepare_source_revision(existing, deepcopy(raw))
    assert revised.habitable_surface_m2 is None
    assert revised.carrez_surface_m2 == 48
    assert revised.quality_flags == ['surface_type_unverified']
    assert revised.raw_payload['qualification_surface']['page'] == 3
    assert revised.raw_payload['source_detail_status'] == 'complete'
    assert revised.raw_payload['source_checks'][existing.source_url]['detail_status'] == 'complete'
    assert revised.raw_payload['source_checks'][existing.source_url]['checked_at'] >= first['source_checks'][existing.source_url]['checked_at']


def test_unchanged_detail_still_brings_its_fuller_gallery(monkeypatch):
    """Immo-Interactif, 02/11/2026 : la carte n'a qu'une photo, la fiche en a 13 ; la relecture doit les garder."""
    from copy import deepcopy

    from src import sale_finalization
    from src.freshness import record_source_checks
    from src.normalize import normalize_sale

    monkeypatch.setattr(sale_finalization, 'finalize_sale_for_app', lambda sale, **kwargs: None)
    card_photo = 'https://media.immobilier.notaires.fr/inotr/media/1/83061/2092712/b5acb2f_VGA.jpg'
    gallery = [f'https://media.immobilier.notaires.fr/inotr/media/1/83061/2092712/p{n}_QXGA.jpg' for n in range(13)]
    raw = {'source_name': 'notaires', 'source_url': 'https://www.immo-interactif.fr/encheres-en-ligne/x/2092712',
           'raw_text': 'Local 120 m²', 'starting_price_eur': 90000, 'source_detail_status': 'complete',
           'raw_image_url': card_photo, 'source_images': [card_photo]}
    first = deepcopy(raw)
    record_source_checks([first], {})
    existing = normalize_sale(first)

    reread = {**deepcopy(raw), 'raw_image_url': gallery[0], 'source_images': gallery}
    revised = source_detail.prepare_source_revision(existing, reread)

    assert revised.raw_payload['source_images'] == gallery
    assert revised.raw_payload['raw_image_url'] == gallery[0]

    # A shorter re-read never shrinks the stored gallery.
    again = source_detail.prepare_source_revision(revised, {**deepcopy(raw)})
    assert again.raw_payload['source_images'] == gallery


def test_unchanged_detail_reads_the_partial_rights_again(monkeypatch):
    """Une mention posée par une ancienne règle disparaît à la relecture, même si la page n'a pas changé."""
    from copy import deepcopy

    from src import sale_finalization
    from src.freshness import record_source_checks
    from src.normalize import normalize_sale

    monkeypatch.setattr(sale_finalization, 'finalize_sale_for_app', lambda sale, **kwargs: None)
    raw = {'source_name': 'licitor', 'source_url': 'https://www.licitor.com/annonce/1', 'property_type': 'house',
           'description': "Une maison et la moitié indivise d'une cour", 'starting_price_eur': 10000,
           'source_detail_status': 'complete'}
    first = deepcopy(raw)
    record_source_checks([first], {})
    existing = normalize_sale(first)
    existing.raw_payload['property_rights'] = {'kinds': ['undivided_share'], 'evidence': []}

    revised = source_detail.prepare_source_revision(existing, deepcopy(raw))

    assert 'property_rights' not in revised.raw_payload


@pytest.mark.parametrize('change,expected', [({'status':'withdrawn'},'withdrawn'), ({'habitable_surface_m2':70},70)])
def test_structured_source_change_is_not_mistaken_for_unchanged_text(monkeypatch, change, expected):
    from copy import deepcopy

    from src import sale_finalization
    from src.freshness import record_source_checks
    from src.normalize import normalize_sale

    monkeypatch.setattr(sale_finalization, 'finalize_sale_for_app', lambda sale, **kwargs: None)
    raw = {'source_name':'licitor','source_url':'https://www.licitor.com/annonce/1',
           'raw_text':'Appartement','status':'upcoming','starting_price_eur':10000,'habitable_surface_m2':50}
    first = deepcopy(raw)
    record_source_checks([first], {})
    existing = normalize_sale(first)
    existing.raw_payload['llm_display_description'] = 'Previous analysis'
    revised = source_detail.prepare_source_revision(existing, {**raw,**change})
    field = next(iter(change))
    assert getattr(revised, field) == expected
    assert revised.raw_payload['source_content_changed'] is True
    assert not revised.raw_payload.get('llm_display_description')


def test_reused_url_for_different_lot_holds_existing_identity(monkeypatch):
    from src import sale_finalization
    from src.normalize import normalize_sale

    monkeypatch.setattr(sale_finalization, 'finalize_sale_for_app', lambda sale, **kwargs: None)
    existing = normalize_sale({'source_name': 'licitor', 'source_url': 'https://www.licitor.com/annonce/1',
                               'lot_number': '1', 'starting_price_eur': 10000})
    revised = source_detail.prepare_source_revision(existing, {
        'source_name': 'licitor', 'source_url': existing.source_url,
        'lot_number': '2', 'starting_price_eur': 80000})
    assert revised.status == 'quarantined'
    assert revised.starting_price_eur == existing.starting_price_eur
    assert revised.raw_payload['lot_number'] == '1'
    assert revised.raw_payload['publication_identity_conflict']['incoming_lot'] == '2'


_REGISTRY_URL = 'https://www.licitor.com/annonce/1'
_REGISTRY_CONTACT = {'email': 'maitre@exemple.test', 'name': 'Maître Exemple, Avocat', 'role': 'lawyer',
                     'source_name': '', 'source_url': _REGISTRY_URL}


def _registry_raw(**changes):
    return {'source_name': 'licitor', 'source_url': _REGISTRY_URL, 'raw_text': 'Appartement 50 m²',
            'status': 'upcoming', 'starting_price_eur': 10000, 'habitable_surface_m2': 50,
            'source_detail_status': 'complete', 'internal_contacts': [dict(_REGISTRY_CONTACT)], **changes}


def _registry_existing():
    """Vente telle que relue depuis la base : le registre interne n'y est jamais stocké."""
    from copy import deepcopy

    from src.freshness import record_source_checks
    from src.normalize import normalize_sale

    first = _registry_raw()
    record_source_checks([first], {})
    existing = normalize_sale(deepcopy(first))
    existing.internal_contacts = existing.internal_contact_readings = []
    return existing


def test_unchanged_detail_refreshes_the_registry(monkeypatch):
    """Détail inchangé : le registre est rafraîchi (les adresses décodées de la relecture sont conservées)."""
    from src import publication_identity, sale_finalization

    def no_merge(*args, **kwargs):
        raise AssertionError('un détail inchangé ne doit pas passer par la fusion')

    monkeypatch.setattr(sale_finalization, 'finalize_sale_for_app', lambda sale, **kwargs: None)
    monkeypatch.setattr(publication_identity, 'merge_revision', no_merge)
    existing = _registry_existing()
    revised = source_detail.prepare_source_revision(existing, _registry_raw())
    # Branche « inchangé » : la copie profonde de la ligne en base ne doit pas perdre les adresses.
    assert revised.internal_contacts == [_REGISTRY_CONTACT]
    assert [reading['emails'] for reading in revised.internal_contact_readings] == [[_REGISTRY_CONTACT['email']]]
    assert existing.internal_contacts == []


def test_changed_detail_refreshes_the_registry(monkeypatch):
    from src import sale_finalization

    monkeypatch.setattr(sale_finalization, 'finalize_sale_for_app', lambda sale, **kwargs: None)
    existing = _registry_existing()
    revised = source_detail.prepare_source_revision(existing, _registry_raw(habitable_surface_m2=70))
    assert revised.raw_payload['source_content_changed'] is True
    assert revised.internal_contacts == [_REGISTRY_CONTACT]


def test_detail_without_address_gives_an_empty_registry_refresh(monkeypatch):
    from src import sale_finalization

    monkeypatch.setattr(sale_finalization, 'finalize_sale_for_app', lambda sale, **kwargs: None)
    existing = _registry_existing()
    for changes in ({}, {'habitable_surface_m2': 70}):
        revised = source_detail.prepare_source_revision(existing, _registry_raw(internal_contacts=[], **changes))
        assert revised.internal_contacts == []
        assert [reading['emails'] for reading in revised.internal_contact_readings] == [[]]


def test_identity_conflict_does_not_write_the_registry(monkeypatch):
    from src import sale_finalization

    monkeypatch.setattr(sale_finalization, 'finalize_sale_for_app', lambda sale, **kwargs: None)
    existing = _registry_existing()
    existing.raw_payload['lot_number'] = '1'
    revised = source_detail.prepare_source_revision(existing, _registry_raw(lot_number='2'))
    assert revised.status == 'quarantined'
    assert revised.internal_contacts == [] == revised.internal_contact_readings


def test_robots_refusal_also_covers_a_redirected_licitor_detail(monkeypatch):
    """Vrai client de collecte sur un réseau simulé : une redirection vers un chemin interdit n'est pas suivie."""
    import httpx

    from src.sources import common

    requested = []

    def answer(request):
        requested.append(request.url.path)
        if request.url.path == '/robots.txt':
            return httpx.Response(200, text='User-agent: *\nDisallow: /prive/', headers={'content-type': 'text/plain'})
        return httpx.Response(302, headers={'location': '/prive/1'})

    real_client = httpx.Client
    monkeypatch.setattr(
        common.httpx, 'Client', lambda **kwargs: real_client(**{**kwargs, 'transport': httpx.MockTransport(answer)})
    )
    monkeypatch.setattr(common, '_source_task_sleep', lambda *args: None)

    with pytest.raises(RuntimeError, match='robots.txt does not allow'):
        source_detail.fetch_public_detail('licitor', 'https://www.licitor.com/annonce/1', SETTINGS, {})
    assert requested[-1] == '/annonce/1'
    assert '/prive/1' not in requested
