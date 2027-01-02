"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { queryErrorMessage } from "@/components/admin/admin-format";
import { AdminPill } from "@/components/admin/admin-pill";
import { AdminQueryErrorNotice } from "@/components/admin/admin-ui";
import { formatDate, formatDateTime, formatShortDate } from "@/lib/format/dates";
import { formatPriceWithCents } from "@/lib/format/numbers";
import { toast } from "@/lib/toast";
import {
  executeAdminContractWithdrawal,
  executeAdminPrivacyErasure,
  fetchAdminAccountPrivacyExport,
  fetchAdminContractWithdrawalContext,
  fetchAdminErasureGuard,
  fetchAdminPrivacyRequests,
  fetchAdminProfessionalPrivacyExport,
  updateAdminPrivacyRequest,
} from "@/lib/client-api";
import { downloadBlob } from "@/lib/download-blob";
import { EMAIL_CONTACT_ADDRESS } from "@/lib/email-brand";
import { privacyDeadlineLabel, privacyResponseDelayLabel } from "@/lib/privacy-deadline";
import { privacyRequestTypeLabel } from "@/lib/privacy-request-types";
import {
  isKnownResolution,
  proposedResolutionCodes,
  resolutionLabel,
} from "@/lib/privacy-resolution-options";
import type { WithdrawalPeriodFacts } from "@/lib/contract-withdrawal";
import { sentAfterLastDay, type WithdrawalTiming } from "@/lib/withdrawal-period";
import type {
  PrivacyErasureExecuteInput,
  PrivacyRequestAdminSummary,
  PrivacyRequestAdminUpdate,
  PrivacyRequestStatus,
} from "@/lib/privacy-requests";
import { AdminPagination } from "@/components/admin/AdminPagination";
import { PRIVACY_REQUESTS_QUERY_KEY } from "@/lib/admin-query-keys";

const statusOptions: Array<{ value: PrivacyRequestStatus; label: string }> = [
  { value: "received", label: "Reçue" },
  { value: "identity_verification", label: "Identité à vérifier" },
  { value: "in_review", label: "En cours" },
  { value: "completed", label: "Traitée" },
  { value: "rejected", label: "Rejetée / clôturée" },
];

