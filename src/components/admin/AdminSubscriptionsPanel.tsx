import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "@/lib/toast";
import { fetchAdminSubscriptions, grantAdminSubscription } from "@/lib/client-api";
import { dateTimeLocalToUtcIso, formatDateTimeLocalInput } from "@/lib/admin-subscription-datetime";
import { formatNumericDateTime } from "@/lib/format/dates";
import type {
  AdminSubscriptionGrantInput,
  AdminSubscriptionSummary,
} from "@/lib/admin-subscriptions";
import { PLAN_LABELS, isPlanPeriodActive, type PlanCode, type PlanStatus } from "@/lib/plans";
import { AdminPagination } from "@/components/admin/AdminPagination";
import { formatCompactDateTime, queryErrorMessage } from "@/components/admin/admin-format";
import { AdminQueryErrorNotice } from "@/components/admin/admin-ui";
import { SelectField, TextField } from "@/components/admin/AdminFormFields";
import { AdminPill, type AdminPillTone } from "@/components/admin/admin-pill";
import { useAdminConfirm } from "@/components/admin/use-admin-confirm";
import { DASHBOARD_QUERY_KEY, SUBSCRIPTIONS_QUERY_KEY } from "@/lib/admin-query-keys";

const PLAN_STATUS_LABELS: Record<PlanStatus, string> = {
  active: "Actif",
  trialing: "Essai",
  past_due: "Paiement en retard",
  paused: "Pause",
  cancelled: "Résilié",
  expired: "Expiré",
};

/** Colonnes de l'en-tête et des lignes : « Découverte » et la date tiennent en entier sur un téléphone. */
const ACCESS_COLUMNS = "grid grid-cols-[1.1fr_0.82fr_0.8fr_0.82fr] gap-2 sm:gap-3";

type SubscriptionFormState = {
  target: string;
  planCode: PlanCode;
  status: PlanStatus;
  currentPeriodEnd: string;
  note: string;
};

export function AdminSubscriptionsPanel() {
  const queryClient = useQueryClient();
  const [form, setForm] = useState<SubscriptionFormState>(() => emptySubscriptionForm());
  const [offset, setOffset] = useState(0);
  const subscriptionsQuery = useQuery({
    queryKey: [...SUBSCRIPTIONS_QUERY_KEY, offset],
    queryFn: () => fetchAdminSubscriptions({ offset }),
    staleTime: 30_000,
  });

  const [confirm, confirmDialog] = useAdminConfirm();
  const subscriptions = subscriptionsQuery.data?.subscriptions ?? [];

  const grantMutation = useMutation({
    mutationFn: () => grantAdminSubscription({ data: formToInput(form) }),
    onSuccess: async (response) => {
      toast.success(
        `${PLAN_LABELS[response.subscription.planCode]} attribué à ${
          response.resolvedUser.email ?? response.resolvedUser.id
        }.`,
      );
      setForm(emptySubscriptionForm());
      await queryClient.invalidateQueries({ queryKey: SUBSCRIPTIONS_QUERY_KEY });
      await queryClient.invalidateQueries({ queryKey: DASHBOARD_QUERY_KEY });
    },
    onError: (error) => {
      toast.error(queryErrorMessage(error, "Attribution impossible"));
    },
  });

  return (
    <section className="admin-panel p-5">
      <h2 className="text-lg font-semibold text-brand-navy">Attribution manuelle des plans</h2>
      <p className="mt-1 text-sm text-ink-soft">
        Ouvre un accès Analyse jusqu’à la date choisie, ou replace un compte en Découverte.
      </p>

      {subscriptionsQuery.error ? (
        <AdminQueryErrorNotice
          className="mt-4"
          error={subscriptionsQuery.error}
          fallback="Chargement impossible"
          hasData={Boolean(subscriptionsQuery.data)}
          isRetrying={subscriptionsQuery.isFetching}
          onRetry={() => void subscriptionsQuery.refetch()}
        />
      ) : null}
      <div className="mt-5 grid gap-4 xl:grid-cols-[0.82fr_1.18fr]">
        <form
          onSubmit={(event) => {
            event.preventDefault();
            confirm({
              title: `Attribuer le plan ${PLAN_LABELS[form.planCode]} ?`,
              description: `Compte : ${form.target.trim()}. Statut : ${PLAN_STATUS_LABELS[form.status]}${
                form.currentPeriodEnd
                  ? `, jusqu’au ${formatNumericDateTime(dateTimeLocalToUtcIso(form.currentPeriodEnd), "—")}`
                  : ", sans date de fin"
              }. L’accès change tout de suite.`,
              confirmLabel: "Attribuer",
              onConfirm: () => grantMutation.mutate(),
            });
          }}
        >
          <div className="grid gap-3 md:grid-cols-2">
            <TextField
              label="Email ou identifiant du compte"
              value={form.target}
              required
              onChange={(target) => setForm((current) => ({ ...current, target }))}
            />
            <SelectField
              label="Plan"
              value={form.planCode}
              options={[
                ["analyse", PLAN_LABELS.analyse],
                ["decouverte", PLAN_LABELS.decouverte],
              ]}
              onChange={(planCode) =>
                setForm((current) => ({ ...current, planCode: planCode as PlanCode }))
              }
            />
            <SelectField
              label="Statut"
              value={form.status}
              options={Object.entries(PLAN_STATUS_LABELS)}
              onChange={(status) =>
                setForm((current) => ({ ...current, status: status as PlanStatus }))
              }
            />
            <TextField
              label="Fin de période"
              type="datetime-local"
              value={form.currentPeriodEnd}
              onChange={(currentPeriodEnd) =>
                setForm((current) => ({ ...current, currentPeriodEnd }))
              }
            />
          </div>

          <label className="mt-3 grid gap-2 text-sm font-medium text-brand-navy">
            Note interne
            <textarea
              value={form.note}
              onChange={(event) => setForm((current) => ({ ...current, note: event.target.value }))}
              rows={3}
              className="admin-template-input"
            />
          </label>

          <button
            type="submit"
            disabled={grantMutation.isPending}
            className="admin-button-primary mt-4"
          >
            {grantMutation.isPending ? "Attribution…" : "Attribuer le plan"}
          </button>
        </form>

        <div className="overflow-hidden rounded-lg border border-brand-navy/10">
          <div
            className={`${ACCESS_COLUMNS} bg-surface-muted px-3 py-2 text-xs font-semibold text-ink-soft`}
          >
            <span>Compte</span>
            <span>Plan</span>
            <span>Statut</span>
            <span>Modifié</span>
          </div>
          <div className="divide-y divide-brand-navy/10">
            {subscriptionsQuery.isLoading ? (
              <div className="p-4 text-sm text-muted-foreground">Chargement des accès…</div>
            ) : subscriptions.length ? (
              subscriptions.map((subscription) => (
                <SubscriptionLine key={subscription.userId} subscription={subscription} />
              ))
            ) : subscriptionsQuery.data ? (
              <div className="p-4 text-sm text-muted-foreground">
                Aucun accès payant attribué pour le moment
              </div>
            ) : null}
          </div>
        </div>
      </div>
      {subscriptionsQuery.data ? (
        <AdminPagination
          label="accès payants"
          offset={subscriptionsQuery.data.offset}
          limit={subscriptionsQuery.data.limit}
          total={subscriptionsQuery.data.total}
          shown={subscriptions.length}
          busy={subscriptionsQuery.isFetching}
          onOffsetChange={setOffset}
        />
      ) : null}
      {confirmDialog}
    </section>
  );
}

