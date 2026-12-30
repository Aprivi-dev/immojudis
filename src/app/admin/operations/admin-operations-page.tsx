"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Play from "lucide-react/dist/esm/icons/play.js";
import RefreshCw from "lucide-react/dist/esm/icons/refresh-cw.js";
import { useState } from "react";
import { toast } from "@/lib/toast";
import { AdminOperationalAlerts } from "@/components/admin/AdminOperationalAlerts";
import { AdminPipelinePanel } from "@/components/admin/AdminPipelinePanel";
import {
  AdminWithheldSalesPanel,
  WITHHELD_SALES_QUERY_KEY,
} from "@/components/admin/AdminWithheldSalesPanel";
import { OperationsRunTable, RunDetails, SOURCE_OPTIONS } from "@/components/admin/AdminRunPanels";
import {
  AdminPanel,
  AdminPrimaryButton,
  AdminSectionHeading,
  AdminShell,
} from "@/components/admin/AdminShell";
import { AdminTabPanel, AdminTabs } from "@/components/admin/AdminTabs";
import {
  formatInteger,
  queryErrorMessage,
  runSourceName,
  runStatusLabel,
} from "@/components/admin/admin-format";
import { AdminQueryErrorNotice, useAdminRefresh } from "@/components/admin/admin-ui";
import { useAdminConfirm } from "@/components/admin/use-admin-confirm";
import { useAdminTabParam } from "@/components/admin/use-admin-tab-param";
import {
  DASHBOARD_QUERY_KEY,
  DASHBOARD_RUNS_QUERY_KEY,
  PIPELINE_QUERY_KEY,
  READINESS_QUERY_KEY,
} from "@/lib/admin-query-keys";
import type { AdminRunRequest } from "@/lib/admin-run-actions";
import { collectionScopeNote } from "@/lib/admin-source-collection";
import type { AdminDashboardRunsData, AdminScrollSource, AuctionRun } from "@/lib/admin.server";
import {
  fetchAdminDashboardCounts,
  fetchAdminDashboardRuns,
  startAdminScrollRequest,
} from "@/lib/client-api";

const TABS = [
  { id: "collectes", label: "Collectes" },
  { id: "documents", label: "Documents" },
  { id: "alertes", label: "Alertes" },
] as const;
type OperationsTab = (typeof TABS)[number]["id"];

/**
 * Vue « Opérations ». Chaque bloc ne charge que ce qu'il affiche : les runs (rapide, relus toutes
 * les 10 s tant qu'un run est actif) et les ventes masquées (onglet Collectes), les comptages de tables (onglet Documents seulement) et les
 * alertes ouvertes (onglet Alertes seulement).
 */
export function AdminOperationsPage() {
  const queryClient = useQueryClient();
  const [source, setSource] = useState<AdminScrollSource>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [activeTab, setActiveTab] = useAdminTabParam(TABS, "collectes");
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [confirm, confirmDialog] = useAdminConfirm();

  const runsQuery = useQuery({
    queryKey: DASHBOARD_RUNS_QUERY_KEY,
    queryFn: fetchAdminDashboardRuns,
    staleTime: 30_000,
    retry: 1,
    refetchInterval: (query) =>
      query.state.data?.stats.queuedRuns || query.state.data?.stats.runningRuns ? 10_000 : 60_000,
  });
  const countsQuery = useQuery({
    queryKey: [...DASHBOARD_QUERY_KEY, "counts"],
    queryFn: fetchAdminDashboardCounts,
    staleTime: 60_000,
    retry: 1,
    enabled: activeTab === "documents",
  });
  const { isRefreshing, refresh } = useAdminRefresh([
    DASHBOARD_QUERY_KEY[0],
    PIPELINE_QUERY_KEY[0],
    READINESS_QUERY_KEY[0],
    WITHHELD_SALES_QUERY_KEY,
  ]);

  const startMutation = useMutation({
    // Appelée seulement depuis la confirmation : le serveur exige `confirm: true`.
    mutationFn: (request: AdminRunRequest) =>
      startAdminScrollRequest({ data: { ...request, confirm: true } }),
    onSuccess: async (result) => {
      toast.success(result.message);
      await queryClient.invalidateQueries({ queryKey: DASHBOARD_RUNS_QUERY_KEY });
    },
    onError: async (err) => {
      toast.error(queryErrorMessage(err, "Impossible de lancer la collecte"));
      await queryClient.invalidateQueries({ queryKey: DASHBOARD_RUNS_QUERY_KEY });
    },
  });

  function confirmLaunch(request: AdminRunRequest) {
    const label =
      SOURCE_OPTIONS.find((option) => option.value === request.source)?.label ?? request.source;
    confirm({
      title: "Lancer une collecte ?",
      description: `Source : ${label}. La collecte démarre tout de suite. Une seule à la fois par source : une seconde demande est refusée tant que la première n’est pas terminée.`,
      confirmLabel: "Lancer la collecte",
      onConfirm: () => startMutation.mutate(request),
    });
  }

  const data = runsQuery.data;
  const normalizedSearch = searchQuery.trim().toLocaleLowerCase("fr-FR");
  const filteredRuns = (data?.runs ?? []).filter((run) =>
    normalizedSearch
      ? [
          run.id,
          run.source,
          runSourceName(run.source),
          run.status,
          runStatusLabel(run.status),
        ].some((value) =>
          String(value ?? "")
            .toLocaleLowerCase("fr-FR")
            .includes(normalizedSearch),
        )
      : true,
  );
  const selectedRun = data?.runs.find((run) => run.id === selectedRunId) ?? data?.runs[0] ?? null;

  return (
    <AdminShell
      title="Opérations"
      searchValue={searchQuery}
      searchPlaceholder="Rechercher une collecte…"
      onSearchChange={setSearchQuery}
      onRefresh={() => void refresh()}
      isRefreshing={isRefreshing}
    >
      {runsQuery.error ? (
        <AdminQueryErrorNotice
          className="mb-4"
          error={runsQuery.error}
          fallback="Erreur de chargement admin"
          hasData={Boolean(data)}
          isRetrying={isRefreshing}
          onRetry={() => void refresh()}
        />
      ) : null}

      <AdminOperations
        data={data}
        isLoading={runsQuery.isLoading}
        hasError={runsQuery.isError}
        counts={countsQuery.data?.counts}
        countsError={countsQuery.error}
        source={source}
        setSource={setSource}
        selectedRun={selectedRun}
        onSelectRun={setSelectedRunId}
        runs={filteredRuns}
        activeTab={activeTab}
        onTabChange={setActiveTab}
        startMutationPending={startMutation.isPending}
        onStart={(requestedSource) =>
          confirmLaunch({ source: requestedSource ?? source, mode: "collect" })
        }
        onRestart={confirmLaunch}
      />
      {confirmDialog}
    </AdminShell>
  );
}

