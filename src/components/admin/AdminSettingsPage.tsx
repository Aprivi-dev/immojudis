"use client";

import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import dynamic from "next/dynamic";
import { toast } from "@/lib/toast";
import { AdminPanel, AdminShell } from "@/components/admin/AdminShell";
import { AdminTabPanel, AdminTabs } from "@/components/admin/AdminTabs";
import { AdminQueryErrorNotice } from "@/components/admin/admin-ui";
import { useAdminTabParam } from "@/components/admin/use-admin-tab-param";
import { DASHBOARD_QUERY_KEY, PIPELINE_QUERY_KEY } from "@/lib/admin-query-keys";
import { fetchPipelineStatus, updatePipelineControl } from "@/lib/client-api";
import type { PipelineControlSettings, PipelineStatus } from "@/lib/pipeline-status";

// Le diagnostic des services n'est affiché qu'ici : il vérifie Stripe, le webhook, les tâches
// planifiées et les migrations, des réglages de déploiement. La supervision des sources est dans
// Opérations.
const AdminReadinessPanel = dynamic(
  () => import("./AdminReadinessPanel").then((module) => module.AdminReadinessPanel),
  { loading: () => <LoadingPanel /> },
);
const TABS = [
  { id: "collecte", label: "Collecte & IA" },
  { id: "services", label: "Services & diagnostics" },
] as const;

export function AdminSettingsPage() {
  const [tab, setTab] = useAdminTabParam(TABS, "collecte");
  const [dirty, setDirty] = useState(false);
  useEffect(() => {
    if (!dirty) return;
    const preventUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    const preventNavigation = (event: MouseEvent) => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
        return;
      const anchor =
        event.target instanceof Element ? event.target.closest<HTMLAnchorElement>("a[href]") : null;
      if (
        !anchor ||
        anchor.target === "_blank" ||
        anchor.hasAttribute("download") ||
        (anchor.hash && anchor.pathname === window.location.pathname)
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      toast.error("Enregistrez ou annulez vos modifications avant de quitter la configuration.");
    };
    window.addEventListener("beforeunload", preventUnload);
    document.addEventListener("click", preventNavigation, true);
    return () => {
      window.removeEventListener("beforeunload", preventUnload);
      document.removeEventListener("click", preventNavigation, true);
    };
  }, [dirty]);
  return (
    <AdminShell title="Configuration">
      <div className="space-y-6">
        <div>
          <AdminTabs
            label="Catégories de configuration"
            tabs={TABS}
            active={tab}
            onSelect={setTab}
            disabled={dirty}
          />
          {dirty ? (
            <p role="status" className="mt-3 text-sm text-warning">
              Enregistrez ou annulez vos modifications avant de changer de catégorie.
            </p>
          ) : null}
        </div>
        {tab ? (
          <AdminTabPanel tab={tab}>
            {tab === "collecte" ? (
              <PipelineControls onDirtyChange={setDirty} />
            ) : (
              <AdminReadinessPanel />
            )}
          </AdminTabPanel>
        ) : null}
      </div>
    </AdminShell>
  );
}

function LoadingPanel() {
  return (
    <AdminPanel className="p-6">
      <p role="status" className="text-sm text-ink-soft">
        Chargement des réglages…
      </p>
    </AdminPanel>
  );
}

