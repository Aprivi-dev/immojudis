from __future__ import annotations

import logging
import math
import os
from collections.abc import Mapping
from pathlib import Path

from dotenv import load_dotenv

LOGGER = logging.getLogger(__name__)
# httpx écrit en INFO l'adresse de chaque requête : celles de la base portent l'URL des ventes, et le journal est public.
# Réglé ici, que toutes les commandes chargent.
logging.getLogger("httpx").setLevel(logging.WARNING)

ROOT_DIR = Path(__file__).resolve().parents[1]
DATA_DIR = ROOT_DIR / "data"
RAW_DIR = DATA_DIR / "raw"
PROCESSED_DIR = DATA_DIR / "processed"
DOCUMENTS_DIR = DATA_DIR / "documents"
PDF_TEXTS_DIR = RAW_DIR / "pdf_texts"
PDF_DOCUMENT_TEXTS_DIR = PDF_TEXTS_DIR / "documents"
DOCLING_TEXTS_DIR = RAW_DIR / "docling_texts"
LLM_EXTRACTIONS_DIR = PROCESSED_DIR / "llm_extractions"
# Identifies the crawler honestly; never impersonate a browser.
DEFAULT_USER_AGENT = "ImmojudisBot/1.0 (+https://immojudis.com/contact)"
DEFAULT_REPLICATE_MODEL = "qwen/qwen3-7-plus"
DEFAULT_LLM_PROMPT_VERSION = "auction_llm_v10_structured_display"
DEFAULT_LLM_FACT_PROMPT_VERSION = "auction_facts_v1"
DEFAULT_REPLICATE_WAIT_SECONDS = 60
MAX_REPLICATE_WAIT_SECONDS = 60
DEFAULT_REPLICATE_CANCEL_AFTER = "5m"
# Noms d'environnement que ``src.autonomous_runner`` pose pour le passage qu'il lance.
AUTONOMOUS_RUN_ID_ENV = "PIPELINE_AUTONOMOUS_RUN_ID"
CADASTRE_ENRICH_ENABLED_ENV = "CADASTRE_ENRICH_ENABLED"
DPE_ENRICH_ENABLED_ENV = "DPE_ENRICH_ENABLED"
REPLICATE_CANCEL_AFTER_ENV = "REPLICATE_CANCEL_AFTER"
# Clé de l'API Anthropic : le lanceur autonome ne la transmet qu'aux passages qui appellent Claude
# (src.autonomous_runner, ``llm_key_env``).
ANTHROPIC_API_KEY_ENV = "ANTHROPIC_API_KEY"
# Fournisseur des appels de texte et d'image du pipeline (src.enrichment.llm_client.create_llm_client), seul réglage
# du retour arrière : « replicate » rend le comportement d'avant le 22/11/2026. Lu de la même façon que le pied des
# messages de l'agent (src/lib/information-agent-ai-provider.ts) : espaces retirés, minuscules, vide = défaut.
LLM_PROVIDER_ENV = "LLM_PROVIDER"
ANTHROPIC_PROVIDER = "anthropic"
REPLICATE_PROVIDER = "replicate"
LLM_PROVIDERS = (ANTHROPIC_PROVIDER, REPLICATE_PROVIDER)
DEFAULT_LLM_PROVIDER = ANTHROPIC_PROVIDER
DEFAULT_ANTHROPIC_TEXT_MODEL = "claude-haiku-5-5"
# Plafond horaire des appels de texte à Anthropic. Le compteur horaire est celui du fournisseur, partagé avec la
# lecture des pièces par Claude (plafond 60, src.enrichment.anthropic_reader) : elle cède la place la première.
DEFAULT_ANTHROPIC_MAX_CALLS_PER_HOUR = 120


# Replicate ne reçoit aucune donnée sans accord de sous-traitance signé (art. 28 et 44 RGPD, audit du 07/12/2026) :
# le retour arrière exige que le propriétaire, accord signé, pose cette variable à « true ». Absente par défaut.
REPLICATE_DPA_SIGNED_ENV = "REPLICATE_DPA_SIGNED"
REPLICATE_DPA_MISSING_MESSAGE = (
    "Replicate refusé : aucun accord de sous-traitance signé avec Replicate (REPLICATE_DPA_SIGNED absent ou faux). "
    "Garder LLM_PROVIDER=anthropic, ou signer l'accord puis poser REPLICATE_DPA_SIGNED=true."
)


