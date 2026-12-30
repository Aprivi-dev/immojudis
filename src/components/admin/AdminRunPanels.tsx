"use client";

import AlertTriangle from "lucide-react/dist/esm/icons/alert-triangle.js";
import CheckCircle from "lucide-react/dist/esm/icons/check-circle.js";
import RefreshCw from "lucide-react/dist/esm/icons/refresh-cw.js";
import XCircle from "lucide-react/dist/esm/icons/x-circle.js";
import { useState } from "react";
import { AdminPanel, AdminSectionHeading } from "@/components/admin/AdminShell";
import {
  errorCount,
  runDuration,
  runSourceName,
  shortId,
  summaryNumber,
} from "@/components/admin/admin-format";
import { formatShortDateTime } from "@/lib/format/dates";
import { StatusPill } from "@/components/admin/admin-ui";
import { adminRunRestartRequest, type AdminRunRequest } from "@/lib/admin-run-actions";
import { collectionSourceResults } from "@/lib/admin-source-collection";
import type { AdminScrollSource, AuctionRun } from "@/lib/admin.server";

export const SOURCE_OPTIONS: Array<{ value: AdminScrollSource; label: string }> = [
  { value: "all", label: "Toutes les sources" },
  { value: "avoventes", label: "Avoventes" },
  { value: "licitor", label: "Licitor" },
  { value: "info_encheres", label: "Info Enchères" },
  { value: "encheres_publiques", label: "Enchères-Publiques" },
  { value: "cessions_etat", label: "Cessions de l’État" },
  { value: "agrasc", label: "AGRASC" },
  { value: "encheres_immobilieres", label: "Enchères Immobilières" },
  { value: "notaires", label: "Notaires" },
];

