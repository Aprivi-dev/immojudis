import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import Handshake from "lucide-react/dist/esm/icons/handshake.js";
import LockKeyhole from "lucide-react/dist/esm/icons/lock-keyhole.js";
import { toast } from "@/lib/toast";
import { useAccessPlanQuery } from "@/hooks/use-access-plan";
import { useAuth } from "@/hooks/use-auth";
import { useRouter } from "next/navigation";
import { formatNumericDate } from "@/lib/format/dates";
import { loginPathWithRedirect, offersPathFromSale } from "@/lib/navigation";
import {
  fetchLawyerReferralPreview,
  fetchLawyerReferrals,
  requestLawyerReferral,
} from "@/lib/client-api";
import { OPEN_LAWYER_REFERRAL_STATUSES } from "@/lib/lawyer-referral-delivery";
import type { LawyerReferralPreviewResponse, LawyerReferralSummary } from "@/lib/lawyer-referrals";
import { userMessage } from "@/lib/user-messages";
import * as queryKeys from "@/lib/query-keys";

const ALREADY_OPEN_MESSAGE = "Une demande de mise en relation existe déjà pour cette vente.";

export function LawyerReferralButton({
  saleId,
  requestedLawyerId,
  label,
  className = "",
}: {
  saleId: string;
  requestedLawyerId?: string;
  label?: string;
  className?: string;
}) {
  const { user, loading } = useAuth();
  const router = useRouter();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  // P4-13: the user sees what is shared with the lawyer and confirms before anything is sent.
  const [confirming, setConfirming] = useState(false);
  // The consent is given for the lawyer on screen (`null`: none available), never for another one.
  const [consentedTo, setConsentedTo] = useState<{ lawyerId: string | null } | null>(null);
  const { data: entitlementsData, isLoading: entitlementsLoading } = useAccessPlanQuery(user?.id);
  const { data: referralData, isLoading: referralsLoading } = useQuery({
    queryKey: queryKeys.lawyerReferrals(user?.id ?? "anonymous", saleId),
    queryFn: () => fetchLawyerReferrals({ saleId, limit: 1 }),
    enabled: Boolean(user) && !loading,
    staleTime: 60_000,
  });

  // The recap names the lawyer who would receive the request (same selection as the server) and
  // says whether he pays for a placement; the consent stays disabled until it is known.
  // `staleTime: 0` + `fetchStatus` guard: a recipient seen in a previous recap is never reused, even
  // when the new read is paused (offline).
  const recipientQuery = useQuery({
    queryKey: queryKeys.lawyerReferralPreview(user?.id ?? "anonymous", saleId, requestedLawyerId),
    queryFn: () => fetchLawyerReferralPreview({ saleId, lawyerId: requestedLawyerId }),
    enabled: confirming && Boolean(user) && !loading,
    staleTime: 0,
    retry: false,
  });
  const recipient =
    recipientQuery.isSuccess && recipientQuery.fetchStatus === "idle"
      ? recipientQuery.data.recipient
      : undefined;
  const shownLawyerId = recipient === undefined ? undefined : (recipient?.id ?? null);
  const consent = consentedTo !== null && consentedTo.lawyerId === shownLawyerId;
  const recipientChanged = consentedTo !== null && shownLawyerId !== undefined && !consent;

  const referralLocked = entitlementsData?.plan.features.lawyerReferrals === "locked";
  const latestRequest = referralData?.requests[0] ?? null;
  const hasOpenRequest =
    latestRequest !== null && OPEN_LAWYER_REFERRAL_STATUSES.includes(latestRequest.status);
  // On a lawyer's own line, only the request given to that lawyer is followed.
  const followedRequest =
    requestedLawyerId === undefined || latestRequest?.requestedLawyerId === requestedLawyerId
      ? latestRequest
      : null;
  const recapOpen = confirming && !hasOpenRequest;

  function openRecap() {
    if (loading || busy || entitlementsLoading || referralsLoading) return;

    if (!user) {
      const redirect =
        typeof window !== "undefined"
          ? `${window.location.pathname}${window.location.search}#lawyer`
          : `/sales/${saleId}`;
      router.push(loginPathWithRedirect(redirect, { reason: "offre" }));
      return;
    }

    if (referralLocked) {
      toast.message("Mise en relation avocat réservée à l’offre Analyse.");
      router.push(offersPathFromSale(saleId));
      return;
    }

    if (hasOpenRequest) {
      toast.message(ALREADY_OPEN_MESSAGE);
      return;
    }

    setConsentedTo(null);
    setConfirming(true);
  }

  function closeRecap() {
    setConfirming(false);
    setConsentedTo(null);
  }

  async function sendReferral() {
    if (loading || busy || !user || !consent || shownLawyerId === undefined) return;

    setBusy(true);
    try {
      const response = await requestLawyerReferral({
        data: {
          saleId,
          lawyerId: requestedLawyerId,
          shownLawyerId,
          dataSharingConfirmed: true,
        },
      });
      closeRecap();
      if (response.reusedExisting) {
        toast.message(ALREADY_OPEN_MESSAGE);
      } else if (response.matchedLawyer) {
        toast.success(`Demande créée pour ${response.matchedLawyer.displayName}.`);
      } else {
        toast.success(
          "Demande créée. Immojudis recherchera un avocat référencé du barreau du tribunal.",
        );
      }
      await queryClient.invalidateQueries({
        queryKey: queryKeys.lawyerReferrals(user.id, saleId),
      });
    } catch (error) {
      toast.error(userMessage(error, "Demande impossible"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid gap-2">
      <button
        type="button"
        onClick={openRecap}
        disabled={busy || loading || entitlementsLoading || referralsLoading || recapOpen}
        className={`inline-flex items-center justify-center gap-2 text-left font-semibold underline underline-offset-[7px] transition-colors hover:text-gold-text disabled:opacity-50 ${className}`}
      >
        {referralLocked ? <LockKeyhole className="h-4 w-4" /> : <Handshake className="h-4 w-4" />}
        {busy
          ? "Demande en cours..."
          : entitlementsLoading || referralsLoading
            ? "Vérification..."
            : referralLocked
              ? "Débloquer la mise en relation"
              : hasOpenRequest
                ? "Demande avocat en cours"
                : (label ?? "Mise en relation Immojudis")}
      </button>
      {recapOpen ? (
        <LawyerReferralRecap
          consent={consent}
          busy={busy}
          recipient={recipient}
          recipientChanged={recipientChanged}
          recipientError={
            recipientQuery.isError ? userMessage(recipientQuery.error, "Avocat indisponible") : null
          }
          onConsentChange={(checked) =>
            setConsentedTo(
              checked && shownLawyerId !== undefined ? { lawyerId: shownLawyerId } : null,
            )
          }
          onConfirm={sendReferral}
          onCancel={closeRecap}
        />
      ) : null}
      {followedRequest ? <LawyerReferralStatus request={followedRequest} /> : null}
    </div>
  );
}

type Recipient = LawyerReferralPreviewResponse["recipient"];

function LawyerReferralRecap({
  consent,
  busy,
  recipient,
  recipientChanged,
  recipientError,
  onConsentChange,
  onConfirm,
  onCancel,
}: {
  consent: boolean;
  busy: boolean;
  /** `undefined` while the recipient is being determined; `null` when none can be determined. */
  recipient: Recipient | undefined;
  /** The consent was given for another recipient than the one on screen. */
  recipientChanged: boolean;
  recipientError: string | null;
  onConsentChange: (value: boolean) => void;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <div
      role="group"
      aria-label="Récapitulatif avant mise en relation"
      className="border-t border-rule pt-4 text-left text-note leading-relaxed text-ink-soft"
    >
      <div className="font-semibold text-brand-navy">
        Avant l'envoi, vérifiez ce qui est transmis
      </div>
      <ul className="mt-2 space-y-1">
        <li>L'adresse email de votre compte, pour que l'avocat puisse vous répondre.</li>
        <li>La vente concernée : son titre, sa localisation et le lien vers l'annonce.</li>
        <li>Votre mode de contact préféré : email.</li>
      </ul>
      <p className="mt-2">
        Aucune autre donnée de votre compte n'est transmise. L'avocat proposé est inscrit au barreau
        du tribunal qui juge cette vente ; l'avocat qui poursuit la vente n'est jamais proposé.
      </p>
      <RecipientDisclosure recipient={recipient} error={recipientError} />
      <p className="mt-2">
        Vous restez libre de choisir un autre avocat dans l'annuaire ou d'en contacter un
        directement. Ses honoraires sont fixés librement avec lui.
      </p>
      <p role="status" className="mt-2 font-medium text-brand-navy empty:hidden">
        {recipientChanged ? "Le destinataire a changé : donnez à nouveau votre accord." : null}
      </p>
      <label className="mt-3 flex items-start gap-3 text-brand-navy">
        <input
          type="checkbox"
          checked={consent}
          disabled={recipient === undefined}
          onChange={(event) => onConsentChange(event.target.checked)}
          className="mt-1 size-4 accent-gold"
        />
        <span>J'accepte que ces informations soient transmises à l'avocat référencé.</span>
      </label>
      <div className="mt-4 flex flex-wrap items-center gap-x-8 gap-y-2">
        <button
          type="button"
          onClick={onConfirm}
          disabled={!consent || busy}
          className="inline-flex min-h-12 items-center justify-center rounded-full bg-ink-black px-6 font-semibold text-surface transition-colors hover:bg-brand-navy-soft disabled:opacity-50"
        >
          {busy ? "Demande en cours..." : "Envoyer la demande"}
        </button>
        <button
          type="button"
          onClick={onCancel}
          disabled={busy}
          className="text-action disabled:opacity-50"
        >
          Annuler
        </button>
      </div>
    </div>
  );
}

function RecipientDisclosure({
  recipient,
  error,
}: {
  recipient: Recipient | undefined;
  error: string | null;
}) {
  if (error) {
    return (
      <p role="alert" className="mt-2 font-medium text-danger">
        {error} Réessayez plus tard : la demande ne peut pas être envoyée sans savoir qui la
        recevra.
      </p>
    );
  }
  if (recipient === undefined) {
    return (
      <p className="mt-2" aria-live="polite">
        Recherche de l'avocat qui recevrait votre demande...
      </p>
    );
  }
  if (recipient === null) {
    return (
      <p className="mt-2">
        <span className="font-semibold text-brand-navy">Avocat destinataire : aucun.</span> Aucun
        avocat n'est désigné automatiquement pour cette vente. L'équipe Immojudis examine votre
        demande et ne peut la transmettre qu'à un avocat référencé du barreau compétent ; elle reste
        sans suite si aucun n'est disponible. L'avocat désigné apparaît ensuite dans le suivi de
        votre demande.
      </p>
    );
  }
  return (
    <div className="mt-2">
      <p>
        Avocat destinataire :{" "}
        <span className="font-semibold text-brand-navy">
          {recipient.displayName}
          {recipient.firmName ? ` · ${recipient.firmName}` : ""}
        </span>
      </p>
      <p className="mt-1">{placementDisclosure(recipient.placement)}</p>
    </div>
  );
}

function placementDisclosure(placement: "active" | "trial" | "none"): string {
  if (placement === "active") {
    return "Cet avocat bénéficie d'une mise en avant payante sur Immojudis.";
  }
  if (placement === "trial") {
    return "Cet avocat bénéficie d'une mise en avant sur Immojudis, actuellement en période d'essai de l'offre payante.";
  }
  return "Cet avocat ne rémunère pas Immojudis.";
}

function LawyerReferralStatus({ request }: { request: LawyerReferralSummary }) {
  return (
    <div className="border-t border-rule pt-4 text-left text-note leading-relaxed text-ink-soft">
      <div className="font-semibold text-brand-navy">{request.statusLabel}</div>
      <p className="mt-1">{request.nextStep}</p>
      {request.matchedLawyer ? (
        <p className="mt-2">
          Avocat référencé :{" "}
          <span className="font-medium text-brand-navy">
            {request.matchedLawyer.displayName}
            {request.matchedLawyer.firmName ? ` · ${request.matchedLawyer.firmName}` : ""}
          </span>
        </p>
      ) : (
        <p className="mt-2">
          Avocat référencé :{" "}
          {request.lawyerNameWithheld
            ? "son nom n'est plus affiché sur Immojudis."
            : "attribution Immojudis en cours."}
        </p>
      )}
      <p className="mt-2">Créée le {formatNumericDate(request.createdAt, "date à confirmer")}</p>
    </div>
  );
}
