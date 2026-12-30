"use client";

import { AdminShell } from "@/components/admin/AdminShell";
import { AdminTabPanel, AdminTabs } from "@/components/admin/AdminTabs";
// Imports statiques, sans `dynamic()` par onglet : mesuré le 01/11/2026, trois chargements différés
// faisaient passer le JavaScript client total de +19 Ko à +124 Ko (les modules communs sont recopiés
// dans chaque groupe de chargement). Le code des onglets pèse moins de 15 Ko.
import { AdminEmailDesignsTab } from "@/components/admin/emails/AdminEmailDesignsTab";
import { AdminEmailListTab } from "@/components/admin/emails/AdminEmailListTab";
import { EmailHistoryPanel } from "@/components/admin/emails/EmailHistoryPanel";
import { useAdminTabParam } from "@/components/admin/use-admin-tab-param";
import { fetchAdminEmailAddresses, fetchAdminEmailTemplates } from "@/lib/client-api/admin-emails";

const TABS = [
  { id: "designs", label: "Designs" },
  { id: "adresses", label: "Adresses" },
  { id: "templates", label: "Modèles" },
  { id: "historique", label: "Historique" },
] as const;

export function AdminEmailsPage() {
  const [tab, select] = useAdminTabParam(TABS, "designs");

  return (
    <AdminShell title="Emails">
      <div className="space-y-5">
        <AdminTabs label="Rubriques des emails" tabs={TABS} active={tab} onSelect={select} />
        {tab ? (
          <AdminTabPanel tab={tab}>
            {tab === "designs" ? <AdminEmailDesignsTab /> : null}
            {tab === "adresses" ? (
              <AdminEmailListTab
                queryKey="admin-emails-addresses"
                loading="Chargement des adresses…"
                fetchView={fetchAdminEmailAddresses}
              />
            ) : null}
            {tab === "templates" ? (
              <AdminEmailListTab
                queryKey="admin-emails-templates"
                loading="Chargement des modèles…"
                fetchView={fetchAdminEmailTemplates}
              />
            ) : null}
            {tab === "historique" ? <EmailHistoryPanel /> : null}
          </AdminTabPanel>
        ) : null}
      </div>
    </AdminShell>
  );
}
