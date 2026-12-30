"use client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { formatInteger, runSourceName } from "@/components/admin/admin-format";
import { AdminPanel } from "@/components/admin/AdminShell";
import { AdminQueryErrorNotice } from "@/components/admin/admin-ui";
import { useAdminConfirm } from "@/components/admin/use-admin-confirm";
import { formatNumericDateTime } from "@/lib/format/dates";
import { formatShareAsPercent } from "@/lib/format/numbers";
import { toast } from "@/lib/toast";
import { PIPELINE_QUERY_KEY } from "@/lib/admin-query-keys";
import { fetchPipelineStatus, setPipelineSourceEnabled } from "@/lib/client-api";
import { pipelineSourceStatus } from "@/lib/pipeline-source-status";
function date(value: string | null) {
  return formatNumericDateTime(value, "Non établie");
}
function formatUsd(value: number) {
  return `${value.toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 3 })} $`;
}
function formatDelay(seconds: number) {
  if (seconds < 90) return `${Math.round(seconds)} s`;
  const minutes = Math.round(seconds / 60);
  return minutes < 90 ? `${minutes} min` : `${Math.round(minutes / 60)} h`;
}
/** Sous `md`, chaque source devient une carte : l'en-tête est masqué et chaque cellule nomme sa colonne. */
const COLUMNS = [
  "Source",
  "État",
  "Inventaire complet",
  "Publication complète",
  "Fiches vérifiées à temps",
  "Planification",
] as const;
const CELL = "p-2 max-md:block max-md:px-0 max-md:py-1";
function CellLabel({ column }: { column: (typeof COLUMNS)[number] }) {
  return <span className="block text-xs font-semibold text-ink-soft md:hidden">{column}</span>;
}
export function AdminPipelinePanel({ onShowAlerts }: { onShowAlerts?: () => void }) {
  const client = useQueryClient();
  const query = useQuery({
    queryKey: PIPELINE_QUERY_KEY,
    queryFn: fetchPipelineStatus,
    refetchInterval: 60_000,
    staleTime: 30_000,
    retry: 1,
  });
  const [confirm, confirmDialog] = useAdminConfirm();
  const mutation = useMutation({
    mutationFn: ({ source, enabled }: { source: string; enabled: boolean }) =>
      setPipelineSourceEnabled(source, enabled),
    onSuccess: async (_, variables) => {
      toast.success(
        `${runSourceName(variables.source)} : planification ${variables.enabled ? "activée" : "suspendue"}.`,
      );
      await client.invalidateQueries({ queryKey: PIPELINE_QUERY_KEY });
    },
  });
  if (query.isPending)
    return (
      <AdminPanel className="p-5 text-sm text-ink-soft">
        <p role="status">Chargement des sources…</p>
      </AdminPanel>
    );
  if (!query.data)
    return (
      <AdminQueryErrorNotice
        error={query.error}
        fallback="La supervision des sources est indisponible."
        hasData={false}
        isRetrying={query.isFetching}
        onRetry={() => void query.refetch()}
      />
    );
  const data = query.data;
  const openAlerts = data.alerts.filter((alert) => alert.status === "open").length;
  return (
    <section className="admin-panel space-y-4 p-5" aria-labelledby="pipeline-title">
      <div>
        <h2 id="pipeline-title" className="text-lg font-semibold text-brand-navy">
          Collecte automatique par source
        </h2>
        {data.control.enabled ? null : (
          <p className="mt-1 text-sm text-warning">
            Planification suspendue : aucune source n’est collectée automatiquement.
          </p>
        )}
      </div>
      {query.error ? (
        <p role="alert" className="text-sm text-warning">
          Actualisation impossible. Les dernières données reçues restent affichées.
        </p>
      ) : null}
      <p className="text-sm text-ink-soft">
        Dépense IA du jour : {formatUsd(data.usage.ai_estimated_usd)} sur{" "}
        {formatUsd(data.usage.daily_ai_budget_usd)}
        {data.usage.ai_unpriced_requests
          ? `, sans compter ${formatInteger(data.usage.ai_unpriced_requests)} appel${data.usage.ai_unpriced_requests > 1 ? "s" : ""} au coût encore inconnu`
          : ""}{" "}
        · Temps de collecte : {Math.round(data.usage.runner_seconds / 60)} min
      </p>
      {mutation.error ? (
        <p role="alert" className="text-sm text-danger">
          {mutation.error.message}
        </p>
      ) : null}
      {!data.sources.length ? (
        <p className="text-sm text-ink-soft">Aucune source configurée.</p>
      ) : null}
      <div className="overflow-x-auto">
        <table className="w-full text-left text-sm max-md:block">
          <thead className="max-md:sr-only">
            <tr>
              {COLUMNS.map((column) => (
                <th key={column} className="p-2">
                  {column}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="max-md:block max-md:space-y-3">
            {data.sources.map((source) => {
              const metrics = data.observations.find(
                (item) => item.source_name === source.source_name,
              )?.metrics;
              const ratio = metrics?.freshness_ratio;
              const status = pipelineSourceStatus(source);
              return (
                <tr
                  key={source.source_name}
                  className="border-t align-top max-md:block max-md:rounded-lg max-md:border max-md:p-3"
                >
                  <th className={`${CELL} font-medium`}>{runSourceName(source.source_name)}</th>
                  <td className={CELL}>
                    <CellLabel column="État" />
                    {status.label}
                    {status.detail ? (
                      <p className="max-w-xs text-xs text-ink-soft">{status.detail}</p>
                    ) : null}
                    {source.last_attempt_at ? (
                      <p className="text-xs">Dernière tentative : {date(source.last_attempt_at)}</p>
                    ) : null}
                    {source.last_error ? (
                      <details>
                        <summary className="cursor-pointer text-danger">Erreur</summary>
                        <p className="max-w-md break-words">{source.last_error}</p>
                      </details>
                    ) : null}
                  </td>
                  <td className={CELL}>
                    <CellLabel column="Inventaire complet" />
                    {date(source.last_inventory_complete_at)}
                    {source.coverage?.scoped_inventory_complete ? (
                      <p className="max-w-xs text-xs">
                        Périmètre accessible complet ; annonces sans lien ou non affichées exclues.
                      </p>
                    ) : null}
                  </td>
                  <td className={CELL}>
                    <CellLabel column="Publication complète" />
                    {date(source.last_publication_complete_at)}
                    {typeof source.coverage?.publication_published === "number" ? (
                      <p className="text-xs">
                        Dernier passage : {source.coverage.publication_published} publiées,{" "}
                        {source.coverage.publication_pending ?? 0} à finaliser.
                      </p>
                    ) : null}
                    {source.coverage?.publication_blockers?.length ? (
                      <p className="text-xs">
                        Bloquée par : {source.coverage.publication_blockers.join(", ")}.
                      </p>
                    ) : null}
                    {typeof metrics?.discovery_to_publication_p95_seconds === "number" ? (
                      <p>
                        95 % des annonces publiées en{" "}
                        {formatDelay(metrics.discovery_to_publication_p95_seconds)} au plus
                      </p>
                    ) : null}
                    {metrics?.decisions && typeof metrics.decisions === "object" ? (
                      <details>
                        <summary>Répartition des décisions</summary>
                        <ul>
                          {Object.entries(metrics.decisions).map(([decision, count]) => (
                            <li key={decision}>
                              {decision} : {String(count)}
                            </li>
                          ))}
                        </ul>
                      </details>
                    ) : null}
                  </td>
                  <td className={CELL}>
                    <CellLabel column="Fiches vérifiées à temps" />
                    {typeof ratio === "number"
                      ? `${formatShareAsPercent(ratio)} (${metrics?.fresh_listings}/${metrics?.active_listings})`
                      : "Non mesuré"}
                  </td>
                  <td className={CELL}>
                    <CellLabel column="Planification" />
                    <span className="mb-2 block text-xs font-medium">
                      {source.enabled ? "Activée" : "Suspendue"}
                    </span>
                    <button
                      type="button"
                      className={source.enabled ? "admin-button-danger" : "admin-button-secondary"}
                      disabled={mutation.isPending}
                      onClick={() => {
                        const name = runSourceName(source.source_name);
                        if (!source.enabled) {
                          mutation.mutate({ source: source.source_name, enabled: true });
                          return;
                        }
                        confirm({
                          title: `Suspendre la collecte de ${name} ?`,
                          description:
                            "Les prochaines collectes de cette source ne partiront plus. Celle qui est en cours se termine. Vous pourrez la réactiver ici.",
                          confirmLabel: "Suspendre la collecte",
                          danger: true,
                          onConfirm: () =>
                            mutation.mutate({ source: source.source_name, enabled: false }),
                        });
                      }}
                    >
                      {source.enabled ? "Suspendre" : "Activer"} {runSourceName(source.source_name)}
                    </button>
                    {source.suspended_until ? (
                      <p>Reprise au plus tôt : {date(source.suspended_until)}</p>
                    ) : source.last_error ? (
                      <p>Reprise possible à partir du : {date(source.next_inventory_at)}</p>
                    ) : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {openAlerts ? (
        // Le détail (libellé, gravité, endroit où agir) est dans l'onglet Alertes : pas de seconde liste.
        <p className="text-sm">
          {openAlerts} alerte{openAlerts > 1 ? "s" : ""} de collecte ouverte
          {openAlerts > 1 ? "s" : ""}.{" "}
          {onShowAlerts ? (
            <button
              type="button"
              className="font-semibold text-gold-text underline"
              onClick={onShowAlerts}
            >
              Voir les alertes
            </button>
          ) : null}
        </p>
      ) : null}
      {confirmDialog}
    </section>
  );
}
