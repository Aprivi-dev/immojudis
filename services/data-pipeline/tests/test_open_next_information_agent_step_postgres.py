"""Ouverture du pilote de l'agent d'information par étapes (supabase/repairs/) : une seule par lancement, dans l'ordre."""

from __future__ import annotations

import subprocess

import psycopg
import pytest
from psycopg.conninfo import make_conninfo
from test_autonomy_postgres import migration
from test_chantier_f_repairs_sql import REPAIRS, repair_database  # noqa: F401 - la base jetable

OPEN_NEXT = REPAIRS / "20270105100100_open_next_information_agent_step.sql"
ADMIN = "00000000-0000-4000-8000-0000000000a1"
BUYERS, STATE, ORGANIZERS = "ventes débloquées ou suivies d'abord", "services de l'État", "organisateurs de vente"
NOTARIES, OFFICERS = "notaires", "commissaires de justice"
SEARCHED, REGISTRIES = "adresses retrouvées par recherche", "greffes des tribunaux"
STEPS = [BUYERS, STATE, ORGANIZERS, NOTARIES, OFFICERS, SEARCHED, REGISTRIES]
NOTHING = "aucune : rien à ouvrir"
ALL_TYPES = ["lawyer", "notary", "state_service", "judicial_officer", "sale_organizer", "court_registry"]
CLOSED_BY_PILOT = "réglage fermé par le pilote, à rouvrir à l'écran"


def _between(name, start, end):
    text = migration(name)
    return text[text.index(start) : text.index(end)]


@pytest.fixture
def db(repair_database):  # noqa: F811
    with psycopg.connect(repair_database, autocommit=True) as connection:
        connection.execute(f"""
            do $$ begin
              if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role; end if;
            end $$;
            create schema auth;
            create function auth.uid() returns uuid language sql as $$ select '{ADMIN}'::uuid $$;
            create function public.is_admin() returns boolean language sql as $$ select true $$;
            create table public.user_profiles (user_id uuid, user_role text);
            create function app_private.sync_operational_alert(text, text, text, jsonb, boolean, timestamptz)
              returns void language sql as $$ select $$;
        """)
        for part in (
            _between("20261110230000_information_agent_autopilot.sql", "-- 1. Réglages", "-- 5. RPC d'administration"),
            _between(
                "20270105002200_information_agent_queue_serves_gaps_and_buyers_first.sql",
                "alter table public.information_agent_autopilot_settings",
                "comment on column",
            ),
            migration("20270105002500_information_agent_autopilot_recipient_types.sql"),
            _between("20270105003000_information_agent_autopilot_technical_pause.sql", "-- 1. Réglages :", "-- 2. Journal --"),
        ):
            connection.execute(part)
        connection.execute("update public.information_agent_autopilot_settings set mode = 'live'")
        yield connection


@pytest.fixture
def searched(db):
    """La base une fois la colonne des adresses retrouvées ajoutée."""
    db.execute(
        "alter table public.information_agent_autopilot_settings"
        " add column allow_searched_addresses boolean not null default false"
    )


def _launch(db, *args):
    command = ["psql", "-X", "-q", "-At", "-v", "ON_ERROR_STOP=1", "-v", "VERBOSITY=sqlstate", *args, "-f", str(OPEN_NEXT)]
    # `dsn` tait le mot de passe.
    url = make_conninfo(db.info.dsn, password=db.info.password)
    return subprocess.run([*command, "-d", url], capture_output=True, text=True, check=False)


def _run(db, *, apply=None):
    """Rend l'état des étapes, (mode, prochaine étape, refus, dernière ouverture) et l'étape ouverte."""
    result = _launch(db, *(["-v", f"apply={apply}"] if apply is not None else []))
    assert result.returncode == 0, result.stderr
    assert result.stderr == ""
    lines = result.stdout.splitlines()
    # Le journal est public : rien d'autre que ces lignes, toutes connues d'avance.
    assert len(lines) == (10 if apply == 1 else 9)
    states = [line.split("|") for line in lines[:7]]
    assert [(int(position), label) for position, label, _ in states] == list(enumerate(STEPS, 1))
    return [state for _, _, state in states], lines[7].split("|"), lines[8] if apply == 1 else None


def _refused(db):
    result = _launch(db, "-v", "apply=1")
    assert result.returncode == 3 and result.stderr.strip().endswith("ERROR:  P0001")
    assert len(result.stdout.splitlines()) == 8
    return result.stdout.splitlines()[7].split("|")[2]


def _settings(db):
    return db.execute("select to_jsonb(s) from public.information_agent_autopilot_settings s").fetchone()[0]


def _events(db):
    return db.execute("select count(*) from public.information_agent_autopilot_events").fetchone()[0]


def _suspend(db, recipient_type):
    db.execute(
        "select public.suspend_information_agent_autopilot_recipient_type(array[%s], 'wrong_recipient')", (recipient_type,)
    )


def _decide(db, changes):
    db.execute(
        "select public.update_information_agent_autopilot_settings(%s::jsonb, 'Décision à l''écran')", (changes,)
    )


