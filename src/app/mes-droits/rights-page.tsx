"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { formatDate } from "@/lib/format/dates";
import { WITHDRAWAL_PAGE_LINK } from "@/lib/navigation";
import { toast } from "@/lib/toast";
import Link from "next/link";
import { PageShell } from "@/components/PageShell";
import { Button, Notice, StatusPoint } from "@/components/ui/primitives";
import { createPrivacyRequestClient, fetchPrivacyRequests } from "@/lib/client-api";
import {
  PRIVACY_REQUEST_TYPE_OPTIONS as requestOptions,
  privacyRequestTypeLabel as requestTypeLabel,
  privacyResolutionText,
  WITHDRAWAL_RECEIPT_LABELS,
  withdrawalSentAt,
  type RightsFormRequestType,
} from "@/lib/privacy-request-types";
import { userMessage } from "@/lib/user-messages";
import * as queryKeys from "@/lib/query-keys";

const LINK = "font-semibold underline underline-offset-4";

export function RightsPage() {
  const queryClient = useQueryClient();
  const [requestType, setRequestType] = useState<RightsFormRequestType>("access");
  const [message, setMessage] = useState("");
  const { data, isLoading, error } = useQuery({
    queryKey: queryKeys.privacyRequests(),
    queryFn: fetchPrivacyRequests,
  });
  const mutation = useMutation({
    mutationFn: () => createPrivacyRequestClient({ requestType, message }),
    onSuccess: async () => {
      setMessage("");
      toast.success("Demande enregistrée. Son échéance est visible ci-dessous.");
      await queryClient.invalidateQueries({ queryKey: queryKeys.privacyRequests() });
    },
    onError: (mutationError) => {
      toast.error(userMessage(mutationError, "Demande impossible"));
    },
  });

  return (
    <PageShell
      title="Mes droits"
      description={
        <p>
          Déposez une demande sur vos données personnelles. L’authentification établit votre
          identité de compte ; aucune pièce d’identité n’est demandée sauf doute raisonnable. Une
          réponse ou une information sur la suite est fournie dans un délai maximal d’un mois.
        </p>
      }
    >
      <div className="border-y border-rule py-6 text-lg" data-testid="rights-withdrawal">
        <p>
          Vous voulez vous rétracter d’un abonnement ou d’un achat ?{" "}
          <Link href={WITHDRAWAL_PAGE_LINK.href} className={LINK}>
            {WITHDRAWAL_PAGE_LINK.label}
          </Link>
        </p>
        <p className="mt-1 text-base text-ink-soft">
          Les rétractations envoyées restent visibles ci-dessous, dans le suivi des demandes.
        </p>
      </div>
      <div className="grid gap-x-24 gap-y-16 pt-12 lg:grid-cols-2 lg:pt-18">
        <section aria-labelledby="rights-new-title">
          <h2 id="rights-new-title" className="title-section">
            Nouvelle demande
          </h2>
          <label className="mt-9 grid gap-1 font-semibold">
            Nature de la demande
            <select
              value={requestType}
              onChange={(event) => setRequestType(event.target.value as RightsFormRequestType)}
              aria-describedby="rights-request-detail"
              className="field-line font-normal"
            >
              {requestOptions.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          <p id="rights-request-detail" className="mt-3 leading-relaxed text-ink-soft">
            {requestOptions.find((option) => option.value === requestType)?.detail}
          </p>
          <label className="mt-8 grid gap-1 font-semibold">
            Précisions utiles
            <textarea
              value={message}
              onChange={(event) => setMessage(event.target.value)}
              maxLength={4000}
              rows={7}
              placeholder="Décrivez les données ou la correction concernée."
              className="field-line py-2 font-normal"
            />
          </label>
          <Button
            size="lg"
            variant="primary"
            disabled={mutation.isPending}
            onClick={() => mutation.mutate()}
            className="mt-8 w-full sm:w-auto"
          >
            {mutation.isPending ? "Enregistrement…" : "Envoyer la demande"}
          </Button>
          <p className="mt-6 leading-relaxed text-ink-soft">
            Consultez la{" "}
            <Link href="/privacy" className={LINK}>
              politique de confidentialité
            </Link>{" "}
            et les{" "}
            <Link href="/conditions-generales" className={LINK}>
              conditions générales
            </Link>
            .
          </p>
        </section>

        <section aria-labelledby="rights-follow-title">
          <h2 id="rights-follow-title" className="title-section">
            Suivi des demandes
          </h2>
          {isLoading ? (
            <p role="status" className="mt-9 text-ink-soft">
              Chargement…
            </p>
          ) : null}
          {error ? (
            <Notice tone="danger" role="alert" className="mt-9">
              {userMessage(error, "Suivi indisponible")}
            </Notice>
          ) : null}
          {!isLoading && !data?.requests.length ? (
            <p className="mt-9 text-lg text-ink-soft">Aucune demande enregistrée.</p>
          ) : null}
          {data?.requests.length ? (
            <div className="mt-9 divide-y divide-rule border-y border-rule">
              {data.requests.map((request) => (
                <article key={request.id} className="py-6">
                  <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-2">
                    <h3 className="title-row">{requestTypeLabel(request.requestType)}</h3>
                    <StatusPoint tone={request.status === "completed" ? "success" : "gold"}>
                      {statusLabel(request.status)}
                    </StatusPoint>
                  </div>
                  <p className="mt-2 text-ink-soft">
                    {request.requestType === "contract_withdrawal"
                      ? `${WITHDRAWAL_RECEIPT_LABELS.sentAt} ${withdrawalSentAt(request.submittedAt)}`
                      : `Déposée le ${formatDate(request.submittedAt)}`}
                  </p>
                  <p className="text-ink-soft">Échéance de réponse : {formatDate(request.dueAt)}</p>
                  {request.message ? (
                    <p className="mt-3 line-clamp-3 leading-relaxed">{request.message}</p>
                  ) : null}
                  {privacyResolutionText(request.resolutionCode) ? (
                    <p className="mt-3 font-semibold">
                      {privacyResolutionText(request.resolutionCode)}
                    </p>
                  ) : null}
                </article>
              ))}
            </div>
          ) : null}
        </section>
      </div>
    </PageShell>
  );
}

function statusLabel(value: string) {
  return (
    (
      {
        received: "Reçue",
        identity_verification: "Vérification",
        in_review: "En cours",
        completed: "Traitée",
        rejected: "Clôturée",
      } as Record<string, string>
    )[value] ?? value
  );
}
