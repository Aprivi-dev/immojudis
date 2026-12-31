"""`python -m src.dedupe_apply` : le balayage exécutable hors de la collecte, avec ses garde-fous."""

from contextlib import contextmanager
from types import SimpleNamespace

import pytest

from src import dedupe_apply, merge_guards
from src.catalogue_lock import CatalogueLockLost, CatalogueLockTimeout
from src.outcome_ingestion import catalogue_bridge
from src.storage import supabase_client

KEPT, REMOVED = (f"00000000-0000-4000-8000-{index:012d}" for index in (1, 2))
PAIR = f"{KEPT}:{REMOVED}"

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
        recorded.append(("reconcile", kwargs["approved_pairs"]))
        return len(kwargs["approved_pairs"])

    def plan(**options):
        recorded.append(("plan", options))
        row = SimpleNamespace(id=REMOVED, source_url="https://example.test/12-rue-neuve")
        return SimpleNamespace(groups=[SimpleNamespace(primary=SimpleNamespace(id=KEPT), secondaries=(row,), detail="numéro 12")])

    @contextmanager
    def lock(**_kwargs):
        recorded.append(("lock", None))
        yield SimpleNamespace(ensure_held=lambda: None)
        recorded.append(("unlock", None))

    monkeypatch.setattr(dedupe_apply, "catalogue_writer_lock", lock)
    monkeypatch.setattr(catalogue_bridge, "bridge_auction_sales_before_cleanup", bridge)
    monkeypatch.setattr(supabase_client, "reconcile_duplicate_sales_in_supabase", reconcile)
    monkeypatch.setattr(supabase_client, "plan_duplicate_reconciliation", plan)
    monkeypatch.setattr(dedupe_apply, "merge_triggers_deployed", lambda db_url: True)
    monkeypatch.delenv("GITHUB_STEP_SUMMARY", raising=False)
    recorded.configure()
    return recorded


def test_the_sweep_bridges_the_catalogue_then_applies_the_approved_pairs(calls) -> None:
    assert dedupe_apply.apply_duplicate_sweep(approved_pairs=PAIR) == 0

    assert calls == [("lock", None), ("bridge", None), ("reconcile", ((KEPT, REMOVED),)), ("unlock", None)]


def test_a_catalogue_that_stays_busy_stops_the_sweep(calls, monkeypatch) -> None:
    def busy(**_kwargs):
        raise CatalogueLockTimeout("busy")

    monkeypatch.setattr(dedupe_apply, "catalogue_writer_lock", busy)

    assert dedupe_apply.apply_duplicate_sweep(approved_pairs=PAIR) == 1
    assert calls == []


def test_a_lock_lost_during_the_sweep_says_that_nothing_was_written(calls, monkeypatch, tmp_path) -> None:
    summary = tmp_path / "summary.md"
    monkeypatch.setenv("GITHUB_STEP_SUMMARY", str(summary))

    def interrupted(**_kwargs):
        raise CatalogueLockLost("lost")

    monkeypatch.setattr(supabase_client, "reconcile_duplicate_sales_in_supabase", interrupted)

    assert dedupe_apply.apply_duplicate_sweep(approved_pairs=PAIR) == 1
    text = summary.read_text(encoding="utf-8")
    assert "verrou du catalogue a été perdu" in text
    assert "Rien n'a été fusionné ni supprimé" in text
    assert "rattachées au graphe des issues : 1" in text


@pytest.mark.parametrize(
    "approved",
    [
        "",
        "   ",
        "tout",
        KEPT,
        f"{PAIR};{PAIR}",
        f"{PAIR} $(id)",
        f"{PAIR}\n::warning::x",
        f"{KEPT}:{REMOVED[:-1]}",
        PAIR.replace(":", " : "),
        f"{PAIR},{PAIR}",
        f"{PAIR},{REMOVED}:{KEPT}",
    ],
)
def test_without_a_well_formed_list_nothing_is_read_or_written(calls, capsys, approved) -> None:
    assert dedupe_apply.apply_duplicate_sweep(approved_pairs=approved) == 1

    assert calls == []
    printed = capsys.readouterr().out
    assert "::error" in printed and "$(id)" not in printed and "::warning::x" not in printed


def test_the_list_comes_from_the_environment_of_the_workflow(calls, monkeypatch) -> None:
    other = f"00000000-0000-4000-8000-{3:012d}:00000000-0000-4000-8000-{4:012d}"
    monkeypatch.setenv("DEDUPE_APPROVED_PAIRS", f" {PAIR}, {other} ")

    assert dedupe_apply.main([]) == 0
    assert ("reconcile", ((KEPT, REMOVED), tuple(other.split(":")))) in calls