@pytest.mark.parametrize("apply", [None, 0])
def test_the_check_shows_the_state_and_writes_nothing(db, searched, apply):
    before = _settings(db)
    assert _run(db, apply=apply) == (["fermée"] * 7, ["live", BUYERS, "aucun", "aucune"], None)
    assert _settings(db) == before and _events(db) == 0


def test_each_launch_opens_the_next_step_only_until_nothing_is_left(db, searched):
    today = db.execute("select to_char(now() at time zone 'Europe/Paris', 'YYYY-MM-DD')").fetchone()[0]
    for index, step in enumerate(STEPS):
        assert _run(db, apply=1)[2] == step
        assert _events(db) == index + 1
        states, (_, following, refusal, last), _ = _run(db)
        assert states == ["ouverte"] * (index + 1) + ["fermée"] * (6 - index)
        assert (following, refusal, last) == ((STEPS + [NOTHING])[index + 1], "aucun", today)
    settings = _settings(db)
    assert settings["prioritise_buyer_sales"] and settings["allow_searched_addresses"]
    assert settings["autopilot_recipient_types"] == ALL_TYPES
    assert _run(db, apply=1)[2] == NOTHING
    assert _settings(db) == settings and _events(db) == 7


def test_a_missing_setting_is_reported_and_skipped(db):
    for _ in range(5):
        _run(db, apply=1)
    states, (_, following, _, _), _ = _run(db)
    assert states[5:] == ["passée : réglage absent de la base", "fermée"] and following == REGISTRIES
    assert _run(db, apply=1)[2] == REGISTRIES
    assert _run(db, apply=1)[2] == NOTHING


def test_an_opening_is_logged_like_a_decision_on_the_screen(db):
    _run(db, apply=1)
    _run(db, apply=1)
    _decide(db, '{"autopilot_recipient_types": {"state_service": false}}')
    _decide(db, '{"autopilot_recipient_types": {"state_service": true}}')
    opened, _, on_screen = db.execute(
        "select before_values, after_values, kind, actor::text, action, reason"
        " from public.information_agent_autopilot_events where after_values <> before_values order by at offset 1"
    ).fetchall()
    assert opened[:3] == on_screen[:3]
    assert opened[3:] == (None, "open_next_step", f"Ouverture par étapes, lancée par le propriétaire : {STATE}")


@pytest.mark.parametrize(
    ("state", "refusal"),
    [
        ("mode = 'off'", "pilote hors du mode réel"),
        ("mode = 'simulation'", "pilote hors du mode réel"),
        ("auto_stopped_at = now()", "pilote arrêté"),
        ("paused_until = now() + interval '1 hour'", "pilote en pause"),
        # La date de reprise est passée, mais aucun passage n'a encore constaté la fin de la panne.
        (
            "technical_pause_reason = 'api_errors', technical_pause_at = now(), paused_until = now() - interval '1 hour'",
            "pilote en pause",
        ),
    ],
)
def test_a_pilot_that_does_not_run_opens_nothing(db, state, refusal):
    db.execute(f"update public.information_agent_autopilot_settings set {state}")
    before = _settings(db)
    assert _run(db)[1][2] == refusal
    assert _refused(db) == refusal
    assert _settings(db) == before and _events(db) == 0


def test_a_finished_pause_does_not_block(db):
    db.execute("update public.information_agent_autopilot_settings set paused_until = now() - interval '1 minute'")
    assert _run(db, apply=1)[2] == BUYERS


def test_a_type_closed_by_the_pilot_is_reopened_only_on_the_screen(db):
    for _ in range(3):
        _run(db, apply=1)
    _suspend(db, "state_service")
    before = _settings(db)
    states, decision, _ = _run(db)
    assert states[1] == "fermée par le pilote" and decision[1:3] == [STATE, CLOSED_BY_PILOT]
    assert _refused(db) == CLOSED_BY_PILOT
    assert _settings(db) == before
    _decide(db, '{"autopilot_recipient_types": {"state_service": true}}')
    assert _run(db, apply=1)[2] == NOTARIES


def test_a_later_type_closed_by_the_pilot_also_blocks(db):
    _decide(db, '{"autopilot_recipient_types": {"notary": true}}')
    _suspend(db, "notary")
    assert _run(db)[1][1] == BUYERS
    assert _refused(db) == CLOSED_BY_PILOT


def test_a_type_already_closed_when_reported_is_not_closed_by_the_pilot(db):
    _suspend(db, "notary")
    assert _run(db, apply=1)[2] == BUYERS


def test_searched_addresses_closed_by_the_pilot_are_not_reopened(db, searched):
    db.execute(
        "select app_private.autopilot_log_event('settings_changed', null, 'close_searched_addresses',"
        """ '{"allow_searched_addresses": true}', '{"allow_searched_addresses": false}', 'wrong_recipient', null, '{}')"""
    )
    assert _run(db)[0][5] == "fermée par le pilote"
    assert _refused(db) == CLOSED_BY_PILOT