function SubscriptionLine({ subscription }: { subscription: AdminSubscriptionSummary }) {
  const shown = shownAccess(subscription);
  return (
    <div className={`${ACCESS_COLUMNS} items-center px-3 py-3 text-sm`}>
      <div className="min-w-0">
        <div className="truncate font-semibold text-foreground">
          {subscription.email ?? "Email inconnu"}
        </div>
        {subscription.email ? null : (
          <div className="mt-1 truncate font-mono text-xs text-muted-foreground">
            {subscription.userId}
          </div>
        )}
      </div>
      <span className="truncate text-xs text-muted-foreground">{PLAN_LABELS[shown.planCode]}</span>
      <AdminPill tone={shown.tone}>{shown.statusLabel}</AdminPill>
      <span className="text-xs text-muted-foreground">
        {formatCompactDateTime(subscription.updatedAt)}
      </span>
    </div>
  );
}

/** Une ligne garde ces statuts après sa date de fin : les afficher tels quels annoncerait un accès fermé. */
const ENDED_STATUS_LABELS: Partial<Record<PlanStatus, string>> = {
  active: "Accès terminé",
  trialing: "Essai terminé",
};

/**
 * L'offre que cette ligne ouvre aujourd'hui, selon la règle d'accès du site. Un compte premium ou
 * administrateur a l'accès complet sans elle.
 */
function shownAccess({
  planCode,
  status,
  currentPeriodEnd,
}: Pick<AdminSubscriptionSummary, "planCode" | "status" | "currentPeriodEnd">): {
  planCode: PlanCode;
  statusLabel: string;
  tone: AdminPillTone;
} {
  const closed = planCode === "analyse" && !isPlanPeriodActive(status, currentPeriodEnd);
  const endedLabel = closed ? ENDED_STATUS_LABELS[status] : undefined;
  if (endedLabel) return { planCode: "decouverte", statusLabel: endedLabel, tone: "neutral" };
  return {
    planCode: closed ? "decouverte" : planCode,
    statusLabel: PLAN_STATUS_LABELS[status],
    tone: status === "active" || status === "trialing" ? "success" : "warning",
  };
}

function emptySubscriptionForm(): SubscriptionFormState {
  return {
    target: "",
    planCode: "analyse",
    status: "active",
    currentPeriodEnd: formatDateTimeLocalInput(new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)),
    note: "",
  };
}

function formToInput(form: SubscriptionFormState): AdminSubscriptionGrantInput {
  return {
    target: form.target,
    planCode: form.planCode,
    status: form.status,
    currentPeriodEnd: dateTimeLocalToUtcIso(form.currentPeriodEnd),
    note: form.note,
  };
}
