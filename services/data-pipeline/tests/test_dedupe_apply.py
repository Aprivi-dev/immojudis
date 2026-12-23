"""`python -m src.dedupe_apply` : le balayage exécutable hors de la collecte, avec ses garde-fous."""

from contextlib import contextmanager
from types import SimpleNamespace

import pytest

from src import dedupe_apply, merge_guards
from src.catalogue_lock import CatalogueLockLost, CatalogueLockTimeout
from src.outcome_ingestion import catalogue_bridge
from src.storage import supabase_client

SETTINGS = {
    "supabase_url": "https://supabase.test",
    "supabase_service_role_key": "secret",
    "dedupe_reconcile_enabled": True,
    "dedupe_reconcile_mode": "apply",
    "dedupe_reconcile_max_merges": 100,
}


class _Calls(list):
    """Appels notés dans l'ordre, et réglage des paramètres du balayage."""

    def __init__(self, monkeypatch):
        super().__init__()
        self._monkeypatch = monkeypatch

    def configure(self, **overrides):
        self._monkeypatch.setattr(dedupe_apply, "load_settings", lambda: {**SETTINGS, **overrides})


@pytest.fixture
def calls(monkeypatch):
    recorded = _Calls(monkeypatch)

    def bridge(settings, **kwargs):
        recorded.append(("bridge", None))
        return SimpleNamespace(scanned_count=3, created_count=1, reused_count=2)

    def reconcile(**kwargs):
        recorded.append(("reconcile", kwargs.get("max_merges")))
        return 7

    def report(*, output=None):
        recorded.append(("report", output))
        return SimpleNamespace(groups=[])

    @contextmanager
    def lock(**_kwargs):
        recorded.append(("lock", None))
        yield SimpleNamespace(ensure_held=lambda: None)
        recorded.append(("unlock", None))

    monkeypatch.setattr(dedupe_apply, "catalogue_writer_lock", lock)
    monkeypatch.setattr(catalogue_bridge, "bridge_auction_sales_before_cleanup", bridge)
    monkeypatch.setattr(supabase_client, "reconcile_duplicate_sales_in_supabase", reconcile)
    monkeypatch.setattr(dedupe_apply, "report_duplicate_candidates", report)
    monkeypatch.setattr(dedupe_apply, "merge_trigger_deployed", lambda db_url: True)
    monkeypatch.delenv("GITHUB_STEP_SUMMARY", raising=False)
    recorded.configure()
    return recorded


def test_the_sweep_bridges_the_catalogue_then_deletes_with_the_pass_cap(calls) -> None:
    assert dedupe_apply.apply_duplicate_sweep() == 0

    assert calls == [("lock", None), ("bridge", None), ("reconcile", 100), ("unlock", None)]


def test_a_catalogue_that_stays_busy_stops_the_sweep(calls, monkeypatch) -> None:
    def busy(**_kwargs):
        raise CatalogueLockTimeout("busy")

    monkeypatch.setattr(dedupe_apply, "catalogue_writer_lock", busy)

    assert dedupe_apply.apply_duplicate_sweep() == 1
    assert calls == []


@pytest.mark.parametrize(
    ("error", "updated"), [(CatalogueLockLost("lost"), 0), (supabase_client.DuplicateMergeInterrupted(4), 4)]
)
def test_a_lock_lost_during_the_sweep_says_what_was_written(calls, monkeypatch, tmp_path, error, updated) -> None:
    summary = tmp_path / "summary.md"
    monkeypatch.setenv("GITHUB_STEP_SUMMARY", str(summary))

    def interrupted(**_kwargs):
        raise error

    monkeypatch.setattr(supabase_client, "reconcile_duplicate_sales_in_supabase", interrupted)

    assert dedupe_apply.apply_duplicate_sweep() == 1
    text = summary.read_text(encoding="utf-8")
    assert "verrou du catalogue a été perdu" in text
    assert "Lignes secondaires supprimées : 0" in text
    assert f"déjà mises à jour : {updated} " in text
    assert "rattachées au graphe des issues : 1" in text


