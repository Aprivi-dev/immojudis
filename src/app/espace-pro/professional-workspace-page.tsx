"use client";

import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { GateLoading, GateScreen } from "@/components/GateScreen";
import { LoadErrorNotice } from "@/components/LoadErrorNotice";
import { PageShell } from "@/components/PageShell";
import { buttonClasses, Notice } from "@/components/ui/primitives";
import { formatShortDate } from "@/lib/format/dates";
import { formatPrice } from "@/lib/format/numbers";
import { pathWithSearch } from "@/lib/navigation";
import {
  PROFESSIONAL_ACCESS_REQUEST_HREF,
  PROFESSIONAL_ONLY_GATE,
} from "@/lib/professional-access";
import { useAuth } from "@/hooks/use-auth";
import {
  getAccountType,
  getProfessionalStatus,
  isAdminAccount,
  isProfessionalAccount,
} from "@/lib/account";
import {
  fetchPublicationRequestClient,
  fetchAllPublicationRequestsClient,
  type PublicationDocumentView,
  type PublicationRequestDetail,
  type PublicationRequestSummary,
} from "@/lib/publication-requests-client";
import { promotionOptionNames } from "@/lib/publication-promotion-options";
import { userMessage } from "@/lib/user-messages";
import * as queryKeys from "@/lib/query-keys";
import { formatFileSize } from "@/lib/format-file-size";
import { PublicationStatusPill as StatusPill } from "@/components/PublicationStatusPill";
import { counted } from "@/lib/format/counted";

