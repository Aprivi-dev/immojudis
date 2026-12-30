"use client";

import { useIsFetching, useQueryClient } from "@tanstack/react-query";
import { AdminPanel } from "@/components/admin/AdminShell";
import { queryErrorMessage, runStatusLabel } from "@/components/admin/admin-format";
import { AdminPill } from "@/components/admin/admin-pill";

export function AdminPanelLoading({ label }: { label: string }) {
  return (
    <AdminPanel className="flex min-h-36 items-center justify-center p-6 text-sm text-ink-soft">
      <span role="status">Chargement de {label}…</span>
    </AdminPanel>
  );
}

export function AdminQueryErrorNotice({
  className = "",
  error,
  fallback,
  hasData,
  isRetrying,
  onRetry,
}: {
  className?: string;
  error: unknown;
  fallback: string;
  hasData: boolean;
  isRetrying: boolean;
  onRetry: () => void;
}) {
  return (
    <div
      className={`rounded-lg border border-danger/30 bg-danger-tint p-4 text-sm text-danger ${className}`}
      role="alert"
    >
      <div>
        {hasData
          ? "Actualisation impossible. Les dernières données reçues restent affichées."
          : queryErrorMessage(error, fallback)}
      </div>
      <button
        type="button"
        className="admin-button-secondary mt-3"
        disabled={isRetrying}
        onClick={onRetry}
      >
        {isRetrying ? "Nouvelle tentative…" : "Réessayer"}
      </button>
    </div>
  );
}
/** Statut d'une exécution du pipeline. */
export function StatusPill({ status }: { status: string }) {
  const tone =
    status === "succeeded"
      ? "success"
      : status === "failed"
        ? "danger"
        : status === "running"
          ? "info"
          : "warning";
  return <AdminPill tone={tone}>{runStatusLabel(status)}</AdminPill>;
}

/**
 * Bouton « Actualiser » d'une vue : ne relance que les requêtes actives dont la première clé figure
 * dans `queryKeys` (jamais celles d'une autre vue, ni un éditeur qui perdrait un brouillon).
 */
export function useAdminRefresh(queryKeys: readonly string[]) {
  const queryClient = useQueryClient();
  const predicate = (query: { queryKey: readonly unknown[] }) =>
    queryKeys.includes(String(query.queryKey[0]));
  const fetching = useIsFetching({ type: "active", predicate });
  return {
    isRefreshing: fetching > 0,
    refresh: () => queryClient.refetchQueries({ type: "active", predicate }),
  };
}
