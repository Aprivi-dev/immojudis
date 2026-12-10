"use client";

import { AdminPrivacyRequestsPanel } from "@/components/admin/AdminPrivacyRequestsPanel";
import { AdminShell } from "@/components/admin/AdminShell";
import { useAdminRefresh } from "@/components/admin/admin-ui";
import { PRIVACY_REQUESTS_QUERY_KEY } from "@/lib/admin-query-keys";

/**
 * Vue « Conformité » : les demandes RGPD et les rétractations. Le diagnostic « Activation
 * commerciale » (Stripe, webhook, tâches planifiées) est dans Configuration > Services.
 */
export function AdminCompliancePage() {
  const { isRefreshing, refresh } = useAdminRefresh([PRIVACY_REQUESTS_QUERY_KEY[0]]);
  return (
    <AdminShell
      title="Conformité"
      description="Suivez les demandes réglementaires et les échéances."
      onRefresh={() => void refresh()}
      isRefreshing={isRefreshing}
    >
      <AdminPrivacyRequestsPanel />
    </AdminShell>
  );
}