def test_nothing_is_written_while_the_sweep_is_not_enabled(calls, capsys, tmp_path, monkeypatch) -> None:
    summary = tmp_path / "summary.md"
    monkeypatch.setenv("GITHUB_STEP_SUMMARY", str(summary))
    calls.configure(dedupe_reconcile_enabled=False)

    assert dedupe_apply.apply_duplicate_sweep() == 0

    assert calls == []
    assert "::warning" in capsys.readouterr().out
    assert "DEDUPE_RECONCILE_ENABLED" in summary.read_text(encoding="utf-8")


def test_candidates_mode_is_read_only_even_when_enabled_and_shows_identifiers_alone(calls, tmp_path, monkeypatch, caplog) -> None:
    summary = tmp_path / "summary.md"
    monkeypatch.setenv("GITHUB_STEP_SUMMARY", str(summary))
    caplog.set_level("INFO")
    calls.configure(dedupe_reconcile_mode="candidates")
    assert dedupe_apply.apply_duplicate_sweep() == 0
    calls.configure()
    assert dedupe_apply.apply_duplicate_sweep(candidates_only=True) == 0

    assert calls == [("plan", {"to_review": True})] * 2
    shown = summary.read_text(encoding="utf-8") + caplog.text
    assert PAIR in shown and "http" not in shown and "numéro 12" not in shown


@pytest.mark.parametrize("read_only", [{"dedupe_reconcile_enabled": False}, {"dedupe_reconcile_mode": "candidates"}])
def test_a_list_that_is_not_applied_gets_its_verdict_and_writes_nothing(calls, monkeypatch, tmp_path, capsys, read_only) -> None:
    other = f"{KEPT[:-1]}3", f"{KEPT[:-1]}4"
    refused: dict[tuple[str, str], str] = {}
    summary = tmp_path / "summary.md"
    monkeypatch.setenv("GITHUB_STEP_SUMMARY", str(summary))
    monkeypatch.setattr(supabase_client, "approved_pairs_verdict", lambda _pairs: refused)
    calls.configure(**read_only)
    approved = f"{PAIR},{':'.join(other)}"

    assert dedupe_apply.apply_duplicate_sweep(approved_pairs=approved) == 0
    assert "Acceptées : 2 sur 2" in summary.read_text(encoding="utf-8")

    refused[other] = "mise à prix différent ou inconnu"
    assert dedupe_apply.apply_duplicate_sweep(approved_pairs=approved) == 1
    text = summary.read_text(encoding="utf-8")
    assert "Paire n° 1 : acceptée" in text and "Paire n° 2 : refusée, mise à prix différent ou inconnu" in text
    assert "::error" in capsys.readouterr().out and KEPT not in text
    assert calls == []

    calls.configure(**read_only, dedupe_reconcile_max_merges=1)
    assert dedupe_apply.apply_duplicate_sweep(approved_pairs=approved) == 1
    assert "plafond de 1" in summary.read_text(encoding="utf-8")


def test_a_failed_bridge_stops_before_any_deletion(calls, monkeypatch) -> None:
    def failing_bridge(settings, **kwargs):
        raise catalogue_bridge.OutcomeCatalogueBridgeError("pont incomplet")

    monkeypatch.setattr(catalogue_bridge, "bridge_auction_sales_before_cleanup", failing_bridge)

    assert dedupe_apply.apply_duplicate_sweep(approved_pairs=PAIR) == 1
    assert calls == [("lock", None)]


def test_missing_credentials_fail_without_touching_anything(calls) -> None:
    calls.configure(supabase_service_role_key=None)

    assert dedupe_apply.apply_duplicate_sweep(approved_pairs=PAIR) == 1
    assert calls == []


def test_the_sweep_refuses_to_delete_without_the_account_data_trigger(calls, monkeypatch, capsys) -> None:
    monkeypatch.setattr(dedupe_apply, "merge_triggers_deployed", lambda db_url: False)

    assert dedupe_apply.apply_duplicate_sweep(approved_pairs=PAIR) == 1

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
        db = Db(len(merge_guards.MERGE_TRIGGERS) - (not present))
        monkeypatch.setattr(supabase_client, "connect", lambda url, db=db: nullcontext(db))
        assert merge_guards.merge_triggers_deployed("postgresql://db") is present
        assert "pg_trigger" in db.sql
    assert merge_guards.merge_triggers_deployed(None) is False
    assert merge_guards.merge_triggers_deployed("") is False

    def unreachable(url):
        raise OSError("down")

    monkeypatch.setattr(supabase_client, "connect", unreachable)
    assert merge_guards.merge_triggers_deployed("postgresql://db") is False


def test_a_zero_cap_does_nothing(calls) -> None:
    calls.configure(dedupe_reconcile_max_merges=0)

    assert dedupe_apply.apply_duplicate_sweep(approved_pairs=PAIR) == 0
    assert calls == []


def test_main_reads_the_command_line(calls) -> None:
    assert dedupe_apply.main(["--candidates"]) == 0
    assert calls == [("plan", {"to_review": True})]
