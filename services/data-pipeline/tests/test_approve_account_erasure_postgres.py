"""Approbation d'un effacement (supabase/repairs/) : une marque sur une seule demande prête, et rien d'autre."""

from __future__ import annotations

import re
import subprocess

import psycopg
import pytest
from psycopg.conninfo import make_conninfo
from psycopg.types.json import Jsonb
from test_autonomy_postgres import migration
from test_chantier_f_repairs_sql import REPAIRS, repair_database  # noqa: F401 - la base jetable

APPROVE = REPAIRS / "20270105100000_approve_account_erasure.sql"
REQUESTS_TABLE = re.search(
    r"^create table public\.data_subject_requests \(.*?^\);",
    migration("20260729150543_phase_6_compliance_governance.sql"),
    re.M | re.S,
)
FIRST, SECOND = "00000000-0000-4000-8000-000000000001", "00000000-0000-4000-8000-000000000002"
NONE, READY, APPROVED = ("aucune", "non"), ("une seule", "non"), ("une seule", "oui")


@pytest.fixture
def db(repair_database):  # noqa: F811
    with psycopg.connect(repair_database, autocommit=True) as connection:
        connection.execute("create schema auth; create table auth.users(id uuid primary key)")
        connection.execute("create table public.user_profiles(user_id uuid primary key, user_role text not null)")
        connection.execute(REQUESTS_TABLE.group())
        yield connection


def _request(db, request_id=FIRST, *, role="user", account=True, of=None, **values):
    """Demande prête d'un nouveau compte, ou du compte `of` ; `role=None` : compte sans profil."""
    user_id = of or db.execute("insert into auth.users values (gen_random_uuid()) returning id").fetchone()[0]
    if role and not of:
        db.execute("insert into public.user_profiles values (%s, %s)", (user_id, role))
    row = {
        "id": request_id,
        "user_id": user_id if account else None,
        "requester_email": "claire.secrete@example.test",
        "request_type": "erasure",
        "status": "in_review",
        "identity_status": "verified",
        "metadata": {"source": "authenticated_rights_portal", "notifications": {"operator": {"status": "sent"}}},
        **values,
    }
    row["metadata"] = Jsonb(row["metadata"])
    db.execute(
        f"insert into public.data_subject_requests ({', '.join(row)}) values ({', '.join(['%s'] * len(row))})",
        list(row.values()),
    )
    return user_id


def _rows(db):
    rows = db.execute("select to_jsonb(r) from public.data_subject_requests r order by id").fetchall()
    return {row["id"]: row for (row,) in rows}


def _approval(db, request_id=FIRST):
    return _rows(db)[request_id]["metadata"].get("erasure_approval")


def _launch(db, *args):
    command = ["psql", "-X", "-q", "-v", "ON_ERROR_STOP=1", "-v", "VERBOSITY=sqlstate", *args, "-f", str(APPROVE)]
    # `dsn` tait le mot de passe.
    url = make_conninfo(db.info.dsn, password=db.info.password)
    return subprocess.run([*command, "-d", url], capture_output=True, text=True, check=False)


def _run(db, *, apply=None):
    """Le journal est public : tout ce qu'il contient est connu d'avance, sans donnée ni nombre précis."""
    result = _launch(db, *(["-v", f"apply={apply}"] if apply is not None else []))
    assert result.returncode == 0, result.stderr
    lines = [line.strip() for line in (result.stdout + result.stderr).splitlines() if line.strip()]
    assert len(lines) == 9
    assert (lines[0], lines[3], lines[4], lines[7]) == ("demandes_pretes", "(1 row)", "approuvee", "(1 row)")
    assert lines[8] == (
        "Application terminee : une demande approuvee est executee par operational-health, sous 30 minutes environ."
        if apply == 1
        else "Controle seulement : relancer avec -v apply=1 pour approuver."
    )
    return lines[2], lines[6]


def _pending(started=None, hours=1, status="approved"):
    """Marque posée il y a `hours` heures ; effacement commencé il y a `started` heures."""
    return f"""update public.data_subject_requests set metadata = metadata || jsonb_build_object(
      'erasure_approval', jsonb_build_object('status', '{status}', 'attempts', 5,
        'approved_at', now() - interval '{hours} hours')
      {f", 'erasure', jsonb_build_object('started_at', now() - interval '{started} hours')" if started else ""})"""