export function AdminPrivacyRequestsPanel() {
  const queryClient = useQueryClient();
  const [offset, setOffset] = useState(0);
  const { data, isLoading, isFetching, error, refetch } = useQuery({
    queryKey: [...PRIVACY_REQUESTS_QUERY_KEY, offset],
    queryFn: () => fetchAdminPrivacyRequests({ offset }),
    staleTime: 30_000,
  });
  const mutation = useMutation({
    mutationFn: (input: PrivacyRequestAdminUpdate) => updateAdminPrivacyRequest(input),
    onSuccess: async () => {
      toast.success("Demande mise à jour.");
      await queryClient.invalidateQueries({ queryKey: PRIVACY_REQUESTS_QUERY_KEY });
    },
    onError: (mutationError) => {
      toast.error(queryErrorMessage(mutationError, "Mise à jour impossible"));
    },
  });
  const withdrawal = useMutation({
    mutationFn: executeAdminContractWithdrawal,
    onSuccess: async (result) => {
      toast.success(
        `Rétractation exécutée : ${formatPriceWithCents(result.refundedCents / 100)} remboursés.`,
      );
      await queryClient.invalidateQueries({ queryKey: PRIVACY_REQUESTS_QUERY_KEY });
    },
    onError: (mutationError) => {
      toast.error(queryErrorMessage(mutationError, "Rétractation impossible"));
    },
  });
  const erasure = useMutation({
    mutationFn: (input: PrivacyErasureExecuteInput) => executeAdminPrivacyErasure(input),
    onSuccess: async () => {
      toast.success(
        "Effacement exécuté : données du demandeur supprimées (compte et client Stripe, s'il en avait).",
      );
      await queryClient.invalidateQueries({ queryKey: PRIVACY_REQUESTS_QUERY_KEY });
    },
    onError: async (mutationError) => {
      toast.error(queryErrorMessage(mutationError, "Effacement impossible"));
      // Les motifs ont pu changer : la fiche montre ceux du serveur.
      await queryClient.invalidateQueries({ queryKey: PRIVACY_REQUESTS_QUERY_KEY });
    },
  });
  const professionalExport = useMutation({
    mutationFn: fetchAdminProfessionalPrivacyExport,
    onSuccess: (result) => {
      const blob = new Blob([JSON.stringify(result, null, 2)], { type: "application/json" });
      downloadBlob(blob, `donnees-professionnel-${result.generatedAt.slice(0, 10)}.json`);
      toast.success("Export des données du professionnel téléchargé.");
    },
    onError: (mutationError) => {
      toast.error(queryErrorMessage(mutationError, "Export impossible"));
    },
  });
  const accountExport = useMutation({
    mutationFn: fetchAdminAccountPrivacyExport,
    onSuccess: (result) => {
      const blob = new Blob([JSON.stringify(result, null, 2)], { type: "application/json" });
      downloadBlob(blob, `donnees-compte-${result.generatedAt.slice(0, 10)}.json`);
      toast.success("Export des données du compte téléchargé.");
    },
    onError: (mutationError) => {
      toast.error(queryErrorMessage(mutationError, "Export impossible"));
    },
  });
  const requests = data?.requests ?? [];
  const dueSoonCount = requests.filter((request) => request.deadline?.dueSoon).length;
  const openCount =
    data?.openCount ??
    requests.filter((request) => !["completed", "rejected"].includes(request.status)).length;
  const overdueCount =
    data?.overdueCount ??
    requests.filter(
      (request) =>
        !["completed", "rejected"].includes(request.status) && new Date(request.dueAt) < new Date(),
    ).length;

  return (
    <section className="admin-panel p-5 sm:p-6">
      <h2 className="text-lg font-semibold text-brand-navy">Demandes RGPD et rétractations</h2>
      {data ? (
        <p className="mt-1 text-sm text-ink-soft">
          {openCount} demande{openCount > 1 ? "s" : ""} ouverte{openCount > 1 ? "s" : ""}
          {overdueCount ? (
            <strong className="text-danger">, dont {overdueCount} en retard</strong>
          ) : null}
        </p>
      ) : null}
      {dueSoonCount ? (
        <p
          role="alert"
          className="mt-3 rounded-lg border border-warning/25 bg-warning-tint px-3 py-2 text-sm font-semibold text-warning"
        >
          {dueSoonCount} demande{dueSoonCount > 1 ? "s" : ""} à traiter dans les 7 jours.
        </p>
      ) : null}

      {isLoading ? (
        <p role="status" className="mt-5 text-sm text-ink-soft">
          Chargement des demandes…
        </p>
      ) : null}
      {error ? (
        <AdminQueryErrorNotice
          className="mt-5"
          error={error}
          fallback="Demandes indisponibles"
          hasData={Boolean(data)}
          isRetrying={isFetching}
          onRetry={() => void refetch()}
        />
      ) : null}
      {data && !requests.length ? (
        <p className="mt-5 text-sm text-ink-soft">Aucune demande enregistrée.</p>
      ) : null}

      <div className="mt-5 divide-y divide-brand-navy/10">
        {requests.map((request) => (
          <PrivacyRequestEditor
            // Demande changée côté serveur : la fiche repart de la version rechargée.
            key={`${request.id}:${request.updatedAt}`}
            request={request}
            busy={
              mutation.isPending ||
              withdrawal.isPending ||
              erasure.isPending ||
              professionalExport.isPending ||
              accountExport.isPending
            }
            onSave={(input) => mutation.mutate(input)}
            onWithdraw={(refundMode, lateConfirmed) =>
              // Appelé par le bouton de confirmation seulement.
              withdrawal.mutate({
                requestId: request.id,
                refundMode,
                confirm: true,
                ...(lateConfirmed ? { confirmLateWithdrawal: true } : {}),
              })
            }
            onErase={(input) => erasure.mutate(input)}
            onExportProfessional={(requestId) => professionalExport.mutate(requestId)}
            onExportAccount={(requestId) => accountExport.mutate(requestId)}
          />
        ))}
      </div>
      {data ? (
        <AdminPagination
          label="demandes RGPD et rétractations"
          offset={data.offset}
          limit={data.limit}
          total={data.total}
          shown={requests.length}
          busy={isFetching}
          onOffsetChange={setOffset}
        />
      ) : null}
    </section>
  );
}

