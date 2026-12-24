"""Least-privilege GitHub workflows (P4-06)."""

from __future__ import annotations

import re
import subprocess
from dataclasses import dataclass, field
from pathlib import Path

import pytest

from src.config import ROOT_DIR, SOURCE_NAMES
from src.restore_refused_texts import COLLECTION_CACHE_DIR

WORKFLOWS = Path(__file__).resolve().parents[3] / ".github" / "workflows"
# Un secret dans une expression, même conditionnelle (« vars.X == 'y' && secrets.Z || '' »).
SECRET = re.compile(r"\$\{\{[^}]*\bsecrets\.")


@dataclass
class Step:
    name: str
    env: str = ""
    run: str = ""
    uses: str = ""
    text: str = ""


@dataclass
class Job:
    name: str
    env: str = ""
    defaults: str = ""
    steps: list[Step] = field(default_factory=list)


def _indent(line: str) -> int:
    return len(line) - len(line.lstrip(" "))


def _block(lines: list[str], start: int, indent: int) -> tuple[str, int]:
    """Text of the lines nested deeper than ``indent`` after ``start``."""
    collected: list[str] = []
    index = start + 1
    while index < len(lines) and (not lines[index].strip() or _indent(lines[index]) > indent):
        collected.append(lines[index])
        index += 1
    return "\n".join(collected), index


def parse_jobs(text: str) -> list[Job]:
    lines = text.splitlines()
    jobs: list[Job] = []
    try:
        start = next(i for i, line in enumerate(lines) if line.rstrip() == "jobs:")
    except StopIteration:
        return jobs
    body, _ = _block(lines, start, 0)
    job_lines = body.splitlines()
    index = 0
    while index < len(job_lines):
        match = re.match(r"^  ([A-Za-z0-9_-]+):\s*$", job_lines[index])
        if not match:
            index += 1
            continue
        job = Job(match.group(1))
        block, index = _block(job_lines, index, 2)
        rows = block.splitlines()
        position = 0
        while position < len(rows):
            line = rows[position]
            if re.match(r"^    env:\s*$", line):
                job.env, position = _block(rows, position, 4)
            elif re.match(r"^    defaults:\s*$", line):
                job.defaults, position = _block(rows, position, 4)
            elif re.match(r"^    steps:\s*$", line):
                steps_text, position = _block(rows, position, 4)
                job.steps = _parse_steps(steps_text)
            else:
                position += 1
        jobs.append(job)
    return jobs


def _parse_steps(text: str) -> list[Step]:
    lines = text.splitlines()
    starts = [i for i, line in enumerate(lines) if re.match(r"^      - ", line)]
    steps: list[Step] = []
    for number, start in enumerate(starts):
        end = starts[number + 1] if number + 1 < len(starts) else len(lines)
        rows = lines[start:end]
        rows[0] = "        " + rows[0].strip()[2:]  # "- key: value" -> "key: value" at step-field indent
        step = Step(name="", text="\n".join(rows))
        position = 0
        while position < len(rows):
            line = rows[position]
            name = re.match(r"^        name:\s*(.*)$", line)
            uses = re.match(r"^        uses:\s*(.*)$", line)
            if name:
                step.name = name.group(1).strip()
            if uses:
                step.uses = uses.group(1).strip()
            if re.match(r"^        env:\s*$", line):
                step.env, position = _block(rows, position, 8)
                continue
            run = re.match(r"^        run:\s*(.*)$", line)
            if run:
                inline = run.group(1).strip()
                block, position = _block(rows, position, 8)
                step.run = (inline + "\n" + block).strip()
                continue
            position += 1
        steps.append(step)
    return steps


def _workflows() -> list[Path]:
    return sorted(WORKFLOWS.glob("*.yml"))


@pytest.mark.parametrize("path", _workflows(), ids=lambda path: path.name)
def test_every_workflow_declares_read_only_contents_at_workflow_level(path: Path) -> None:
    text = path.read_text(encoding="utf-8")

    assert re.search(r"^permissions:\n(?:  #.*\n)*  contents: read\n", text, re.M), path.name


@pytest.mark.parametrize("path", _workflows(), ids=lambda path: path.name)
def test_no_checkout_leaves_its_token_on_disk(path: Path) -> None:
    # No workflow relies on the token a checkout leaves behind (advance-production-branch.mjs brings its own), so a
    # later step (an install script, a test) must not find it.
    steps = [step for job in parse_jobs(path.read_text(encoding="utf-8")) for step in job.steps]
    checkouts = [step for step in steps if step.uses.startswith("actions/checkout@")]
    assert [step.text for step in checkouts if "          persist-credentials: false" not in step.text] == []


@pytest.mark.parametrize("path", _workflows(), ids=lambda path: path.name)
def test_default_working_directory_is_not_used_before_the_checkout(path: Path) -> None:
    # The runner cannot start a step in a directory that the checkout has not created yet.
    offenders = []
    for job in parse_jobs(path.read_text(encoding="utf-8")):
        if "working-directory:" not in job.defaults:
            continue
        for step in job.steps:
            if step.uses.startswith("actions/checkout@"):
                break
            if step.run and "working-directory:" not in step.text:
                offenders.append(f"{job.name}/{step.name}")
    assert offenders == []


@pytest.mark.parametrize("path", _workflows(), ids=lambda path: path.name)
def test_secrets_are_never_in_the_environment_of_pip_and_apt_steps(path: Path) -> None:
    offenders = []
    for job in parse_jobs(path.read_text(encoding="utf-8")):
        for step in job.steps:
            # apt runs through scripts/install_system_packages.sh (tests/test_startup_resilience.py).
            installs = (
                "pip install" in step.run or "apt-get" in step.run or "install_system_packages.sh" in step.run
            )
            if installs and (SECRET.search(step.env) or SECRET.search(job.env)):
                offenders.append(f"{job.name}/{step.name}")
    assert offenders == []


@pytest.mark.parametrize(
    "name",
    [
        "data-pipeline.yml",
        "recompute-existing-sales.yml",
        "information-agent-evidence.yml",
        "dvf-import.yml",
        "reference-data-import.yml",
        "valuation-model-training.yml",
        "photo-mirror-backfill.yml",
        "apply-supabase-migrations.yml",
        "release-production.yml",
        "fact-chunk-trial.yml",
        "information-agent-evaluation-trial.yml",
        "information-agent-arbiter-dry-run.yml",
        "dossier-ai-evaluation-trial.yml",
    ],
)
def test_pipeline_workflows_keep_secrets_out_of_the_job_environment(name: str) -> None:
    jobs = parse_jobs((WORKFLOWS / name).read_text(encoding="utf-8"))

    assert jobs
    assert [job.name for job in jobs if SECRET.search(job.env)] == []


def test_data_pipeline_secrets_reach_only_the_business_steps() -> None:
    jobs = {job.name: job for job in parse_jobs((WORKFLOWS / "data-pipeline.yml").read_text(encoding="utf-8"))}
    steps = {step.name: step for step in jobs["run"].steps}

    pipeline = steps["Run manually requested pipeline"].env
    for secret in (
        "SUPABASE_SERVICE_ROLE_KEY",
        "SUPABASE_DB_URL",
        "SUPABASE_URL",
        "SOURCE_FETCH_RELAY_TOKEN",
    ):
        assert f"{secret}: ${{{{ secrets.{secret} }}}}" in pipeline, secret
    assert REPLICATE_ONLY_IF_ROLLBACK in pipeline
    receiving = {name for name, step in steps.items() if SECRET.search(step.env)}
    assert receiving == {
        "Run manually requested pipeline",
        "Close run that never started",
        "Finalize unfinished run",
        "Invalidate public cache",
        "Report source coverage and enrichment backlog",
        "Copie des photos principales",
    }
    # CRON_SECRET (qui autorise aussi les routes Vercel Cron) ne part que dans l'étape d'invalidation.
    assert [name for name, step in steps.items() if "CRON_SECRET" in step.env] == ["Invalidate public cache"]
    # Son successeur dédié aux rappels du pipeline (envoyé en priorité, CRON_SECRET en repli) : même étape seule.
    assert [name for name, step in steps.items() if "PIPELINE_CALLBACK_SECRET" in step.env] == [
        "Invalidate public cache"
    ]
    invalidation = steps["Invalidate public cache"]
    assert "PIPELINE_CALLBACK_SECRET: ${{ secrets.PIPELINE_CALLBACK_SECRET }}" in invalidation.env
    assert "CRON_SECRET: ${{ secrets.CRON_SECRET }}" in invalidation.env
    assert "SITE_URL: ${{ vars.SITE_URL || 'https://immojudis.com' }}" in invalidation.env
    assert invalidation.run.strip() == "python -m src.cache_invalidation --flush"
    # Après la finalisation (un retrait déjà écrit part même si la collecte échoue) et jamais bloquante.
    names = [step.name for step in jobs["run"].steps]
    assert names.index("Invalidate public cache") == names.index("Finalize unfinished run") + 1
    # Sautée seulement quand les dépendances Python ne sont pas installées (tests/test_startup_resilience.py).
    assert re.search(
        r"name: Invalidate public cache\n\s+if: always\(\) && steps\.python-deps\.outcome == 'success'\n"
        r"\s+continue-on-error: true",
        invalidation.text,
    )
    benchmark = {step.name: step for step in jobs["model-benchmark"].steps}
    assert [name for name, step in benchmark.items() if SECRET.search(step.env)] == [
        "Compare existing and candidate models"
    ]