export function OperationsRunTable({
  runs,
  isLoading,
  hasError,
  selectedRunId,
  onSelectRun,
}: {
  runs: AuctionRun[];
  isLoading: boolean;
  /** Lecture en échec : « aucune collecte » serait faux tant que rien n'a été reçu. */
  hasError: boolean;
  selectedRunId: string | null;
  onSelectRun: (id: string) => void;
}) {
  if (isLoading) {
    return <div className="p-5 text-sm text-ink-soft">Chargement des collectes…</div>;
  }
  if (!runs.length) {
    return (
      <div className="p-5 text-sm text-ink-soft">
        {hasError ? "Collectes indisponibles." : "Aucune collecte trouvée."}
      </div>
    );
  }
  return (
    <div className="overflow-x-auto">
      <div className="min-w-[50rem]">
        <div className="grid grid-cols-[1.2fr_0.85fr_1.25fr_0.9fr_0.75fr_0.75fr_0.6fr] gap-3 border-b border-brand-navy/10 px-5 py-3 text-xs font-semibold text-ink-soft">
          <span>Source</span>
          <span>Statut</span>
          <span>Début</span>
          <span>Durée</span>
          <span className="text-right">Collectées</span>
          <span className="text-right">Intégrées</span>
          <span className="text-right">Erreurs</span>
        </div>
        <div className="divide-y divide-brand-navy/10">
          {runs.map((run) => {
            const selected = run.id === selectedRunId;
            return (
              <button
                key={run.id}
                type="button"
                aria-pressed={selected}
                onClick={() => onSelectRun(run.id)}
                className={`grid w-full grid-cols-[1.2fr_0.85fr_1.25fr_0.9fr_0.75fr_0.75fr_0.6fr] gap-3 px-5 py-3 text-left text-sm transition-colors ${
                  selected ? "bg-surface-tint" : "hover:bg-surface-muted"
                }`}
              >
                <span className="truncate font-medium text-brand-navy first-letter:uppercase">
                  {runSourceName(run.source)}
                </span>
                <StatusPill status={run.status} />
                <span className="text-ink-soft">
                  {run.startedAt ? formatShortDateTime(run.startedAt) : "—"}
                </span>
                <span className="text-ink-soft">{runDuration(run)}</span>
                <span className="text-right tabular-nums text-brand-navy">
                  {summaryNumber(run, "collected")}
                </span>
                <span className="text-right tabular-nums text-brand-navy">
                  {summaryNumber(run, "upserted")}
                </span>
                <span
                  className={`text-right tabular-nums ${errorCount(run.errors) ? "font-semibold text-danger" : "text-ink-soft"}`}
                >
                  {errorCount(run.errors)}
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

export function RunDetails({
  run,
  onRestart,
  restartPending,
}: {
  run: AuctionRun | null;
  onRestart: (request: AdminRunRequest) => void;
  restartPending: boolean;
}) {
  const [showLogs, setShowLogs] = useState(false);
  if (!run) {
    return (
      <AdminPanel className="flex min-h-96 items-center justify-center p-6 text-sm text-ink-soft">
        Sélectionnez une collecte pour voir son détail.
      </AdminPanel>
    );
  }
  const stages = [
    ["Annonces collectées", summaryNumber(run, "collected")],
    ["Après suppression des doublons", summaryNumber(run, "deduplicated")],
    ["Annonces intégrées", summaryNumber(run, "upserted")],
  ] as const;
  const restartRequest = adminRunRestartRequest(run);
  return (
    <AdminPanel className="p-5">
      <AdminSectionHeading title="Collecte sélectionnée" />
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <StatusPill status={run.status} />
      </div>
      <dl className="mt-5 grid grid-cols-[6rem_1fr] gap-x-3 gap-y-3 text-sm">
        <dt className="text-ink-soft">Source</dt>
        <dd className="text-brand-navy first-letter:uppercase">{runSourceName(run.source)}</dd>
        <dt className="text-ink-soft">Début</dt>
        <dd className="text-brand-navy">
          {run.startedAt ? formatShortDateTime(run.startedAt) : "—"}
        </dd>
        <dt className="text-ink-soft">Durée</dt>
        <dd className="text-brand-navy">{runDuration(run)}</dd>
        <dt className="text-ink-soft">Identifiant</dt>
        <dd className="font-mono text-brand-navy">{shortId(run.id).toUpperCase()}</dd>
      </dl>
      <div className="mt-5 space-y-4">
        {stages.map(([label, value], index) => (
          <div key={label} className="relative flex items-center gap-3 text-sm">
            {index < stages.length - 1 ? (
              <span
                className={`absolute left-[0.47rem] top-5 h-5 w-px ${
                  runStageState(run, index) === "complete" ? "bg-success/50" : "bg-brand-navy/15"
                }`}
              />
            ) : null}
            <RunStageIcon state={runStageState(run, index)} />
            <span className="flex-1 text-brand-navy">{label}</span>
            <span className="tabular-nums text-ink-soft">
              {value} · {runStageLabel(runStageState(run, index))}
            </span>
          </div>
        ))}
        {errorCount(run.errors) > 0 ? (
          <div className="flex items-center gap-3 text-sm text-warning">
            <AlertTriangle className="size-4" />
            {errorCount(run.errors)} avertissement{errorCount(run.errors) > 1 ? "s" : ""}
          </div>
        ) : null}
      </div>
      {collectionSourceResults(run.summary).length > 0 ? (
        <div className="mt-5 space-y-2 text-sm" aria-label="Résultats par source">
          <h3 className="font-semibold text-brand-navy">Résultats par source</h3>
          {collectionSourceResults(run.summary).map((result) => (
            <div
              key={result.source}
              className="flex flex-wrap justify-between gap-2 border-t border-brand-navy/10 pt-2"
            >
              <span>{runSourceName(result.source)}</span>
              <span className={result.failed ? "text-warning" : "text-ink-soft"}>
                {result.transport} · {result.listings ?? "—"} annonce
                {result.listings !== null && result.listings > 1 ? "s" : ""}
                {result.failed ? " · Erreur signalée" : ""}
              </span>
            </div>
          ))}
        </div>
      ) : null}
      <div className="mt-6 flex flex-wrap gap-3">
        <button
          type="button"
          onClick={() => setShowLogs((current) => !current)}
          className="admin-button-secondary"
          aria-expanded={showLogs}
        >
          {showLogs ? "Masquer les données brutes" : "Voir les données brutes"}
        </button>
        <button
          type="button"
          className="admin-button-secondary"
          disabled={restartPending || !restartRequest}
          onClick={() => restartRequest && onRestart(restartRequest)}
        >
          {restartPending ? <RefreshCw className="size-4 animate-spin" /> : null}
          Relancer
        </button>
      </div>
      {!restartRequest ? (
        <p className="mt-3 text-sm text-ink-soft">
          {run.status === "queued" || run.status === "running"
            ? "Cette collecte est déjà en attente ou en cours."
            : "Cette collecte ne peut pas être relancée telle quelle. Choisissez sa source dans « Lancer une collecte »."}
        </p>
      ) : null}
      {showLogs ? (
        <div className="mt-4 grid gap-4 border-t border-brand-navy/10 pt-4 text-xs">
          <div>
            <h3 className="font-semibold text-brand-navy">Résumé</h3>
            <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-words text-brand-navy/72">
              {JSON.stringify(run.summary, null, 2)}
            </pre>
          </div>
          <div>
            <h3 className="font-semibold text-brand-navy">Erreurs</h3>
            <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-words text-brand-navy/72">
              {JSON.stringify(run.errors, null, 2)}
            </pre>
          </div>
        </div>
      ) : null}
    </AdminPanel>
  );
}

type RunStageState = "complete" | "failed" | "running" | "pending" | "unknown";

function runStageState(run: AuctionRun, index: number): RunStageState {
  const summaryKeys = ["collected", "deduplicated", "upserted"];
  const key = summaryKeys[index];
  const hasValue = key ? typeof run.summary[key] === "number" : false;

  if (run.status === "failed") {
    const failedStage = failedRunStageIndex(run);
    if (failedStage == null) return "unknown";
    if (index === failedStage) return "failed";
    return index < failedStage && hasValue ? "complete" : "unknown";
  }
  if (run.status === "succeeded") return hasValue ? "complete" : "unknown";
  if (run.status === "running") return hasValue ? "complete" : index === 0 ? "running" : "pending";
  if (run.status === "queued") return "pending";
  return hasValue ? "complete" : "unknown";
}

function failedRunStageIndex(run: AuctionRun): number | null {
  for (const key of Object.keys(run.errors)) {
    const normalized = key.toLocaleLowerCase("fr-FR");
    if (/(collect|source|scrap)/.test(normalized)) return 0;
    if (/(dedup|duplicat)/.test(normalized)) return 1;
    if (/(upsert|write|supabase|persist)/.test(normalized)) return 2;
  }
  return null;
}

function runStageLabel(state: RunStageState): string {
  if (state === "complete") return "terminée";
  if (state === "failed") return "en échec";
  if (state === "running") return "en cours";
  if (state === "pending") return "en attente";
  return "non déterminée";
}

function RunStageIcon({ state }: { state: RunStageState }) {
  if (state === "complete") {
    return <CheckCircle className="relative z-10 size-4 shrink-0 text-success" />;
  }
  if (state === "failed") {
    return <XCircle className="relative z-10 size-4 shrink-0 text-danger" />;
  }
  if (state === "running") {
    return <RefreshCw className="relative z-10 size-4 shrink-0 animate-spin text-info" />;
  }
  return <AlertTriangle className="relative z-10 size-4 shrink-0 text-ink-soft" />;
}
