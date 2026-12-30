"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import CheckCircle from "lucide-react/dist/esm/icons/check-circle.js";
import ExternalLink from "lucide-react/dist/esm/icons/external-link.js";
import { useEffect, useState } from "react";
import { queryErrorMessage } from "@/components/admin/admin-format";
import { toast } from "@/lib/toast";
import { AdminPagination } from "@/components/admin/AdminPagination";
import {
  CATALOGUE_READINESS_QUERY_KEY as QUERY_KEY,
  catalogueReadinessQuery,
} from "@/components/admin/information-agent-queries";
import { adminClampOffset } from "@/lib/admin-pagination";
import Link from "next/link";
import { saleDetailPath } from "@/lib/navigation";
import { runAdminCatalogueReadinessActionClient } from "@/lib/client-api";
import { AdminPill } from "@/components/admin/admin-pill";
import type {
  CatalogueReadinessQueueItem,
  CatalogueReadinessStatus,
} from "@/lib/admin-catalogue-readiness";

const CONTACT_CLASS_LABELS = { A: "Avocat", B: "À confirmer", C: "Greffe", D: "" } as const;

export type InformationRequestSelection = {
  saleId: string;
  title: string;
  recipientName: string | null;
  recipientContact: string | null;
};

/**
 * File de travail de l'onglet « À contacter ». Le seuil de maturité du catalogue et ses indicateurs
 * sont dans l'onglet « Réglages » (`AdminCatalogueReadinessSettings`) ; les deux lisent la même
 * réponse du serveur.
 */
export function AdminCatalogueReadinessPanel({
  onPrepareInformationRequest,
}: {
  onPrepareInformationRequest?: (selection: InformationRequestSelection) => void;
}) {
  const queryClient = useQueryClient();
  const [pageOffset, setPageOffset] = useState(0);
  const query = useQuery(catalogueReadinessQuery(pageOffset));
  // Après traitement des dernières lignes d'une page, revient sur la dernière page non vide.
  useEffect(() => {
    const data = query.data;
    if (data && data.items.length === 0 && data.offset > 0) {
      setPageOffset(adminClampOffset(data.offset, data.limit, data.total));
    }
  }, [query.data]);
  const action = useMutation({
    mutationFn: runAdminCatalogueReadinessActionClient,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: QUERY_KEY });
      toast.success("Décision enregistrée.");
    },
    onError: (error) => toast.error(queryErrorMessage(error, "Action impossible")),
  });

  if (query.isPending) {
    return (
      <p role="status" className="text-sm text-ink-soft">
        Chargement des dossiers à reprendre…
      </p>
    );
  }
  if (query.error || !query.data) {
    return (
      <section className="admin-panel p-5">
        <p role="alert" className="text-sm text-danger">
          {queryErrorMessage(query.error, "La liste des dossiers est indisponible.")}
        </p>
        <button className="admin-button-secondary mt-3" onClick={() => void query.refetch()}>
          Réessayer
        </button>
      </section>
    );
  }

  const overview = query.data;
  return (
    <div className="space-y-4">
      <section className="admin-panel overflow-hidden">
        <div className="border-b px-5 py-4">
          <h2 className="font-semibold">File d’enrichissement</h2>
          <p className="mt-1 text-sm text-ink-soft">
            {overview.total} dossier{overview.total > 1 ? "s" : ""} à reprendre avec un contact :
            avocats, puis greffes, puis adresses à confirmer.
          </p>
          {overview.classCounts ? (
            <p className="mt-1 text-xs text-ink-soft">
              Avocat {overview.classCounts.A} · Greffe {overview.classCounts.C} · À confirmer{" "}
              {overview.classCounts.B}
            </p>
          ) : null}
        </div>
        {overview.items.length ? (
          <div className="divide-y">
            {overview.items.map((item) => (
              <QueueLine
                key={item.id}
                item={item}
                pending={action.isPending}
                run={action.mutate}
                onPrepareInformationRequest={onPrepareInformationRequest}
              />
            ))}
          </div>
        ) : (
          <p className="p-5 text-sm text-ink-soft">Aucun dossier à reprendre.</p>
        )}
        <AdminPagination
          label="file d’enrichissement"
          offset={overview.offset}
          limit={overview.limit}
          total={overview.total}
          shown={overview.items.length}
          busy={query.isFetching}
          onOffsetChange={setPageOffset}
        />
      </section>
      {overview.impossibleItems?.length ? (
        <details className="admin-panel overflow-hidden">
          <summary className="cursor-pointer px-5 py-4 font-semibold">
            Contact impossible ({overview.classCounts?.D ?? overview.impossibleItems.length})
          </summary>
          <p className="border-t px-5 py-3 text-sm text-ink-soft">
            L’annonce ne donne aucune adresse email. Si vous en trouvez une sur une page publique,
            saisissez-la : elle est alors citée au destinataire.
          </p>
          <div className="divide-y border-t">
            {overview.impossibleItems.map((item) => (
              <QueueLine
                key={item.id}
                item={item}
                pending={action.isPending}
                run={action.mutate}
                onPrepareInformationRequest={onPrepareInformationRequest}
              />
            ))}
          </div>
        </details>
      ) : null}
    </div>
  );
}