/** Valeur du choix « Autre », jamais enregistrée : le code saisi l'est. */
const OTHER_RESOLUTION = "other";

/** États d'un achat à l'unité ; un autre état reste affiché tel quel. */
const PURCHASE_STATE_LABELS: Record<string, string> = {
  pending: "paiement en attente",
  paid: "payé",
  refunded: "remboursé",
  disputed: "contesté, litige ouvert",
  dispute_lost: "perdu en litige",
  expired: "paiement expiré",
};

type IdentityStatus = "authenticated" | "additional_verification_required" | "verified";

/** D'où vient la demande et, tant qu'elle est ouverte, quoi en faire. */
function UnreviewedReplyNotice({ closed, textFound }: { closed: boolean; textFound: boolean }) {
  return (
    <div className="mt-3 space-y-1 rounded-lg border border-warning/25 bg-warning-tint px-3 py-2 text-sm text-warning">
      <p className="font-semibold">
        Réponse reçue par email, jamais relue avant la suppression de la vente. Nous n’écrivons plus
        à cette adresse.
      </p>
      {closed ? null : (
        <>
          <p>
            {textFound
              ? "Lisez son texte"
              : "Le texte de la réponse n’a pas été retrouvé : cherchez-le chez Resend, dans les emails reçus (ces réponses n’arrivent pas dans la boîte contact@)"}
            . Si la personne demande quelque chose, répondez-lui depuis {EMAIL_CONTACT_ADDRESS}{" "}
            avant l’échéance (aucun email ne part d’ici). Sinon, clôturez la demande.
          </p>
          <p>
            Pour un accès ou un effacement, demandez-lui d’ouvrir le lien « Ne plus être contacté »
            de notre message, de confirmer, puis de choisir la copie ou l’effacement de ses données.
            Ce lien prouve que l’adresse est la sienne et crée une nouvelle demande ici.
          </p>
        </>
      )}
    </div>
  );
}

/** Emails attendus qui ne sont pas partis ; un envoi réussi ne se signale pas. */
function undeliveredNotifications(
  { notifications, unreviewedReply }: PrivacyRequestAdminSummary,
  closed: boolean,
): string[] {
  return (
    [
      ["Email à l’exploitation", notifications?.operator, true],
      ["Accusé de réception", notifications?.acknowledgement, !unreviewedReply],
      ["Email de clôture", notifications?.closure, closed && !unreviewedReply],
    ] as const
  ).flatMap(([label, status, expected]) =>
    status === "failed"
      ? [`${label} : envoi en échec`]
      : status === "pending"
        ? [`${label} : pas encore parti`]
        : status == null && expected
          ? [`${label} : jamais envoyé`]
          : [],
  );
}