def llm_provider() -> str:
    """Fournisseur configuré (``LLM_PROVIDER``) ; une valeur hors de :data:`LLM_PROVIDERS` est rendue telle quelle."""
    return (os.getenv(LLM_PROVIDER_ENV) or "").strip().lower() or DEFAULT_LLM_PROVIDER


def replicate_dpa_signed() -> bool:
    """L'accord de sous-traitance avec Replicate est déclaré signé (``REPLICATE_DPA_SIGNED`` vrai)."""
    return env_flag(REPLICATE_DPA_SIGNED_ENV, False)


def fact_fingerprint_model(settings: Mapping[str, object]) -> str:
    """Modèle nommé dans les empreintes des faits : ``REPLICATE_MODEL``, quel que soit le fournisseur qui lit.

    Clés des faits (morceaux, entrée complète, agrégat ancien), manifeste comparé et révision des tâches
    d'enrichissement le portent. Comme ``FACT_FINGERPRINT_CHUNK_CHARS``, l'empreinte ne suit pas l'appel : passer de
    Replicate à Claude (22/11/2026) ne périme aucune extraction déjà faite, seules les ventes nouvelles ou dont le
    texte change sont lues par le nouveau fournisseur. Changer ``REPLICATE_MODEL`` les relance toutes, comme avant.
    """
    return str(settings.get("replicate_model") or "")


class EncheresPubliquesAccessNotAuthorized(RuntimeError):
    """Raised before any Encheres Publiques request without an approved gate."""


def encheres_publiques_access_enabled(settings: Mapping[str, object]) -> bool:
    """Return whether the source toggle and the separate access gate are on.

    Keeping these two switches separate prevents a benchmark toggle from being
    interpreted as permission to use a source whose access arrangement has not
    been configured yet.
    """

    return (
        settings.get("enable_encheres_publiques_benchmark") is True
        and settings.get("encheres_publiques_access_authorized") is True
    )


class DirectDatabaseMissing(RuntimeError):
    """Supabase is configured without ``SUPABASE_DB_URL``: the catalogue has no other write path."""


DIRECT_DATABASE_MISSING_MESSAGE = (
    "SUPABASE_DB_URL is required: the catalogue is written through direct PostgreSQL only (no REST write path)"
)


def user_agent() -> str:
    """``AUCTION_USER_AGENT``, or ``DEFAULT_USER_AGENT`` when it is unset or blank."""
    return (os.getenv("AUCTION_USER_AGENT") or "").strip() or DEFAULT_USER_AGENT


def supabase_configured(settings: Mapping[str, object]) -> bool:
    """Without the Supabase URL and service key, the pipeline only exports local files."""
    return bool(settings.get("supabase_url") and settings.get("supabase_service_role_key"))


def direct_database_url(settings: Mapping[str, object]) -> str:
    db_url = settings.get("supabase_db_url")
    if not db_url:
        raise DirectDatabaseMissing(DIRECT_DATABASE_MISSING_MESSAGE)
    return str(db_url)


def require_encheres_publiques_access(settings: Mapping[str, object]) -> None:
    """Fail closed before constructing a client for Encheres Publiques."""

    if not encheres_publiques_access_enabled(settings):
        raise EncheresPubliquesAccessNotAuthorized(
            "Encheres Publiques is disabled until source access is explicitly authorized"
        )

# Sources collected by ``src.main --source``: the reference list. The choices of ``data-pipeline.yml`` and the
# admin list ``SCROLL_SOURCES`` of ``src/lib`` are checked against it (tests/test_workflow_security.py,
# tests/test_typescript_contracts.py).
SOURCE_NAMES = (
    "avoventes",
    "licitor",
    "vench",
    "info_encheres",
    "encheres_publiques",
    "petites_affiches",
    "cessions_etat",
    "agrasc",
    "encheres_immobilieres",
    "notaires",
)
# Sources collected in a child process unless ``SOURCE_PROCESS_ISOLATION_SOURCES`` says otherwise.
PROCESS_ISOLATED_SOURCES = ("vench", "avoventes", "petites_affiches")