function QueueLine({
  item,
  pending,
  run,
  onPrepareInformationRequest,
}: {
  item: CatalogueReadinessQueueItem;
  pending: boolean;
  run: (
    input:
      | { action: "set_override"; saleId: string; decision: "hold" | "publish"; reason: string }
      | { action: "clear_override"; saleId: string },
    options?: { onSuccess: () => void },
  ) => void;
  onPrepareInformationRequest?: (selection: InformationRequestSelection) => void;
}) {
  const [decision, setDecision] = useState<"hold" | "publish" | null>(null);
  const [reason, setReason] = useState("");
  const title = item.title || [item.city, item.department].filter(Boolean).join(" — ") || item.id;
  const blockedReason = item.informationAgentBlockedReason ?? null;
  const impossible = item.contactClass === "D";
  return (
    <article className="p-5">
      <div className="flex flex-col gap-4 xl:flex-row xl:items-start xl:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <ReadinessPill status={item.readinessStatus} />
            <span className="text-xs tabular-nums text-ink-soft">
              {item.readinessScore == null ? "Non notée" : `${item.readinessScore}/100`}
            </span>
            {item.contactClass && item.contactClass !== "D" ? (
              <AdminPill>{CONTACT_CLASS_LABELS[item.contactClass]}</AdminPill>
            ) : null}
            {item.override ? (
              <AdminPill>
                {item.override === "publish" ? "Publiée malgré le seuil" : "Publication bloquée"}
              </AdminPill>
            ) : null}
          </div>
          <h3 className="mt-2 truncate font-semibold">{title}</h3>
          <p className="mt-1 text-xs text-ink-soft">
            {[item.city, item.department, item.sourceName].filter(Boolean).join(" · ") ||
              "Source inconnue"}
          </p>
          {item.blockers.length ? (
            <p className="mt-3 text-sm text-danger">Blocages : {item.blockers.join(" · ")}</p>
          ) : null}
          {item.missingFields.length ? (
            <p className="mt-2 text-sm text-ink-soft">Manques : {item.missingFields.join(" · ")}</p>
          ) : null}
          <p className="mt-2 text-xs text-ink-soft">
            Contact : {item.lawyerContact || item.lawyerName || "aucun contact détecté"}
          </p>
          {onPrepareInformationRequest && blockedReason ? (
            <p id={`information-agent-blocked-${item.id}`} className="mt-1 text-xs text-warning">
              {blockedReason}
            </p>
          ) : null}
        </div>
        <div className="flex shrink-0 flex-wrap gap-2">
          {onPrepareInformationRequest ? (
            <button
              type="button"
              className="admin-button-secondary"
              disabled={Boolean(blockedReason) && !impossible}
              aria-describedby={blockedReason ? `information-agent-blocked-${item.id}` : undefined}
              onClick={() =>
                onPrepareInformationRequest({
                  saleId: item.id,
                  title,
                  recipientName: item.lawyerName,
                  recipientContact: item.lawyerContact,
                })
              }
            >
              {impossible
                ? "Saisir une adresse trouvée sur une page publique"
                : "Ouvrir le message"}
            </button>
          ) : null}
          <Link href={saleDetailPath(item.id)} className="admin-button-secondary">
            Voir la fiche <ExternalLink className="size-3.5" />
          </Link>
          {item.override ? (
            <button
              type="button"
              className="admin-button-secondary"
              disabled={pending}
              onClick={() => run({ action: "clear_override", saleId: item.id })}
            >
              Revenir au seuil
            </button>
          ) : (
            <>
              <button
                type="button"
                className="admin-button-secondary"
                onClick={() => setDecision("hold")}
              >
                Ne pas publier
              </button>
              <button
                type="button"
                className="admin-button-secondary"
                onClick={() => setDecision("publish")}
              >
                Publier quand même
              </button>
            </>
          )}
        </div>
      </div>
      {decision ? (
        <div className="mt-4 flex flex-col gap-2 rounded-lg bg-surface-muted p-3 sm:flex-row">
          <label className="min-w-0 flex-1 text-sm font-medium">
            Motif (8 caractères au moins)
            <input
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              className="admin-template-input mt-1"
              placeholder="Précisez la preuve ou la raison éditoriale"
            />
          </label>
          <div className="flex items-end gap-2">
            <button
              type="button"
              className="admin-button-primary"
              disabled={pending || reason.trim().length < 8}
              onClick={() => {
                // Fermé au succès seulement : un échec garde le motif saisi.
                run(
                  { action: "set_override", saleId: item.id, decision, reason: reason.trim() },
                  {
                    onSuccess: () => {
                      setDecision(null);
                      setReason("");
                    },
                  },
                );
              }}
            >
              {decision === "publish" ? "Publier cette vente" : "Ne pas publier cette vente"}
            </button>
            <button
              type="button"
              className="admin-button-secondary"
              onClick={() => setDecision(null)}
            >
              Annuler
            </button>
          </div>
        </div>
      ) : null}
    </article>
  );
}

function ReadinessPill({ status }: { status: CatalogueReadinessStatus }) {
  const [label, tone] = (
    {
      unassessed: ["Non évaluée", "neutral"],
      internal_only: ["Interne", "danger"],
      needs_enrichment: ["À enrichir", "warning"],
      premium_ready: ["Prête", "success"],
    } as const
  )[status];
  return (
    <AdminPill tone={tone}>
      {status === "premium_ready" ? <CheckCircle className="size-3" /> : null}
      {label}
    </AdminPill>
  );
}