def test_fact_chunk_trial_is_manual_bounded_and_leaves_the_production_chunk_size() -> None:
    text = (WORKFLOWS / "fact-chunk-trial.yml").read_text(encoding="utf-8")
    jobs = parse_jobs(text)

    assert [job.name for job in jobs] == ["trial"]
    assert "workflow_dispatch" in text and "pull_request" not in text and "schedule" not in text
    for name in ("sales", "chunk_chars", "max_tokens", "max_calls", "budget_minutes"):
        assert re.search(rf"^      {name}:\n        description:", text, re.M), name
    assert re.search(r"^  group: immojudis-fact-chunk-trial$", text, re.M)
    assert re.search(r"^  cancel-in-progress: false$", text, re.M)
    timeout = re.search(r"^    timeout-minutes: (\d+)$", text, re.M)
    # The script starts no call after --budget-minutes (at most 170), then writes its report.
    assert timeout and int(timeout.group(1)) <= 185
    _assert_main_only_without_persisted_credentials(text)
    assert all(re.search(r"@[0-9a-f]{40}( |$)", step.uses) for step in jobs[0].steps if step.uses)
    # The database URL (reads, request reservations) and the Replicate token only, on the script step alone.
    steps = {step.name: step for step in jobs[0].steps}
    assert [name for name, step in steps.items() if SECRET.search(step.env)] == ["Run the read-only chunk trial"]
    trial = steps["Run the read-only chunk trial"]
    # Les deux clés du fournisseur (LLM_PROVIDER : Claude par défaut, Replicate en retour arrière).
    assert set(re.findall(r"secrets\.([A-Z_]+)", trial.env)) == {
        "SUPABASE_DB_URL",
        "REPLICATE_API_TOKEN",
        "ANTHROPIC_API_KEY",
    }
    assert "python -m scripts.fact_chunk_trial" in trial.run and "${{" not in trial.run
    # Same model and request budget as the pipeline.
    pipeline_env = parse_jobs((WORKFLOWS / "data-pipeline.yml").read_text(encoding="utf-8"))[0].env
    for setting in ("REPLICATE_MODEL", "REPLICATE_MAX_CALLS_PER_HOUR", "LLM_FACT_PROMPT_VERSION", "LLM_PROMPT_VERSION"):
        value = re.search(rf"^      {setting}: (.+)$", pipeline_env, re.M)
        assert value and f"{setting}: {value.group(1)}" in jobs[0].env, setting
    # The trial comes before any change: production keeps 10 000-character chunks.
    assert re.search(r"^      LLM_FACT_CHUNK_CHARS: 10000$", pipeline_env, re.M)


def test_document_reading_trial_is_manual_bounded_and_reads_only() -> None:
    text = (WORKFLOWS / "document-reading-trial.yml").read_text(encoding="utf-8")
    jobs = parse_jobs(text)

    assert [job.name for job in jobs] == ["trial"]
    assert "workflow_dispatch" in text and "pull_request" not in text and "schedule" not in text
    for name in ("sales", "sale_prefixes", "profiles", "max_calls", "budget_minutes"):
        assert re.search(rf"^      {name}:\n        description:", text, re.M), name
    assert re.search(r"^  group: immojudis-document-reading-trial$", text, re.M)
    assert re.search(r"^  cancel-in-progress: false$", text, re.M)
    timeout = re.search(r"^    timeout-minutes: (\d+)$", text, re.M)
    assert timeout and int(timeout.group(1)) <= 185
    _assert_main_only_without_persisted_credentials(text)
    assert all(re.search(r"@[0-9a-f]{40}( |$)", step.uses) for step in jobs[0].steps if step.uses)
    steps = {step.name: step for step in jobs[0].steps}
    assert [name for name, step in steps.items() if SECRET.search(step.env)] == ["Run the read-only reading trial"]
    trial = steps["Run the read-only reading trial"]
    # Les deux clés du fournisseur (LLM_PROVIDER : Claude par défaut, Replicate en retour arrière).
    assert set(re.findall(r"secrets\.([A-Z_]+)", trial.env)) == {
        "SUPABASE_DB_URL",
        "REPLICATE_API_TOKEN",
        "ANTHROPIC_API_KEY",
    }
    # Free-text inputs reach the script through the environment, never through the command line template.
    assert "python -m scripts.document_reading_trial" in trial.run and "${{" not in trial.run
    pipeline_env = parse_jobs((WORKFLOWS / "data-pipeline.yml").read_text(encoding="utf-8"))[0].env
    for setting in ("REPLICATE_MODEL", "REPLICATE_MAX_CALLS_PER_HOUR"):
        value = re.search(rf"^      {setting}: (.+)$", pipeline_env, re.M)
        assert value and f"{setting}: {value.group(1)}" in jobs[0].env, setting
    # The production profile is the control of every trial.
    from scripts.document_reading_trial import PROFILES
    from src.document_reading import PRODUCTION_PROFILE

    assert PROFILES["production"] is PRODUCTION_PROFILE


def test_recompute_secrets_reach_only_the_recompute_steps() -> None:
    jobs = parse_jobs((WORKFLOWS / "recompute-existing-sales.yml").read_text(encoding="utf-8"))
    receiving = {step.name for step in jobs[0].steps if SECRET.search(step.env)}

    assert receiving == {
        "Validate recompute without writing",
        "Validate catalogue readiness without writing",
        "Publish recomputed sales",
        "Publish catalogue readiness",
        "Refresh unresolved procedure source pages",
        "Repair and verify persisted sale procedures",
        "Report or delete sales with insufficient information",
    }
    for step in jobs[0].steps:
        if step.name in receiving:
            assert "SUPABASE_URL" in step.env and "SUPABASE_SERVICE_ROLE_KEY" in step.env


def test_dedupe_candidates_reads_production_through_the_production_environment() -> None:
    text = (WORKFLOWS / "dedupe-candidates.yml").read_text(encoding="utf-8")
    migrations = (WORKFLOWS / "apply-supabase-migrations.yml").read_text(encoding="utf-8")
    jobs = parse_jobs(text)

    # Même nom d'environnement que le workflow de migrations, sur l'unique job qui reçoit les secrets.
    assert re.search(r"^    environment: Production$", migrations, re.M)
    assert re.search(r"^    environment: Production$", text, re.M)
    assert [job.name for job in jobs] == ["report"]
    assert [job.name for job in jobs if SECRET.search(job.env)] == []
    assert [step.name for step in jobs[0].steps if SECRET.search(step.env)] == [
        "List duplicate candidates without writing"
    ]
    assert "workflow_dispatch" in text and "pull_request" not in text and "schedule" not in text


def test_photo_copy_step_runs_after_a_failed_collection_and_fails_visibly() -> None:
    text = (WORKFLOWS / "data-pipeline.yml").read_text(encoding="utf-8")
    steps = {step.name: step for step in parse_jobs(text)[0].steps}
    step = steps["Copie des photos principales"]

    # Même après une collecte en échec, mais seulement pour une collecte planifiée (pas pour une unité de la voie
    # d'enrichissement, 17/11/2026). Sautée quand les dépendances Python ne sont pas installées (échec avant démarrage).
    assert re.search(
        r"^        if: always\(\) && steps\.python-deps\.outcome == 'success' && inputs\.automatic == true"
        r" && inputs\.enrichment_only != true$",
        step.text,
        re.M,
    )
    # Jamais masquée : les échecs de photos sortent en code 0 (src/photo_mirror.py), une sélection qui
    # lève sort en 1 et doit rendre le travail rouge.
    assert "continue-on-error" not in step.text
    assert "python -m src.photo_mirror --automatic" in step.run


def _assert_main_only_without_persisted_credentials(text: str) -> None:
    # Un workflow qui écrit en production ne part que de main (condition évaluée avant l'environnement),
    # et le jeton du dépôt n'est pas laissé dans .git/config pour les étapes qui reçoivent les secrets.
    assert re.search(r"^    if: github\.ref == 'refs/heads/main'$", text, re.M)
    assert re.search(
        r"^        uses: actions/checkout@\S+.*\n        with:\n          persist-credentials: false$",
        text,
        re.M,
    )


def test_dedupe_sweep_is_manual_serialised_by_the_catalogue_lock_and_gives_secrets_to_one_step() -> None:
    text = (WORKFLOWS / "dedupe-sweep.yml").read_text(encoding="utf-8")
    jobs = parse_jobs(text)

    assert [job.name for job in jobs] == ["sweep"]
    assert re.search(r"^    environment: Production$", text, re.M)
    assert "workflow_dispatch" in text and "pull_request" not in text and "schedule" not in text
    # Pas le groupe de la collecte : ils s'annuleraient. Le verrou du catalogue (src/dedupe_apply.py) les sérialise.
    assert re.search(r"^  group: immojudis-dedupe-sweep$", text, re.M)
    assert re.search(r"^  cancel-in-progress: false$", text, re.M)
    assert [job.name for job in jobs if SECRET.search(job.env)] == []
    assert [step.name for step in jobs[0].steps if SECRET.search(step.env)] == [
        "Merge and delete duplicate sales",
        "Invalidate public cache",
    ]
    # Les ventes supprimées par le balayage quittent le catalogue : le cache public en est informé, comme après
    # la collecte, même quand le balayage échoue et sans jamais faire échouer le job.
    invalidation = next(step for step in jobs[0].steps if step.name == "Invalidate public cache")
    assert "python -m src.cache_invalidation --flush" in invalidation.text
    assert re.search(r"^\s+if: always\(\)$", invalidation.text, re.M)
    assert re.search(r"^\s+continue-on-error: true$", invalidation.text, re.M)
    assert "PIPELINE_CALLBACK_SECRET: ${{ secrets.PIPELINE_CALLBACK_SECRET }}" in invalidation.text
    assert "CRON_SECRET: ${{ secrets.CRON_SECRET }}" in invalidation.text
    assert "SITE_URL: ${{ vars.SITE_URL || 'https://immojudis.com' }}" in invalidation.text
    assert "--require-hashes" in text
    # Chaque action est épinglée par SHA de commit (40 hexadécimaux), jamais par étiquette.
    assert all(re.search(r"@[0-9a-f]{40}( |$)", step.uses) for step in jobs[0].steps if step.uses)
    assert "python -m src.dedupe_apply" in text
    _assert_main_only_without_persisted_credentials(text)