export function ProfessionalWorkspacePage() {
  const { user, profile, loading } = useAuth();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const professionalStatus = getProfessionalStatus(profile);
  const professional = isProfessionalAccount(user, profile);
  const admin = isAdminAccount(user, profile);
  const requestsQuery = useQuery({
    queryKey: queryKeys.publicationRequestsWorkspace(user?.id),
    queryFn: fetchAllPublicationRequestsClient,
    enabled: Boolean(user),
    staleTime: 15_000,
  });
  const requests = useMemo(
    () => requestsQuery.data?.requests ?? [],
    [requestsQuery.data?.requests],
  );
  const selectedRequest = requests.find((request) => request.id === selectedId) ?? null;
  const detailQuery = useQuery({
    queryKey: queryKeys.publicationRequest(selectedId),
    queryFn: () => fetchPublicationRequestClient(selectedId as string),
    enabled: Boolean(selectedId && user),
    staleTime: 15_000,
  });

  useEffect(() => {
    if (selectedId && !requests.some((request) => request.id === selectedId)) {
      setSelectedId(null);
    }
  }, [requests, selectedId]);

  if (loading) {
    return <GateLoading>Vérification de votre espace pro…</GateLoading>;
  }

  if (!user) {
    // Une personne qui a déjà un compte pro se connecte (formulaire de connexion) ; les autres
    // créent leur compte professionnel. Le lien « Se connecter » ouvrait le formulaire
    // d'inscription professionnelle.
    return (
      <GateScreen
        title="Connectez-vous pour ouvrir votre espace pro"
        description="Votre espace rassemble les demandes de publication envoyées depuis votre compte et les ventes validées."
      >
        <Link
          href={pathWithSearch("/login", { redirect: "/espace-pro" })}
          className={buttonClasses({ variant: "primary", size: "lg" })}
        >
          Se connecter
        </Link>
        <Link
          href={pathWithSearch("/login", { mode: "professional", redirect: "/espace-pro" })}
          className={buttonClasses({ size: "lg" })}
        >
          Créer un compte professionnel
        </Link>
      </GateScreen>
    );
  }

  if (!user.email?.trim()) {
    return (
      <GateScreen
        title="Une adresse email est nécessaire"
        description="Ajoutez et confirmez une adresse email dans votre compte avant de déposer ou suivre une demande de publication."
      >
        <Link href="/compte" className={buttonClasses({ variant: "primary", size: "lg" })}>
          Gérer mon compte
        </Link>
      </GateScreen>
    );
  }

  const accountType = getAccountType(user, profile);
  const pendingProfessional =
    !professional && accountType === "b2b" && professionalStatus === "pending";

  if (!professional && accountType === "b2b" && !pendingProfessional) {
    return (
      <GateScreen
        title="La validation de votre compte pro a été refusée"
        description="Contactez Immojudis si votre situation professionnelle a changé ou si vous souhaitez préciser votre demande."
      >
        <Link href={PROFESSIONAL_ACCESS_REQUEST_HREF} className={buttonClasses({ size: "lg" })}>
          Contacter Immojudis
        </Link>
      </GateScreen>
    );
  }

  if (!professional && !admin && !pendingProfessional) {
    return (
      <GateScreen {...PROFESSIONAL_ONLY_GATE}>
        <Link
          href={PROFESSIONAL_ACCESS_REQUEST_HREF}
          className={buttonClasses({ variant: "primary", size: "lg" })}
        >
          Demander un accès pro
        </Link>
      </GateScreen>
    );
  }

  const selectedDetail = detailQuery.data?.request ?? null;

  return (
    <PageShell title="Mes publications">
      <div className="-mx-(--page-gutter) grid border-t border-rule lg:grid-cols-[minmax(0,0.85fr)_minmax(0,1.15fr)]">
        <section
          aria-labelledby="pro-requests-title"
          className="px-(--page-gutter) py-10 lg:pr-14 lg:pb-20"
        >
          <h2 id="pro-requests-title" className="sr-only">
            Mes demandes
          </h2>
          {pendingProfessional ? (
            <Notice tone="warning">
              Votre compte professionnel est en cours de validation. Vous pourrez déposer une vente
              dès que ce contrôle sera terminé ; vos demandes déjà transmises restent visibles dans
              cette page.
            </Notice>
          ) : (
            <Link href="/publish" className={buttonClasses({ variant: "primary", size: "lg" })}>
              Déposer une annonce
            </Link>
          )}

          {requestsQuery.isPending ? (
            <p role="status" className="mt-8 text-ink-soft">
              Chargement des demandes…
            </p>
          ) : requestsQuery.isError ? (
            <LoadErrorNotice
              className="mt-8"
              title="Impossible de charger vos demandes."
              detail={userMessage(requestsQuery.error, "Réessayez dans quelques instants.")}
              onRetry={() => void requestsQuery.refetch()}
              retrying={requestsQuery.isFetching}
            />
          ) : requests.length ? (
            <ul className="mt-9 divide-y divide-rule border-y border-rule">
              {requests.map((request) => (
                <RequestRow
                  key={request.id}
                  request={request}
                  selected={request.id === selectedId}
                  onSelect={() => setSelectedId(request.id)}
                />
              ))}
            </ul>
          ) : (
            <p className="mt-9 border-t border-rule pt-6 text-lg">
              Aucune demande déposée depuis ce compte.
            </p>
          )}
        </section>

        {requests.length ? (
          <section
            aria-label="Détail de la demande"
            className="bg-surface px-(--page-gutter) py-10 lg:pb-20 lg:pl-14"
          >
            {selectedRequest ? (
              <RequestDetailPanel
                request={selectedDetail ?? selectedRequest}
                loading={detailQuery.isPending}
                error={detailQuery.error}
                retrying={detailQuery.isFetching}
                onRetry={() => void detailQuery.refetch()}
              />
            ) : (
              <p className="text-lg text-ink-soft">
                Choisissez une demande pour voir son détail, ses pièces et le retour de l’équipe.
              </p>
            )}
          </section>
        ) : null}
      </div>
    </PageShell>
  );
}

function RequestRow({
  request,
  selected,
  onSelect,
}: {
  request: PublicationRequestSummary;
  selected: boolean;
  onSelect: () => void;
}) {
  return (
    <li className="py-5">
      <button
        type="button"
        onClick={onSelect}
        aria-pressed={selected}
        className="point-tab w-full items-start text-left whitespace-normal before:mt-2 before:shrink-0"
      >
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-baseline justify-between gap-x-5 gap-y-1">
            <span className="title-row">{request.title}</span>
            <StatusPill status={request.status} />
          </span>
          <span className="mt-1.5 block font-normal text-ink-soft">
            {request.location ?? "Localisation à préciser"}
          </span>
          <span className="mt-1 flex flex-wrap gap-x-5 gap-y-1 font-normal text-ink-soft">
            <span>{formatShortDate(request.createdAt, "À préciser")}</span>
            <span>{counted(request.documentCount, "pièce")}</span>
            {request.publishedAt ? (
              <span>Publié le {formatShortDate(request.publishedAt, "À préciser")}</span>
            ) : null}
          </span>
        </span>
      </button>
      {request.publishedUrl ? (
        <a href={request.publishedUrl} className="text-action ml-6">
          Voir la vente publiée
        </a>
      ) : null}
    </li>
  );
}

