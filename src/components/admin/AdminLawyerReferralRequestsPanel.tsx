import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { queryErrorMessage } from "@/components/admin/admin-format";
import { toast } from "@/lib/toast";
import {
  fetchAdminLawyerReferralRequests,
  updateAdminLawyerReferralRequest,
} from "@/lib/client-api";
import type {
  AdminLawyerReferralLawyerOption,
  AdminLawyerReferralListResponse,
  AdminLawyerReferralSummary,
  AdminLawyerReferralUpdateInput,
} from "@/lib/admin-lawyer-referrals";
import { cleanSaleTitle } from "@/lib/sale-title";
import { contactMethodLabel } from "@/lib/lawyer-contact-method";
import {
  OPEN_LAWYER_REFERRAL_STATUSES,
  lawyerEmailOutstanding,
  lawyerEmailSent,
  sendsLawyerReferralEmail,
  type LawyerEmailDeliveryStatus,
  type LawyerReferralDeliveryState,
} from "@/lib/lawyer-referral-delivery";
import {
  formatPrice,
  formatShortDate,
  formatShortDateTime,
  formatStartingPrice,
} from "@/lib/format";
import { AdminPagination } from "@/components/admin/AdminPagination";
import { LAWYER_REFERRAL_REQUESTS_QUERY_KEY } from "@/lib/admin-query-keys";
import { AdminPill } from "@/components/admin/admin-pill";
import { AdminQueryErrorNotice } from "@/components/admin/admin-ui";

type ReferralStatus = AdminLawyerReferralSummary["status"];

const STATUS_OPTIONS: Array<[ReferralStatus, string]> = [
  ["new", "Nouvelle"],
  ["manual_review", "À traiter"],
  ["sent_to_lawyer", "Transmise à l'avocat"],
  ["responded", "Réponse reçue"],
  ["closed", "Clôturée"],
  ["cancelled", "Annulée"],
];

/** « Proposé » vaut aussi pour un avocat choisi à la main : la base enregistre le même état. */
const MATCHING_STATUS_LABELS: Record<AdminLawyerReferralSummary["matchingStatus"], string> = {
  matched: "Avocat proposé",
  manual_review: "Avocat à choisir",
  unmatched: "Aucun avocat proposé",
};

function deliveryState(request: AdminLawyerReferralSummary): LawyerReferralDeliveryState {
  return {
    status: request.status,
    lawyerId: request.requestedLawyerId,
    sentAt: request.sentAt,
    trace: request.emailDelivery,
  };
}

/** Texte de l'encadré quand l'email reste à envoyer. */
function outstandingEmailText(status: LawyerEmailDeliveryStatus | undefined): string {
  if (status === "failed") return "L'envoi de l'email à l'avocat a échoué.";
  if (status === "skipped") return "L'email à l'avocat n'a pas été envoyé.";
  return "L'envoi de l'email à l'avocat n'est pas confirmé.";
}