def test_dedupe_sweep_can_apply_for_one_launch_only_with_an_exact_production_confirmation() -> None:
    text = (WORKFLOWS / "dedupe-sweep.yml").read_text(encoding="utf-8")
    jobs = parse_jobs(text)

    # Two dispatch inputs: a boolean `apply` (off by default) and a text `confirm_target` (empty by default).
    assert re.search(r"^      apply:\n        description: .*\n        type: boolean\n        default: false$", text, re.M)
    assert re.search(r"^      confirm_target:\n        description: .*\n        type: string\n        default: \"\"$", text, re.M)
    # Writes need BOTH `apply` and the exact word; otherwise the repository variable decides, as before.
    assert (
        "DEDUPE_RECONCILE_ENABLED: ${{ (inputs.apply && inputs.confirm_target == 'production' && 'true')"
        " || vars.DEDUPE_RECONCILE_ENABLED || 'false' }}"
    ) in text
    # The mode variable is untouched (candidates stays read-only) and nothing in the file schedules a launch.
    assert "DEDUPE_RECONCILE_MODE: ${{ vars.DEDUPE_RECONCILE_MODE || 'apply' }}" in text
    assert "schedule" not in text and "cron" not in text
    # `apply` without the confirmation stops the job first, with no secret; inputs go through env, not the script.
    check = jobs[0].steps[0]
    assert check.name == "Check the apply confirmation" and not SECRET.search(check.env)
    assert "APPLY: ${{ inputs.apply }}" in check.text and "CONFIRM_TARGET: ${{ inputs.confirm_target }}" in check.text
    assert "${{" not in check.text.split("run:", 1)[1]
    assert '[ "$APPLY" = "true" ] && [ "$CONFIRM_TARGET" != "production" ]' in check.text and "exit 1" in check.text
    # Whatever enables the writes, the pairs come from a third input, checked by src/dedupe_approval.py.
    assert re.search(r"^      approved_pairs:\n        description: .*\n        type: string\n        default: \"\"$", text, re.M)
    assert '[ "$APPLY" = "true" ] && [ -z "$APPROVED_PAIRS" ]' in check.text
    sweep = next(step for step in jobs[0].steps if step.name == "Merge and delete duplicate sales")
    assert "DEDUPE_APPROVED_PAIRS: ${{ inputs.approved_pairs }}" in sweep.env
    assert all("${{" not in step.run for step in jobs[0].steps)
    # The cap of 100 deletions per pass is not an input: it stays in src/merge_guards.py.
    assert "max_merges" not in text.lower() and "MAX_MERGES" not in text.split("jobs:", 1)[0]
    assert "100 secondary rows" in text


def test_probable_duplicate_flags_is_manual_serialised_and_dry_by_default() -> None:
    text = (WORKFLOWS / "probable-duplicate-flags.yml").read_text(encoding="utf-8")
    jobs = parse_jobs(text)

    assert [job.name for job in jobs] == ["flag"]
    assert re.search(r"^    environment: Production$", text, re.M)
    assert "workflow_dispatch" in text and "pull_request" not in text and "schedule" not in text
    # Pas le groupe de la collecte : le verrou du catalogue (src/probable_duplicates.py) les sérialise.
    assert re.search(r"^  group: immojudis-probable-duplicate-flags$", text, re.M)
    assert "SUPABASE_DB_URL: ${{ secrets.SUPABASE_DB_URL }}" in text
    assert re.search(r"^  cancel-in-progress: false$", text, re.M)
    # Essai à blanc par défaut : la case « write » est décochée tant qu'on ne la coche pas.
    assert re.search(r"^      write:\n(?:        .*\n)*?        default: false$", text, re.M)
    assert [job.name for job in jobs if SECRET.search(job.env)] == []
    assert [step.name for step in jobs[0].steps if SECRET.search(step.env)] == ["Flag probable duplicates"]
    assert "--require-hashes" in text
    assert all(re.search(r"@[0-9a-f]{40}( |$)", step.uses) for step in jobs[0].steps if step.uses)
    assert "python -m src.probable_duplicates --write" in text
    _assert_main_only_without_persisted_credentials(text)


def test_information_agent_always_runs_main_with_secrets_on_its_two_business_steps() -> None:
    text = (WORKFLOWS / "information-agent-evidence.yml").read_text(encoding="utf-8")
    steps = {step.name: step for step in parse_jobs(text)[0].steps}

    checkout = steps["Check out repository"].text
    assert re.search(r"^\s+ref: main$", checkout, re.M)
    assert "INFORMATION_AGENT_EVIDENCE_REF" not in text
    assert "github.sha" not in checkout
    assert {name for name, step in steps.items() if SECRET.search(step.env)} == {
        "Check for queued evidence",
        "Analyze queued attachments",
    }
    assert "REPLICATE_API_TOKEN" in steps["Analyze queued attachments"].env
    assert "REPLICATE_API_TOKEN" not in steps["Check for queued evidence"].env


def test_the_page_filter_preview_reads_main_without_any_ai_key_and_passes_its_input_by_the_environment() -> None:
    text = (WORKFLOWS / "information-agent-evidence.yml").read_text(encoding="utf-8")
    jobs = {job.name: job for job in parse_jobs(text)}
    assert list(jobs) == ["process", "filter-preview"]
    # L'aperçu remplace le lot quand l'entrée est donnée, et ne tourne que sur main (environnement Production).
    assert "inputs.filter_preview_asset_id == ''" in text and "inputs.filter_preview_asset_id != ''" in text
    assert text.count("if: github.ref == 'refs/heads/main'") == 2
    steps = {step.name: step for step in jobs["filter-preview"].steps}
    assert re.search(r"^\s+ref: main$", steps["Check out repository"].text, re.M)
    preview = steps["Preview the page filter"]
    assert [name for name, step in steps.items() if SECRET.search(step.env)] == ["Preview the page filter"]
    assert set(re.findall(r"secrets\.([A-Z_]+)", preview.env)) == {"SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"}
    assert "ANTHROPIC" not in jobs["filter-preview"].env + preview.env and "REPLICATE" not in preview.env
    assert "${{" not in preview.run
    assert preview.run.strip() == 'python -m src.information_agent_evidence_page_filter_preview "$FILTER_PREVIEW_ASSET_ID"'


def test_the_arbiter_dry_run_is_manual_read_only_and_gives_secrets_to_one_step() -> None:
    text = (WORKFLOWS / "information-agent-arbiter-dry-run.yml").read_text(encoding="utf-8")
    jobs = parse_jobs(text)

    assert [job.name for job in jobs] == ["dry-run"]
    # Lancement manuel seulement : aucun horaire, aucun autre déclencheur.
    on_block = text.split("\non:\n", 1)[1].split("\npermissions:", 1)[0]
    assert re.findall(r"^  ([a-z_]+):", on_block, re.M) == ["workflow_dispatch"]
    assert "schedule" not in text and "cron" not in text
    assert re.search(r"^      fact_ids:\n        description: .*\n        required: true\n        type: string$", text, re.M)
    # Permissions minimales : la lecture du dépôt, rien d'autre, ni au niveau du workflow ni au niveau du job.
    assert re.search(r"^permissions:\n  contents: read\n\n", text, re.M)
    assert text.count("permissions:") == 1
    assert re.search(r"^    environment: Production$", text, re.M)
    assert re.search(r"^  group: immojudis-information-agent-arbiter-dry-run$", text, re.M)
    timeout = re.search(r"^    timeout-minutes: (\d+)$", text, re.M)
    assert timeout and int(timeout.group(1)) <= 15
    _assert_main_only_without_persisted_credentials(text)
    assert all(re.search(r"@[0-9a-f]{40}( |$)", step.uses) for step in jobs[0].steps if step.uses)
    steps = {step.name: step for step in jobs[0].steps}
    # Les mêmes secrets que le worker de l'analyse, à la seule étape du test à blanc.
    assert [name for name, step in steps.items() if SECRET.search(step.env)] == ["Run the arbiter dry run"]
    dry_run = steps["Run the arbiter dry run"]
    assert set(re.findall(r"secrets\.([A-Z_]+)", dry_run.env)) == {
        "SUPABASE_URL",
        "SUPABASE_SERVICE_ROLE_KEY",
        "REPLICATE_API_TOKEN",
        "ANTHROPIC_API_KEY",
    }
    # L'entrée passe par l'environnement, jamais par le gabarit du script ; le mode à blanc est toujours demandé.
    assert "${{" not in dry_run.run
    assert "args=(--dry-run)" in dry_run.run
    assert "python -m src.information_agent_auto_publication_arbiter" in dry_run.run
    # Le contrôle de l'entrée vient en premier, sans secret.
    check = jobs[0].steps[0]
    assert check.name == "Check the fact ids" and not SECRET.search(check.env)
    assert "${{" not in check.run
    # Mêmes réglages du modèle que le worker de l'analyse.
    worker_env = parse_jobs((WORKFLOWS / "information-agent-evidence.yml").read_text(encoding="utf-8"))[0].env
    for setting in (
        "LLM_ENABLED",
        "LLM_PROVIDER",
        "REPLICATE_MODEL",
        "REPLICATE_MIN_INTERVAL_SECONDS",
        "REPLICATE_MAX_RETRIES",
        "REPLICATE_MAX_CALLS_PER_HOUR",
        "ANTHROPIC_MAX_CALLS_PER_HOUR",
    ):
        value = re.search(rf"^      {setting}: (.+)$", worker_env, re.M)
        assert value and f"{setting}: {value.group(1)}" in jobs[0].env, setting


