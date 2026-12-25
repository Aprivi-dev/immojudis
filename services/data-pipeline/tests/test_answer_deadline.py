"""Une base qui ne répond plus sans se déconnecter : l'attente est bornée, et l'état laissé en base est repris.

Le serveur muet accepte la connexion, laisse le noyau acquitter les sondes et ne rend jamais de résultat. Le relais
placé devant un vrai PostgreSQL se fige à un moment choisi (au milieu d'une transaction, ou une fois le ``COMMIT``
transmis) et ferme la session serveur quand le client part, comme un pooler.
"""

from __future__ import annotations

import os
import socket
import struct
import subprocess
import sys
import threading
import time
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from uuid import uuid4

import psycopg
import pytest
from psycopg.conninfo import conninfo_to_dict, make_conninfo
from psycopg.types.json import Jsonb

from src import autonomous_runner, source_traffic
from src.catalogue_lock import CATALOGUE_WRITER_LOCK_NAME, catalogue_writer_lock
from src.storage import answer_deadline, supabase_client
from src.storage.connection_guards import DatabaseCallTimeout
from tests.test_autonomy_postgres import create_source_presence, setup

PIPELINE_ROOT = Path(__file__).resolve().parents[1]
# Pris à l'import, avant la fixture automatique de conftest qui accorde le tour d'emblée.
REAL_TURN = source_traffic.source_traffic_turn
STATEMENT_TIMEOUT_MS = 1000
# Un mandataire fermé : un point d'entrée lancé ici ne joint aucun site (une source lit son robots.txt en démarrant).
NO_NETWORK = {name: value for key, value in (("HTTP_PROXY", "http://127.0.0.1:9"), ("HTTPS_PROXY", "http://127.0.0.1:9"),
                                             ("ALL_PROXY", "http://127.0.0.1:9"), ("NO_PROXY", ""))
              for name in (key, key.lower())}


def _startup(client: socket.socket) -> None:
    """Le début du protocole PostgreSQL : refus de TLS et de GSS, puis connexion acceptée sans mot de passe."""
    while True:
        length, code = struct.unpack("!ii", client.recv(8, socket.MSG_WAITALL))
        client.recv(length - 8, socket.MSG_WAITALL)
        if code == 196608:  # protocole 3.0 : la demande de connexion elle-même
            break
        client.sendall(b"N")
    client.sendall(b"R" + struct.pack("!ii", 8, 0) + b"Z" + struct.pack("!i", 5) + b"I")


@contextmanager
def silent_server() -> Iterator[str]:
    """URL d'un serveur qui accepte la connexion, lit tout et ne répond plus jamais."""

    def serve(client: socket.socket) -> None:
        with client:
            try:
                _startup(client)
                while client.recv(65536):
                    pass
            except (OSError, struct.error):
                pass

    with _listening(serve) as port:
        yield f"postgresql://postgres@127.0.0.1:{port}/postgres"


@contextmanager
def _listening(serve) -> Iterator[int]:
    listener = socket.create_server(("127.0.0.1", 0))

    def accept() -> None:
        while True:
            try:
                client, _ = listener.accept()
            except OSError:
                return
            threading.Thread(target=serve, args=(client,), daemon=True).start()

    threading.Thread(target=accept, daemon=True).start()
    try:
        yield listener.getsockname()[1]
    finally:
        listener.shutdown(socket.SHUT_RDWR)
        listener.close()


@contextmanager
def freezing_relay(url: str, trigger: bytes, *, forward: bool) -> Iterator[str]:
    """Relais vers ``url`` qui ne rend plus rien dès que le client envoie ``trigger`` (transmis si ``forward``)."""
    target = conninfo_to_dict(url)

    def serve(client: socket.socket) -> None:
        server = socket.create_connection((str(target["host"]), int(str(target["port"]))))
        frozen = threading.Event()

        def answers() -> None:
            try:
                while data := server.recv(65536):
                    if not frozen.is_set():
                        client.sendall(data)
            except OSError:
                pass

        threading.Thread(target=answers, daemon=True).start()
        with client, server:
            try:
                while data := client.recv(65536):
                    if frozen.is_set():
                        continue
                    if trigger in data:
                        frozen.set()
                        if not forward:
                            continue
                    server.sendall(data)
                server.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass

    with _listening(serve) as port:
        yield make_conninfo(url, host="127.0.0.1", port=port)


