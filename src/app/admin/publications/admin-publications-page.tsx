"use client";

import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Fragment, useState } from "react";
import { promotionOptionNames } from "@/lib/publication-promotion-options";
import { toast } from "@/lib/toast";
import { AdminPanel, AdminSectionHeading, AdminShell } from "@/components/admin/AdminShell";
import { AdminPill } from "@/components/admin/admin-pill";
import { queryErrorMessage } from "@/components/admin/admin-format";
import { formatShortDateTime } from "@/lib/format/dates";
import { formatPrice } from "@/lib/format/numbers";
import { AdminQueryErrorNotice, useAdminRefresh } from "@/components/admin/admin-ui";
import { useAdminConfirm } from "@/components/admin/use-admin-confirm";
import { useAdminTabParam } from "@/components/admin/use-admin-tab-param";
import { PUBLICATION_REQUESTS_QUERY_KEY } from "@/lib/admin-query-keys";
import { supabase } from "@/integrations/supabase/client";
import type { Json, Tables } from "@/integrations/supabase/types";
import { fetchAdminPublicationRequests, reviewAdminPublicationRequest } from "@/lib/client-api";

type PublicationRequestStatus = "pending" | "approved" | "rejected";
// The `status` column is guarded by a CHECK constraint: the generated type is a plain string.
type PublicationRequest = Omit<Tables<"listing_publication_requests">, "status"> & {
  status: PublicationRequestStatus;
};
type PublicationFilter = "all" | PublicationRequestStatus;
type PublicationDecision = Extract<PublicationRequestStatus, "approved" | "rejected">;

const FILTERS: ReadonlyArray<{ id: PublicationFilter; label: string }> = [
  { id: "all", label: "Toutes" },
  { id: "pending", label: "En attente" },
  { id: "approved", label: "Validées" },
  { id: "rejected", label: "Refusées" },
];

type UploadedPublicationDocument = {
  bucket?: string;
  path?: string;
  name?: string;
  size?: number;
  mime_type?: string;
  uploaded_at?: string;
};

const PUBLICATION_DOCUMENT_BUCKET = "listing-request-documents";
const PUBLICATION_PAGE_SIZE = 30;

export function AdminPublicationsPage() {
  const queryClient = useQueryClient();
  const [searchQuery, setSearchQuery] = useState("");
  const [publicationStatus, setPublicationStatus] = useAdminTabParam(FILTERS, "all", "statut");
  const publicationSearch = searchQuery.trim();
  const [confirm, confirmDialog] = useAdminConfirm();
  const { isRefreshing, refresh } = useAdminRefresh([PUBLICATION_REQUESTS_QUERY_KEY[0]]);

  const publicationRequestsQuery = useInfiniteQuery({
    queryKey: [...PUBLICATION_REQUESTS_QUERY_KEY, publicationStatus, publicationSearch],
    initialPageParam: 0,
    queryFn: ({ pageParam }) =>
      fetchAdminPublicationRequests({
        status: publicationStatus ?? "all",
        search: publicationSearch,
        offset: pageParam,
        limit: PUBLICATION_PAGE_SIZE,
      }),
    getNextPageParam: (page) =>
      page.hasMore && page.requests.length ? page.offset + page.requests.length : undefined,
    enabled: publicationStatus !== null,
    staleTime: 30_000,
    retry: 1,
  });
  const publicationPage = publicationRequestsQuery.data?.pages.at(-1);
  const publicationRequests =
    publicationRequestsQuery.data?.pages.flatMap((page) => page.requests) ?? [];

  const reviewMutation = useMutation({
    mutationFn: async ({ id, status }: { id: string; status: PublicationDecision }) =>
      reviewAdminPublicationRequest({ id, status }),
    onSuccess: async (result, variables) => {
      toast.success(
        variables.status === "approved"
          ? result.publishedSaleId
            ? "Demande validée : vente créée, enrichissement à terminer."
            : "Demande validée."
          : "Demande refusée.",
      );
      await queryClient.invalidateQueries({ queryKey: PUBLICATION_REQUESTS_QUERY_KEY });
    },
    onError: (err) => {
      toast.error(queryErrorMessage(err, "Impossible de mettre à jour la demande"));
    },
  });

  function confirmReview({ id, title }: PublicationRequest, status: PublicationDecision) {
    confirm({
      title: status === "approved" ? "Créer la vente ?" : "Refuser cette demande ?",
      description:
        status === "approved"
          ? `« ${title} » : une vente est créée à partir de cette demande. Elle restera à compléter et à vérifier.`
          : `« ${title} » : aucune vente ne sera créée.`,
      confirmLabel: status === "approved" ? "Créer la vente" : "Refuser la demande",
      danger: status === "rejected",
      onConfirm: () => reviewMutation.mutate({ id, status }),
    });
  }

  return (
    <AdminShell
      title="Publications"
      searchValue={searchQuery}
      searchPlaceholder="Titre, ville, tribunal…"
      onSearchChange={setSearchQuery}
      onRefresh={() => void refresh()}
      isRefreshing={isRefreshing}
    >
      <AdminPublications
        requests={publicationRequests}
        totalRequests={publicationPage?.total ?? null}
        pendingCount={publicationPage?.pendingCount ?? null}
        loading={publicationRequestsQuery.isPending}
        error={publicationRequestsQuery.error}
        fetching={publicationRequestsQuery.isFetching}
        hasMore={publicationRequestsQuery.hasNextPage}
        onLoadMore={() => void publicationRequestsQuery.fetchNextPage()}
        onRetry={() => void publicationRequestsQuery.refetch()}
        filter={publicationStatus}
        onFilterChange={setPublicationStatus}
        reviewPending={reviewMutation.isPending}
        onReview={confirmReview}
      />
      {confirmDialog}
    </AdminShell>
  );
}