export function AdminLawyerReferralRequestsPanel() {
  const queryClient = useQueryClient();
  const [offset, setOffset] = useState(0);
  const requestsQuery = useQuery({
    queryKey: [...LAWYER_REFERRAL_REQUESTS_QUERY_KEY, offset],
    queryFn: () => fetchAdminLawyerReferralRequests({ offset }),
    staleTime: 30_000,
  });
  const requests = requestsQuery.data?.requests ?? [];
  const lawyers = requestsQuery.data?.lawyers ?? [];
  const openCount =
    requestsQuery.data?.openCount ??
    requests.filter((request) => OPEN_LAWYER_REFERRAL_STATUSES.includes(request.status)).length;

  const updateMutation = useMutation({
    mutationFn: (data: AdminLawyerReferralUpdateInput) =>
      updateAdminLawyerReferralRequest({ data }),
    onSuccess: ({ request, emailDelivery }) => {
      // La version enregistrée remplace l'ancienne sans attendre la relecture de la liste, qui peut échouer.
      queryClient.setQueriesData<AdminLawyerReferralListResponse>(
        { queryKey: LAWYER_REFERRAL_REQUESTS_QUERY_KEY },
        (list) =>
          list && {
            ...list,
            requests: list.requests.map((item) => (item.id === request.id ? request : item)),
          },
      );
      if (lawyerEmailOutstanding(deliveryState(request))) {
        toast.error("Demande enregistrée, mais l'envoi de l'email à l'avocat n'est pas confirmé.");
      } else {
        toast.success(
          emailDelivery?.status === "sent"
            ? "Email envoyé à l'avocat."
            : "Demande avocat mise à jour.",
        );
      }
    },
    // Après une erreur aussi : le statut a pu être enregistré avant elle.
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: LAWYER_REFERRAL_REQUESTS_QUERY_KEY }),
    onError: (error) => {
      toast.error(queryErrorMessage(error, "Mise à jour impossible"));
    },
  });

  return (
    <section className="admin-panel p-5">
      <h2 className="text-lg font-semibold text-brand-navy">Suivi des mises en relation</h2>
      {requestsQuery.data ? (
        <p className="mt-1 text-sm text-ink-soft">
          {openCount} demande{openCount > 1 ? "s" : ""} ouverte{openCount > 1 ? "s" : ""}
        </p>
      ) : null}

      {requestsQuery.error ? (
        <AdminQueryErrorNotice
          className="mt-4"
          error={requestsQuery.error}
          fallback="Chargement impossible"
          hasData={Boolean(requestsQuery.data)}
          isRetrying={requestsQuery.isFetching}
          onRetry={() => void requestsQuery.refetch()}
        />
      ) : null}

      <div className="mt-4 divide-y divide-brand-navy/10 border-t border-brand-navy/10">
        {requestsQuery.isLoading ? (
          <p role="status" className="py-4 text-sm text-ink-soft">
            Chargement des demandes…
          </p>
        ) : requests.length ? (
          requests.map((request) => (
            <LawyerReferralRequestCard
              key={request.id}
              request={request}
              lawyers={lawyers}
              disabled={updateMutation.isPending}
              saving={updateMutation.isPending && updateMutation.variables.id === request.id}
              onSave={(input, onSaved) => updateMutation.mutate(input, { onSuccess: onSaved })}
            />
          ))
        ) : requestsQuery.data ? (
          <p className="py-4 text-sm text-ink-soft">
            Aucune demande de mise en relation pour le moment
          </p>
        ) : null}
      </div>
      {requestsQuery.data ? (
        <AdminPagination
          label="demandes avocat"
          offset={requestsQuery.data.offset}
          limit={requestsQuery.data.limit}
          total={requestsQuery.data.total}
          shown={requests.length}
          busy={requestsQuery.isFetching}
          onOffsetChange={setOffset}
        />
      ) : null}
    </section>
  );
}

type ReferralForm = { status: ReferralStatus; requestedLawyerId: string; adminNotes: string };

function savedForm(request: AdminLawyerReferralSummary): ReferralForm {
  return {
    status: request.status,
    requestedLawyerId: request.requestedLawyerId ?? "",
    adminNotes: request.adminNotes ?? "",
  };
}

/**
 * Saisie d'une demande, liée à la version affichée (`updatedAt`). Quand une autre version arrive, la saisie
 * repart d'elle : des choix faits sur l'ancienne ne s'enregistrent pas sur la nouvelle. `overtaken` signale
 * une saisie ainsi écartée, avec la note qui n'a pas été enregistrée.
 */
function useReferralForm(request: AdminLawyerReferralSummary) {
  const [base, setBase] = useState(request);
  const [form, setForm] = useState(() => savedForm(request));
  const [overtaken, setOvertaken] = useState<{ note: string | null } | null>(null);

  if (request.updatedAt !== base.updatedAt) {
    const before = savedForm(base);
    const after = savedForm(request);
    const lost = (key: keyof ReferralForm) =>
      form[key].trim() !== before[key] && form[key].trim() !== after[key];
    if (lost("status") || lost("requestedLawyerId") || lost("adminNotes")) {
      const note = lost("adminNotes") ? form.adminNotes.trim() || null : null;
      setOvertaken({ note: note ?? overtaken?.note ?? null });
    }
    setBase(request);
    setForm(after);
  }

  return {
    form,
    change: (fields: Partial<ReferralForm>) => setForm((current) => ({ ...current, ...fields })),
    overtaken,
    dismissOvertaken: () => setOvertaken(null),
  };
}

