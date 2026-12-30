import { useQuery } from "@tanstack/react-query";
import Clipboard from "lucide-react/dist/esm/icons/clipboard.js";
import RefreshCw from "lucide-react/dist/esm/icons/refresh-cw.js";
import { toast } from "@/lib/toast";
import type { AdminOperationalReadinessResponse, ReadinessStatus } from "@/lib/admin-readiness";
import { adminReadinessQuery } from "@/components/admin/admin-readiness-query";
import { formatCompactDateTime } from "@/components/admin/admin-format";
import { AdminPill } from "@/components/admin/admin-pill";
import { AdminQueryErrorNotice } from "@/components/admin/admin-ui";

type Control = {
  key: string;
  label: string;
  status: ReadinessStatus;
  detail: string;
  action: string | null;
};

const STATUS_ORDER: Record<ReadinessStatus, number> = { blocked: 0, warning: 1, ready: 2 };

/**
 * Services dont dépend le site (paiement, emails, tâches planifiées, base) : ce qui est à corriger
 * d'abord. Les alertes ouvertes sont dans Opérations ; seules celles dont la notification n'est pas
 * partie sont citées ici.
 */
export function AdminReadinessPanel() {
  const query = useQuery(adminReadinessQuery());
  const readiness = query.data;

  return (
    <section className="admin-panel p-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h2 className="text-lg font-semibold text-brand-navy">Connexions et état des services</h2>
          {readiness ? (
            <p className="mt-1 text-sm text-ink-soft">
              Vérifié le {formatCompactDateTime(readiness.checkedAt)}
            </p>
          ) : null}
        </div>
        <button
          type="button"
          onClick={() => void query.refetch()}
          disabled={query.isFetching}
          className="admin-button-secondary"
        >
          <RefreshCw className={`size-4 ${query.isFetching ? "animate-spin" : ""}`} aria-hidden />
          {query.isFetching ? "Actualisation…" : "Actualiser"}
        </button>
      </div>

      {query.error ? (
        <AdminQueryErrorNotice
          className="mt-4"
          error={query.error}
          fallback="Diagnostic indisponible"
          hasData={Boolean(readiness)}
          isRetrying={query.isFetching}
          onRetry={() => void query.refetch()}
        />
      ) : null}
      {query.isPending ? (
        <p role="status" className="mt-4 text-sm text-ink-soft">
          Vérification des services…
        </p>
      ) : null}
      {readiness ? <ReadinessResult readiness={readiness} /> : null}
    </section>
  );
}

function ReadinessResult({ readiness }: { readiness: AdminOperationalReadinessResponse }) {
  const controls = readinessControls(readiness);
  const toFix = controls.filter((control) => control.status !== "ready").length;
  const undelivered = readiness.operations.alerts.filter(
    (alert) => alert.deliveryStatus !== "delivered",
  );
  const { webhookUrl } = readiness;
  return (
    <>
      <p className="mt-4 font-semibold text-brand-navy">
        {toFix ? `${toFix} point${toFix > 1 ? "s" : ""} à corriger` : "Tout est en ordre"}
      </p>
      <ul className="mt-2 divide-y divide-brand-navy/10 border-y border-brand-navy/10">
        {controls.map((control) => (
          <li key={control.key} className="flex items-start justify-between gap-4 py-3 text-sm">
            <div className="min-w-0">
              <p className="font-medium text-brand-navy">{control.label}</p>
              <p className="mt-1 text-ink-soft">{control.detail}</p>
              {control.action ? <p className="mt-1 text-warning">{control.action}</p> : null}
            </div>
            {control.status === "ready" ? (
              <span className="shrink-0 text-ink-soft">Prêt</span>
            ) : (
              <span className="shrink-0">
                <AdminPill tone={control.status === "blocked" ? "danger" : "warning"}>
                  {control.status === "blocked" ? "Bloquant" : "À vérifier"}
                </AdminPill>
              </span>
            )}
          </li>
        ))}
      </ul>

      {undelivered.length ? (
        <div className="mt-6">
          <h3 className="font-semibold text-brand-navy">Alertes dont l’envoi n’a pas abouti</h3>
          <ul className="mt-2 divide-y divide-brand-navy/10 text-sm">
            {undelivered.map((alert) => (
              <li key={alert.key} className="flex items-start justify-between gap-4 py-3">
                <div className="min-w-0">
                  <p className="text-brand-navy">{alert.label}</p>
                  <p className="mt-1 text-ink-soft">
                    {alert.severityLabel} · {alert.stateLabel} · dernier signal le{" "}
                    {formatCompactDateTime(alert.lastSeenAt)}
                  </p>
                </div>
                <span className="shrink-0">
                  <AdminPill tone={alert.deliveryStatus === "failed" ? "danger" : "warning"}>
                    {alert.notificationLabel}
                  </AdminPill>
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {webhookUrl ? (
        <button
          type="button"
          onClick={() => void copyWebhookUrl(webhookUrl)}
          className="admin-button-secondary mt-5"
        >
          <Clipboard className="size-4" aria-hidden />
          Copier l’adresse du webhook Stripe
        </button>
      ) : null}
    </>
  );
}

/** Contrôles des services, plus la base et la surveillance quand elles posent problème ; le pire d'abord. */
function readinessControls({
  items,
  migrations,
  operations,
}: AdminOperationalReadinessResponse): Control[] {
  const controls: Control[] = [...items];
  if (migrations.status !== "ready") {
    controls.push({
      key: "migrations",
      label: "Base de données",
      status: migrations.status,
      detail: migrations.detail,
      action: migrations.latestAppliedVersion
        ? `Migration attendue : ${migrations.expectedLatestVersion}. Appliquée : ${migrations.latestAppliedVersion}.`
        : null,
    });
  }
  if (operations.status !== "ready") {
    controls.push({
      key: "operations",
      label: "Surveillance du site",
      status: operations.status,
      detail: operations.detail,
      action: null,
    });
  }
  return controls.sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status]);
}

async function copyWebhookUrl(url: string) {
  try {
    await navigator.clipboard.writeText(url);
    toast.success("Adresse copiée.");
  } catch {
    toast.error("Copie impossible.");
  }
}