function PipelineControls({ onDirtyChange }: { onDirtyChange: (dirty: boolean) => void }) {
  const client = useQueryClient();
  const [changes, setChanges] = useState<Partial<PipelineControlSettings>>({});
  const query = useQuery({
    queryKey: PIPELINE_QUERY_KEY,
    queryFn: fetchPipelineStatus,
    staleTime: 30_000,
    retry: 1,
    refetchOnWindowFocus: false,
  });
  const mutation = useMutation({
    mutationFn: () => updatePipelineControl(changes),
    onSuccess: async (control) => {
      client.setQueryData<PipelineStatus>(PIPELINE_QUERY_KEY, (previous) =>
        previous
          ? {
              ...previous,
              control: { ...previous.control, ...control },
              usage: { ...previous.usage, daily_ai_budget_usd: control.daily_ai_budget_usd },
            }
          : previous,
      );
      setChanges({});
      onDirtyChange(false);
      toast.success("Configuration enregistrée.");
      await Promise.all([
        client.invalidateQueries({ queryKey: PIPELINE_QUERY_KEY }),
        client.invalidateQueries({ queryKey: DASHBOARD_QUERY_KEY }),
      ]);
    },
  });
  if (query.isPending) return <LoadingPanel />;
  if (!query.data)
    return (
      <AdminPanel className="p-6">
        <p role="alert" className="text-sm text-danger">
          Impossible de charger les réglages. {query.error?.message}
        </p>
        <button
          className="admin-button-secondary mt-4"
          disabled={query.isFetching}
          onClick={() => void query.refetch()}
        >
          Réessayer
        </button>
      </AdminPanel>
    );
  const current = { ...query.data.control, ...changes };
  const dirty = Object.keys(changes).length > 0;
  const update = <K extends keyof PipelineControlSettings>(
    key: K,
    value: PipelineControlSettings[K],
  ) => {
    const next = { ...changes, [key]: value };
    if (value === query.data.control[key]) delete next[key];
    setChanges(next);
    onDirtyChange(Object.keys(next).length > 0);
    mutation.reset();
  };
  return (
    <AdminPanel className="p-5 sm:p-6">
      <h2 className="text-lg font-semibold text-brand-navy">
        Collecte automatique et consommation IA
      </h2>
      {query.error ? (
        <AdminQueryErrorNotice
          className="mt-4"
          error={query.error}
          fallback="Actualisation impossible"
          hasData
          isRetrying={query.isFetching}
          onRetry={() => void query.refetch()}
        />
      ) : null}
      <form
        className="mt-6 space-y-6"
        onSubmit={(event) => {
          event.preventDefault();
          if (dirty && !mutation.isPending) mutation.mutate();
        }}
      >
        <fieldset disabled={mutation.isPending} className="space-y-5 disabled:opacity-60">
          <label className="flex cursor-pointer items-start gap-3">
            <input
              className="mt-1 size-4 accent-gold-soft"
              type="checkbox"
              checked={current.enabled}
              onChange={(event) => update("enabled", event.target.checked)}
            />
            <span>
              <span className="block font-medium">Activer la planification automatique</span>
              <span className="mt-1 block text-sm leading-6 text-ink-soft">
                Suspendre laisse les collectes déjà lancées se terminer. Les lancements manuels
                restent possibles.
              </span>
            </span>
          </label>
          <label className="flex cursor-pointer items-start gap-3">
            <input
              className="mt-1 size-4 accent-gold-soft"
              type="checkbox"
              checked={current.source_details_enabled}
              onChange={(event) => update("source_details_enabled", event.target.checked)}
            />
            <span>
              <span className="block font-medium">
                Actualiser les fiches détaillées des sources
              </span>
              <span className="mt-1 block text-sm leading-6 text-ink-soft">
                Seulement si la planification est active. Une source suspendue le reste.
              </span>
            </span>
          </label>
          <div className="grid gap-5 md:grid-cols-2">
            <label className="block">
              <span id="budget-label" className="block text-sm font-semibold">
                Budget IA quotidien (USD)
              </span>
              <input
                className="admin-template-input mt-2"
                type="number"
                min="0"
                max="10000"
                step="0.01"
                required
                value={Number.isNaN(current.daily_ai_budget_usd) ? "" : current.daily_ai_budget_usd}
                onChange={(event) => update("daily_ai_budget_usd", event.target.valueAsNumber)}
                aria-labelledby="budget-label"
                aria-describedby="budget-help"
              />
              <span id="budget-help" className="mt-2 block text-sm leading-6 text-ink-soft">
                0 arrête les traitements IA automatiques. Les lancements manuels ne sont pas
                limités.
              </span>
            </label>
            <label className="block">
              <span id="calls-label" className="block text-sm font-semibold">
                Appels IA maximum par collecte
              </span>
              <input
                className="admin-template-input mt-2"
                type="number"
                min="1"
                max="100"
                step="1"
                required
                value={
                  Number.isNaN(current.max_ai_predictions_per_run)
                    ? ""
                    : current.max_ai_predictions_per_run
                }
                onChange={(event) =>
                  update("max_ai_predictions_per_run", event.target.valueAsNumber)
                }
                aria-labelledby="calls-label"
                aria-describedby="calls-help"
              />
              <span id="calls-help" className="mt-2 block text-sm leading-6 text-ink-soft">
                De 1 à 100. Le reste attend la collecte suivante. Le budget quotidien passe d’abord.
              </span>
            </label>
          </div>
        </fieldset>
        {mutation.error ? (
          <p role="alert" className="rounded-lg bg-danger-tint p-3 text-sm text-danger">
            {mutation.error.message}
          </p>
        ) : null}
        <div className="flex flex-wrap items-center gap-3 border-t border-brand-navy/10 pt-5">
          <button
            type="submit"
            className="admin-button-primary"
            disabled={!dirty || mutation.isPending}
          >
            {mutation.isPending ? "Enregistrement…" : "Enregistrer les réglages"}
          </button>
          <button
            type="button"
            className="admin-button-secondary"
            disabled={!dirty || mutation.isPending}
            onClick={() => {
              setChanges({});
              onDirtyChange(false);
              mutation.reset();
            }}
          >
            Annuler les modifications
          </button>
          <span role="status" className="text-sm text-ink-soft">
            {dirty ? "Modifications non enregistrées" : null}
          </span>
        </div>
      </form>
    </AdminPanel>
  );
}