FRANCE_DEPARTMENTS = (
    *(f"{department:02d}" for department in range(1, 96)),
    "2A",
    "2B",
    "971",
    "972",
    "973",
    "974",
    "975",
    "976",
    "977",
    "978",
    "986",
    "987",
    "988",
)
def _target_departments_from_env() -> tuple[str, ...]:
    load_dotenv(ROOT_DIR / ".env")
    raw = (os.getenv("TARGET_DEPARTMENTS") or "").strip()
    if not raw:
        return FRANCE_DEPARTMENTS
    if raw.lower() in {"all", "france", "france_entire"}:
        return FRANCE_DEPARTMENTS
    requested = tuple(part.strip().upper() for part in raw.split(",") if part.strip())
    valid = set(FRANCE_DEPARTMENTS)
    unknown = [department for department in requested if department not in valid]
    if unknown:
        raise ValueError(f"Unsupported TARGET_DEPARTMENTS: {', '.join(unknown)}")
    return requested


TARGET_DEPARTMENTS = _target_departments_from_env()
# Backward-compatible import for old scraper function names.
FRENCH_POSTAL_CODE_PATTERN = r"(?:(?:0[1-9]|[1-8]\d|9[0-5])\d{3}|97[1-8]\d{2}|98[6-8]\d{2})"


TRUE_WORDS = frozenset({"1", "true", "yes", "on"})
FALSE_WORDS = frozenset({"0", "false", "no", "off"})


def is_true_value(value: object) -> bool:
    """Réglage vrai : le booléen ``True``, ou un mot de ``TRUE_WORDS`` (casse et espaces ignorés)."""
    if isinstance(value, str):
        return value.strip().lower() in TRUE_WORDS
    return value is True


def env_flag(name: str, default: bool) -> bool:
    """Interrupteur lu dans l'environnement : absent, ``default`` ; présent, vrai seulement pour un mot de
    ``TRUE_WORDS``. Une valeur vide ou inconnue vaut donc faux, même quand ``default`` est vrai."""
    raw = os.getenv(name)
    return default if raw is None else is_true_value(raw)


def env_override(name: str) -> bool | None:
    """Forçage explicite d'un comportement qui a sa propre règle : vrai ou faux pour un mot reconnu, ``None``
    sinon (absent, vide ou inconnu), et l'appelant applique sa règle."""
    raw = (os.getenv(name) or "").strip().lower()
    if raw in TRUE_WORDS:
        return True
    if raw in FALSE_WORDS:
        return False
    return None


def env_flag_on_unless_false(name: str) -> bool:
    """Étape allumée sauf si un mot de ``FALSE_WORDS`` l'éteint : absente, vide ou inconnue, elle reste allumée.

    Règle des interrupteurs d'arrêt d'urgence, à l'inverse d'``env_flag`` où une valeur inconnue éteint."""
    return env_override(name) is not False


def autonomous_run_id() -> str | None:
    """Passage lancé par ``src.autonomous_runner``, qui pose ``AUTONOMOUS_RUN_ID_ENV`` ; ``None`` sinon."""
    return os.getenv(AUTONOMOUS_RUN_ID_ENV) or None


def in_github_actions() -> bool:
    """Exécution dans un job GitHub Actions, qui pose ``GITHUB_ACTIONS=true``."""
    return os.getenv("GITHUB_ACTIONS") == "true"


def write_step_summary(text: str) -> None:
    """Ajoute ``text`` au résumé du job GitHub Actions (``GITHUB_STEP_SUMMARY``) ; hors GitHub, ne fait rien.

    Le résumé n'est qu'un compte rendu : un fichier impossible à écrire laisse un avertissement, pas un échec.
    """
    path = os.getenv("GITHUB_STEP_SUMMARY")
    if not path:
        return
    try:
        with Path(path).open("a", encoding="utf-8") as handle:
            handle.write(text)
    except OSError as exc:
        LOGGER.warning("Could not write the GitHub step summary: %s", exc)


def licitor_collector_database_url() -> str:
    """Connexion à la base dédiée du collecteur Licitor (``LICITOR_DATABASE_URL``) ; vide si elle manque."""
    return os.environ.get("LICITOR_DATABASE_URL", "")


def cron_secret() -> str | None:
    """``CRON_SECRET`` : jeton qu'exigent les appels planifiés du collecteur Licitor sur Vercel."""
    return os.environ.get("CRON_SECRET")


def vercel_env() -> str | None:
    """``VERCEL_ENV`` : environnement du déploiement Vercel (``production``, ``preview``...) ; ``None`` hors Vercel."""
    return os.environ.get("VERCEL_ENV")


def supabase_db_url() -> str | None:
    """``SUPABASE_DB_URL`` : connexion directe à la base principale ; ``None`` si elle manque.

    Lisible seule : un appelant qui n'a besoin que d'elle n'analyse pas tous les réglages de ``load_settings``.
    """
    return os.getenv("SUPABASE_DB_URL")