def _step_script(workflow: str, step_name: str) -> str:
    """Script d'une étape du premier travail d'un workflow, prêt pour bash."""
    text = (WORKFLOWS / workflow).read_text(encoding="utf-8")
    step = next(step for step in parse_jobs(text)[0].steps if step.name == step_name)
    lines = step.run.splitlines()
    body = [line for line in lines if line.strip() and line.strip() != "|"]
    indent = min(_indent(line) for line in body)
    return "\n".join(line[indent:] for line in body)


@pytest.mark.parametrize(
    ("fact_ids", "accepted"),
    [
        ("297ac107-e847-4082-bce5-45cec3328f17", True),
        ("297ac107-e847-4082-bce5-45cec3328f17, 7b9327d8-70e6-45d7-a9e2-09616b82470c", True),
        ("297AC107-E847-4082-BCE5-45CEC3328F17 7b9327d8-70e6-45d7-a9e2-09616b82470c", True),
        ("", False),
        ("not-a-uuid", False),
        ("297ac107-e847-4082-bce5-45cec3328f1", False),
        ("297ac107-e847-4082-bce5-45cec3328f17;rm -rf /", False),
        ("297ac107-e847-4082-bce5-45cec3328f17 $(id)", False),
        (",".join(["297ac107-e847-4082-bce5-45cec3328f17"] * 6), False),
    ],
)
def test_the_arbiter_dry_run_accepts_only_one_to_five_uuids(fact_ids: str, accepted: bool) -> None:
    result = subprocess.run(
        ["bash", "-c", _step_script("information-agent-arbiter-dry-run.yml", "Check the fact ids")],
        env={"PATH": "/usr/bin:/bin", "FACT_IDS": fact_ids},
        capture_output=True,
        text=True,
        check=False,
    )
    assert (result.returncode == 0) is accepted, result.stdout + result.stderr
    # Le refus ne recopie pas l'entrée dans le journal.
    if not accepted and fact_ids:
        assert fact_ids not in result.stdout + result.stderr


DOSSIER_AI_TRIAL = "dossier-ai-evaluation-trial.yml"


def test_the_dossier_ai_trial_is_manual_main_only_and_gives_only_the_model_key_to_the_paid_step() -> None:
    text = (WORKFLOWS / DOSSIER_AI_TRIAL).read_text(encoding="utf-8")
    jobs = parse_jobs(text)

    assert [job.name for job in jobs] == ["trial"]
    on_block = text.split("\non:\n", 1)[1].split("\npermissions:", 1)[0]
    assert re.findall(r"^  ([a-z_]+):", on_block, re.M) == ["workflow_dispatch"]
    assert re.search(r"^    if: github\.ref == 'refs/heads/main' && github\.run_attempt == 1$", text, re.M)
    assert re.search(r"^          ref: main$", text, re.M) and "persist-credentials: false" in text
    assert re.search(r"^    environment: Production$", text, re.M)
    assert re.search(r"^  group: immojudis-dossier-ai-evaluation-trial$", text, re.M)
    assert re.search(r"^  cancel-in-progress: false$", text, re.M)
    assert text.count("permissions:") == 1
    assert sorted(_workflow_permissions(text)) == ["actions: read", "contents: read"]
    # Une seule clé, à la seule étape payante ; jamais Supabase.
    steps = {step.name: step for step in jobs[0].steps}
    assert re.findall(r"secrets\.([A-Z_]+)", text) == ["ANTHROPIC_API_KEY"]
    assert [name for name, step in steps.items() if SECRET.search(step.env)] == ["Run the trial"]
    assert "SUPABASE" not in text
    assert jobs[0].steps[0].name == "Check confirmation and inputs"
    # L'étape payante finit avant le travail : l'artefact, qui porte la dépense, est toujours publié.
    job_timeout, step_timeout = (
        int(re.search(rf"^{indent}timeout-minutes: (\d+)$", text, re.M).group(1)) for indent in (" " * 4, " " * 8)
    )
    assert step_timeout + 15 <= job_timeout <= 180
    assert "if: always()" in steps["Publish the recorded answers"].text
    # La clé privée des résultats lus à part n'entre jamais dans GitHub.
    assert "private-key" not in text


@pytest.mark.parametrize(
    ("confirmation", "resumed", "accepted"),
    [
        ("ESSAI PAYANT 18 USD", "", True),
        ("ESSAI PAYANT 18 USD", "123456789", True),
        ("essai payant 18 usd", "", False),
        ("ESSAI PAYANT 5 USD", "", False),
        ("", "", False),
        ("ESSAI PAYANT 18 USD", "12 $(id)", False),
        ("ESSAI PAYANT 18 USD", "-1", False),
    ],
)
def test_the_dossier_ai_trial_needs_the_exact_sentence(confirmation: str, resumed: str, accepted: bool) -> None:
    result = subprocess.run(
        ["bash", "-c", _step_script(DOSSIER_AI_TRIAL, "Check confirmation and inputs")],
        env={"PATH": "/usr/bin:/bin", "CONFIRMATION": confirmation, "REPRISE_RUN_ID": resumed},
        capture_output=True,
        text=True,
        check=False,
    )
    assert (result.returncode == 0) is accepted, result.stdout + result.stderr


def _run_dossier_ai_step(tmp_path: Path, step: str, *, resumed: str, gh: str) -> subprocess.CompletedProcess:
    fake = tmp_path / "gh"
    fake.write_text(f"#!/bin/bash\n{gh}\n", encoding="utf-8")
    fake.chmod(0o755)
    return subprocess.run(
        ["bash", "-c", _step_script(DOSSIER_AI_TRIAL, step)],
        env={
            "PATH": f"{tmp_path}:/usr/bin:/bin",
            "GITHUB_REPOSITORY": "exemple/exemple",
            "GITHUB_RUN_ID": "40",
            "RUNNER_TEMP": str(tmp_path),
            "REPRISE_RUN_ID": resumed,
        },
        capture_output=True,
        text=True,
        check=False,
    )


@pytest.mark.parametrize(
    ("resumed", "paid_runs", "accepted"),
    [
        # Aucune exécution payante : le premier pilote, et lui seul, part sans reprise.
        ("", (), True),
        ("20", (), False),
        ("30", (20, 30), True),
        # La plus récente s'est arrêtée avant l'étape payante.
        ("20", (20,), True),
        # Un nouveau pilote ou une reprise plus ancienne oublierait la dépense.
        ("", (20, 30), False),
        ("20", (20, 30), False),
        ("25", (20, 30), False),
    ],
)
def test_the_dossier_ai_trial_always_resumes_the_latest_paid_run(
    tmp_path: Path, resumed: str, paid_runs: tuple[int, ...], accepted: bool
) -> None:
    # Comme l'API : sans `filter=all`, une exécution relancée puis refusée ne montre plus sa tentative payante.
    jobs = "".join(f'  */runs/{run}/jobs?*filter=all*) echo 1 ;;\n' for run in paid_runs)
    result = _run_dossier_ai_step(
        tmp_path,
        "Check that the latest paid run is resumed",
        resumed=resumed,
        gh=(
            'case "$*" in\n'
            '  *"/runs?branch=main&event=workflow_dispatch&"*) printf "20\\n40\\n30\\n" ;;\n'
            f"{jobs}"
            "  *) echo 0 ;;\n"
            "esac"
        ),
    )
    assert (result.returncode == 0) is accepted, result.stdout + result.stderr


def test_the_dossier_ai_trial_stops_when_the_paid_runs_cannot_be_read(tmp_path: Path) -> None:
    result = _run_dossier_ai_step(
        tmp_path, "Check that the latest paid run is resumed", resumed="", gh="exit 1"
    )
    assert result.returncode != 0


def test_the_dossier_ai_trial_refuses_a_missing_artifact(tmp_path: Path) -> None:
    step = "Download the previous trial output (resume)"
    missing = _run_dossier_ai_step(tmp_path, step, resumed="30", gh="exit 1")
    assert missing.returncode == 1 and "n'existe plus" in missing.stderr
    (tmp_path / "dossier-ai-evaluation").mkdir()
    (tmp_path / "dossier-ai-evaluation" / "essai.json").write_text("{}", encoding="utf-8")
    assert _run_dossier_ai_step(tmp_path, step, resumed="30", gh="exit 0").returncode == 0


