"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { queryErrorMessage } from "@/components/admin/admin-format";
import {
  CATALOGUE_READINESS_QUERY_KEY as QUERY_KEY,
  catalogueReadinessQuery,
} from "@/components/admin/information-agent-queries";
import { useAdminConfirm } from "@/components/admin/use-admin-confirm";
import { runAdminCatalogueReadinessActionClient } from "@/lib/client-api";
import { formatShareAsPercent } from "@/lib/format/numbers";
import { toast } from "@/lib/toast";

/**
 * Onglet « Réglages » : seuil de maturité du catalogue (interrupteur du filtre Analyse) et ses
 * indicateurs. Même réponse du serveur que la file de travail de « À contacter » (page 0 : les
 * indicateurs ne dépendent pas de la page de la file).
 */
export function AdminCatalogueReadinessSettings() {
  const queryClient = useQueryClient();
  const query = useQuery(catalogueReadinessQuery(0));
  const [confirm, confirmDialog] = useAdminConfirm();
  const action = useMutation({
    mutationFn: runAdminCatalogueReadinessActionClient,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: QUERY_KEY });
      toast.success("Filtre mis à jour.");
    },
    onError: (error) => toast.error(queryErrorMessage(error, "Action impossible")),
  });

  if (query.isPending) {
    return (
      <p role="status" className="text-sm text-ink-soft">
        Chargement du seuil de maturité…
      </p>
    );
  }
  if (query.error || !query.data) {
    return (
      <section className="admin-panel p-5">
        <p role="alert" className="text-sm text-danger">
          {queryErrorMessage(query.error, "Le seuil de maturité est indisponible.")}
        </p>
        <button className="admin-button-secondary mt-3" onClick={() => void query.refetch()}>
          Réessayer
        </button>
      </section>
    );
  }

  const overview = query.data;
  const enabled = overview.policy.enforcementEnabled;
  const toggleFilter = () =>
    confirm({
      title: enabled ? "Désactiver le filtre ?" : "Activer le filtre ?",
      description: enabled
        ? "Les fiches incomplètes alimenteront de nouveau l’offre Analyse."
        : `Seules les fiches prêtes (${overview.counts.premium_ready} sur ${overview.activeSales}) ou publiées à la main alimenteront l’offre Analyse.`,
      confirmLabel: enabled ? "Désactiver" : "Activer",
      danger: enabled,
      onConfirm: () => action.mutate({ action: "set_enforcement", enabled: !enabled }),
    });
  return (
    <section className="admin-panel p-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold text-brand-navy">Seuil de maturité du catalogue</h2>
          <p className="mt-2 max-w-3xl text-sm leading-6 text-ink-soft">
            Filtre {enabled ? "actif" : "inactif"}. Quand il est actif, seules les fiches prêtes ou
            publiées à la main alimentent l’offre Analyse.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className="admin-button-secondary"
            disabled={action.isPending || (!enabled && !overview.canEnableEnforcement)}
            onClick={toggleFilter}
          >
            {enabled ? "Désactiver le filtre" : "Activer le filtre"}
          </button>
        </div>
      </div>

      {!overview.canEnableEnforcement && !enabled ? (
        <p className="mt-4 text-sm text-warning">
          Activation impossible pour l’instant : {overview.pendingEvaluations} annonce
          {overview.pendingEvaluations > 1 ? "s restent" : " reste"} à évaluer.
        </p>
      ) : null}

      <dl className="mt-5 grid gap-4 sm:grid-cols-3 xl:grid-cols-5">
        <Metric label="Annonces actives" value={overview.activeSales} />
        <Metric label="Prêtes Analyse" value={overview.counts.premium_ready} />
        <Metric label="À enrichir" value={overview.counts.needs_enrichment} />
        <Metric label="Internes" value={overview.counts.internal_only} />
        <Metric label="À évaluer" value={overview.pendingEvaluations} />
      </dl>
      <p className="mt-3 text-xs text-ink-soft">
        Fiche prête : seuil {overview.policy.premiumReadyMin}/100, confiance d’au moins{" "}
        {formatShareAsPercent(overview.policy.minimumScoreConfidence)}
      </p>
      {confirmDialog}
    </section>
  );
}

function Metric({ label, value }: { label: string; value: number }) {
  return (
    <div>
      <dt className="text-sm text-ink-soft">{label}</dt>
      <dd className="mt-1 text-2xl font-semibold tabular-nums text-brand-navy">{value}</dd>
    </div>
  );
}
