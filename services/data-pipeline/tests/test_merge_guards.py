"""Garde-fous de la fusion : déclencheur de report des données des comptes et plafond de 100 paires par passage."""

from __future__ import annotations

import pytest

from src import merge_guards
from src.storage import supabase_client

DB_SETTINGS = {
    "supabase_url": "https://supabase.test",
    "supabase_service_role_key": "secret",
    "supabase_db_url": "postgresql://example",
}


APPROVED = frozenset({("00000000-0000-4000-8000-000000000001", "00000000-0000-4000-8000-000000000002")})


@pytest.mark.parametrize("db_url", ["postgresql://example", None])
def test_reconcile_refuses_without_the_account_data_trigger_before_planning(monkeypatch, db_url) -> None:
    """Sans SUPABASE_DB_URL le déclencheur est invérifiable : refus aussi."""
    monkeypatch.setattr(supabase_client, "load_settings", lambda: {**DB_SETTINGS, "supabase_db_url": db_url})
    monkeypatch.setattr(supabase_client, "_postgres_connect", lambda *_a, **_k: (_ for _ in ()).throw(OSError("base injoignable")))
    monkeypatch.setattr(
        supabase_client, "plan_duplicate_reconciliation", lambda **kwargs: pytest.fail("planned without guard")
    )

    with pytest.raises(merge_guards.MergeGuardRefused):
        supabase_client.reconcile_duplicate_sales_in_supabase(approved_pairs=APPROVED)


def test_merges_cap_is_bounded_by_the_hard_ceiling() -> None:
    assert merge_guards.merges_cap({}) == 100
    assert merge_guards.merges_cap({"dedupe_reconcile_max_merges": 7}) == 7
    assert merge_guards.merges_cap({"dedupe_reconcile_max_merges": 10_000}) == 100
    assert merge_guards.merges_cap({"dedupe_reconcile_max_merges": -3}) == 0