REPAIR_WORKFLOW = "run-data-repair.yml"
REPAIR_STEP = "Count or apply the repair"
REPAIRS = ("20270103200200_fill_sale_partial_rights", "20270104125100_close_past_disputed_sales",
           "20270104130100_mark_unknown_openings", "20270104160100_count_undated_sales_no_longer_shown")


def test_the_data_repair_is_manual_main_only_and_gives_the_database_to_one_step() -> None:
    text = (WORKFLOWS / REPAIR_WORKFLOW).read_text(encoding="utf-8")
    jobs = parse_jobs(text)

    assert [job.name for job in jobs] == ["repair"]
    on_block = re.search(r"^on:\n((?:(?: .*)?\n)*)", text, re.M).group(1)
    assert re.findall(r"^  ([a-z_]+):", on_block, re.M) == ["workflow_dispatch"]
    assert re.findall(r"^      ([a-z_]+):$", on_block, re.M) == ["repair", "apply", "confirm_target"]
    # Le fichier lancé vient d'une liste fermée, la même dans le formulaire et dans l'étape.
    assert re.search(r"^      repair:\n.*\n        type: choice\n        required: true\n        options:$", on_block, re.M)
    assert tuple(re.findall(r"^          - (\S+)$", on_block, re.M)) == REPAIRS
    assert tuple(re.findall(r"^\s*(\d+_\w+)\) ;;$", jobs[0].steps[-1].run, re.M)) == REPAIRS
    for repair in REPAIRS:
        assert (WORKFLOWS.parents[1] / "supabase" / "repairs" / f"{repair}.sql").is_file()
    assert re.search(r"^      apply:\n.*\n        type: boolean\n        default: false$", on_block, re.M)
    assert re.search(r'^      confirm_target:\n.*\n        type: string\n        default: ""$', on_block, re.M)
    assert re.search(r"^    environment: Production$", text, re.M)
    assert re.search(r"^  group: immojudis-data-repair$", text, re.M)
    assert re.search(r"^  cancel-in-progress: false$", text, re.M)
    timeout = re.search(r"^    timeout-minutes: (\d+)$", text, re.M)
    assert timeout and int(timeout.group(1)) <= 15
    _assert_main_only_without_persisted_credentials(text)
    # La confirmation est contrôlée avant tout ; le seul secret du fichier va à la dernière étape.
    assert jobs[0].steps[0].name == "Check the apply confirmation"
    assert re.findall(r"secrets\.(\w+)", text) == ["SUPABASE_DB_URL"]
    assert "secrets.SUPABASE_DB_URL" in jobs[0].steps[-1].env


@pytest.mark.parametrize(
    ("apply", "confirm_target", "accepted"),
    [
        ("false", "", True),
        ("false", "production", True),
        ("true", "production", True),
        ("true", "", False),
        ("true", "Production", False),
        ("true", "production ", False),
        ("true", "staging", False),
    ],
)
def test_the_data_repair_writes_only_with_both_inputs(apply: str, confirm_target: str, accepted: bool) -> None:
    result = subprocess.run(
        ["bash", "-c", _step_script(REPAIR_WORKFLOW, "Check the apply confirmation")],
        env={"PATH": "/usr/bin:/bin", "APPLY": apply, "CONFIRM_TARGET": confirm_target},
        capture_output=True,
        text=True,
        check=False,
    )
    assert (result.returncode == 0) is accepted, result.stdout + result.stderr


def _run_data_repair(
    tmp_path: Path, *, apply: str, psql: str, repair: str = REPAIRS[0]
) -> tuple[subprocess.CompletedProcess, str]:
    """Lance l'étape avec un faux psql (corps ``psql``) ; rend le résultat et les arguments reçus (vides sans appel)."""
    fake = tmp_path / "psql"
    arguments = tmp_path / "arguments"
    fake.write_text(
        f'#!/bin/bash\nif [ "$1" = "--version" ]; then exit 0; fi\nprintf "%s\\n" "$@" > {arguments}\n{psql}\n',
        encoding="utf-8",
    )
    fake.chmod(0o755)
    result = subprocess.run(
        ["bash", "-c", _step_script(REPAIR_WORKFLOW, REPAIR_STEP)],
        env={
            "PATH": f"{tmp_path}:/usr/bin:/bin",
            "RUNNER_TEMP": str(tmp_path),
            "APPLY": apply,
            "REPAIR": repair,
            "SUPABASE_DB_URL": "postgresql://someone:hidden@db.invalid/postgres",
        },
        capture_output=True,
        text=True,
        check=False,
    )
    return result, arguments.read_text(encoding="utf-8") if arguments.exists() else ""


@pytest.mark.parametrize("repair", REPAIRS)
@pytest.mark.parametrize(("apply", "writes"), [("false", False), ("", False), ("true", True)])
def test_the_data_repair_counts_unless_apply_is_checked(
    tmp_path: Path, apply: str, writes: bool, repair: str
) -> None:
    result, arguments = _run_data_repair(tmp_path, apply=apply, psql="echo counts", repair=repair)

    assert result.returncode == 0, result.stderr
    assert result.stdout == "counts\n"
    assert ("apply=1" in arguments.splitlines()) is writes
    assert "ON_ERROR_STOP=1" in arguments.splitlines()
    assert f"supabase/repairs/{repair}.sql" in arguments.splitlines()


@pytest.mark.parametrize("repair", ["", "20261108202100_delete_empty_listings", f"../{REPAIRS[0]}", f"{REPAIRS[0]} x"])
def test_the_data_repair_refuses_a_file_outside_its_list(tmp_path: Path, repair: str) -> None:
    result, arguments = _run_data_repair(tmp_path, apply="true", psql="echo counts", repair=repair)

    assert result.returncode == 1
    assert "unknown repair" in result.stdout
    assert not arguments


@pytest.mark.parametrize(
    ("error", "shown"),
    [
        ("psql:repair.sql:78: ERROR:  55P03", "78: ERROR:  55P03"),
        ("psql:repair.sql:78: ERROR:  value of 12 rue Secrete\nDETAIL:  Failing row contains (Dupont).", "No SQLSTATE"),
        ('connection to server at "db.invalid" (192.0.2.1): FATAL:  no user "someone"', "No SQLSTATE"),
    ],
)
def test_the_data_repair_fails_without_copying_the_error(tmp_path: Path, error: str, shown: str) -> None:
    (tmp_path / "error").write_text(error + "\n", encoding="utf-8")
    result, _ = _run_data_repair(tmp_path, apply="true", psql=f"cat {tmp_path}/error >&2; exit 3")

    log = result.stdout + result.stderr
    assert result.returncode == 1
    assert shown in log
    for private in ("Secrete", "Dupont", "db.invalid", "192.0.2.1", "someone", "hidden"):
        assert private not in log


RESTORE_TEXTS_WORKFLOW = "restore-refused-document-texts.yml"


def test_the_text_restoration_is_manual_main_only_and_gives_the_database_to_one_step() -> None:
    text = (WORKFLOWS / RESTORE_TEXTS_WORKFLOW).read_text(encoding="utf-8")
    jobs = parse_jobs(text)

    assert [job.name for job in jobs] == ["restore"]
    on_block = re.search(r"^on:\n((?:(?: .*)?\n)*)", text, re.M).group(1)
    assert re.findall(r"^  ([a-z_]+):", on_block, re.M) == ["workflow_dispatch"]
    assert re.findall(r"^      ([a-z_]+):$", on_block, re.M) == ["apply", "confirm_target", "accept_paid_calls"]
    assert re.search(r"^      apply:\n.*\n        type: boolean\n        default: false$", on_block, re.M)
    assert re.search(r'^      confirm_target:\n.*\n        type: string\n        default: ""$', on_block, re.M)
    assert re.search(r'^      accept_paid_calls:\n.*\n        type: string\n        default: "0"$', on_block, re.M)
    assert re.search(r"^    environment: Production$", text, re.M)
    assert re.search(r"^  group: immojudis-restore-refused-document-texts$", text, re.M)
    assert re.search(r"^  cancel-in-progress: false$", text, re.M)
    _assert_main_only_without_persisted_credentials(text)
    # La confirmation est contrôlée avant tout ; la base va à la dernière étape seule, et aucune clé de modèle.
    assert jobs[0].steps[0].name == "Check the apply confirmation"
    secrets = ["SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_DB_URL"]
    assert re.findall(r"secrets\.(\w+)", text) == secrets
    assert all(f"secrets.{name}" in jobs[0].steps[-1].env for name in secrets)


@pytest.mark.parametrize(
    ("apply", "confirm_target", "calls", "accepted"),
    [
        ("false", "", "0", True),
        ("true", "production", "12", True),
        ("true", "", "0", False),
        ("true", "Production", "0", False),
        ("true", "production", "", False),
        ("true", "production", "-1", False),
        ("false", "", "1; id", False),
    ],
)
def test_the_text_restoration_checks_its_inputs(apply: str, confirm_target: str, calls: str, accepted: bool) -> None:
    result = subprocess.run(
        ["bash", "-c", _step_script(RESTORE_TEXTS_WORKFLOW, "Check the apply confirmation")],
        env={"PATH": "/usr/bin:/bin", "APPLY": apply, "CONFIRM_TARGET": confirm_target, "ACCEPT_PAID_CALLS": calls},
        capture_output=True,
        text=True,
        check=False,
    )
    assert (result.returncode == 0) is accepted, result.stdout + result.stderr