@pytest.fixture
def bounded(monkeypatch) -> None:
    """Ce processus borne ses réponses : une seconde côté serveur, une demi-seconde de marge."""
    monkeypatch.setattr(answer_deadline, "_bounded", True)
    monkeypatch.setattr(answer_deadline, "ANSWER_MARGIN_SECONDS", 0.5)


def connect(url: str):
    return supabase_client.connect(url, statement_timeout_ms=STATEMENT_TIMEOUT_MS, retry_delays=())


def _run_entry_point(module: str, *arguments: str, url: str, **env: str) -> subprocess.CompletedProcess[str]:
    """Le vrai point d'entrée, avec 1 s de limite au lieu de 150 (la limite serveur est celle de production)."""
    code = (
        "import runpy, sys; from src.storage import answer_deadline;"
        "answer_deadline.ANSWER_MARGIN_SECONDS = 1 - 120;"
        f"sys.argv[1:] = {list(arguments)!r}; runpy.run_module({module!r}, run_name='__main__', alter_sys=True)"
    )
    clean = {key: value for key, value in os.environ.items() if not key.startswith(("SUPABASE", "PIPELINE"))}
    return subprocess.run(
        [sys.executable, "-c", code], cwd=PIPELINE_ROOT, input="{}", capture_output=True, text=True,
        timeout=45,
        env={**clean, **NO_NETWORK, "SUPABASE_DB_URL": url, "SUPABASE_URL": "http://127.0.0.1:9",
             "SUPABASE_SERVICE_ROLE_KEY": "test", **env},
    )


def test_the_runner_ends_with_a_clear_code_and_names_the_blocked_step() -> None:
    with silent_server() as url:
        result = _run_entry_point("src.autonomous_runner", "--run-id", str(uuid4()), url=url)

    assert result.returncode == 124
    assert "::error title=Base de données sans réponse::" in result.stdout
    assert "collection_wait_budget" in result.stdout


@pytest.mark.parametrize(
    ("module", "arguments", "env", "code"),
    [
        ("src.main", (), {}, 1),
        # Budget déjà épuisé : la source essaie seulement de lire puis d'écrire sa reprise en base, et s'en passe.
        ("src.scrape_worker", ("petites_affiches",),
         {"PIPELINE_AUTONOMOUS_RUN_ID": str(uuid4()), "PETITES_AFFICHES_SOURCE_BUDGET_SECONDS": "0.001"}, 0),
        ("src.run_finalizer", (), {"PIPELINE_CURRENT_RUN_ID": str(uuid4())}, 1),
        # Une invalidation manquée ne fait jamais échouer la collecte.
        ("src.cache_invalidation", ("--flush",), {"SITE_URL": "http://127.0.0.1:9", "CRON_SECRET": "test"}, 0),
        ("src.pipeline_health", (), {}, 1),
        ("src.source_traffic", ("--wait-seconds", "1", "--", "false"), {}, 1),
        ("src.photo_mirror", ("--automatic",), {}, 1),
    ],
    ids=lambda value: value if isinstance(value, str) else "",
)
def test_the_collection_and_the_steps_that_follow_it_do_not_wait_for_ever_either(module, arguments, env, code) -> None:
    with silent_server() as url:
        result = _run_entry_point(module, *arguments, url=url, **env)

    assert result.returncode == code, result.stderr
    assert "DatabaseCallTimeout" in result.stdout + result.stderr


def test_a_blocked_withdrawal_ends_the_closing_writes_instead_of_blocking_each_next_one(bounded) -> None:
    from src.source_absence import withdraw_missing_sales

    with silent_server() as url, pytest.raises(DatabaseCallTimeout):
        withdraw_missing_sales(url, "licitor", connect=connect)