function AdminPublications({
  requests,
  totalRequests,
  pendingCount,
  loading,
  fetching,
  error,
  hasMore,
  onLoadMore,
  onRetry,
  filter,
  onFilterChange,
  reviewPending,
  onReview,
}: {
  requests: PublicationRequest[];
  totalRequests: number | null;
  pendingCount: number | null;
  loading: boolean;
  fetching: boolean;
  error: unknown;
  hasMore: boolean;
  onLoadMore: () => void;
  onRetry: () => void;
  filter: PublicationFilter | null;
  onFilterChange: (filter: PublicationFilter) => void;
  reviewPending: boolean;
  onReview: (request: PublicationRequest, status: PublicationDecision) => void;
}) {
  return (
    <AdminPanel className="overflow-hidden">
      <div className="border-b border-brand-navy/10 p-5">
        <AdminSectionHeading
          title="File de validation"
          description={
            pendingCount == null || totalRequests == null
              ? undefined
              : filter === "all"
                ? `${pendingCount} demande${pendingCount > 1 ? "s" : ""} en attente sur ${totalRequests}`
                : `${totalRequests} demande${totalRequests > 1 ? "s" : ""} correspondant au filtre sélectionné`
          }
          action={
            <div className="flex flex-wrap gap-1" role="group" aria-label="Statut des demandes">
              {FILTERS.map(({ id, label }) => (
                <button
                  key={id}
                  type="button"
                  aria-pressed={filter === id}
                  onClick={() => onFilterChange(id)}
                  className={`min-h-11 rounded-md px-3 text-sm font-medium transition-colors ${
                    filter === id
                      ? "bg-surface-tint text-brand-navy"
                      : "text-ink-soft hover:text-brand-navy"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          }
        />
      </div>

      {error ? (
        <AdminQueryErrorNotice
          className="m-5"
          error={error}
          fallback="Erreur de chargement des demandes"
          hasData={requests.length > 0}
          isRetrying={fetching}
          onRetry={onRetry}
        />
      ) : null}

      <div className="divide-y divide-brand-navy/10 px-5">
        {loading ? (
          <p role="status" className="py-5 text-sm text-ink-soft">
            Chargement des demandes…
          </p>
        ) : requests.length ? (
          requests.map((request) => (
            <PublicationRequestCard
              key={request.id}
              request={request}
              disabled={reviewPending}
              onReview={(status) => onReview(request, status)}
            />
          ))
        ) : (
          <div className="py-5 text-sm text-ink-soft">
            {error
              ? "Les demandes sont indisponibles pour le moment."
              : "Aucune demande ne correspond aux filtres."}
          </div>
        )}
        {hasMore && !loading && !error ? (
          <div className="flex flex-wrap items-center justify-between gap-3 py-4">
            <span className="text-sm text-ink-soft">
              {requests.length} demande{requests.length > 1 ? "s" : ""} affichée
              {requests.length > 1 ? "s" : ""}
              {totalRequests != null ? " sur " + totalRequests : ""}
            </span>
            <button
              type="button"
              className="admin-button-secondary"
              onClick={onLoadMore}
              disabled={fetching}
            >
              {fetching ? "Chargement…" : `Charger ${PUBLICATION_PAGE_SIZE} de plus`}
            </button>
          </div>
        ) : null}
      </div>
    </AdminPanel>
  );
}

function PublicationRequestCard({
  request,
  disabled,
  onReview,
}: {
  request: PublicationRequest;
  disabled: boolean;
  onReview: (status: PublicationDecision) => void;
}) {
  const documents = asUploadedDocuments(request.submitted_documents);
  const facts = [
    ["Demandeur", request.requester_email ?? "email inconnu"],
    ["Pièces annoncées", request.document_types.join(", ") || "non précisées"],
    ...(request.anonymize_documents ? [["Pièces", "à anonymiser"]] : []),
    ...(request.promotion_options.length
      ? [["Options demandées", promotionOptionNames(request.promotion_options)]]
      : []),
  ];

  return (
    <article className="py-5">
      <div className="grid gap-4 lg:grid-cols-[1fr_auto] lg:items-start">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <PublicationStatusPill status={request.status} />
            <span className="text-xs text-muted-foreground">
              {formatShortDateTime(request.created_at)}
            </span>
          </div>
          <h3 className="mt-3 text-lg font-semibold text-foreground">{request.title}</h3>
          <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted-foreground">
            <span>{request.location ?? "Localisation à préciser"}</span>
            <span>{request.court ?? "Tribunal à préciser"}</span>
            <span>
              {request.starting_price_eur == null
                ? "Mise à prix à préciser"
                : formatPrice(request.starting_price_eur)}
            </span>
          </div>
          <p className="mt-3 text-sm leading-relaxed text-muted-foreground">
            {request.description ?? "Description non renseignée."}
          </p>
          <dl className="mt-3 grid gap-x-3 gap-y-1 text-sm sm:grid-cols-[auto_1fr]">
            {facts.map(([label, value]) => (
              <Fragment key={label}>
                <dt className="text-muted-foreground">{label}</dt>
                <dd className="text-foreground">{value}</dd>
              </Fragment>
            ))}
          </dl>
          {request.published_sale_id ? (
            <div className="mt-3 flex flex-wrap items-center gap-3 text-sm">
              <a
                href={`/sales/${encodeURIComponent(request.published_sale_id)}`}
                className="font-semibold text-gold-text underline underline-offset-2"
              >
                Ouvrir la vente liée
              </a>
              {request.published_at ? (
                <span>Créée le {formatShortDateTime(request.published_at)}</span>
              ) : null}
              <span>À compléter et à vérifier</span>
            </div>
          ) : null}
          {documents.length ? (
            <div className="mt-3 flex flex-wrap gap-2">
              {documents.map((document) => (
                <button
                  key={document.path ?? document.name}
                  type="button"
                  onClick={() => void openPublicationDocument(document)}
                  className="admin-button-secondary"
                >
                  {document.name ?? "Ouvrir la pièce"}
                </button>
              ))}
            </div>
          ) : null}
        </div>

        {/* Une demande refusée peut encore être validée ; validée, elle est liée à une vente. */}
        {request.status === "approved" ? null : (
          <div className="flex flex-wrap gap-2 lg:justify-end">
            <button
              type="button"
              disabled={disabled}
              onClick={() => onReview("approved")}
              className="admin-button-primary"
            >
              Valider
            </button>
            {request.status === "pending" ? (
              <button
                type="button"
                disabled={disabled}
                onClick={() => onReview("rejected")}
                className="admin-button-danger"
              >
                Refuser
              </button>
            ) : null}
          </div>
        )}
      </div>
    </article>
  );
}

function PublicationStatusPill({ status }: { status: PublicationRequestStatus }) {
  const [tone, label] =
    status === "approved"
      ? (["success", "Validée"] as const)
      : status === "rejected"
        ? (["danger", "Refusée"] as const)
        : (["warning", "En attente"] as const);
  return <AdminPill tone={tone}>{label}</AdminPill>;
}

async function openPublicationDocument(document: UploadedPublicationDocument) {
  if (!document.path) {
    toast.error("Cette pièce est introuvable.");
    return;
  }

  const { data, error } = await supabase.storage
    .from(document.bucket ?? PUBLICATION_DOCUMENT_BUCKET)
    .createSignedUrl(document.path, 60 * 5);

  if (error || !data?.signedUrl) {
    toast.error(error?.message ?? "Impossible d'ouvrir cette pièce.");
    return;
  }

  window.open(data.signedUrl, "_blank", "noopener,noreferrer");
}

function asUploadedDocuments(value: Json | null): UploadedPublicationDocument[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (item): item is UploadedPublicationDocument =>
      item !== null && typeof item === "object" && !Array.isArray(item) && "path" in item,
  );
}