@pytest.mark.parametrize(
    ("apply", "arguments"),
    [("false", "--accept-paid-calls 3"), ("", "--accept-paid-calls 3"), ("true", "--accept-paid-calls 3 --apply")],
)
def test_the_text_restoration_counts_unless_apply_is_checked(tmp_path: Path, apply: str, arguments: str) -> None:
    python = tmp_path / "python"
    python.write_text('#!/bin/bash\necho "$@"\n', encoding="utf-8")
    python.chmod(0o755)
    result = subprocess.run(
        ["bash", "-c", _step_script(RESTORE_TEXTS_WORKFLOW, "Count or restore the texts")],
        env={"PATH": f"{tmp_path}:/usr/bin:/bin", "APPLY": apply, "ACCEPT_PAID_CALLS": "3"},
        capture_output=True,
        text=True,
        check=True,
    )
    assert result.stdout.strip() == f"-m src.restore_refused_texts {arguments}"


def test_the_text_restoration_reads_the_collection_cache_apart_and_only_to_count(tmp_path: Path) -> None:
    def restore_step(workflow: str) -> str:
        text = (WORKFLOWS / workflow).read_text(encoding="utf-8")
        return re.search(r"uses: actions/cache/restore@.*?(?=\n\n)", text, re.S).group(0)

    def without_comments(step: str) -> str:
        return re.sub(r"^ *#.*\n", "", step, flags=re.M)

    # Les chemins et leur ordre entrent dans la version du cache : un écart ne retrouverait aucune entrée.
    restored = restore_step(RESTORE_TEXTS_WORKFLOW)
    assert restored == without_comments(restore_step("data-pipeline.yml"))
    text = (WORKFLOWS / RESTORE_TEXTS_WORKFLOW).read_text(encoding="utf-8")
    assert re.findall(r"actions/cache\S*@", text) == ["actions/cache/restore@"]
    for name in ("Compute cache day", "Restore pipeline extraction cache", "Set the restored cache apart"):
        assert f"- name: {name}\n        if: ${{{{ !inputs.apply }}}}\n" in text

    directories = [path.removeprefix("services/data-pipeline/") for path in re.findall(r"^ +(services/\S+)$", restored, re.M)]
    for directory in directories:
        (tmp_path / directory).mkdir(parents=True)
        (tmp_path / directory / "file.json").touch()
    subprocess.run(
        ["bash", "-c", _step_script(RESTORE_TEXTS_WORKFLOW, "Set the restored cache apart")], cwd=tmp_path, check=True
    )
    assert all(list((tmp_path / directory).iterdir()) == [] for directory in directories)
    apart = tmp_path / COLLECTION_CACHE_DIR.relative_to(ROOT_DIR)
    assert len(directories) == 4 and all((apart / Path(name).name / "file.json").exists() for name in directories)


def test_the_text_restoration_finds_the_rules_and_facts_stored_by_the_pipeline() -> None:
    """Un autre agent rendrait les règles robots.txt gardées inutilisables ; un autre réglage du modèle, qui entre dans
    les clés du cache des faits, ferait repayer les extractions."""
    names = (
        "AUCTION_USER_AGENT",
        "REPLICATE_MODEL", "LLM_PROMPT_VERSION", "LLM_FACT_PROMPT_VERSION", "LLM_FACT_CHUNK_CHARS",
        "LLM_FACT_MAX_CHUNKS", "LLM_ENABLED",
    )  # fmt: skip

    def values(workflow: str) -> dict[str, str]:
        text = (WORKFLOWS / workflow).read_text(encoding="utf-8")
        return {name: re.search(rf"^      {name}: (.+)$", text, re.M).group(1) for name in names}

    assert values(RESTORE_TEXTS_WORKFLOW) == values("data-pipeline.yml")


def test_dvf_and_training_secrets_reach_only_their_python_step() -> None:
    for name, step_name in (
        ("dvf-import.yml", "Download and import DVF resources"),
        ("refresh-commune-market-trends.yml", "Refresh commune market trends"),
        ("reference-data-import.yml", "Import reference data"),
        ("valuation-model-training.yml", "Train, validate and publish"),
        ("photo-mirror-backfill.yml", "Copy main photos"),
    ):
        steps = parse_jobs((WORKFLOWS / name).read_text(encoding="utf-8"))[0].steps
        assert [step.name for step in steps if SECRET.search(step.env)] == [step_name], name


def test_document_backlog_is_a_manual_mode_of_the_data_pipeline() -> None:
    text = (WORKFLOWS / "data-pipeline.yml").read_text(encoding="utf-8")
    on_block = text.split("\npermissions:", 1)[0]
    inputs = re.findall(r"^      ([a-z_]+):\n        description:", on_block, re.M)

    # GitHub caps workflow_dispatch inputs; keep within the historic limit of 10.
    assert len(inputs) <= 10
    assert "documents_backlog" in inputs and "documents_budget_minutes" in inputs
    assert re.search(r"^on:\n  workflow_dispatch:\n", text, re.M)
    job = parse_jobs(text)[0]
    steps = {step.name: step for step in job.steps}
    pipeline = steps["Run manually requested pipeline"]
    assert "python -m src.document_backlog" in pipeline.run
    assert 'if [ "$REQUESTED_DOCUMENTS_BACKLOG" = "true" ]' in pipeline.run
    assert "REQUESTED_DOCUMENTS_BACKLOG: ${{ github.event.inputs.documents_backlog }}" in pipeline.env
    assert "PDF_HOST_MIN_DELAY_SECONDS: 2" in job.env


def test_the_manual_source_choices_are_the_sources_of_the_pipeline() -> None:
    text = (WORKFLOWS / "data-pipeline.yml").read_text(encoding="utf-8")
    lines = text.split("\npermissions:", 1)[0].splitlines()
    source = lines.index("      source:")
    options = lines.index("        options:", source)
    block, _ = _block(lines, options, 8)
    choices = [re.fullmatch(r"\s+- (\S+)", line).group(1) for line in block.splitlines() if line.strip()]

    assert choices == ["all", *SOURCE_NAMES]


def test_migration_secrets_reach_only_the_steps_that_use_the_database() -> None:
    jobs = {
        job.name: job
        for job in parse_jobs((WORKFLOWS / "apply-supabase-migrations.yml").read_text(encoding="utf-8"))
    }
    assert set(jobs) == {"validate", "apply", "release"}
    # La validation et la mise en ligne n'ont ni secret ni environnement : seulement le jeton du dépôt.
    assert [step.name for step in jobs["validate"].steps if SECRET.search(step.env)] == []
    assert [step.name for step in jobs["release"].steps if SECRET.search(step.env)] == []
    receiving = {step.name: step for step in jobs["apply"].steps if SECRET.search(step.env)}
    assert set(receiving) == {
        "Apply pending migrations",
        "Apply reviewed concurrent index operations",
        "Configure the 15-minute health scheduler",
        "Detect production schema drift",
    }
    # CRON_SECRET (qui autorise aussi les routes Vercel Cron) ne part que vers le planificateur de santé.
    assert [name for name, step in receiving.items() if "CRON_SECRET" in step.env] == [
        "Configure the 15-minute health scheduler"
    ]
    # Les étapes d'installation et de provenance ne voient aucun secret.
    for step in jobs["apply"].steps:
        if step.name in {"Install project tooling", "Pin npm"} or "release-manifest" in step.run:
            assert not SECRET.search(step.env), step.name


def test_apply_migrations_stays_manual_and_requires_green_ci_on_the_commit() -> None:
    text = (WORKFLOWS / "apply-supabase-migrations.yml").read_text(encoding="utf-8")
    on_block = text.split("\npermissions:", 1)[0]
    # Le propriétaire garde le déclenchement : aucune application automatique en production.
    assert re.search(r"^on:\n  workflow_dispatch:\n", on_block, re.M)
    for trigger in ("push:", "schedule:", "pull_request", "workflow_run", "workflow_call"):
        assert trigger not in on_block, trigger
    jobs = {job.name: job for job in parse_jobs(text)}
    blocks = job_blocks(text)
    validate = blocks["validate"]
    apply_job = blocks["apply"]
    # Droits minimaux de la validation : lecture du dépôt et des contrôles, rien d'autre.
    permissions = re.search(r"^    permissions:\n((?:      .+\n)+)", validate, re.M)
    assert permissions is not None
    assert permissions.group(1).splitlines() == ["      contents: read", "      checks: read"]
    assert "environment:" not in validate
    # Le garde de CI est dans la validation, dont l'application dépend.
    assert "run: node scripts/check-commit-ci-green.mjs" in validate
    assert "GITHUB_TOKEN: ${{ github.token }}" in validate
    assert re.search(r"^    needs: validate\n    if: needs\.validate\.result == 'success'$", apply_job, re.M)
    assert re.search(r"^    environment: Production$", apply_job, re.M)
    assert [step.name for step in jobs["validate"].steps][-1] == "Require every CI check of the commit to be green"
    # Le dernier travail met en ligne le commit appliqué, seulement après une application réussie.
    assert list(blocks) == ["validate", "apply", "release"]
    _assert_moves_production_without_secret(
        blocks["release"],
        jobs["release"],
        needs="apply",
        condition="needs.apply.result == 'success' && github.ref == 'refs/heads/main'",
    )


def job_blocks(text: str) -> dict[str, str]:
    """Texte de chaque travail du workflow, dans l'ordre du fichier."""
    body = text.split("\njobs:\n", 1)[1]
    parts = re.split(r"(?m)^  ([A-Za-z0-9_-]+):\s*$", body)
    return dict(zip(parts[1::2], parts[2::2], strict=True))