def source_budget_seconds(env_name: str) -> float | None:
    """Budget de temps, en secondes, qu'un lanceur donne à une source dans ``env_name``.

    Absent, illisible ou non positif : la source n'a pas de budget (``None``).
    """
    raw = os.getenv(env_name)
    if not raw:
        return None
    try:
        seconds = float(raw)
    except ValueError:
        return None
    return seconds if seconds > 0 else None


DOCUMENT_READING_DEFAULT_MAX_SALES = 40
DOCUMENT_READING_MAX_SALES_LIMIT = 500
DOCUMENT_READING_DEFAULT_BUDGET_MINUTES = 20.0
# Borne du vidage des pièces planifié, qui lance la lecture après son propre budget dans un job de 180 minutes.
DOCUMENT_READING_MAX_BUDGET_MINUTES = 120.0


def document_reading_limits(
    max_sales: int | None = None, budget_minutes: float | None = None
) -> tuple[int, float]:
    """Nombre de ventes et budget en secondes de la lecture des pièces (``src.document_reading``).

    Une valeur passée en argument prime sur ``DOCUMENT_READING_MAX_SALES`` et
    ``DOCUMENT_READING_BUDGET_MINUTES``. Une variable illisible donne la valeur par défaut, avec un
    avertissement. Le nombre de ventes est borné de 1 à 500, le budget de 1 à 120 minutes (décimales admises).
    """
    if max_sales is None:
        max_sales = _env_number("DOCUMENT_READING_MAX_SALES", int, DOCUMENT_READING_DEFAULT_MAX_SALES)
    if budget_minutes is None:
        budget_minutes = _env_number(
            "DOCUMENT_READING_BUDGET_MINUTES", float, DOCUMENT_READING_DEFAULT_BUDGET_MINUTES
        )
    sales = max(1, min(DOCUMENT_READING_MAX_SALES_LIMIT, int(max_sales)))
    minutes = max(1.0, min(DOCUMENT_READING_MAX_BUDGET_MINUTES, float(budget_minutes)))
    return sales, minutes * 60.0


def _env_number[T: (int, float)](name: str, kind: type[T], default: T) -> T:
    raw = (os.getenv(name) or "").strip()
    if not raw:
        return default
    try:
        value = kind(raw)
    except ValueError:
        value = None
    if value is None or not math.isfinite(value):
        LOGGER.warning("%s=%r is not a valid number; using %s", name, raw, default)
        return default
    return value


def _dedupe_reconcile_mode(value: str) -> str:
    """"apply" ou "candidates" ; une valeur inconnue retombe sur le mode sans écriture."""
    mode = (value or "apply").strip().lower()
    return mode if mode in {"apply", "candidates"} else "candidates"