def test_the_pass_cap_can_be_lowered_but_never_raised(calls) -> None:
    calls.configure(dedupe_reconcile_max_merges=30)
    assert dedupe_apply.apply_duplicate_sweep() == 0
    calls.configure(dedupe_reconcile_max_merges=5000)
    assert dedupe_apply.apply_duplicate_sweep() == 0

    assert [value for name, value in calls if name == "reconcile"] == [30, 100]


def test_nothing_is_written_while_the_sweep_is_not_enabled(calls, capsys, tmp_path, monkeypatch) -> None:
    summary = tmp_path / "summary.md"
    monkeypatch.setenv("GITHUB_STEP_SUMMARY", str(summary))
    calls.configure(dedupe_reconcile_enabled=False)

    assert dedupe_apply.apply_duplicate_sweep() == 0

    assert calls == []
    assert "::warning" in capsys.readouterr().out
    assert "DEDUPE_RECONCILE_ENABLED" in summary.read_text(encoding="utf-8")


def test_candidates_mode_is_read_only_even_when_enabled(calls, tmp_path) -> None:
    calls.configure(dedupe_reconcile_mode="candidates")
    assert dedupe_apply.apply_duplicate_sweep(output=tmp_path / "rapport.json") == 0
    calls.configure()
    assert dedupe_apply.apply_duplicate_sweep(candidates_only=True) == 0

    assert [name for name, _ in calls] == ["report", "report"]


def test_a_failed_bridge_stops_before_any_deletion(calls, monkeypatch) -> None:
    def failing_bridge(settings, **kwargs):
        raise catalogue_bridge.OutcomeCatalogueBridgeError("pont incomplet")

    monkeypatch.setattr(catalogue_bridge, "bridge_auction_sales_before_cleanup", failing_bridge)

    assert dedupe_apply.apply_duplicate_sweep() == 1
    assert calls == [("lock", None)]


def test_missing_credentials_fail_without_touching_anything(calls) -> None:
    calls.configure(supabase_service_role_key=None)

    assert dedupe_apply.apply_duplicate_sweep() == 1
    assert calls == []


def test_the_sweep_refuses_to_delete_without_the_account_data_trigger(calls, monkeypatch, capsys) -> None:
    monkeypatch.setattr(dedupe_apply, "merge_trigger_deployed", lambda db_url: False)

    assert dedupe_apply.apply_duplicate_sweep() == 1

    assert calls == []  # ni passerelle ni suppression
    assert "::error" in capsys.readouterr().out


def test_the_trigger_check_fails_closed(monkeypatch) -> None:
    from contextlib import nullcontext

    class Db:
        def __init__(self, present):
            self.present = present
            self.sql = ""

        def execute(self, sql, params=None):
            self.sql = sql
            return self

        def fetchone(self):
            return (self.present,)

    for present in (True, False):
        db = Db(present)
        monkeypatch.setattr(supabase_client, "connect", lambda url, db=db: nullcontext(db))
        assert merge_guards.merge_trigger_deployed("postgresql://db") is present
        assert "pg_trigger" in db.sql
    assert merge_guards.merge_trigger_deployed(None) is False
    assert merge_guards.merge_trigger_deployed("") is False

    def unreachable(url):
        raise OSError("down")

    monkeypatch.setattr(supabase_client, "connect", unreachable)
    assert merge_guards.merge_trigger_deployed("postgresql://db") is False


def test_a_zero_cap_does_nothing(calls) -> None:
    calls.configure(dedupe_reconcile_max_merges=0)

    assert dedupe_apply.apply_duplicate_sweep() == 0
    assert calls == []


def test_main_reads_the_command_line(calls) -> None:
    assert dedupe_apply.main(["--candidates"]) == 0
    assert calls == [("report", None)]