# Les deux travaux qui font avancer `production` (`advance` de release-production.yml, `release` de
# apply-supabase-migrations.yml) : exactement ces étapes.
# (nom, clés, action sans version ou commande, lignes de `with`, clés d'env)
MOVE_PRODUCTION_STEPS = [
    (
        "Check out repository",
        ("name", "uses", "with"),
        "actions/checkout",
        ("ref: ${{ github.sha }}", "fetch-depth: 0", "persist-credentials: false"),
        (),
    ),
    (
        "Move production forward to this commit (fast-forward only)",
        ("name", "env", "run"),
        "node scripts/advance-production-branch.mjs",
        (),
        ("SHA", "GH_TOKEN", "REPO"),
    ),
]


def _step_signature(step: Step) -> tuple:
    keys = tuple(re.findall(r"^        ([a-z-]+):", step.text, re.M))
    with_block = re.search(r"^        with:\n((?:          .+\n?)+)", step.text, re.M)
    with_lines = tuple(line.strip() for line in with_block.group(1).splitlines()) if with_block else ()
    env_keys = tuple(re.findall(r"^          ([A-Za-z_]+):", step.env, re.M))
    return (step.name, keys, step.uses.split("@")[0] or step.run, with_lines, env_keys)


def _assert_moves_production_without_secret(block: str, job: Job, *, needs: str, condition: str) -> None:
    # Le seul travail qui écrit dans le dépôt : le jeton du workflow avec `contents: write`, rien d'autre.
    assert re.findall(r"^    ([a-z-]+):", block, re.M) == [
        "name",
        "needs",
        "if",
        "runs-on",
        "timeout-minutes",
        "permissions",
        "steps",
    ]
    assert re.search(rf"^    needs: {needs}\n    if: {re.escape(condition)}$", block, re.M)
    permissions = re.search(r"^    permissions:\n((?:      .+\n)+)", block, re.M)
    assert permissions is not None
    assert permissions.group(1).splitlines() == ["      contents: write"]
    assert not SECRET.search(block)
    assert [_step_signature(step) for step in job.steps] == MOVE_PRODUCTION_STEPS
    # Les entrées passent par l'environnement, jamais par le texte de la commande.
    moving = job.steps[-1]
    for line in ("SHA: ${{ github.sha }}", "GH_TOKEN: ${{ github.token }}", "REPO: ${{ github.repository }}"):
        assert line in moving.env, line
    # Le script ne pousse qu'une fois, en avance rapide, sur la seule branche production.
    script = (WORKFLOWS.parents[1] / "scripts" / "advance-production-branch.mjs").read_text(encoding="utf-8")
    assert 'export const PRODUCTION_REF = "refs/heads/production";' in script
    assert script.count('"push"') == 1
    assert re.findall(r"git\(\[[^\]]*\bpush\b[^\]]*\]\)", script) == [
        'git(["push", "--porcelain", remote, `${sha}:${PRODUCTION_REF}`])'
    ]


def test_apply_auth_config_is_manual_main_only_plan_by_default_and_gives_the_token_to_one_step() -> None:
    text = (WORKFLOWS / "apply-supabase-auth-config.yml").read_text(encoding="utf-8")
    on_block = text.split("\npermissions:", 1)[0]
    jobs = {job.name: job for job in parse_jobs(text)}

    # Déclenchement manuel seul, jamais automatique.
    assert re.search(r"^on:\n  workflow_dispatch:\n", on_block, re.M)
    for trigger in ("push:", "schedule:", "pull_request", "workflow_run", "workflow_call"):
        assert trigger not in on_block, trigger
    # Entrées : `plan` par défaut, `apply` seulement avec la confirmation exacte, variante et expéditeur.
    assert re.search(r"^      mode:\n(?:        .*\n)*?        options:\n          - plan\n          - apply\n        default: plan$", text, re.M)
    assert re.search(r"^      variant:\n(?:        .*\n)*?        options:\n          - principal\n          - retour-arriere\n        default: principal$", text, re.M)
    assert re.search(r"^      confirm_target:\n(?:        .*\n)*?        default: \"\"$", text, re.M)
    assert re.search(r"^      sender_email:\n(?:        .*\n)*?        required: false$", text, re.M)
    assert re.search(r"^      sender_name:\n(?:        .*\n)*?        required: false$", text, re.M)
    # Une seule exécution à la fois, jamais annulée en cours d'écriture.
    assert re.search(r"^concurrency:\n  group: immojudis-supabase-auth-config\n  cancel-in-progress: false$", text, re.M)
    assert set(jobs) == {"validate", "configure"}
    # La validation (événement, branche main, confirmation) n'a ni secret ni environnement.
    validate = text.split("  validate:\n", 1)[1].split("\n  configure:\n", 1)[0]
    assert "environment:" not in validate and not SECRET.search(validate)
    assert 'refs/heads/main' in validate
    assert '[ "$MODE" = "apply" ] && [ "$CONFIRM_TARGET" != "production" ]' in validate
    assert "${{" not in validate.split("run:", 1)[1]
    # L'écriture ne part que de main, après la validation, dans l'environnement Production.
    configure = text.split("\n  configure:\n", 1)[1]
    assert re.search(r"^    needs: validate$", configure, re.M)
    assert re.search(r"^    environment: Production$", configure, re.M)
    _assert_main_only_without_persisted_credentials(text)
    # Le jeton Supabase ne part que vers l'étape qui appelle l'API de gestion ; les entrées passent par env.
    assert [job.name for job in jobs.values() if SECRET.search(job.env)] == []
    receiving = [step for step in jobs["configure"].steps if SECRET.search(step.env)]
    assert [step.name for step in receiving] == ["Plan or apply the auth configuration"]
    assert "SUPABASE_ACCESS_TOKEN: ${{ secrets.SUPABASE_ACCESS_TOKEN }}" in receiving[0].env
    assert "${{" not in receiving[0].run
    assert "node scripts/apply-supabase-auth-config.mjs" in receiving[0].run
    assert "db:migrate" not in text and "npm ci" not in text
    # Chaque action est épinglée par SHA de commit ; la sauvegarde est téléversée en mode apply seulement.
    assert all(re.search(r"@[0-9a-f]{40}( |$)", step.uses) for step in jobs["configure"].steps if step.uses)
    upload = next(step for step in jobs["configure"].steps if step.name == "Upload the rollback backup")
    assert re.search(r"^        if: always\(\) && inputs\.mode == 'apply'$", upload.text, re.M)
    assert "immojudis-supabase-auth-config-backup" in upload.text


def test_production_release_moves_the_branch_only_after_the_pending_check_and_without_secret() -> None:
    text = (WORKFLOWS / "release-production.yml").read_text(encoding="utf-8")
    on_block = text.split("\npermissions:", 1)[0]
    jobs = {job.name: job for job in parse_jobs(text)}
    blocks = job_blocks(text)

    # Chaque push sur main ; chaque jour, en filet des migrations en attente et des avances manquées ; à la
    # main pour relancer après une base injoignable.
    assert re.findall(r"^  ([a-z_]+):", on_block, re.M) == ["push", "schedule", "workflow_dispatch"]
    assert re.search(
        r'^  push:\n    branches: \[main\]\n  schedule:\n    - cron: "\d+ \d+ \* \* \*"\n  workflow_dispatch:\n',
        on_block,
        re.M,
    )
    assert _workflow_permissions(text) == ["contents: read"]
    # Jamais deux mises en ligne en même temps, jamais une mise en ligne annulée en cours.
    assert re.search(r"^concurrency:\n  group: immojudis-production-release\n  cancel-in-progress: false$", text, re.M)
    assert list(blocks) == ["pending", "advance"]
    # La lecture : environnement Production, secrets de la base sur la seule étape de comparaison, qui
    # n'applique rien.
    pending = blocks["pending"]
    assert re.search(r"^    environment: Production$", pending, re.M)
    assert re.search(r"^    timeout-minutes: \d+$", pending, re.M)
    assert "persist-credentials: false" in pending and "permissions:" not in pending
    steps = {step.name: step for step in jobs["pending"].steps}
    first = jobs["pending"].steps[0]
    assert first.name == "Check the revision under inspection is main" and "refs/heads/main" in first.run
    compare = "Compare main migrations with production history (read-only)"
    assert [name for name, step in steps.items() if SECRET.search(step.env)] == [compare]
    assert steps[compare].run == "node scripts/apply-supabase-migrations.mjs --dry-run --fail-on-pending"
    assert [name for name, step in steps.items() if "apply-supabase-migrations.mjs" in step.run] == [compare]
    assert "db:migrate" not in text and "continue-on-error" not in text
    # Un échec s'explique en annotation et dans le résumé du run ; il ne masque jamais l'échec.
    explain = steps["Say what to do about the failure"]
    assert re.search(r"^        if: failure\(\) && steps\.compare\.outcome == 'failure'$", explain.text, re.M)
    assert "::error" in explain.run
    # Vercel publie `production` : le commit attend hors ligne, il faut appliquer les migrations.
    assert explain.run.count("Ce commit n'est pas en ligne") == 2
    assert "Apply Supabase Migrations" in explain.run and "déjà en ligne" not in explain.run
    # L'écriture : seulement après une lecture verte, sans secret ni environnement.
    _assert_moves_production_without_secret(
        blocks["advance"],
        jobs["advance"],
        needs="pending",
        condition="needs.pending.result == 'success' && github.ref == 'refs/heads/main'",
    )