@pytest.mark.parametrize("apply", [None, 0])
def test_the_check_writes_nothing(db, apply):
    _request(db)
    before = _rows(db)
    assert _run(db, apply=apply) == READY
    assert _rows(db) == before


def test_apply_writes_the_mark_and_nothing_else(db):
    _request(db)
    before = _rows(db)[FIRST]
    assert _run(db, apply=1) == APPROVED
    after = _rows(db)[FIRST]
    approval = after["metadata"].pop("erasure_approval")
    assert after == before
    assert approval.pop("approved_at") and approval == {"status": "approved", "attempts": 0}
    assert db.execute(
        "select (metadata #>> '{erasure_approval,approved_at}')::timestamptz between now() - interval '1 minute' and now()"
        " from public.data_subject_requests"
    ).fetchone() == (True,)


def test_several_ready_requests_are_refused(db):
    _request(db, FIRST)
    _request(db, SECOND)
    before = _rows(db)
    assert _run(db) == ("plusieurs", "non")
    refused = _launch(db, "-v", "apply=1")
    assert refused.returncode == 3 and refused.stderr.strip().endswith("ERROR:  P0001")
    assert [line.strip() for line in refused.stdout.splitlines()][2:4] == ["plusieurs", "(1 row)"]
    assert "approuvee" not in refused.stdout
    assert _rows(db) == before


def test_a_new_launch_does_not_renew_a_waiting_approval(db):
    _request(db)
    assert _run(db, apply=1) == APPROVED
    before = _rows(db)
    assert _run(db, apply=1) == NONE
    assert _rows(db) == before


@pytest.mark.parametrize("request_type", ["access", "portability", "restriction", "contract_withdrawal", "erasure"])
def test_another_open_request_of_the_account_must_be_closed_first(db, request_type):
    account = _request(db)
    _request(db, SECOND, of=account, request_type=request_type, status="received")
    assert _run(db, apply=1) == NONE
    db.execute(
        "update public.data_subject_requests set status = 'completed', completed_at = now(), resolution_code = 'ok'"
        " where id = %s",
        (SECOND,),
    )
    assert _run(db, apply=1) == APPROVED


def test_an_account_without_a_profile_is_never_ready_even_once_its_erasure_has_started(db):
    account = _request(db, role=None)
    assert _run(db, apply=1) == NONE
    db.execute(
        "update public.data_subject_requests set metadata = metadata || jsonb_build_object('erasure',"
        " jsonb_build_object('account_id', %s::text, 'started_at', now() - interval '3 days'))",
        (account,),
    )
    assert _run(db, apply=1) == NONE


@pytest.mark.parametrize(
    "values",
    [
        {"request_type": "access"},
        {"status": "completed", "completed_at": "2027-01-03 10:00+00", "resolution_code": "erasure_refused"},
        {"identity_status": "authenticated"},
        {"identity_status": "additional_verification_required"},
        {"role": "admin"},
        {"account": False},
        {"account": False, "metadata": {"source": "information_agent_professional_link"}},
        {"metadata": {"source": "information_agent_professional_link"}},
    ],
)
def test_a_request_that_is_not_ready_is_left_alone(db, values):
    _request(db, **values)
    before = _rows(db)
    assert _run(db) == NONE
    assert _run(db, apply=1) == NONE
    assert _rows(db) == before


@pytest.mark.parametrize(
    ("mark", "ready"),
    [
        (_pending(hours=23), False),
        (_pending(hours=25), True),
        # Effacement commencé depuis l'approbation : il se termine sans nouvelle approbation.
        (_pending(hours=25, started=24), False),
        (_pending(hours=25, started=26), True),
        (_pending(status="refused"), True),
        (_pending(status="failed", started=1), True),
    ],
)
def test_an_approval_is_given_again_only_when_it_no_longer_waits(db, mark, ready):
    _request(db)
    db.execute(mark)
    assert _run(db, apply=1) == (APPROVED if ready else NONE)
    assert (_approval(db)["attempts"] == 0) is ready