function PrivacyRequestEditor({
  request,
  busy,
  onSave,
  onWithdraw,
  onErase,
  onExportProfessional,
  onExportAccount,
}: {
  request: PrivacyRequestAdminSummary;
  busy: boolean;
  onSave: (input: PrivacyRequestAdminUpdate) => void;
  onWithdraw: (refundMode: "prorata" | "full", lateConfirmed: boolean) => void;
  onErase: (input: PrivacyErasureExecuteInput) => void;
  onExportProfessional: (requestId: string) => void;
  onExportAccount: (requestId: string) => void;
}) {
  const [status, setStatus] = useState<PrivacyRequestStatus>(request.status);
  const [identityStatus, setIdentityStatus] = useState<IdentityStatus>(
    request.identityStatus as IdentityStatus,
  );
  const recordedCode = request.resolutionCode ?? "";
  const recordedFreely = recordedCode !== "" && !isKnownResolution(recordedCode);
  const [resolutionChoice, setResolutionChoice] = useState(
    recordedFreely ? OTHER_RESOLUTION : recordedCode,
  );
  const [freeCode, setFreeCode] = useState(recordedFreely ? recordedCode : "");
  // Ce qui est affiché est ce qui est envoyé : une issue que le statut ne permet plus vaut « À choisir ».
  const resolutionCodes = proposedResolutionCodes(request, status);
  const otherResolution = resolutionChoice === OTHER_RESOLUTION;
  const proposedCode = resolutionCodes.includes(resolutionChoice) ? resolutionChoice : "";
  const resolutionCode = otherResolution ? freeCode : proposedCode;
  const [operatorNotes, setOperatorNotes] = useState(request.operatorNotes ?? "");
  const [response, setResponse] = useState(request.closureResponse ?? "");

  const terminal = status === "completed" || status === "rejected";
  const closed = request.status === "completed" || request.status === "rejected";
  const undelivered = undeliveredNotifications(request, closed);
  // Le refus est motivé dans l'email de clôture : exigé seulement au moment de clore.
  const missingResponse =
    status === "rejected" && !closed && !request.unreviewedReply && !response.trim();

  return (
    <article className="py-5">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="font-semibold text-foreground">
          {privacyRequestTypeLabel(request.requestType)}
        </h3>
        <span className="text-sm text-muted-foreground">{request.requesterEmail}</span>
      </div>
      {request.withdrawalDeclarant ? (
        <p className="mt-2 text-xs text-muted-foreground">
          Prénom et nom déclarés : {request.withdrawalDeclarant}
        </p>
      ) : null}
      {request.unreviewedReply ? (
        <UnreviewedReplyNotice closed={closed} textFound={Boolean(request.message?.trim())} />
      ) : null}
      <p className="mt-2 text-sm leading-relaxed text-brand-navy">
        {request.message?.trim() ||
          (request.unreviewedReply
            ? "Texte de la réponse non retrouvé."
            : "Aucune précision fournie.")}
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        Reçue le {formatShortDate(request.submittedAt)} · échéance {formatShortDate(request.dueAt)}{" "}
        ({privacyResponseDelayLabel(request.requestType)})
        {request.deadline ? (
          <AdminPill
            tone={
              request.deadline.overdue ? "danger" : request.deadline.dueSoon ? "warning" : "neutral"
            }
          >
            {privacyDeadlineLabel(request.deadline)}
          </AdminPill>
        ) : null}
      </div>
      {undelivered.length ? (
        <p className="mt-2 text-sm text-warning">{undelivered.join(" · ")}</p>
      ) : null}

      <div className="mt-4 grid gap-3 md:grid-cols-2">
        <label className="grid gap-2 text-sm font-medium text-brand-navy">
          Statut
          <select
            value={status}
            disabled={busy}
            onChange={(event) => setStatus(event.target.value as PrivacyRequestStatus)}
            className="admin-template-input"
          >
            {statusOptions.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        <label className="grid gap-2 text-sm font-medium text-brand-navy">
          Vérification d’identité
          <select
            value={identityStatus}
            disabled={busy}
            onChange={(event) => setIdentityStatus(event.target.value as IdentityStatus)}
            className="admin-template-input"
          >
            <option value="authenticated">Compte authentifié</option>
            <option value="additional_verification_required">Complément requis</option>
            <option value="verified">Identité vérifiée</option>
          </select>
        </label>
        <label className="grid gap-2 text-sm font-medium text-brand-navy md:col-span-2">
          Issue de la demande {terminal ? "(obligatoire)" : ""}
          <select
            value={otherResolution ? OTHER_RESOLUTION : proposedCode}
            disabled={busy}
            onChange={(event) => setResolutionChoice(event.target.value)}
            className="admin-template-input"
          >
            <option value="">À choisir</option>
            {resolutionCodes.map((code) => (
              <option key={code} value={code}>
                {resolutionLabel(code)}
              </option>
            ))}
            <option value={OTHER_RESOLUTION}>Autre issue</option>
          </select>
        </label>
        {otherResolution ? (
          <label className="grid gap-2 text-sm font-medium text-brand-navy md:col-span-2">
            Précisez l’issue
            <input
              value={freeCode}
              maxLength={120}
              disabled={busy}
              onChange={(event) => setFreeCode(event.target.value)}
              className="admin-template-input"
            />
          </label>
        ) : null}
        <label className="grid gap-2 text-sm font-medium text-brand-navy md:col-span-2">
          Notes internes
          <textarea
            value={operatorNotes}
            maxLength={8000}
            rows={3}
            disabled={busy}
            onChange={(event) => setOperatorNotes(event.target.value)}
            placeholder="Vérifications, données remises, motif d’une limitation ou d’un refus…"
            className="admin-template-input resize-y"
          />
        </label>
        {request.unreviewedReply ? null : (
          <label className="grid gap-2 text-sm font-medium text-brand-navy md:col-span-2">
            Réponse au demandeur{" "}
            {status === "rejected" && !closed ? "(obligatoire : motifs du refus)" : ""}
            <textarea
              value={response}
              maxLength={2000}
              rows={2}
              disabled={busy || closed}
              onChange={(event) => setResponse(event.target.value)}
              placeholder="Reprise dans l’email de clôture envoyé au demandeur : suites données, motifs d’un refus."
              className="admin-template-input resize-y"
            />
          </label>
        )}
      </div>
      {request.requestType === "contract_withdrawal" && !closed ? (
        <WithdrawalSection request={request} busy={busy} onWithdraw={onWithdraw} />
      ) : null}
      {(request.requestType === "access" || request.requestType === "portability") &&
      request.subjectKind === "information_agent_professional" &&
      !terminal ? (
        <div className="mt-4 border-t border-brand-navy/10 pt-4">
          <p className="text-sm text-muted-foreground">
            Professionnel contacté par l'agent d'information (sans compte, adresse vérifiée par le
            lien signé de l'email). Le fichier est à envoyer à l'adresse du demandeur, pas ailleurs.
          </p>
          <button
            type="button"
            disabled={busy}
            onClick={() => onExportProfessional(request.id)}
            className="admin-button-secondary mt-3"
          >
            Télécharger les données du professionnel (JSON)
          </button>
        </div>
      ) : null}
      {(request.requestType === "access" || request.requestType === "portability") &&
      request.subjectKind === "account" &&
      request.userId &&
      !terminal ? (
        <div className="mt-4 border-t border-brand-navy/10 pt-4">
          <p className="text-sm text-muted-foreground">
            Titulaire d'un compte : l'export reprend les données effacées avec le compte (même
            liste), les achats et paiements que l'effacement garde, le compte et ses demandes, sans
            secret ni identifiant technique. Le fichier est à envoyer à l'adresse du demandeur, pas
            ailleurs.
          </p>
          <button
            type="button"
            disabled={busy}
            onClick={() => onExportAccount(request.id)}
            className="admin-button-secondary mt-3"
          >
            Télécharger les données du compte (JSON)
          </button>
        </div>
      ) : null}
      {request.requestType === "erasure" && !terminal ? (
        <ErasureSection request={request} busy={busy} onErase={onErase} />
      ) : null}
      <div className="mt-4 flex justify-end">
        <button
          type="button"
          disabled={busy || (terminal && !resolutionCode.trim()) || missingResponse}
          onClick={() =>
            onSave({
              requestId: request.id,
              updatedAt: request.updatedAt,
              status,
              identityStatus,
              resolutionCode,
              operatorNotes,
              ...(response.trim() ? { response } : {}),
            })
          }
          className="admin-button-primary"
        >
          Enregistrer le traitement
        </button>
      </div>
    </article>
  );
}

const WITHDRAWAL_TIMING_LABELS: Record<WithdrawalTiming, string> = {
  in_time: "dans le délai.",
  within_margin:
    "après ce dernier jour à Paris, dans la marge d’outre-mer : dans le délai si le client est outre-mer et que son délai n’y était pas fini.",
  late: "après ce dernier jour, à vérifier.",
};

/**
 * Délai de rétractation, indicatif : son dernier jour, et la date d'envoi de la rétractation comparée à
 * lui (pas la date à laquelle l'opérateur la consulte). L'opérateur tranche à l'examen.
 */
function withdrawalPeriodLabel(period: WithdrawalPeriodFacts): string {
  if (!period) return "Délai de rétractation : date de conclusion inconnue.";
  return `Délai de rétractation : dernier jour le ${formatDate(period.lastDay)} (calcul prudent, heure de Paris, indicatif). Rétractation envoyée le ${formatDateTime(period.submittedAt)} : ${WITHDRAWAL_TIMING_LABELS[period.timing]}`;
}

/**
 * Rétractation : l'abonnement (résiliation et remboursement au prorata ou intégral) ou un achat à
 * l'unité (remboursement intégral). Pour un achat, les CGU (art. 2 bis et 6) prévoient la perte du
 * droit une fois l'accès fourni : le panneau montre les faits, l'opérateur décide (exécuter, ou
 * clôturer la demande avec ses motifs). Aucun refus automatique.
 */
function WithdrawalSection({
  request,
  busy,
  onWithdraw,
}: {
  request: PrivacyRequestAdminSummary;
  busy: boolean;
  onWithdraw: (refundMode: "prorata" | "full", lateConfirmed: boolean) => void;
}) {
  const [chosenMode, setChosenMode] = useState<"prorata" | "full" | null>(null);
  const [armed, setArmed] = useState(false);
  const [lateConfirmed, setLateConfirmed] = useState(false);
  const purchase = Boolean(request.withdrawalPurchaseId);
  const context = useQuery({
    queryKey: [...PRIVACY_REQUESTS_QUERY_KEY, "withdrawal", request.id],
    queryFn: () => fetchAdminContractWithdrawalContext(request.id),
    staleTime: 30_000,
  });
  const purchaseDeducted = context.data?.target === "subscription" && context.data.purchaseDeducted;
  const withdrawalMode = chosenMode ?? (purchaseDeducted ? "full" : "prorata");
  const facts = context.data?.target === "sale_unlock_purchase" ? context.data.purchase : null;
  const period =
    context.data?.target === "subscription"
      ? context.data.withdrawalPeriod
      : (facts?.withdrawalPeriod ?? null);
  // Envoyée après le dernier jour du délai : la route d'exécution exige la même confirmation.
  const late = sentAfterLastDay(period?.timing ?? null);
  // Sans les faits, ni le mode proposé ni la confirmation d'un envoi tardif ne sont connus.
  const blocked = busy || !context.data || (late && !lateConfirmed);
  const yesNo = (value: boolean | null | undefined) =>
    value == null ? "inconnu" : value ? "oui" : "non";
  return (
    <div className="mt-4 border-t border-brand-navy/10 pt-4 text-sm">
      <p className="font-semibold text-foreground">Exécuter la rétractation</p>
      {purchase ? (
        <>
          <p className="mt-1 text-muted-foreground">
            Achat d’une vente à l’unité : rembourse tout ce qui reste de son paiement, puis Stripe
            prévient le site, qui retire le déblocage. L’abonnement n’est pas touché. Clôt la
            demande.
          </p>
          {facts ? (
            <ul className="mt-2 space-y-1 text-muted-foreground">
              <li>
                Payé le {formatShortDate(facts.paidAt)} :{" "}
                {formatPriceWithCents(facts.amountCents / 100)} (
                {PURCHASE_STATE_LABELS[facts.state] ?? facts.state}).
              </li>
              <li>{withdrawalPeriodLabel(period)}</li>
              <li>Accès fourni (vente ouverte avec cet achat) : {yesNo(facts.accessProvided)}.</li>
              <li className={facts.deducted ? "text-danger" : undefined}>
                Déduit du premier mois d’un abonnement : {yesNo(facts.deducted)}.
                {facts.deducted
                  ? " Plus remboursable seul : l’exécution sera refusée ; traitez la rétractation de l’abonnement, ou rejetez la demande avec vos motifs."
                  : ""}
              </li>
              <li>
                Renonciation expresse cochée avant le paiement : {yesNo(facts.waiverAcknowledged)} ;
                confirmation de commande envoyée : {yesNo(facts.confirmationSent)}.
              </li>
            </ul>
          ) : context.data?.target === "sale_unlock_purchase" ? (
            <p className="mt-2 text-danger">Achat introuvable pour ce compte.</p>
          ) : null}
          <p className="mt-2 text-muted-foreground">
            CGU, art. 6 : pour l’achat d’une vente à l’unité, le client « reconnaît avant le
            paiement perdre son droit de rétractation une fois l’accès fourni ». À vous de décider :
            exécuter, ou passer la demande en « Rejetée » avec vos motifs.
          </p>
        </>
      ) : (
        <p className="mt-1 text-muted-foreground">
          Résilie l’abonnement Stripe immédiatement, rembourse selon le mode choisi, coupe l’accès
          et clôt la demande.
          {context.data?.target === "subscription" && !context.data.hasStripeSubscription
            ? " Aucun abonnement Stripe sur ce compte : l’exécution sera refusée, clôturez la demande avec vos motifs."
            : ""}
          {context.data?.target === "subscription" ? ` ${withdrawalPeriodLabel(period)}` : ""}
          {purchaseDeducted
            ? " Un achat à l’unité a été déduit du premier mois : remboursement intégral proposé (ce qui a été payé pour l’abonnement) ; la vente achetée reste ouverte."
            : ""}
        </p>
      )}
      {context.error ? (
        <div className="mt-2 text-danger" role="alert">
          <p>{queryErrorMessage(context.error, "Lecture de la rétractation impossible")}</p>
          <button
            type="button"
            className="admin-button-secondary mt-2"
            disabled={context.isFetching}
            onClick={() => void context.refetch()}
          >
            Réessayer
          </button>
        </div>
      ) : null}
      {late ? (
        <label className="mt-3 flex items-center gap-2 font-semibold text-foreground">
          <input
            type="checkbox"
            checked={lateConfirmed}
            disabled={busy}
            onChange={(event) => setLateConfirmed(event.target.checked)}
          />
          Je confirme le remboursement d’une rétractation envoyée après le dernier jour du délai.
        </label>
      ) : null}
      <div className="mt-3 flex flex-wrap items-center gap-3">
        {purchase ? null : (
          <select
            aria-label="Mode de remboursement"
            value={withdrawalMode}
            disabled={busy}
            onChange={(event) => {
              setChosenMode(event.target.value as "prorata" | "full");
              setArmed(false);
            }}
            className="admin-template-input sm:w-auto"
          >
            <option value="prorata">
              Remboursement au prorata (service fourni jusqu’à l’envoi de la demande)
            </option>
            <option value="full">Remboursement intégral</option>
          </select>
        )}
        {armed ? (
          <>
            <button
              type="button"
              disabled={blocked}
              onClick={() => {
                setArmed(false);
                onWithdraw(purchase ? "full" : withdrawalMode, late && lateConfirmed);
              }}
              className="admin-button-danger"
            >
              {purchase ? "Confirmer : rembourser l’achat" : "Confirmer : résilier et rembourser"}
            </button>
            <button
              type="button"
              onClick={() => setArmed(false)}
              className="admin-button-secondary"
            >
              Annuler
            </button>
          </>
        ) : (
          <button
            type="button"
            disabled={blocked}
            onClick={() => setArmed(true)}
            className="admin-button-danger"
          >
            {purchase ? "Rembourser l’achat" : "Résilier et rembourser"}
          </button>
        )}
      </div>
    </div>
  );
}

/**
 * Effacement : l'adresse retapée. Parmi les motifs calculés par le serveur, un refus ferme le bouton ; un
 * motif définitif se confirme, chacun par sa case. L'exécution revérifie la liste exacte.
 */
function ErasureSection({
  request,
  busy,
  onErase,
}: {
  request: PrivacyRequestAdminSummary;
  busy: boolean;
  onErase: (input: PrivacyErasureExecuteInput) => void;
}) {
  const [confirmEmail, setConfirmEmail] = useState("");
  const identityVerified = request.identityStatus === "verified";
  const professional = request.subjectKind === "information_agent_professional";
  const guard = useQuery({
    queryKey: [...PRIVACY_REQUESTS_QUERY_KEY, "erasure-guard", request.id],
    queryFn: () => fetchAdminErasureGuard(request.id),
    enabled: Boolean(request.userId),
    staleTime: 30_000,
  });
  const refusals = guard.data?.refusals ?? [];
  const confirmations = guard.data?.confirmations ?? [];
  const [confirmed, setConfirmed] = useState<readonly string[]>([]);
  const cleared =
    !request.userId ||
    (guard.isSuccess &&
      !refusals.length &&
      confirmations.every((reason) => confirmed.includes(reason)));
  return (
    <div className="mt-4 rounded-lg border border-danger/25 bg-danger-tint p-3">
      <p className="text-sm text-danger">
        {professional
          ? "L'effacement supprime définitivement les messages, dossiers et pièces de l'agent d'information liés à cette adresse, qui reste sur la liste des contacts à ne plus solliciter. Traitez d'abord les « Retraits à faire » de cette adresse : après l'effacement, les valeurs affichées ne peuvent plus être listées."
          : request.userId
            ? "L'effacement supprime définitivement les clients Stripe, les données applicatives et le compte. Les preuves d'achat (acceptation des conditions, achats, paiements) sont gardées jusqu'à 10 ans, détachées du compte."
            : "Le compte n'existe plus : l'effacement termine ce qui ne dépend pas de lui (clients Stripe, journal des emails et invitations à cette adresse) et clôt la demande."}{" "}
        Action irréversible. Le demandeur reçoit un email de clôture.
      </p>
      {refusals.length ? (
        <div
          role="alert"
          className="mt-3 rounded-lg border border-warning/25 bg-warning-tint p-3 text-sm text-warning"
        >
          <p className="font-semibold">Effacement impossible pour l'instant :</p>
          <ul className="mt-1 list-disc space-y-1 pl-4">
            {refusals.map((reason) => (
              <li key={reason}>{reason}</li>
            ))}
          </ul>
          <p className="mt-2">
            À régler d'abord ; le serveur refuse l'effacement tant qu'il reste un de ces points.
          </p>
        </div>
      ) : null}
      {confirmations.length ? (
        <fieldset className="mt-3 rounded-lg border border-warning/25 bg-warning-tint p-3 text-sm text-warning">
          <legend className="font-semibold">Ne changera plus, à confirmer un par un&nbsp;:</legend>
          {confirmations.map((reason) => (
            <label key={reason} className="mt-1 flex items-start gap-2">
              <input
                type="checkbox"
                checked={confirmed.includes(reason)}
                disabled={busy}
                onChange={(event) =>
                  setConfirmed(
                    event.target.checked
                      ? [...confirmed, reason]
                      : confirmed.filter((other) => other !== reason),
                  )
                }
              />
              {reason}
            </label>
          ))}
        </fieldset>
      ) : null}
      {guard.error ? (
        <p className="mt-2 text-sm text-danger">
          {queryErrorMessage(guard.error, "Vérification avant effacement impossible")}
        </p>
      ) : null}
      <div className="mt-3 flex flex-col gap-2 sm:flex-row">
        <input
          value={confirmEmail}
          disabled={busy}
          onChange={(event) => setConfirmEmail(event.target.value)}
          placeholder="Retapez l'email du demandeur pour confirmer"
          aria-label="Email du demandeur pour confirmer l'effacement"
          className="admin-template-input flex-1 bg-card text-foreground"
        />
        <button
          type="button"
          disabled={
            busy ||
            !identityVerified ||
            !cleared ||
            confirmEmail.trim().toLowerCase() !== request.requesterEmail.toLowerCase()
          }
          aria-describedby={identityVerified ? undefined : `erasure-blocked-${request.id}`}
          onClick={() =>
            onErase({
              requestId: request.id,
              confirmEmail,
              ...(confirmations.length ? { confirmedReasons: confirmations } : {}),
            })
          }
          className="admin-button-danger bg-card text-danger"
        >
          Effacer définitivement
        </button>
      </div>
      {identityVerified ? null : (
        <p id={`erasure-blocked-${request.id}`} className="mt-2 text-sm font-semibold text-danger">
          Enregistrez d'abord l'identité comme vérifiée.
        </p>
      )}
    </div>
  );
}