def test_a_process_that_did_not_ask_for_the_bound_keeps_the_plain_connection(monkeypatch) -> None:
    monkeypatch.setattr(answer_deadline, "_bounded", False)

    assert answer_deadline.connection_opener(psycopg.connect, 120_000) is psycopg.connect


def test_a_job_that_lifts_the_server_limit_is_not_bounded(bounded) -> None:
    assert answer_deadline.connection_opener(psycopg.connect, 0) is psycopg.connect


# --- PostgreSQL réel ------------------------------------------------------------------------------------------


@pytest.fixture
def database_url() -> str:
    url = os.getenv("PIPELINE_TEST_DB_URL")
    if not url:
        pytest.skip("Requires disposable PostgreSQL")
    host = str(conninfo_to_dict(url).get("host") or "").split(",", 1)[0]
    if host not in {"127.0.0.1", "localhost"}:
        pytest.fail(f"Refusing non-local test database: {host}")
    return url


@pytest.fixture
def collection(database_url) -> Iterator[tuple[str, str]]:
    """Base jetable : un inventaire complet de Licitor réussi, une vente présente et une vente absente."""
    name = f"answer_deadline_{uuid4().hex}"
    with psycopg.connect(database_url, autocommit=True) as root:
        existing_roles = {row[0] for row in root.execute("select rolname from pg_roles")}
        root.execute(f"create database {name}")
    url = make_conninfo(database_url, dbname=name)
    try:
        with psycopg.connect(url) as db:
            setup(db)
            create_source_presence(db)
            run_id = str(db.execute(
                "insert into auction_runs(source,status,started_at,finished_at,summary)"
                " values('licitor','succeeded',now(),now(),%s) returning id",
                (Jsonb({"scrape_coverage": {"licitor": {"coverage_complete": True, "listings_emitted": 1}}}),),
            ).fetchone()[0])
            db.execute("update auction_source_state set enabled=true,last_run_id=%s where source_name='licitor'", (run_id,))
            for path in ("present", "absent"):
                db.execute("insert into auction_sales(source_url,source_name) values(%s,'licitor')",
                           (f"https://example.test/{path}",))
            db.execute("""insert into auction_collection_items(run_id,source_name,source_url,canonical_source_url,
                    identity_hash,decision,evidence,discovered_at,updated_at)
                values(%s,'licitor','https://example.test/present','https://example.test/present','one','published','{}',now(),now())""",
                (run_id,))
        yield url, run_id
    finally:
        with psycopg.connect(database_url, autocommit=True) as root:
            root.execute(f"drop database {name} with (force)")
            # Communs à toutes les bases du serveur : ceux que ``setup`` a créés ici ne servent pas aux autres tests.
            for role in {"anon", "authenticated", "service_role"} - existing_roles:
                root.execute(f"drop role if exists {role}")


def _absences(url: str) -> list[tuple[str, int]]:
    with psycopg.connect(url) as db:
        return db.execute("""select s.source_url, p.absent_inventories
            from app_private.auction_sale_source_presence p join auction_sales s on s.id=p.sale_id
            order by s.source_url""").fetchall()


def _last_inventory(url: str) -> object:
    with psycopg.connect(url) as db:
        return db.execute(
            "select last_inventory_complete_at from auction_source_state where source_name='licitor'").fetchone()[0]


def _other_sessions(url: str) -> int:
    with psycopg.connect(url, autocommit=True) as db:
        for _ in range(50):
            count = db.execute("""select count(*) from pg_stat_activity
                where datname=current_database() and pid<>pg_backend_pid() and backend_type='client backend'""").fetchone()[0]
            if not count:
                return 0
            time.sleep(0.1)
        return count


COUNTED_ONCE = [("https://example.test/absent", 1), ("https://example.test/present", 0)]


