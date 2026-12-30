"use client";

import { useQuery } from "@tanstack/react-query";
import dynamic from "next/dynamic";
import { useState } from "react";
import { AdminLawyerReferralRequestsPanel } from "@/components/admin/AdminLawyerReferralRequestsPanel";
import { AdminShell } from "@/components/admin/AdminShell";
import { AdminTabs } from "@/components/admin/AdminTabs";
import {
  LAWYER_STATEMENT_QUERY_KEY,
  REFERENCED_LAWYERS_QUERY_KEY,
} from "@/components/admin/admin-lawyers-query-keys";
import { AdminPanelLoading, useAdminRefresh } from "@/components/admin/admin-ui";
import { useAdminTabParam } from "@/components/admin/use-admin-tab-param";
import { LAWYER_REFERRAL_REQUESTS_QUERY_KEY } from "@/lib/admin-query-keys";
import { fetchAdminReferencedLawyers } from "@/lib/client-api";

// « Réseau référencé » et « Relevé mensuel » sont repliés tant qu'aucun avocat n'est référencé :
// chargés à la demande, ils sortent du JavaScript initial de la vue (budget de build).
const AdminReferencedLawyersPanel = dynamic(
  () =>
    import("@/components/admin/AdminReferencedLawyersPanel").then(
      (module) => module.AdminReferencedLawyersPanel,
    ),
  { loading: () => <AdminPanelLoading label="l’onglet" /> },
);
const AdminLawyerStatementPanel = dynamic(
  () =>
    import("@/components/admin/AdminLawyerStatementPanel").then(
      (module) => module.AdminLawyerStatementPanel,
    ),
  { loading: () => <AdminPanelLoading label="l’onglet" /> },
);

const TABS = [
  { id: "mises-en-relation", label: "Mises en relation" },
  { id: "reseau", label: "Réseau référencé" },
  { id: "releve", label: "Relevé mensuel" },
] as const;

export function AdminLawyersPage() {
  const [lawyerTab, setLawyerTab] = useAdminTabParam(TABS, "mises-en-relation");
  const { isRefreshing, refresh } = useAdminRefresh([
    LAWYER_REFERRAL_REQUESTS_QUERY_KEY[0],
    REFERENCED_LAWYERS_QUERY_KEY[0],
    LAWYER_STATEMENT_QUERY_KEY[0],
  ]);
  // Même requête (et même cache) que le panneau « Réseau référencé » : enregistrer le premier avocat
  // la relit, et les deux onglets réapparaissent d'eux-mêmes.
  const lawyersQuery = useQuery({
    queryKey: REFERENCED_LAWYERS_QUERY_KEY,
    queryFn: fetchAdminReferencedLawyers,
    staleTime: 30_000,
  });
  // Onglets montrés dès qu'un avocat est référencé, ou si la liste est illisible (rien n'est caché
  // sur une erreur), ou si l'adresse demande l'un d'eux. « Référencer un avocat » les ouvre pour
  // saisir le premier.
  const [revealed, setRevealed] = useState(false);
  const lawyers = lawyersQuery.data?.lawyers;
  const showTabs =
    revealed ||
    lawyersQuery.isError ||
    (lawyers?.length ?? 0) > 0 ||
    (lawyerTab !== null && lawyerTab !== "mises-en-relation");

  return (
    <AdminShell title="Avocats" onRefresh={() => void refresh()} isRefreshing={isRefreshing}>
      <div className="space-y-4">
        {showTabs ? (
          <AdminTabs
            label="Rubriques des avocats"
            tabs={TABS}
            active={lawyerTab}
            onSelect={setLawyerTab}
          />
        ) : lawyers ? (
          <p className="text-sm text-brand-navy/70">
            Aucun avocat référencé : le réseau et le relevé mensuel apparaîtront avec le premier.{" "}
            <button
              type="button"
              className="font-semibold text-gold-text underline"
              onClick={() => {
                setRevealed(true);
                setLawyerTab("reseau");
              }}
            >
              Référencer un avocat
            </button>
          </p>
        ) : null}
        {/* Même élément avec ou sans onglets : le panneau des mises en relation n'est pas remonté
            (ni ses saisies perdues) quand les onglets apparaissent. */}
        <div
          role={showTabs ? "tabpanel" : undefined}
          id={showTabs ? `panel-${lawyerTab}` : undefined}
          aria-labelledby={showTabs ? `tab-${lawyerTab}` : undefined}
        >
          {lawyerTab === "mises-en-relation" ? <AdminLawyerReferralRequestsPanel /> : null}
          {lawyerTab === "reseau" ? <AdminReferencedLawyersPanel /> : null}
          {lawyerTab === "releve" ? <AdminLawyerStatementPanel /> : null}
        </div>
      </div>
    </AdminShell>
  );
}