def load_settings() -> dict[str, str | float | None]:
    load_dotenv(ROOT_DIR / ".env")
    return {
        "supabase_url": os.getenv("SUPABASE_URL"),
        "supabase_service_role_key": os.getenv("SUPABASE_SERVICE_ROLE_KEY"),
        "supabase_db_url": supabase_db_url(),
        # Judilibre is fail-closed: credentials alone never enable network calls.
        # JUDILIBRE_ENABLED is the runtime projection of the approved source policy.
        "judilibre_enabled": env_flag("JUDILIBRE_ENABLED", False),
        "judilibre_dry_run": env_flag("JUDILIBRE_DRY_RUN", False),
        "judilibre_base_url": os.getenv(
            "JUDILIBRE_BASE_URL",
            "https://api.piste.gouv.fr/cassation/judilibre/v1.0",
        ),
        "judilibre_transactional_history_path": os.getenv(
            "JUDILIBRE_TRANSACTIONAL_HISTORY_PATH",
            "/transactionalhistory",
        ),
        "judilibre_auth_mode": os.getenv("JUDILIBRE_AUTH_MODE", "auto").lower(),
        "judilibre_key_id": os.getenv("JUDILIBRE_KEY_ID"),
        "judilibre_oauth_token_url": os.getenv("JUDILIBRE_OAUTH_TOKEN_URL"),
        "judilibre_oauth_client_id": os.getenv("JUDILIBRE_OAUTH_CLIENT_ID"),
        "judilibre_oauth_client_secret": os.getenv("JUDILIBRE_OAUTH_CLIENT_SECRET"),
        "judilibre_oauth_scope": os.getenv("JUDILIBRE_OAUTH_SCOPE"),
        "judilibre_oauth_client_auth_method": os.getenv(
            "JUDILIBRE_OAUTH_CLIENT_AUTH_METHOD",
            "basic",
        ).lower(),
        "judilibre_timeout_seconds": float(os.getenv("JUDILIBRE_TIMEOUT_SECONDS", "20")),
        "judilibre_page_size": max(1, min(50, int(os.getenv("JUDILIBRE_PAGE_SIZE", "25")))),
        "judilibre_history_page_size": max(
            10,
            min(500, int(os.getenv("JUDILIBRE_HISTORY_PAGE_SIZE", "100"))),
        ),
        "judilibre_max_results": max(
            1,
            min(10_000, int(os.getenv("JUDILIBRE_MAX_RESULTS", "10000"))),
        ),
        "judilibre_max_retries": max(0, int(os.getenv("JUDILIBRE_MAX_RETRIES", "4"))),
        "judilibre_retry_backoff_seconds": max(
            0.0,
            float(os.getenv("JUDILIBRE_RETRY_BACKOFF_SECONDS", "1")),
        ),
        "judilibre_retry_max_sleep_seconds": max(
            0.0,
            float(os.getenv("JUDILIBRE_RETRY_MAX_SLEEP_SECONDS", "30")),
        ),
        "dvf_import_batch_size": int(os.getenv("DVF_IMPORT_BATCH_SIZE", "1000")),
        "user_agent": user_agent(),
        "request_delay_seconds": float(os.getenv("REQUEST_DELAY_SECONDS", "1.5")),
        "request_timeout_seconds": float(os.getenv("REQUEST_TIMEOUT_SECONDS", "20")),
        # A source collector is isolated from the parent pipeline so a parser
        # stuck in BeautifulSoup can be terminated.  The budget is deliberately
        # longer than a normal Licitor/Vench inventory pass; HTTP requests keep
        # their own shorter timeout inside the child.  The default stays below
        # the 35-minute autonomous source budget so its parent can finish
        # publication and terminate the child cleanly.  Petites Affiches
        # keeps its own 30-minute collection checkpoint budget inside that
        # 35-minute scheduler window.
        "source_process_isolation": env_flag("SOURCE_PROCESS_ISOLATION", True),
        "source_process_isolation_sources": tuple(
            source.strip().lower()
            for source in os.getenv("SOURCE_PROCESS_ISOLATION_SOURCES", ",".join(PROCESS_ISOLATED_SOURCES)).split(",")
            if source.strip()
        ),
        "source_scrape_timeout_seconds": max(
            1.0,
            float(os.getenv("SOURCE_SCRAPE_TIMEOUT_SECONDS", "1800")),
        ),
        "geocode_enabled": env_flag("GEOCODE_ENABLED", True),
        "geocode_api_url": os.getenv("GEOCODE_API_URL", "https://data.geopf.fr/geocodage/search/"),
        "geocode_min_score": float(os.getenv("GEOCODE_MIN_SCORE", "0.45")),
        "cadastre_enrich_enabled": env_flag(CADASTRE_ENRICH_ENABLED_ENV, True),
        "cadastre_api_url": os.getenv("CADASTRE_API_URL", "https://apicarto.ign.fr/api/cadastre/parcelle"),
        "cadastre_source_ign": os.getenv("CADASTRE_SOURCE_IGN", "PCI"),
        "cadastre_max_parcels": max(1, int(os.getenv("CADASTRE_MAX_PARCELS", "4"))),
        "cadastre_timeout_seconds": float(os.getenv("CADASTRE_TIMEOUT_SECONDS", "10")),
        "dpe_enrich_enabled": env_flag(DPE_ENRICH_ENABLED_ENV, True),
        "dpe_api_url": os.getenv(
            "DPE_API_URL",
            "https://data.ademe.fr/data-fair/api/v1/datasets/dpe03existant/lines",
        ),
        "dpe_geo_radius_m": max(10, int(os.getenv("DPE_GEO_RADIUS_M", "120"))),
        "dpe_max_results": max(1, int(os.getenv("DPE_MAX_RESULTS", "5"))),
        "dpe_timeout_seconds": float(os.getenv("DPE_TIMEOUT_SECONDS", "12")),
        "llm_enabled": env_flag("LLM_ENABLED", True),
        "llm_provider": llm_provider(),
        "anthropic_text_model": (os.getenv("ANTHROPIC_TEXT_MODEL") or "").strip() or DEFAULT_ANTHROPIC_TEXT_MODEL,
        "anthropic_max_calls_per_hour": max(
            0, int(os.getenv("ANTHROPIC_MAX_CALLS_PER_HOUR", str(DEFAULT_ANTHROPIC_MAX_CALLS_PER_HOUR)))
        ),
        "replicate_api_token": os.getenv("REPLICATE_API_TOKEN"),
        "replicate_model": os.getenv("REPLICATE_MODEL", DEFAULT_REPLICATE_MODEL),
        "replicate_temperature": float(os.getenv("REPLICATE_TEMPERATURE", "0.1")),
        "replicate_max_tokens": int(os.getenv("REPLICATE_MAX_TOKENS", "512")),
        "replicate_fact_max_tokens": max(512, int(os.getenv("REPLICATE_FACT_MAX_TOKENS", "4096"))),
        "replicate_timeout_seconds": float(os.getenv("REPLICATE_TIMEOUT_SECONDS", "180")),
        # Replicate's Prefer: wait header accepts at most 60 seconds. Keeping
        # the bound here makes the effective setting explicit even before the
        # HTTP client applies its own defensive clamp.
        "replicate_wait_seconds": max(
            1,
            min(
                MAX_REPLICATE_WAIT_SECONDS,
                int(os.getenv("REPLICATE_WAIT_SECONDS", str(DEFAULT_REPLICATE_WAIT_SECONDS))),
            ),
        ),
        "replicate_cancel_after": os.getenv(REPLICATE_CANCEL_AFTER_ENV, DEFAULT_REPLICATE_CANCEL_AFTER),
        "replicate_max_retries": int(os.getenv("REPLICATE_MAX_RETRIES", "4")),
        "replicate_max_calls_per_hour": max(
            0, int(os.getenv("REPLICATE_MAX_CALLS_PER_HOUR", "60"))
        ),
        "replicate_retry_backoff_seconds": float(os.getenv("REPLICATE_RETRY_BACKOFF_SECONDS", "30")),
        "replicate_retry_max_sleep_seconds": float(os.getenv("REPLICATE_RETRY_MAX_SLEEP_SECONDS", "60")),
        # Replicate may limit prediction creation to 6/minute with burst 1.
        # Space starts above 10 seconds so normal scans avoid provider 429s.
        "replicate_min_interval_seconds": float(os.getenv("REPLICATE_MIN_INTERVAL_SECONDS", "11")),
        "pipeline_enrich_workers": max(1, int(os.getenv("PIPELINE_ENRICH_WORKERS", "2"))),
        # Extractions PDF/OCR en parallèle (CPU + RAM : on reste prudent pour ne
        # pas saturer la mémoire du runner avec plusieurs Docling/OCR simultanés).
        "pipeline_pdf_workers": max(1, int(os.getenv("PIPELINE_PDF_WORKERS", "2"))),
        # Replicate rate-limit les prédictions concurrentes sur notre usage.
        # On sépare donc le LLM des workers PDF pour éviter les boucles de 429.
        "pipeline_llm_workers": max(1, int(os.getenv("PIPELINE_LLM_WORKERS", "1"))),
        "pipeline_pdf_max_targets": max(0, int(os.getenv("PIPELINE_PDF_MAX_TARGETS", "10"))),
        # 0 means every eligible sale collected by the scan is analysed in
        # that same run.
        "pipeline_llm_max_targets": max(0, int(os.getenv("PIPELINE_LLM_MAX_TARGETS", "20"))),
        "pipeline_enrichment_queue_enabled": env_flag("PIPELINE_ENRICHMENT_QUEUE_ENABLED", True),
        "pipeline_enrichment_queue_batch_size": max(
            1,
            min(100, int(os.getenv("PIPELINE_ENRICHMENT_QUEUE_BATCH_SIZE", "10"))),
        ),
        "information_agent_evidence_batch_size": max(
            1,
            min(10, int(os.getenv("INFORMATION_AGENT_EVIDENCE_BATCH_SIZE", "5"))),
        ),
        # Porte des appels payants de vision (Replicate) sur les photos reçues : éteinte par défaut.
        "information_agent_evidence_vision_enabled": env_flag("INFORMATION_AGENT_EVIDENCE_VISION_ENABLED", False),
        # OCR des pièces reçues des professionnels : allumé par défaut et indépendant de PDF_OCR_ENABLED, éteint
        # sur certains passages du catalogue pour tenir le budget. Sans lui, un document scanné ou un diagnostic
        # photographié serait marqué lu sans l'avoir été.
        "information_agent_evidence_ocr_enabled": env_flag("INFORMATION_AGENT_EVIDENCE_OCR_ENABLED", True),
        # Passe sémantique (modèle de texte) sur ces pièces : éteinte par défaut.
        "information_agent_evidence_semantic_enabled": env_flag("INFORMATION_AGENT_EVIDENCE_SEMANTIC_ENABLED", False),
        # Filtre des pages avant la lecture par l'IA (information_agent_evidence_page_filter) : allumé par défaut ;
        # éteint, l'IA lit de nouveau toutes les pages de texte.
        "information_agent_page_filter_enabled": env_flag("INFORMATION_AGENT_PAGE_FILTER", True),
        # Passe d'écriture de la lecture des pièces par l'API Anthropic (src/document_vision_pass.py, lot V3b-1) :
        # « off » (défaut), « dry_run » ou « write », et les champs ouverts à l'écriture (aucun par défaut). La
        # passe refuse une valeur hors liste ; le banc de comparaison ne lit pas ces réglages.
        "document_vision_mode": (os.getenv("DOCUMENT_VISION_MODE") or "off").strip().lower(),
        "document_vision_fields": tuple(
            name.strip() for name in (os.getenv("DOCUMENT_VISION_FIELDS") or "").split(",") if name.strip()
        ),
        "anthropic_api_key": os.getenv(ANTHROPIC_API_KEY_ENV),
        "replicate_thinking_budget": int(os.getenv("REPLICATE_THINKING_BUDGET", "0")),
        "replicate_thinking_level": os.getenv("REPLICATE_THINKING_LEVEL", "low").lower(),
        "replicate_dynamic_thinking": env_flag("REPLICATE_DYNAMIC_THINKING", False),
        "llm_prompt_version": os.getenv(
            "LLM_PROMPT_VERSION",
            DEFAULT_LLM_PROMPT_VERSION,
        ),
        "llm_fact_prompt_version": os.getenv(
            "LLM_FACT_PROMPT_VERSION", DEFAULT_LLM_FACT_PROMPT_VERSION
        ),
        "llm_fact_chunk_chars": max(3000, int(os.getenv("LLM_FACT_CHUNK_CHARS", "12000"))),
        # 0 means every collected source block and extracted PDF page is analyzed.
        "llm_fact_max_chunks": max(0, int(os.getenv("LLM_FACT_MAX_CHUNKS", "0"))),
        "incremental_enrichment": env_flag("INCREMENTAL_ENRICHMENT", True),
        # Désactivé par défaut (comme le workflow) : le balayage supprime des lignes publiées.
        "dedupe_reconcile_enabled": env_flag("DEDUPE_RECONCILE_ENABLED", False),
        # Plafond de lignes LUES par le balayage (garde-fou de lecture). Le catalogue compte quelques
        # milliers de lignes publiées : le plafond doit rester très au-dessus, sinon les lignes les
        # plus tardives (dates lointaines, dates inconnues) ne seraient jamais examinées.
        "dedupe_reconcile_max_rows": max(0, int(os.getenv("DEDUPE_RECONCILE_MAX_ROWS", "20000"))),
        # Plafond de paires approuvées par passage du balayage (garde-fou d'écriture) : au-delà, tout est refusé.
        "dedupe_reconcile_max_merges": max(0, int(os.getenv("DEDUPE_RECONCILE_MAX_MERGES", "100"))),
        # "apply" : fusionne les paires approuvées (si DEDUPE_RECONCILE_ENABLED) ; "candidates" : liste les
        # paires proposées, sans aucune écriture. Toute autre valeur vaut "candidates".
        "dedupe_reconcile_mode": _dedupe_reconcile_mode(os.getenv("DEDUPE_RECONCILE_MODE", "apply")),
        "pdf_ocr_enabled": env_flag("PDF_OCR_ENABLED", False),
        "pdf_ocr_language": os.getenv("PDF_OCR_LANGUAGE", "fra+eng"),
        "pdf_ocr_tessdata": os.getenv("TESSDATA_PREFIX") or os.getenv("PDF_OCR_TESSDATA"),
        "pdf_ocr_document_budget_seconds": max(
            0.0,
            float(os.getenv("PDF_OCR_DOCUMENT_BUDGET_SECONDS", "120")),
        ),
        "pdf_extractor": os.getenv("PDF_EXTRACTOR", "auto").lower(),
        "pdf_docling_enabled": env_flag("PDF_DOCLING_ENABLED", False),
        "pdf_docling_threshold_chars": int(os.getenv("PDF_DOCLING_THRESHOLD_CHARS", "1200")),
        "pdf_docling_timeout_seconds": float(os.getenv("PDF_DOCLING_TIMEOUT_SECONDS", "180")),
        "pdf_docling_fast_timeout_seconds": float(os.getenv("PDF_DOCLING_FAST_TIMEOUT_SECONDS", "60")),
        "pdf_docling_ocr_mode": os.getenv("PDF_DOCLING_OCR_MODE", "auto").lower(),
        "pdf_docling_ocr_max_pages": int(os.getenv("PDF_DOCLING_OCR_MAX_PAGES", "25")),
        "pdf_docling_ocr_max_size_mb": float(os.getenv("PDF_DOCLING_OCR_MAX_SIZE_MB", "15")),
        "pdf_docling_chunk_pages": int(os.getenv("PDF_DOCLING_CHUNK_PAGES", "10")),
        "pdf_docling_ocr_chunk_pages": int(os.getenv("PDF_DOCLING_OCR_CHUNK_PAGES", "2")),
        "pdf_max_documents_per_sale": int(os.getenv("PDF_MAX_DOCUMENTS_PER_SALE", "6")),
        "pdf_max_download_mb": max(1, int(os.getenv("PDF_MAX_DOWNLOAD_MB", "25"))),
        "pdf_max_total_pages": max(1, int(os.getenv("PDF_MAX_TOTAL_PAGES", "300"))),
        "pdf_max_extract_pages": max(1, int(os.getenv("PDF_MAX_EXTRACT_PAGES", "75"))),
        "document_max_extracted_text_chars": max(
            10_000,
            int(os.getenv("DOCUMENT_MAX_EXTRACTED_TEXT_CHARS", "2000000")),
        ),
        "enable_licitor_benchmark": env_flag("ENABLE_LICITOR_BENCHMARK", True),
        "licitor_historical_authorized": env_flag("LICITOR_HISTORICAL_AUTHORIZED", False),
        "licitor_max_pages": int(os.getenv("LICITOR_MAX_PAGES", "5")),
        "enable_vench_benchmark": env_flag("ENABLE_VENCH_BENCHMARK", True),
        "vench_max_pages": int(os.getenv("VENCH_MAX_PAGES", "100")),
        "enable_info_encheres_benchmark": env_flag("ENABLE_INFO_ENCHERES_BENCHMARK", True),
        "info_encheres_max_pages": int(os.getenv("INFO_ENCHERES_MAX_PAGES", "4")),
        # Encheres Publiques stays disabled until both the benchmark and the
        # separately configured access authorization are explicitly enabled.
        "enable_encheres_publiques_benchmark": env_flag("ENABLE_ENCHERES_PUBLIQUES_BENCHMARK", False),
        "encheres_publiques_access_authorized": env_flag("ENCHERES_PUBLIQUES_ACCESS_AUTHORIZED", False),
        "encheres_publiques_max_pages": int(os.getenv("ENCHERES_PUBLIQUES_MAX_PAGES", "10")),
        "encheres_publiques_places": os.getenv("ENCHERES_PUBLIQUES_PLACES"),
        "enable_petites_affiches_benchmark": env_flag("ENABLE_PETITES_AFFICHES_BENCHMARK", True),
        "enable_cessions_etat_benchmark": env_flag("ENABLE_CESSIONS_ETAT_BENCHMARK", True),
        "cessions_etat_max_pages": int(os.getenv("CESSIONS_ETAT_MAX_PAGES", "3")),
        "enable_agrasc_benchmark": env_flag("ENABLE_AGRASC_BENCHMARK", True),
        "enable_encheres_immobilieres_benchmark": env_flag("ENABLE_ENCHERES_IMMOBILIERES_BENCHMARK", True),
        "encheres_immobilieres_max_pages": int(os.getenv("ENCHERES_IMMOBILIERES_MAX_PAGES", "1")),
        "enable_notaires_benchmark": env_flag("ENABLE_NOTAIRES_BENCHMARK", True),
        "notaires_max_pages": int(os.getenv("NOTAIRES_MAX_PAGES", "2")),
    }