function RequestDetailPanel({
  request,
  loading,
  error,
  retrying,
  onRetry,
}: {
  request: PublicationRequestSummary | PublicationRequestDetail;
  loading: boolean;
  error: Error | null;
  retrying: boolean;
  onRetry: () => void;
}) {
  const detail = "documents" in request ? request : null;

  return (
    <>
      <h2 className="title-section">{request.title}</h2>
      <p className="mt-4 text-ink-soft">
        Déposé le {formatShortDate(request.createdAt, "À préciser")} ·{" "}
        {request.location ?? "Localisation à préciser"}
      </p>
      <p className="mt-2">
        <StatusPill status={request.status} />
      </p>

      <dl className="mt-9 grid gap-x-10 border-b border-rule sm:grid-cols-2">
        <Fact
          label="Mise à prix"
          value={
            request.startingPriceEur == null ? "À préciser" : formatPrice(request.startingPriceEur)
          }
        />
        <Fact label="Date de vente" value={formatShortDate(request.hearingDate, "À préciser")} />
        <Fact label="Tribunal" value={request.court ?? "À préciser"} />
        <Fact label="Pièces" value={counted(request.documentCount, "fichier")} />
        <Fact
          label="Anonymisation"
          value={request.anonymizeDocuments ? "Demandée avant diffusion" : "Non demandée"}
        />
        <Fact
          label="Visibilité"
          value={
            request.promotionOptions.length
              ? promotionOptionNames(request.promotionOptions)
              : "Aucune option"
          }
        />
      </dl>

      <div className="mt-9 grid gap-7">
        <TextBlock label="Description" value={request.description} />
        <div className="grid gap-x-10 gap-y-7 sm:grid-cols-2">
          <TextBlock label="Atouts" value={request.strengths} />
          <TextBlock label="Points à signaler" value={request.cautions} />
        </div>
      </div>

      {request.publishedUrl ? (
        <a href={request.publishedUrl} className={buttonClasses({ size: "lg", className: "mt-8" })}>
          Voir la vente publiée
        </a>
      ) : null}

      {request.adminNotes ? (
        <Notice tone="neutral" className="mt-9">
          <h3 className="font-sans font-semibold">Retour de validation</h3>
          <p className="mt-2 whitespace-pre-wrap">{request.adminNotes}</p>
        </Notice>
      ) : null}

      <h3 className="title-row mt-11">Pièces privées</h3>
      {loading ? (
        <p role="status" className="mt-4 text-ink-soft">
          Chargement des pièces…
        </p>
      ) : error ? (
        <LoadErrorNotice
          className="mt-4"
          title="Impossible de charger les pièces."
          detail={userMessage(error, "Réessayez dans quelques instants.")}
          onRetry={onRetry}
          retrying={retrying}
        />
      ) : detail?.documents.length ? (
        <ul className="mt-4 divide-y divide-rule border-y border-rule">
          {detail.documents.map((document) => (
            <DocumentRow key={`${document.name}-${document.uploaded_at}`} document={document} />
          ))}
        </ul>
      ) : (
        <p className="mt-3 leading-relaxed text-ink-soft">
          Aucun fichier n'a été joint. Les types de documents déclarés :{" "}
          {request.documentTypes.length ? request.documentTypes.join(", ") : "aucun"}.
        </p>
      )}
    </>
  );
}

function DocumentRow({ document }: { document: PublicationDocumentView }) {
  return (
    <li className="flex items-center justify-between gap-6 py-3">
      <div className="min-w-0">
        <p className="truncate font-semibold">{document.name}</p>
        <p className="mt-0.5 text-sm text-ink-soft">
          {formatFileSize(document.size)} · {fileKind(document.mime_type)}
        </p>
      </div>
      {document.signedUrl ? (
        <a
          href={document.signedUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="text-action shrink-0"
        >
          Ouvrir
        </a>
      ) : (
        <span className="shrink-0 text-ink-soft">Indisponible</span>
      )}
    </li>
  );
}

function fileKind(mimeType: string): string {
  if (mimeType === "application/pdf") return "PDF";
  return mimeType.startsWith("image/") ? "Image" : "Fichier";
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="border-t border-rule py-3">
      <dt className="text-sm text-ink-soft">{label}</dt>
      <dd className="mt-0.5 font-semibold">{value}</dd>
    </div>
  );
}

function TextBlock({ label, value }: { label: string; value: string | null }) {
  return (
    <div>
      <h3 className="font-sans font-semibold">{label}</h3>
      <p className="mt-1.5 leading-relaxed whitespace-pre-wrap">
        {value?.trim() || "Non renseigné"}
      </p>
    </div>
  );
}
