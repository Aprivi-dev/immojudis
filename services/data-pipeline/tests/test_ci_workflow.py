"""Structure of .github/workflows/ci.yml: bounded jobs, and main is never cancelled."""

from __future__ import annotations

import re

from test_workflow_security import WORKFLOWS, job_blocks

CI = (WORKFLOWS / "ci.yml").read_text(encoding="utf-8")
PIPELINE = WORKFLOWS.parents[1] / "services" / "data-pipeline"


def pinned_version(lockfile: str, package: str) -> str:
    pinned = re.search(rf"(?m)^{package}==(\S+)", (PIPELINE / lockfile).read_text(encoding="utf-8"))
    assert pinned is not None, f"{package} is not pinned in {lockfile}"
    return pinned.group(1)


def test_every_ci_job_has_a_timeout() -> None:
    jobs = job_blocks(CI)
    assert len(jobs) >= 10
    assert [name for name, text in jobs.items() if not re.search(r"(?m)^    timeout-minutes: \d+$", text)] == []


def test_a_newer_push_never_cancels_the_run_of_main() -> None:
    assert "  cancel-in-progress: ${{ github.ref != 'refs/heads/main' }}" in CI
    assert "cancel-in-progress: true" not in CI


def test_the_docling_stack_is_audited_without_exception_of_its_own() -> None:
    audit = CI.split("# Optional Docling extractor", 1)[1].split("\n\n", 1)[0]
    assert "audit -r requirements-docling.lock --no-deps --disable-pip" in audit
    assert "--ignore-vuln" not in audit


def test_the_docling_stack_is_resolved_from_its_hashed_lockfile() -> None:
    assert "pip install --dry-run --no-cache-dir --require-hashes -r requirements-docling.lock" in CI
    assert "-r requirements-docling.txt" not in CI


def test_the_runtime_and_ci_lockfiles_are_audited_without_exception_of_their_own() -> None:
    audit = CI.split("for lockfile in ", 1)[1].split("done", 1)[0]
    for lockfile in ("requirements.lock", "requirements-dev.lock"):
        assert lockfile in audit.splitlines()[0]
    assert "--ignore-vuln" not in audit


def test_the_only_audit_exceptions_are_pillow_everywhere_and_lightgbm_on_the_training_lockfile() -> None:
    exceptions = [line.strip() for line in CI.splitlines() if "--ignore-vuln" in line]
    assert exceptions == [
        "shared_exception=(--ignore-vuln GHSA-rr9w-vmjp-9cg9)",
        "audit -r requirements-valuation.lock --no-deps --disable-pip --ignore-vuln GHSA-fhjh-xqqj-cjf5",
    ]
    # Both advisory sources (PyPI, then OSV when PyPI is down) get the shared exception.
    assert CI.count("python -m pip_audit ") == CI.count('python -m pip_audit "${shared_exception[@]}" "$@"') == 2


def test_the_pillow_exception_is_dropped_when_pillow_is_updated() -> None:
    lockfiles = (
        "requirements.lock",
        "requirements-dev.lock",
        "requirements-valuation.lock",
        "requirements-docling.lock",
    )
    versions = {lockfile: pinned_version(lockfile, "pillow") for lockfile in lockfiles}
    assert set(versions.values()) == {"13.0.0"} or "GHSA-rr9w-vmjp-9cg9" not in CI, (
        f"pillow changed {versions}: remove the GHSA-rr9w-vmjp-9cg9 exception from ci.yml if this version fixes it"
    )


def test_the_lightgbm_exception_is_dropped_when_lightgbm_is_updated() -> None:
    version = pinned_version("requirements-valuation.lock", "lightgbm")
    assert version == "4.7.0" or "GHSA-fhjh-xqqj-cjf5" not in CI, (
        "lightgbm changed: remove the GHSA-fhjh-xqqj-cjf5 exception from ci.yml if this version fixes it"
    )


def test_the_migration_guard_requires_exactly_the_ci_jobs_that_run_on_a_push() -> None:
    # scripts/check-commit-ci-green.mjs refuses to apply migrations unless these checks are green.
    script = (WORKFLOWS.parents[1] / "scripts" / "check-commit-ci-green.mjs").read_text(encoding="utf-8")
    listed = re.search(r"REQUIRED_CI_CHECKS = \[\n(.*?)\n\];", script, re.S)
    assert listed is not None
    required = set(re.findall(r'^  "(.+)",$', listed.group(1), re.M))

    expected = set()
    for name, text in job_blocks(CI).items():
        if re.search(r"(?m)^    if: github\.event_name == 'pull_request'$", text):
            continue  # Dependency review does not run on a push to main
        label = re.search(r"(?m)^    name: (.+)$", text)
        assert label is not None, name
        label_text = label.group(1).strip()
        if "${{ matrix.python-version }}" in label_text:
            versions = re.search(r"(?m)^        python-version: \[(.+)\]$", text)
            assert versions is not None
            for version in re.findall(r'"([^"]+)"', versions.group(1)):
                expected.add(label_text.replace("${{ matrix.python-version }}", version))
        else:
            expected.add(label_text)
    assert required == expected


def test_the_playwright_image_matches_the_installed_playwright() -> None:
    # The e2e job runs in mcr.microsoft.com/playwright, whose browsers only work with the same
    # @playwright/test version: a bump of one without the other breaks the job.
    import json

    package = json.loads((WORKFLOWS.parent.parent / "package.json").read_text(encoding="utf-8"))
    version = package["devDependencies"]["@playwright/test"]
    image = re.search(r"mcr\.microsoft\.com/playwright:v([\d.]+)-", job_blocks(CI)["e2e"])
    assert image is not None
    assert image.group(1) == version


def test_the_database_job_runs_the_pipeline_schema_contract_against_the_migrated_schema() -> None:
    # n° 43 : les colonnes écrites par le pipeline sont vérifiées contre la base locale rejouée depuis zéro.
    database = job_blocks(CI)["database"]
    contract = database.split("Check the columns written by the data pipeline", 1)[1]

    assert 'SCHEMA_CONTRACT_REQUIRED: "1"' in contract.split("run:", 1)[0]
    assert 'SCHEMA_CONTRACT_DB_URL="$SUPABASE_DB_URL"' in contract
    assert "-m schema_contract" in contract
    # Le contrat vient après le rejeu des migrations et l'export de l'environnement local.
    replay = database.index("Replay migrations from zero")
    export = database.index("Export local Supabase integration environment")
    check = database.index("Check the columns written by the data pipeline")
    assert replay < export < check < database.index("Stop local Supabase")