function AdminOperations({
  data,
  isLoading,
  hasError,
  counts,
  countsError,
  source,
  setSource,
  selectedRun,
  onSelectRun,
  runs,
  activeTab,
  onTabChange,
  startMutationPending,
  onStart,
  onRestart,
}: {
  data?: AdminDashboardRunsData;
  isLoading: boolean;
  hasError: boolean;
  counts?: { documents: number; extractions: number };
  countsError: unknown;
  source: AdminScrollSource;
  setSource: (value: AdminScrollSource) => void;
  selectedRun: AuctionRun | null;
  onSelectRun: (id: string) => void;
  runs: AuctionRun[];
  activeTab: OperationsTab | null;
  onTabChange: (tab: OperationsTab) => void;
  startMutationPending: boolean;
  onStart: (source?: AdminScrollSource) => void;
  onRestart: (request: AdminRunRequest) => void;
}) {
  return (
    <div className="space-y-4">
      <AdminPanel className="p-5">
        <AdminSectionHeading title="Lancer une collecte" />
        <div className="mt-4 grid gap-4 lg:grid-cols-[1fr_auto] lg:items-end">
          <label className="grid gap-2 text-sm font-medium text-brand-navy">
            Source
            <select
              value={source}
              onChange={(event) => setSource(event.target.value as AdminScrollSource)}
              className="admin-template-input"
            >
              {SOURCE_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          <AdminPrimaryButton disabled={startMutationPending} onClick={() => onStart()}>
            {startMutationPending ? (
              <RefreshCw className="size-4 animate-spin" />
            ) : (
              <Play className="size-4" />
            )}
            Lancer
          </AdminPrimaryButton>
        </div>
        {collectionScopeNote(source) ? (
          <p className="mt-3 text-sm text-brand-navy/70" role="status">
            {collectionScopeNote(source)}
          </p>
        ) : null}
        {/* Rien quand la collecte peut démarrer : seul un empêchement se signale. */}
        {data?.runner.mode === "queue_worker" ? (
          <p className="mt-3 text-sm text-warning">
            Lancement non configuré : une collecte demandée ici sera refusée.
          </p>
        ) : data?.runner.status === "suspended" ? (
          <p className="mt-3 text-sm text-warning">Collecte suspendue.</p>
        ) : null}
      </AdminPanel>

      <AdminTabs
        label="Rubriques des opérations"
        tabs={TABS}
        active={activeTab}
        onSelect={onTabChange}
      />

      {activeTab ? (
        <AdminTabPanel tab={activeTab} className="space-y-4">
          {activeTab === "collectes" ? (
            <>
              <div className="grid gap-3 xl:grid-cols-[minmax(0,1fr)_24rem]">
                <AdminPanel className="overflow-hidden">
                  <div className="border-b border-brand-navy/10 px-5 py-4">
                    <AdminSectionHeading title="Dernières collectes" />
                  </div>
                  <OperationsRunTable
                    runs={runs}
                    isLoading={isLoading}
                    hasError={hasError}
                    selectedRunId={selectedRun?.id ?? null}
                    onSelectRun={onSelectRun}
                  />
                </AdminPanel>
                <RunDetails
                  run={selectedRun}
                  onRestart={onRestart}
                  restartPending={startMutationPending}
                />
              </div>
              <AdminPipelinePanel onShowAlerts={() => onTabChange("alertes")} />
              <AdminWithheldSalesPanel />
            </>
          ) : null}

          {activeTab === "documents" ? (
            <>
              {countsError ? (
                <p
                  className="rounded-lg border border-warning/30 bg-warning-tint p-3 text-sm text-warning"
                  role="status"
                >
                  Les comptages sont indisponibles pour le moment.
                </p>
              ) : null}
              <AdminPanel className="p-5">
                <dl className="grid gap-4 sm:grid-cols-2">
                  <div>
                    <dt className="text-sm text-ink-soft">Documents indexés</dt>
                    <dd className="mt-1 text-2xl font-semibold tabular-nums text-brand-navy">
                      {counts ? formatInteger(counts.documents) : "—"}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-sm text-ink-soft">Extractions structurées</dt>
                    <dd className="mt-1 text-2xl font-semibold tabular-nums text-brand-navy">
                      {counts ? formatInteger(counts.extractions) : "—"}
                    </dd>
                  </div>
                </dl>
              </AdminPanel>
            </>
          ) : null}

          {activeTab === "alertes" ? <AdminOperationalAlerts /> : null}
        </AdminTabPanel>
      ) : null}
    </div>
  );
}