function LawyerReferralRequestCard({
  request,
  lawyers,
  disabled,
  saving,
  onSave,
}: {
  request: AdminLawyerReferralSummary;
  lawyers: AdminLawyerReferralLawyerOption[];
  disabled: boolean;
  /** Cette demande s'enregistre : sa saisie attend la nouvelle version. */
  saving: boolean;
  onSave: (input: AdminLawyerReferralUpdateInput, onSaved: () => void) => void;
}) {
  const { form, change, overtaken, dismissOvertaken } = useReferralForm(request);
  const { status, requestedLawyerId, adminNotes } = form;
  // L'avocat déjà assigné reste au choix même sorti de la liste.
  const lawyerChoices =
    request.requestedLawyer && !lawyers.some((lawyer) => lawyer.id === request.requestedLawyerId)
      ? [request.requestedLawyer, ...lawyers]
      : lawyers;
  const chosenLawyer = lawyerChoices.find((lawyer) => lawyer.id === requestedLawyerId);
  // Une demande close garde son avocat sans rappel ; en choisir un autre en redonne un.
  const barMatters =
    OPEN_LAWYER_REFERRAL_STATUSES.includes(request.status) ||
    requestedLawyerId !== request.requestedLawyerId;
  const barWarning =
    chosenLawyer && barMatters ? lawyerBarWarning(chosenLawyer, request.sale) : null;
  const outstanding = lawyerEmailOutstanding(deliveryState(request));
  // Seules les étapes franchies sont datées ; un envoi non confirmé n'en est pas une.
  const steps = (
    [
      ["Assignée", request.assignedAt],
      ["Transmise", lawyerEmailSent(deliveryState(request)) ? request.sentAt : null],
      ["Réponse", request.respondedAt],
    ] as const
  ).flatMap(([label, at]) => (at ? [`${label} : ${formatShortDateTime(at)}`] : []));
  const sendsEmail = sendsLawyerReferralEmail(deliveryState(request), {
    status,
    lawyerId: requestedLawyerId || null,
  });

  return (
    <article className="py-5">
      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            {outstanding ? (
              <AdminPill tone="danger">Email non confirmé</AdminPill>
            ) : (
              <ReferralStatusPill status={request.status} />
            )}
            <span className="text-xs text-muted-foreground">
              {formatShortDateTime(request.createdAt)}
            </span>
            <span className="text-xs text-muted-foreground">
              {MATCHING_STATUS_LABELS[request.matchingStatus]}
            </span>
          </div>
          <h3 className="mt-3 text-lg font-semibold text-foreground">
            {cleanSaleTitle(request.sale.title) ?? "Vente sans titre"}
          </h3>
          <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted-foreground">
            <span>
              {[request.sale.city, request.sale.department].filter(Boolean).join(" · ") ||
                "Zone à préciser"}
            </span>
            <span>
              {request.sale.tribunal ?? request.sale.tribunalCode ?? "Tribunal à préciser"}
            </span>
            <span>{formatStartingPrice(request.sale.startingPriceEur)}</span>
            <span>
              {request.sale.saleDate
                ? formatShortDate(request.sale.saleDate)
                : "Audience à préciser"}
            </span>
          </div>
          <div className="mt-3 grid gap-2 text-sm text-muted-foreground md:grid-cols-2">
            <InfoLine label="Demandeur" value={request.requesterEmail ?? request.requesterId} />
            <InfoLine
              label="Contact préféré"
              value={contactMethodLabel(request.preferredContactMethod)}
            />
            <InfoLine label="Téléphone" value={request.phone ?? "Non renseigné"} />
            <InfoLine
              label="Budget max"
              value={request.maxBidEur ? formatPrice(request.maxBidEur) : "Non renseigné"}
            />
          </div>
          {request.message ? (
            <p className="mt-3 whitespace-pre-wrap rounded-lg bg-surface-muted p-3 text-sm leading-relaxed text-brand-navy">
              {request.message}
            </p>
          ) : null}
          {steps.length ? (
            <p className="mt-3 text-xs text-muted-foreground">{steps.join(" · ")}</p>
          ) : null}
          {request.previousDeliveries.map(({ lawyerName, status, sentAt }) => (
            <p key={sentAt} className="mt-1 text-xs text-muted-foreground">
              {status === "pending" ? "Envoi à confirmer" : "Transmise auparavant"} à{" "}
              {lawyerName ?? "un avocat dont la fiche n'existe plus"} le{" "}
              {formatShortDateTime(sentAt)}
            </p>
          ))}
          {outstanding ? (
            <div
              role="alert"
              className="mt-2 rounded-lg border border-danger/25 bg-danger-tint p-3 text-sm text-danger"
            >
              <p className="font-semibold">
                {outstandingEmailText(request.emailDelivery?.status)} Cliquez sur « Envoyer à
                l'avocat » pour recommencer.
              </p>
              {request.emailDelivery?.detail ? (
                <p className="mt-1">Motif : {request.emailDelivery.detail}</p>
              ) : null}
            </div>
          ) : request.emailDelivery ? (
            <div className="mt-2 text-xs text-muted-foreground">
              Email avocat : {emailDeliveryLabel(request.emailDelivery.status)}
              {request.emailDelivery.recipient ? ` · ${request.emailDelivery.recipient}` : ""}
              {request.emailDelivery.detail ? ` · ${request.emailDelivery.detail}` : ""}
            </div>
          ) : null}
        </div>

        <form
          className="grid min-w-0 content-start gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            onSave(
              {
                id: request.id,
                updatedAt: request.updatedAt,
                status,
                requestedLawyerId: requestedLawyerId || null,
                adminNotes,
              },
              dismissOvertaken,
            );
          }}
        >
          {overtaken ? (
            <div
              role="alert"
              className="rounded-lg border border-danger/25 bg-danger-tint p-3 text-sm text-danger"
            >
              <p>
                Cette demande a été modifiée entre-temps. Le formulaire affiche sa version à jour :
                vos choix n'ont pas été enregistrés.
              </p>
              {overtaken.note ? (
                <p className="mt-2 whitespace-pre-wrap break-words">
                  Votre note non enregistrée : {overtaken.note}
                </p>
              ) : null}
            </div>
          ) : null}

          <fieldset disabled={saving} className="contents">
            <label className="grid min-w-0 gap-2 text-sm font-medium text-brand-navy">
              Statut
              <select
                value={status}
                onChange={(event) => change({ status: event.target.value as ReferralStatus })}
                className="admin-template-input min-w-0"
              >
                {STATUS_OPTIONS.map(([optionValue, label]) => (
                  <option key={optionValue} value={optionValue}>
                    {label}
                  </option>
                ))}
              </select>
            </label>

            <label className="grid min-w-0 gap-2 text-sm font-medium text-brand-navy">
              Avocat référencé
              <select
                value={requestedLawyerId}
                onChange={(event) => change({ requestedLawyerId: event.target.value })}
                className="admin-template-input min-w-0"
              >
                <option value="">Aucun avocat assigné</option>
                {lawyerChoices.map((lawyer) => (
                  <option key={lawyer.id} value={lawyer.id}>
                    {lawyerOptionLabel(lawyer)}
                  </option>
                ))}
              </select>
            </label>
            {barWarning ? (
              <p
                role="status"
                className="rounded-lg border border-warning/25 bg-warning-tint p-3 text-sm text-warning"
              >
                {barWarning}
              </p>
            ) : null}

            <label className="grid min-w-0 gap-2 text-sm font-medium text-brand-navy">
              Note interne (non transmise à l'avocat)
              <textarea
                value={adminNotes}
                onChange={(event) => change({ adminNotes: event.target.value })}
                rows={4}
                className="admin-template-input min-w-0"
              />
            </label>
          </fieldset>

          <button
            type="submit"
            disabled={disabled}
            className={sendsEmail ? "admin-button-primary" : "admin-button-secondary"}
          >
            {sendsEmail ? "Envoyer à l'avocat" : "Enregistrer"}
          </button>
        </form>
      </div>
    </article>
  );
}