def test_every_workflow_that_names_an_environment_names_production() -> None:
    # data-pipeline.yml n'en nomme pas : il est lancé automatiquement par l'application
    # (workflow_dispatch par API) ; lui ajouter `environment:` le soumettrait aux protections de
    # l'environnement (relecteurs requis, délai) et pourrait bloquer la collecte planifiée. Décision du
    # propriétaire en attente. Les autres workflows qui écrivent en production utilisent tous le même nom.
    names = {
        name
        for path in _workflows()
        for name in re.findall(r"^    environment: (\S+)$", path.read_text(encoding="utf-8"), re.M)
    }
    assert names == {"Production"}


def _workflow_permissions(text: str) -> list[str]:
    """Lignes du bloc `permissions:` du niveau workflow, sans les commentaires."""
    lines = text.splitlines()
    block, _ = _block(lines, lines.index("permissions:"), 0)
    return [line.strip() for line in block.splitlines() if line.strip() and not line.strip().startswith("#")]


def _write_permissions(text: str) -> set[tuple[str, str]]:
    """(travail, ou « (workflow) », permission) de chaque écriture accordée au jeton du workflow."""
    found = {("(workflow)", line.split(":")[0]) for line in _workflow_permissions(text) if line.endswith(": write")}
    for job, block in job_blocks(text).items():
        permissions = re.search(r"^    permissions:\n((?:      .*\n)+)", block, re.M)
        if permissions:
            for line in permissions.group(1).splitlines():
                if line.strip().endswith(": write"):
                    found.add((job, line.strip().split(":")[0]))
    return found


# Écritures accordées au jeton des workflows : liste fermée, avec la raison de chacune.
WRITE_PERMISSIONS = {
    ("codeql.yml", "(workflow)", "security-events"): "CodeQL publie ses résultats dans l'onglet Security",
    ("dependabot-auto-merge.yml", "patch-only", "contents"): "active la fusion automatique d'une PR Dependabot",
    ("dependabot-auto-merge.yml", "patch-only", "pull-requests"): "active la fusion automatique d'une PR Dependabot",
    ("release-production.yml", "advance", "contents"): "fait avancer la branche production",
    ("apply-supabase-migrations.yml", "release", "contents"): "fait avancer la branche production",
}

# `${{ … }}` dans le texte d'un `run:` : seulement ces cas, aucun ne porte une valeur qu'un tiers choisit.
RUN_EXPRESSIONS = {
    ("outcome-judilibre.yml", "ingest", "Publish bounded run summary"): (
        "github.event_name, et une sortie du travail gate que son propre script écrit à true ou false"
    ),
    ("valuation-model-training.yml", "train", "Train, validate and publish"): (
        "matrix.segment, tiré d'une entrée de type choice (liste fermée) d'un lancement manuel"
    ),
}


def _run_expressions(path: Path) -> set[tuple[str, str, str]]:
    return {
        (path.name, job.name, step.name)
        for job in parse_jobs(path.read_text(encoding="utf-8"))
        for step in job.steps
        if "${{" in step.run
    }


@pytest.mark.parametrize("path", _workflows(), ids=lambda path: path.name)
def test_no_workflow_runs_for_events_of_third_party_code(path: Path) -> None:
    text = path.read_text(encoding="utf-8")
    on = re.search(r"^on:(.*\n(?:(?: .*)?\n)*)", text, re.M)
    assert on is not None
    assert "pull_request_target" not in on.group(1) and "workflow_run" not in on.group(1)


@pytest.mark.parametrize("path", _workflows(), ids=lambda path: path.name)
def test_every_write_permission_is_in_the_closed_list(path: Path) -> None:
    text = path.read_text(encoding="utf-8")
    assert "write-all" not in text
    # Toujours la forme en bloc, pour que la lecture ci-dessous voie chaque permission.
    assert not re.search(r"^[ \t]*permissions:[ \t]*[^\s#]", text, re.M)
    allowed = {(job, permission) for (name, job, permission) in WRITE_PERMISSIONS if name == path.name}
    assert _write_permissions(text) <= allowed


@pytest.mark.parametrize("path", _workflows(), ids=lambda path: path.name)
def test_every_external_action_is_pinned_to_a_commit(path: Path) -> None:
    uses = re.findall(r"^\s*(?:- )?uses:\s*[\"']?([^\s\"']+)", path.read_text(encoding="utf-8"), re.M)
    assert [use for use in uses if not use.startswith("./") and not re.search(r"@[0-9a-f]{40}$", use)] == []


@pytest.mark.parametrize("path", _workflows(), ids=lambda path: path.name)
def test_no_expression_is_interpolated_in_a_run_script_outside_the_listed_cases(path: Path) -> None:
    assert _run_expressions(path) <= set(RUN_EXPRESSIONS)


def test_the_closed_lists_name_only_what_exists() -> None:
    writes = {
        (path.name, job, permission)
        for path in _workflows()
        for job, permission in _write_permissions(path.read_text(encoding="utf-8"))
    }
    assert writes == set(WRITE_PERMISSIONS)
    expressions = set().union(*(_run_expressions(path) for path in _workflows()))
    assert expressions == set(RUN_EXPRESSIONS)


def test_codeql_analyses_the_code_and_the_workflows() -> None:
    text = (WORKFLOWS / "codeql.yml").read_text(encoding="utf-8")
    assert re.findall(r"^        language: \[(.+)\]$", text, re.M) == ["javascript-typescript, python, actions"]
    # `actions` lit .github/workflows/ par défaut : la configuration commune ne restreint ni n'exclut ce dossier.
    config = (WORKFLOWS.parent / "codeql" / "codeql-config.yml").read_text(encoding="utf-8")
    assert not re.search(r"^paths:", config, re.M) and ".github" not in config


# --- Clés du fournisseur d'IA (LLM_PROVIDER : Claude par défaut, Replicate en retour arrière) -------------------------

REPLICATE_ONLY_IF_ROLLBACK = (
    "REPLICATE_API_TOKEN: ${{ vars.LLM_PROVIDER == 'replicate' && secrets.REPLICATE_API_TOKEN || '' }}"
)
ANTHROPIC_ONLY_IF_CLAUDE = "ANTHROPIC_API_KEY: ${{ vars.LLM_PROVIDER != 'replicate' && secrets.ANTHROPIC_API_KEY || '' }}"
AI_WORKFLOWS = (
    "data-pipeline.yml",
    "information-agent-evidence.yml",
    "fact-chunk-trial.yml",
    "document-reading-trial.yml",
    "information-agent-evaluation-trial.yml",
    "information-agent-arbiter-dry-run.yml",
)


def _secret_lines(text: str, name: str) -> list[str]:
    return [line.strip() for line in text.splitlines() if line.strip().startswith(f"{name}:")]


@pytest.mark.parametrize("name", AI_WORKFLOWS)
def test_the_replicate_token_is_given_only_for_the_rollback(name: str) -> None:
    text = (WORKFLOWS / name).read_text(encoding="utf-8")
    lines = _secret_lines(text, "REPLICATE_API_TOKEN")
    assert lines and set(lines) == {REPLICATE_ONLY_IF_ROLLBACK}


@pytest.mark.parametrize("name", AI_WORKFLOWS[1:])
def test_the_agent_and_trial_workflows_give_the_anthropic_key_only_when_claude_reads(name: str) -> None:
    text = (WORKFLOWS / name).read_text(encoding="utf-8")
    assert _secret_lines(text, "ANTHROPIC_API_KEY") == [ANTHROPIC_ONLY_IF_CLAUDE]


def test_the_pipeline_keeps_the_anthropic_key_for_the_reading_of_the_pieces_and_trims_the_provider() -> None:
    text = (WORKFLOWS / "data-pipeline.yml").read_text(encoding="utf-8")
    # The reading of the pieces by Claude (document_vision_pass) calls Anthropic whatever LLM_PROVIDER says.
    assert _secret_lines(text, "ANTHROPIC_API_KEY") == ["ANTHROPIC_API_KEY: ${{ secrets.ANTHROPIC_API_KEY }}"]
    # The manual runs read the provider like Python: trimmed and lower-cased.
    assert 'provider="${LLM_PROVIDER,,}"' in text
    assert 'provider="${provider#"${provider%%[![:space:]]*}"}"' in text
    assert 'provider="${provider%"${provider##*[![:space:]]}"}"' in text
    assert 'if [ "$provider" = "replicate" ]; then' in text
    benchmark = text.split("\n  model-benchmark:\n", 1)[1].split("\n    steps:", 1)[0]
    assert "if: github.event_name == 'workflow_dispatch' && inputs.model_benchmark && vars.LLM_PROVIDER == 'replicate'" in benchmark


@pytest.mark.parametrize("name", AI_WORKFLOWS)
def test_the_hourly_cap_of_claude_is_written_next_to_the_replicate_settings(name: str) -> None:
    from src.config import DEFAULT_ANTHROPIC_MAX_CALLS_PER_HOUR

    text = (WORKFLOWS / name).read_text(encoding="utf-8")
    assert re.findall(r"^\s+ANTHROPIC_MAX_CALLS_PER_HOUR:\s*(.+?)\s*$", text, re.MULTILINE) == ['"120"']
    assert DEFAULT_ANTHROPIC_MAX_CALLS_PER_HOUR == 120
    assert "REPLICATE_MAX_CALLS_PER_HOUR: 60" in text