def test_a_closing_write_frozen_in_the_middle_is_rolled_back_and_done_once_by_the_next_try(bounded, collection) -> None:
    url, run_id = collection
    with freezing_relay(url, b"update public.auction_source_state set", forward=True) as frozen:
        with pytest.raises(DatabaseCallTimeout):
            autonomous_runner.finish_source(frozen, run_id, connect=connect)

    assert _other_sessions(url) == 0  # plus aucune transaction ouverte, donc aucun verrou
    assert _absences(url) == []
    assert _last_inventory(url) is None

    autonomous_runner.finish_source(url, run_id, connect=connect)
    assert _absences(url) == COUNTED_ONCE
    assert _last_inventory(url) is not None


def test_a_commit_whose_answer_is_lost_is_kept_and_never_counted_twice(bounded, collection) -> None:
    url, run_id = collection
    with freezing_relay(url, b"COMMIT", forward=True) as frozen:
        with pytest.raises(DatabaseCallTimeout):
            autonomous_runner.finish_source(frozen, run_id, connect=connect)

    assert _other_sessions(url) == 0
    assert _absences(url) == COUNTED_ONCE
    first = _last_inventory(url)
    assert first is not None

    autonomous_runner.finish_source(url, run_id, connect=connect)
    assert _absences(url) == COUNTED_ONCE


def test_a_swallowed_cut_never_passes_for_a_committed_transaction(bounded, collection) -> None:
    """Sans la garde, psycopg sort du bloc en silence quand la connexion est déjà fermée."""
    url, _ = collection
    with freezing_relay(url, b"optional write", forward=False) as frozen:
        with pytest.raises(DatabaseCallTimeout):
            with connect(frozen) as db:
                db.execute("update auction_runs set status='failed'")
                try:
                    db.execute("select 1 /* optional write */")
                except Exception:  # noqa: BLE001 - une écriture facultative, comme dans le code
                    pass

    with psycopg.connect(url) as db:
        assert db.execute("select status from auction_runs").fetchone() == ("succeeded",)


def test_a_slow_but_answering_transaction_is_not_cut(bounded, database_url) -> None:
    started = time.monotonic()
    with connect(database_url) as db:
        for _ in range(3):
            assert db.execute("select 1 from pg_sleep(0.7)").fetchone() == (1,)
    assert time.monotonic() - started > 1.5  # plus long que la limite d'une seule réponse


def test_the_server_limit_still_speaks_first(bounded, database_url) -> None:
    with pytest.raises(psycopg.errors.QueryCanceled):
        with connect(database_url) as db:
            db.execute("select pg_sleep(5)")


def test_a_wanted_wait_is_longer_than_the_limit_of_an_answer(bounded, database_url) -> None:
    """L'unité d'enrichissement derrière une collecte, une collecte derrière un autre travail."""
    holder = psycopg.connect(database_url, autocommit=True)
    for key in (source_traffic.SOURCE_TRAFFIC_LOCK_NAME, CATALOGUE_WRITER_LOCK_NAME):
        holder.execute("select pg_advisory_lock(hashtextextended(%s, 0))", (key,))
    timer = threading.Timer(2.5, holder.close)
    timer.start()
    started = time.monotonic()
    try:
        with REAL_TURN(database_url, label="enrichment unit", wait_seconds=20, connect=connect) as turn:
            assert turn is True
            assert time.monotonic() - started >= 2.0
            with catalogue_writer_lock(database_url, wait_seconds=20, connect=connect):
                pass
    finally:
        timer.cancel()
        holder.close()


def test_a_frozen_lock_wait_ends_shortly_after_its_own_limit(bounded, database_url) -> None:
    started = time.monotonic()
    with freezing_relay(database_url, b"select pg_advisory_lock", forward=True) as frozen:
        with pytest.raises(DatabaseCallTimeout):
            with REAL_TURN(frozen, label="enrichment unit", wait_seconds=1, connect=connect):
                pytest.fail("the turn never came")
    assert time.monotonic() - started < 10

    with catalogue_writer_lock(database_url, wait_seconds=5, connect=connect):
        pass