function ReferralStatusPill({ status }: { status: ReferralStatus }) {
  const done = status === "responded" || status === "closed";
  const tone = done ? "success" : status === "cancelled" ? "danger" : "warning";
  return (
    <AdminPill tone={tone}>
      {STATUS_OPTIONS.find(([option]) => option === status)?.[1] ?? status}
    </AdminPill>
  );
}

function InfoLine({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <span className="block text-xs text-muted-foreground">{label}</span>
      <span className="mt-1 block truncate text-foreground">{value}</span>
    </div>
  );
}

function lawyerOptionLabel(lawyer: AdminLawyerReferralLawyerOption): string {
  return [lawyer.displayName, lawyer.firmName, lawyer.barAssociation, lawyer.city]
    .filter(Boolean)
    .join(" · ");
}

/** Avertissement quand l'avocat n'est pas, ou peut ne pas être, du barreau du tribunal de la vente. */
function lawyerBarWarning(
  lawyer: AdminLawyerReferralLawyerOption,
  sale: AdminLawyerReferralSummary["sale"],
): string | null {
  if (!lawyer.barKey) {
    return "Le barreau de cet avocat n'est pas renseigné ou pas reconnu. Vérifiez qu'il est inscrit à celui du tribunal de la vente.";
  }
  if (!sale.barKey) {
    return "Le barreau du tribunal de cette vente n'est pas connu. Vérifiez que cet avocat y est inscrit.";
  }
  if (lawyer.barKey === sale.barKey) return null;
  return `Cet avocat est inscrit au barreau de ${lawyer.barAssociation}, pas à celui du tribunal de la vente (${sale.barAssociation}). Vous pouvez tout de même l'assigner.`;
}

function emailDeliveryLabel(
  status: NonNullable<AdminLawyerReferralSummary["emailDelivery"]>["status"],
) {
  if (status === "sent") return "envoyé";
  if (status === "failed") return "échec";
  if (status === "pending") return "à confirmer";
  return "non envoyé";
}
