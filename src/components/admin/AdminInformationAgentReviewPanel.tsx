"use client";

import { useEffect, useState } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import CheckCircle from "lucide-react/dist/esm/icons/check-circle.js";
import ExternalLink from "lucide-react/dist/esm/icons/external-link.js";
import Inbox from "lucide-react/dist/esm/icons/inbox.js";
import XCircle from "lucide-react/dist/esm/icons/x-circle.js";
import { queryErrorMessage } from "@/components/admin/admin-format";
import { formatNumericDate, formatShortDateTime } from "@/lib/format/dates";
import { TOKENLESS_REPLY_CHANNEL } from "@/lib/information-agent/reply-channel";
import { formatShareAsPercent } from "@/lib/format/numbers";
import { toast } from "@/lib/toast";
import { AdminPagination } from "@/components/admin/AdminPagination";
import {
  CATALOGUE_READINESS_QUERY_KEY,
  REVIEW_QUERY_KEY as QUERY_KEY,
  reviewQuery,
} from "@/components/admin/information-agent-queries";
import { ADMIN_PAGE_SIZE, adminClampOffset } from "@/lib/admin-pagination";
import Link from "next/link";
import { saleDetailPath } from "@/lib/navigation";
import {
  fetchAdminInformationAgentEvidenceUrlClient,
  reviewAdminInformationAgentFactClient,
  runAdminInformationAgentMessageActionClient,
  updateAdminInformationAgentEvidenceRightsClient,
  type AdminInformationAgentEvidenceRightsStatus,
} from "@/lib/client-api";
import type { InformationAgentFactSource } from "@/lib/admin-information-agent";
import { asRecordOrNull as recordValue } from "@/lib/guards";
import { AutoPublicationDecisionNote } from "@/components/admin/AdminInformationAgentAutoPublicationPanel";
import {
  DisplayedReplyFacts,
  ReplyFactPreviewNote,
} from "@/components/admin/AdminInformationAgentDisplayedFacts";
import { fetchAdminRecentAutoPublications } from "@/lib/client-api/admin-auto-publication";
import type { RecentAutoPublication } from "@/lib/admin-information-agent-auto-publication";
import {
  FACT_CLAIM_LOT_ATTACHMENTS,
  factClaimDecisionsHref,
  factClaimLotAttachmentHolds,
  type FactClaimLotAttachment,
} from "@/lib/fact-claim-decisions";
import {
  INFORMATION_AGENT_OCCUPANCY_REFUSED_MESSAGE,
  informationAgentAcceptanceMessage,
  informationAgentFactHeldByRegistry,
  informationAgentFactRegistryField,
  informationAgentOccupancyRefused,
} from "@/lib/information-agent-registry-acceptance";

const REVIEWABLE_CASE_STATUSES = new Set(["sending", "sent", "replied", "review"]);

export function AdminInformationAgentReviewPanel() {
  const queryClient = useQueryClient();
  // Pages suivantes de « Publiées automatiquement » (la première arrive avec la page de relecture).
  const [morePublished, setMorePublished] = useState<RecentAutoPublication[]>([]);
  const loadMorePublished = useMutation({
    mutationFn: fetchAdminRecentAutoPublications,
    onSuccess: (next) => setMorePublished((current) => [...current, ...next.items]),
    onError: (error) =>
      toast.error(queryErrorMessage(error, "Publications automatiques suivantes indisponibles")),
  });
  const [openingAssetId, setOpeningAssetId] = useState<string | null>(null);
  const [previewingAssetId, setPreviewingAssetId] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ assetId: string; signedUrl: string } | null>(null);
  const [rightsNotes, setRightsNotes] = useState<Record<string, string>>({});
  // Motif facultatif d'un rejet, transmis comme `notes` et conservé dans l'historique de la revue.
  const [rejectNotes, setRejectNotes] = useState<Record<string, string>>({});
  // "Caviardage vérifié": checkbox + name of the person, required before a piece goes public.
  const [redaction, setRedaction] = useState<Record<string, { confirmed: boolean; by: string }>>(
    {},
  );
  // Visites dont le texte semble citer une personne : confirmation, par fait.
  const [namedPersonConfirmed, setNamedPersonConfirmed] = useState<Record<string, boolean>>({});
  // Rattachement au lot de la décision du registre, par fait (obligatoire pour un fait du registre).
  const [lotAttachments, setLotAttachments] = useState<Record<string, FactClaimLotAttachment | "">>(
    {},
  );
  const [offset, setOffset] = useState(0);
  const query = useQuery({ ...reviewQuery(offset), placeholderData: keepPreviousData });
  // Après traitement des dernières lignes d'une page, revient sur la dernière page non vide.
  useEffect(() => {
    const data = query.data;
    if (data && data.facts.length === 0 && data.messages.length === 0 && data.offset > 0) {
      setOffset(adminClampOffset(data.offset, data.limit, data.total));
    }
  }, [query.data]);
  const review = useMutation({
    mutationFn: reviewAdminInformationAgentFactClient,
    onSuccess: (response, input) => {
      setRejectNotes((previous) => ({ ...previous, [input.factId]: "" }));
      void queryClient.invalidateQueries({ queryKey: QUERY_KEY });
      void queryClient.invalidateQueries({ queryKey: CATALOGUE_READINESS_QUERY_KEY });
      // La décision du registre peut échouer après l'acceptation du fait : le message le dit.
      const message = informationAgentAcceptanceMessage(response.registry);
      if (message.tone === "success") toast.success(message.text);
      else {
        const href = message.href;
        toast.warning(
          message.text,
          href
            ? {
                action: {
                  label: "Ouvrir les observations de cette vente",
                  onClick: () => window.location.assign(href),
                },
              }
            : undefined,
        );
      }
    },
    onError: (error) => toast.error(queryErrorMessage(error, "Revue impossible")),
  });
  const messageAction = useMutation({
    mutationFn: runAdminInformationAgentMessageActionClient,
    onSuccess: (response, input) => {
      void queryClient.invalidateQueries({ queryKey: QUERY_KEY });
      toast.success(
        input.action === "record_opposition"
          ? `Opposition enregistrée (${response.opposedEmails.join(", ")}) : plus aucune sollicitation.`
          : input.action === "wrong_recipient"
            ? "Mauvais destinataire noté : traitement manuel seulement pour ce professionnel."
            : "Réponse marquée comme traitée.",
      );
    },
    onError: (error) => toast.error(queryErrorMessage(error, "Action impossible")),
  });
  const recordOpposition = (messageId: string) => {
    if (
      !window.confirm(
        "Enregistrer l’opposition de ce professionnel ? Il ne sera plus jamais sollicité, sur aucun canal.",
      )
    ) {
      return;
    }
    messageAction.mutate({ action: "record_opposition", messageId });
  };
  const rightsReview = useMutation({
    mutationFn: updateAdminInformationAgentEvidenceRightsClient,
    onSuccess: ({ asset }) => {
      void queryClient.invalidateQueries({ queryKey: QUERY_KEY });
      setRightsNotes((previous) => ({ ...previous, [asset.id]: "" }));
      toast.success(
        asset.rights_status === "authorized"
          ? "Droits autorisés. La pièce pourra être acceptée si son analyse est terminée."
          : "Droits restreints. La pièce ne pourra pas être acceptée.",
      );
    },
    onError: (error) => toast.error(queryErrorMessage(error, "Décision sur les droits impossible")),
  });

  const openEvidenceAsset = async (assetId: string) => {
    // Reserve the tab during the click so the browser does not treat the
    // signed-URL navigation as an unsolicited popup after the fetch resolves.
    const openedWindow = window.open("about:blank", "_blank");
    if (!openedWindow) {
      toast.error("Le navigateur a bloqué l’ouverture de la pièce.");
      return;
    }
    openedWindow.opener = null;
    setOpeningAssetId(assetId);
    try {
      const signedUrl = await fetchAdminInformationAgentEvidenceUrlClient(assetId);
      openedWindow.location.assign(signedUrl);
    } catch (error) {
      openedWindow.close();
      toast.error(queryErrorMessage(error, "Impossible d’ouvrir cette pièce."));
    } finally {
      setOpeningAssetId(null);
    }
  };

  const previewEvidenceAsset = async (assetId: string) => {
    setPreviewingAssetId(assetId);
    try {
      const signedUrl = await fetchAdminInformationAgentEvidenceUrlClient(assetId);
      setPreview({ assetId, signedUrl });
    } catch (error) {
      toast.error(queryErrorMessage(error, "Impossible de prévisualiser cette pièce."));
    } finally {
      setPreviewingAssetId(null);
    }
  };

  const reviewEvidenceRights = (
    assetId: string,
    rightsStatus: AdminInformationAgentEvidenceRightsStatus,
  ) => {
    rightsReview.mutate({
      assetId,
      rightsStatus,
      notes: rightsNotes[assetId]?.trim() || null,
    });
  };

  const page = query.data;
  const facts = page?.facts ?? [];
  const messages = page?.messages ?? [];
  const assetsById = new Map((page?.assets ?? []).map((asset) => [asset.id, asset]));
  const extractionsByAssetId = new Map(
    (page?.extractions ?? []).map((extraction) => [extraction.asset_id, extraction]),
  );
  const casesById = new Map((page?.cases ?? []).map((item) => [item.id, item]));
  const factSourcesByMessageId = new Map(
    (page?.factSources ?? []).map((source) => [source.messageId, source]),
  );
  // Moteur « publier ou relire » : décisions en simulation et en automatique (rien à relire en mode arrêt).
  const autoPublication = page?.autoPublication;
  const autoPublished = page?.autoPublished;
  // Première page et pages suivantes, sans doublon si la première a été relue entre-temps.
  const publishedShown = autoPublished
    ? [
        ...new Map(
          [...autoPublished.items, ...morePublished].map((item) => [item.factId, item]),
        ).values(),
      ]
    : [];
  // Tâches du registre (lot C) : nul quand la lecture a échoué (le reste de l'écran s'affiche).
  const withdrawalTasks = page?.withdrawalTasks;
  const pendingRegistryDecisions = page?.pendingRegistryDecisions;
  return (
    <section className="overflow-hidden rounded-xl border bg-white">
      <div className="border-b px-5 py-4">
        <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.16em] text-gold-text">
          <Inbox className="size-4" />
          Réponses reçues
        </div>
        <h2 className="mt-2 font-semibold">Informations à contrôler</h2>
        <p className="mt-1 text-sm text-ink-soft">
          Hors publication automatique (réglage « Automatique »), rien n’est intégré à une annonce
          sans validation. Accepter une pièce (document ou photo) en garde une copie privée, une
          fois ses droits autorisés : elle n’est jamais diffusée. Accepter une autre information
          l’inscrit au registre des pièces, à votre nom : surface, terrain, pièces et occupation
          s’affichent sur la fiche et sont protégés contre la collecte, si le lot est identifié. Une
          visite ou un DPE accepté s’affiche tel quel aux abonnés.
        </p>
        {autoPublication?.mode === "unavailable" ? (
          <p role="alert" className="mt-1 text-sm text-warning">
            Décisions de la publication automatique indisponibles.
          </p>
        ) : null}
      </div>
      {autoPublished === null ? (
        <p role="alert" className="border-b bg-amber-50/60 px-5 py-3 text-sm text-amber-950">
          Informations publiées automatiquement : liste indisponible.
        </p>
      ) : autoPublished?.items.length ? (
        <section aria-labelledby="auto-published-title" className="border-b px-5 py-4">
          <h3 id="auto-published-title" className="text-sm font-semibold">
            Publiées automatiquement, 30 derniers jours ({autoPublished.total})
          </h3>
          {autoPublished.total > publishedShown.length ? (
            <p role="status" className="mt-1 text-xs font-medium text-warning">
              Les {publishedShown.length} plus récentes sont affichées sur {autoPublished.total}.
            </p>
          ) : null}
          <p className="mt-1 text-xs text-brand-navy/70">
            Publiées sans relecture humaine, après les contrôles de sécurité et la confirmation de
            l’IA. Pour en retirer une : « Ouvrir les observations de cette vente », puis « Retirer
            ».
          </p>
          <ul className="mt-2 space-y-1 text-xs">
            {publishedShown.map((item) => (
              <li key={item.factId}>
                {factLabel(item.factKey)} : {item.displayValue ?? "valeur purgée"} · vente{" "}
                <Link href={saleDetailPath(item.saleId)} className="underline">
                  {shortId(item.saleId)}
                </Link>{" "}
                · Publié automatiquement le{" "}
                {formatShortDateTime(item.publishedAt, "date illisible")} ·{" "}
                <a href={factClaimDecisionsHref(item.saleId)} className="underline">
                  Ouvrir les observations de cette vente
                </a>
              </li>
            ))}
          </ul>
          {autoPublished.total > publishedShown.length ? (
            <button
              type="button"
              className="admin-button-secondary mt-2"
              disabled={loadMorePublished.isPending}
              onClick={() => loadMorePublished.mutate(publishedShown.length)}
            >
              Afficher les suivantes
            </button>
          ) : null}
        </section>
      ) : null}
      <DisplayedReplyFacts items={page?.displayedReplyFacts} />
      {withdrawalTasks === null ? (
        <p role="alert" className="border-b bg-amber-50/60 px-5 py-3 text-sm text-amber-950">
          Retraits à faire après une opposition : liste indisponible. Rechargez la page avant de
          répondre à une demande de retrait.
        </p>
      ) : withdrawalTasks?.length ? (
        <section
          aria-labelledby="withdrawal-tasks-title"
          className="border-b bg-amber-50/60 px-5 py-4"
        >
          <h3 id="withdrawal-tasks-title" className="text-sm font-semibold text-amber-950">
            Retraits à faire après une opposition ({withdrawalTasks.length})
          </h3>
          <p className="mt-1 text-xs text-brand-navy/70">
            Un avocat qui s’oppose voit retirer les valeurs publiées depuis ses réponses, dans un
            mois au plus (délai interne : 28 jours). Dans « Observations à décider », choisissez «
            Enregistrer une opposition », y compris pour une simple demande de retrait : l’affichage
            repose sur l’intérêt légitime, pas sur une autorisation. Le motif « Autorisation
            d’affichage retirée » ne sert qu’aux pièces et photos dont la diffusion avait été
            autorisée. Notez le canal et la date de la demande dans la demande RGPD ouverte pour ce
            retrait.
          </p>
          <ul className="mt-2 space-y-1 text-xs">
            {withdrawalTasks.map((task) => (
              <li key={task.claimId} className={task.overdue ? "font-medium text-red-700" : ""}>
                {factLabel(task.factKey)} : {task.displayValue} · vente{" "}
                <Link href={saleDetailPath(task.saleId)} className="underline">
                  {shortId(task.saleId)}
                </Link>{" "}
                · opposition du {formatNumericDate(task.opposedAt)}, à retirer avant le{" "}
                {formatNumericDate(task.dueAt)}
                {task.overdue ? " (délai dépassé)" : ""} ·{" "}
                <a href={factClaimDecisionsHref(task.saleId)} className="underline">
                  Ouvrir les observations de cette vente
                </a>
                {task.heldByRegistry
                  ? null
                  : " · le registre ne tient pas ce champ : l’opposition efface la mention, la valeur reste jusqu’à la prochaine collecte (voir le runbook)"}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {pendingRegistryDecisions === null ? (
        <p role="alert" className="border-b bg-amber-50/60 px-5 py-3 text-sm text-amber-950">
          Réponses acceptées sans décision au registre : liste indisponible.
        </p>
      ) : pendingRegistryDecisions?.length ? (
        <section
          aria-labelledby="pending-registry-title"
          className="border-b bg-amber-50/60 px-5 py-4"
        >
          <h3 id="pending-registry-title" className="text-sm font-semibold text-amber-950">
            Réponses acceptées sans décision au registre ({pendingRegistryDecisions.length})
          </h3>
          <p className="mt-1 text-xs text-brand-navy/70">
            La réponse est acceptée, mais la décision au registre n’a pas pu être enregistrée : la
            fiche garde la valeur de l’annonce. Ouvrez les observations de la vente et acceptez-la
            (ou rejetez-la) avec le rattachement au lot.
          </p>
          <ul className="mt-2 space-y-1 text-xs">
            {pendingRegistryDecisions.map((pending) => (
              <li key={pending.factId}>
                {factLabel(pending.factKey)} : {pending.displayValue} · acceptée le{" "}
                {formatNumericDate(pending.acceptedAt)} · vente {pending.saleId}
                {pending.claimId
                  ? ` · observation ${pending.claimId}`
                  : " · aucune observation"} ·{" "}
                <a href={factClaimDecisionsHref(pending.saleId)} className="underline">
                  Ouvrir les observations de cette vente
                </a>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {query.isPending ? (
        <p className="p-5 text-sm text-ink-soft">Chargement…</p>
      ) : query.error ? (
        <p role="alert" className="p-5 text-sm text-red-700">
          {queryErrorMessage(query.error, "Réponses indisponibles")}
        </p>
      ) : facts.length || messages.length ? (
        <div className="divide-y">
          {messages.map((message) => {
            const informationCase = message.case_id ? casesById.get(message.case_id) : undefined;
            const metadata = message.metadata;
            const metadataObject =
              metadata && typeof metadata === "object" && !Array.isArray(metadata)
                ? metadata
                : null;
            const importedManually = metadataObject?.imported_manually === true;
            const viaPortal = metadataObject?.channel === "portal";
            const portalSenderName =
              viaPortal && typeof metadataObject?.sender_name === "string"
                ? metadataObject.sender_name
                : null;
            const senderMismatch = metadataObject?.sender_matches_recipient === false;
            const authentication = recordValue(metadataObject?.sender_authentication);
            const authenticationStatus =
              !viaPortal && !importedManually && typeof authentication?.status === "string"
                ? authentication.status
                : null;
            const processing = recordValue(metadataObject?.inbound_processing);
            const ignoredCaseStatus =
              typeof metadataObject?.processing_ignored_case_status === "string"
                ? metadataObject.processing_ignored_case_status
                : null;
            const rejectedAttachments = rejectedEvidence(metadata);
            const rejectedCount =
              typeof metadataObject?.rejected_attachment_count === "number"
                ? metadataObject.rejected_attachment_count
                : rejectedAttachments.length;
            const senderUnverified =
              importedManually ||
              viaPortal ||
              senderMismatch ||
              (authenticationStatus !== null && authenticationStatus !== "pass");
            return (
              <article
                key={message.id}
                className={`p-5 text-sm ${senderUnverified ? "bg-amber-50" : "bg-slate-50"}`}
              >
                <p
                  className={`font-semibold ${
                    senderUnverified ? "text-amber-900" : "text-brand-navy"
                  }`}
                >
                  {importedManually
                    ? "Import manuel — expéditeur non vérifié"
                    : viaPortal
                      ? "Dépôt via le lien privé — identité non vérifiée"
                      : senderMismatch
                        ? "Expéditeur à vérifier"
                        : "Réponse reçue par e-mail"}
                </p>
                <p className="mt-1 text-brand-navy">
                  {portalSenderName ? `${portalSenderName} · ` : ""}
                  {message.from_email} · {message.subject}
                </p>
                {viaPortal ? (
                  <p className="mt-1 text-xs text-amber-900/80">
                    Le nom et l’adresse ont été saisis par la personne qui a utilisé le lien : ils
                    ne prouvent pas son identité, même s’ils correspondent au contact sollicité.
                  </p>
                ) : null}
                {metadataObject?.channel === TOKENLESS_REPLY_CHANNEL ? (
                  <p className="mt-1 text-xs text-ink-soft">
                    Reçue hors de l’adresse de réponse du dossier, et rattachée grâce à l’adresse de
                    son expéditeur. Vérifiez qu’elle parle bien de cette vente ; rien n’est publié
                    sans vous.
                  </p>
                ) : null}
                {authenticationStatus && authenticationStatus !== "pass" ? (
                  <p className="mt-1 text-xs text-amber-900/80">
                    {authenticationStatus === "fail"
                      ? "L’authentification de l’expéditeur a échoué"
                      : "L’authentification de l’expéditeur n’a pas pu être vérifiée"}{" "}
                    : aucune information n’a été extraite et aucune pièce jointe n’a été conservée.
                    Vérifiez l’expéditeur et, si besoin, demandez les pièces par un autre canal.
                  </p>
                ) : null}
                <ProcessingStatus processing={processing} />
                {importedManually ? (
                  <p className="mt-1 text-xs text-amber-900/80">
                    Le message a été saisi par un administrateur ; l’adresse affichée est un
                    rattachement de dossier et ne prouve pas l’identité de l’expéditeur.
                  </p>
                ) : null}
                <p className="mt-1 text-brand-navy/70">
                  Dossier {message.case_id ? shortId(message.case_id) : "inconnu"} · Contact attendu
                  : {informationCase?.recipient_email || "adresse indisponible"}
                </p>
                {informationCase?.sale_id ? (
                  <Link
                    href={saleDetailPath(informationCase.sale_id)}
                    className="mt-1 inline-block font-medium text-gold-text underline"
                  >
                    Voir l’annonce {shortId(informationCase.sale_id)}
                  </Link>
                ) : null}
                <p className="mt-2 whitespace-pre-wrap text-brand-navy/80">
                  {message.body_text.slice(0, 500)}
                </p>
                {message.body_text.length > 500 ? (
                  <details className="mt-2 text-brand-navy/80">
                    <summary className="cursor-pointer font-medium underline">
                      Lire le message complet
                    </summary>
                    <p className="mt-2 whitespace-pre-wrap break-words">{message.body_text}</p>
                  </details>
                ) : null}
                {rejectedAttachments.length ? (
                  <ul className="mt-2 list-inside list-disc text-amber-900">
                    {rejectedAttachments.map((attachment, index) => (
                      <li key={`${attachment.filename}-${index}`}>
                        Pièce non traitée : {attachment.filename} — {attachment.reason}
                      </li>
                    ))}
                  </ul>
                ) : null}
                {rejectedCount > rejectedAttachments.length ? (
                  <p className="mt-1 text-xs text-amber-900">
                    {rejectedCount - rejectedAttachments.length} autre(s) pièce(s) non traitée(s).
                  </p>
                ) : null}
                {senderMismatch ? (
                  <p className="mt-2 text-xs text-amber-900/80">
                    Aucune donnée ni pièce jointe de ce message n’a été proposée à la publication.
                  </p>
                ) : null}
                {ignoredCaseStatus ? (
                  <p className="mt-2 text-xs text-amber-900">
                    Réponse reçue après la clôture du dossier ({ignoredCaseStatus}) : aucun candidat
                    n’a été créé.
                  </p>
                ) : null}
                <div className="mt-3 flex flex-wrap gap-2">
                  <button
                    type="button"
                    className="admin-button-secondary"
                    disabled={messageAction.isPending}
                    onClick={() =>
                      messageAction.mutate({ action: "mark_handled", messageId: message.id })
                    }
                  >
                    Marquer comme traitée
                  </button>
                  <button
                    type="button"
                    className="admin-button-secondary text-red-800"
                    disabled={messageAction.isPending}
                    onClick={() => recordOpposition(message.id)}
                  >
                    Enregistrer une opposition
                  </button>
                  <button
                    type="button"
                    className="admin-button-secondary"
                    disabled={messageAction.isPending}
                    onClick={() => {
                      const reason = window.prompt("Motif (8 caractères au moins) :")?.trim();
                      if (reason && reason.length >= 8) {
                        messageAction.mutate({
                          action: "wrong_recipient",
                          messageId: message.id,
                          reason,
                        });
                      }
                    }}
                  >
                    Mauvais destinataire
                  </button>
                </div>
              </article>
            );
          })}
          {facts.map((fact) => {
            const asset = fact.evidence_asset_id
              ? assetsById.get(fact.evidence_asset_id)
              : undefined;
            const informationCase = casesById.get(fact.case_id);
            const requiresRights = fact.fact_key === "document" || fact.fact_key === "photo";
            const extraction = asset ? extractionsByAssetId.get(asset.id) : undefined;
            const caseCanAccept =
              informationCase !== undefined && REVIEWABLE_CASE_STATUSES.has(informationCase.status);
            const redactionCheck = redaction[fact.id] ?? { confirmed: false, by: "" };
            const redactionOk = redactionCheck.confirmed && redactionCheck.by.trim().length >= 3;
            // Fait qui devient une observation du registre : sa décision demande le rattachement au lot.
            const registryFact = informationAgentFactRegistryField(fact.fact_key) !== null;
            const lotAttachment = lotAttachments[fact.id] ?? "";
            const occupancyRefused = informationAgentOccupancyRefused(
              fact.fact_key,
              recordValue(fact.proposed_value)?.value,
            );
            const canAccept =
              caseCanAccept &&
              !occupancyRefused &&
              fact.reply_preview !== null &&
              (!fact.reply_preview?.namesPerson || namedPersonConfirmed[fact.id] === true) &&
              (!registryFact || lotAttachment !== "") &&
              (!requiresRights ||
                (asset?.rights_status === "authorized" &&
                  extraction?.status === "completed" &&
                  redactionOk));
            return (
              <article key={fact.id} className="p-5">
                <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded-full border bg-slate-50 px-2 py-0.5 text-xs">
                        {factLabel(fact.fact_key)}
                      </span>
                      <span className="text-xs text-brand-navy/50">
                        {extractionLabel(fact.extraction_method, fact.confidence)}
                      </span>
                    </div>
                    <p className="mt-2 font-medium">{fact.display_value}</p>
                    {asset?.original_filename && asset.original_filename !== fact.display_value ? (
                      <p className="mt-1 text-xs text-ink-soft">
                        Pièce jointe : {asset.original_filename}
                      </p>
                    ) : null}
                    {typeof fact.source_page === "number" && fact.source_page > 0 ? (
                      <p className="mt-1 text-xs text-ink-soft">Page source : {fact.source_page}</p>
                    ) : null}
                    <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink-soft">
                      <Link
                        href={saleDetailPath(fact.sale_id)}
                        className="inline-flex items-center gap-1 font-medium text-gold-text underline"
                      >
                        Voir l’annonce {shortId(fact.sale_id)}
                        <ExternalLink className="size-3" />
                      </Link>
                      <span>Dossier {shortId(fact.case_id)}</span>
                      <span>
                        Contact : {informationCase?.recipient_name || "sans nom"} ·{" "}
                        {informationCase?.recipient_email || "adresse indisponible"}
                      </span>
                    </div>
                    {informationCase?.subject ? (
                      <p className="mt-1 text-xs text-brand-navy/50">
                        Objet : {informationCase.subject}
                      </p>
                    ) : null}
                    <FactProvenance source={factSourcesByMessageId.get(fact.message_id)} />
                    {fact.review_reason_labels?.length ? (
                      <p className="mt-2 text-xs font-medium text-warning">
                        Information douteuse, à vérifier avant de l’accepter :{" "}
                        {fact.review_reason_labels.join(" ; ")}.
                      </p>
                    ) : null}
                    {autoPublication &&
                    autoPublication.mode !== "unavailable" &&
                    autoPublication.mode !== "off" ? (
                      <AutoPublicationDecisionNote
                        decision={autoPublication.decisions[fact.id]}
                        simulation={autoPublication.mode === "simulation"}
                      />
                    ) : null}
                    {isLotUnidentified(fact.metadata) ? (
                      <p className="mt-2 text-xs font-medium text-amber-900">
                        Vente à plusieurs lots : la réponse ne cite aucun lot. Rattachez cette
                        information au bon lot avant de l’accepter.
                      </p>
                    ) : null}
                    {fact.evidence_excerpt ? (
                      <p className="mt-2 text-sm text-ink-soft">« {fact.evidence_excerpt} »</p>
                    ) : null}
                    {fact.reply_preview !== undefined ? (
                      <ReplyFactPreviewNote
                        factKey={fact.fact_key}
                        preview={fact.reply_preview}
                        namedPersonConfirmed={namedPersonConfirmed[fact.id] === true}
                        onNamedPersonConfirmed={(confirmed) =>
                          setNamedPersonConfirmed((current) => ({
                            ...current,
                            [fact.id]: confirmed,
                          }))
                        }
                      />
                    ) : null}
                    {requiresRights ? (
                      <div className="mt-3 rounded-lg border border-slate-200 bg-slate-50 p-3">
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                          <span
                            className={
                              canAccept ? "font-medium text-emerald-700" : "text-amber-800"
                            }
                          >
                            Droits d’usage : {rightsStatusLabel(asset?.rights_status)}
                          </span>
                          <span className="text-ink-soft">
                            Analyse : {extractionStatusLabel(extraction?.status)}
                          </span>
                        </div>
                        {extraction?.summary ? (
                          <p className="mt-2 break-words text-xs text-brand-navy/75">
                            <span className="font-medium">Résumé de l’analyse — à vérifier :</span>{" "}
                            {extraction.summary}
                          </p>
                        ) : null}
                        {extraction &&
                        (extraction.status === "unsupported" || extraction.status === "failed") ? (
                          <p role="alert" className="mt-2 break-words text-xs text-red-700">
                            <span className="font-medium">Erreur d’analyse :</span>{" "}
                            {extraction.error_message ||
                              "L’analyse de cette pièce n’a pas abouti. Vérifiez la pièce avant toute acceptation."}
                          </p>
                        ) : null}
                        {asset ? (
                          <>
                            <div className="mt-3 flex flex-wrap gap-2">
                              {previewKindForAsset(asset) ? (
                                <button
                                  type="button"
                                  className="admin-button-secondary inline-flex items-center gap-2"
                                  disabled={previewingAssetId === asset.id}
                                  onClick={() => void previewEvidenceAsset(asset.id)}
                                >
                                  <ExternalLink className="size-4" />
                                  {previewingAssetId === asset.id
                                    ? "Prévisualisation…"
                                    : "Prévisualiser la pièce"}
                                </button>
                              ) : null}
                              <button
                                type="button"
                                className="admin-button-secondary inline-flex items-center gap-2"
                                disabled={openingAssetId === asset.id}
                                onClick={() => void openEvidenceAsset(asset.id)}
                              >
                                <ExternalLink className="size-4" />
                                {openingAssetId === asset.id ? "Ouverture…" : "Consulter la pièce"}
                              </button>
                              <button
                                type="button"
                                className="admin-button-secondary"
                                aria-pressed={asset.rights_status === "authorized"}
                                disabled={
                                  rightsReview.isPending || asset.rights_status === "authorized"
                                }
                                onClick={() => reviewEvidenceRights(asset.id, "authorized")}
                              >
                                Autoriser l’usage
                              </button>
                              <button
                                type="button"
                                className="admin-button-secondary"
                                aria-pressed={asset.rights_status === "restricted"}
                                disabled={
                                  rightsReview.isPending || asset.rights_status === "restricted"
                                }
                                onClick={() => reviewEvidenceRights(asset.id, "restricted")}
                              >
                                Restreindre l’usage
                              </button>
                            </div>
                            {preview?.assetId === asset.id ? (
                              <div className="mt-3 rounded-lg border border-slate-200 bg-white p-2">
                                <div className="flex items-center justify-between gap-2 px-1 pb-2">
                                  <p className="text-xs font-medium text-brand-navy/75">
                                    Aperçu privé · {asset.original_filename}
                                  </p>
                                  <button
                                    type="button"
                                    className="text-xs font-medium text-gold-text underline"
                                    onClick={() => setPreview(null)}
                                  >
                                    Fermer l’aperçu
                                  </button>
                                </div>
                                <iframe
                                  title={`Aperçu privé de ${asset.original_filename}`}
                                  src={preview.signedUrl}
                                  sandbox=""
                                  referrerPolicy="no-referrer"
                                  className="h-[28rem] w-full rounded border bg-slate-50"
                                />
                                <p className="px-1 pt-2 text-[11px] text-ink-soft">
                                  Ce lien expire rapidement et l’original reste dans le stockage
                                  privé.
                                </p>
                              </div>
                            ) : null}
                            <label className="mt-3 block text-xs text-brand-navy/70">
                              <span className="font-medium">Note de revue (facultative)</span>
                              <input
                                type="text"
                                value={rightsNotes[asset.id] ?? ""}
                                onChange={(event) =>
                                  setRightsNotes((previous) => ({
                                    ...previous,
                                    [asset.id]: event.target.value,
                                  }))
                                }
                                placeholder="Ex. autorisation reçue dans le message"
                                maxLength={1000}
                                className="mt-1 block w-full rounded-md border border-slate-300 bg-white px-2.5 py-2 text-sm text-brand-navy outline-none focus:border-gold-soft focus:ring-1 focus:ring-gold-soft"
                              />
                            </label>
                            <p className="mt-2 text-xs text-ink-soft">
                              La décision enregistre l’administrateur, la date et cette note dans
                              l’historique de la pièce.
                            </p>
                          </>
                        ) : (
                          <p className="mt-2 text-xs text-amber-800">
                            Pièce jointe introuvable : impossible de contrôler ses droits.
                          </p>
                        )}
                        <fieldset className="mt-3 rounded border border-amber-300 bg-amber-50/60 p-3">
                          <legend className="px-1 text-xs font-semibold text-amber-900">
                            Caviardage vérifié
                          </legend>
                          <label className="flex items-start gap-2 text-xs text-brand-navy">
                            <input
                              type="checkbox"
                              checked={redactionCheck.confirmed}
                              onChange={(event) =>
                                setRedaction((current) => ({
                                  ...current,
                                  [fact.id]: { ...redactionCheck, confirmed: event.target.checked },
                                }))
                              }
                            />
                            J’ai contrôlé la pièce : les données personnelles (noms, téléphones,
                            adresses de tiers) sont caviardées sur toutes les pages visibles.
                          </label>
                          <label className="mt-2 block text-xs text-brand-navy">
                            Nom de la personne qui a contrôlé
                            <input
                              className="mt-1 block w-full rounded border px-2 py-1 text-sm"
                              maxLength={120}
                              value={redactionCheck.by}
                              onChange={(event) =>
                                setRedaction((current) => ({
                                  ...current,
                                  [fact.id]: { ...redactionCheck, by: event.target.value },
                                }))
                              }
                            />
                          </label>
                          <p className="mt-2 text-[11px] text-ink-soft">
                            La copie gardée est refaite sans métadonnées (PDF aplati en images,
                            photo réencodée) dans un espace privé : elle n’est jamais diffusée, seul
                            un administrateur l’ouvre, par lien signé de 10 minutes.
                          </p>
                        </fieldset>
                        {!canAccept ? (
                          <p className="mt-2 text-xs text-amber-800">
                            L’acceptation restera désactivée tant que les droits ne sont pas
                            autorisés, que l’analyse n’est pas terminée et que le caviardage n’est
                            pas vérifié.
                          </p>
                        ) : null}
                      </div>
                    ) : null}
                    {!caseCanAccept ? (
                      <p className="mt-2 text-xs text-amber-800">
                        Le dossier est fermé ou indisponible pour cette revue ; l’acceptation est
                        désactivée.
                      </p>
                    ) : null}
                    {occupancyRefused ? (
                      <p className="mt-2 text-xs font-medium text-amber-900">
                        {INFORMATION_AGENT_OCCUPANCY_REFUSED_MESSAGE}
                      </p>
                    ) : registryFact ? (
                      <div className="mt-3">
                        <label
                          htmlFor={`lot-attachment-${fact.id}`}
                          className="block text-xs font-medium"
                        >
                          Rattachement au lot (obligatoire pour accepter)
                        </label>
                        <select
                          id={`lot-attachment-${fact.id}`}
                          value={lotAttachment}
                          onChange={(event) =>
                            setLotAttachments((current) => ({
                              ...current,
                              [fact.id]: event.target.value as FactClaimLotAttachment | "",
                            }))
                          }
                          className="mt-1 min-h-11 w-full rounded-lg border bg-white px-3 py-2 text-sm sm:max-w-md"
                        >
                          <option value="">Choisir…</option>
                          {Object.entries(FACT_CLAIM_LOT_ATTACHMENTS).map(([value, label]) => (
                            <option key={value} value={value}>
                              {label}
                            </option>
                          ))}
                        </select>
                        {!informationAgentFactHeldByRegistry(fact.fact_key) ? (
                          <p className="mt-1 text-xs text-brand-navy/70">
                            Le registre ne tient pas ce champ : la valeur est écrite sur la fiche
                            dès l’acceptation, et la collecte peut la réécrire.
                          </p>
                        ) : lotAttachment ? (
                          <p className="mt-1 text-xs text-brand-navy/70">
                            {factClaimLotAttachmentHolds(lotAttachment)
                              ? "La valeur sera affichée sur la fiche et protégée contre la collecte, sauf si une autre pièce la contredit."
                              : "La décision sera enregistrée, mais la valeur ne sera pas affichée sur la fiche."}
                          </p>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                  <div className="flex shrink-0 flex-wrap gap-2 lg:max-w-sm">
                    <button
                      type="button"
                      className="admin-button-primary inline-flex items-center gap-2"
                      disabled={review.isPending || !canAccept}
                      onClick={() =>
                        review.mutate({
                          factId: fact.id,
                          decision: "accepted",
                          notes: null,
                          ...(requiresRights
                            ? {
                                redactionConfirmed: redactionCheck.confirmed,
                                redactionVerifiedBy: redactionCheck.by.trim(),
                              }
                            : {}),
                          ...(registryFact && lotAttachment ? { lotAttachment } : {}),
                          ...(fact.reply_preview?.namesPerson
                            ? { namedPersonConfirmed: namedPersonConfirmed[fact.id] === true }
                            : {}),
                        })
                      }
                    >
                      <CheckCircle className="size-4" />{" "}
                      {/* Une pièce ou une photo acceptée est copiée dans le bucket privé
                          (`stageApprovedEvidencePublication`) et jamais diffusée (politique
                          2026-11-29.1) : la fiche des abonnés mentionne une pièce sans fichier. Une
                          autre information est acceptée puis décidée au registre des pièces, au
                          nom de l'administrateur : la projection l'écrit et la tient. */}
                      {requiresRights
                        ? "Accepter la pièce (jamais diffusée)"
                        : "Accepter et mettre à jour la fiche"}
                    </button>
                    <button
                      type="button"
                      className="admin-button-secondary inline-flex items-center gap-2"
                      disabled={review.isPending}
                      onClick={() =>
                        review.mutate({
                          factId: fact.id,
                          decision: "rejected",
                          notes: rejectNotes[fact.id]?.trim() || null,
                        })
                      }
                    >
                      <XCircle className="size-4" /> Rejeter
                    </button>
                    <label className="block w-full basis-full text-xs text-brand-navy/70">
                      <span className="font-medium">Motif du rejet (facultatif)</span>
                      <input
                        type="text"
                        value={rejectNotes[fact.id] ?? ""}
                        onChange={(event) =>
                          setRejectNotes((previous) => ({
                            ...previous,
                            [fact.id]: event.target.value,
                          }))
                        }
                        placeholder="Ex. information déjà connue, source douteuse"
                        maxLength={1000}
                        className="mt-1 block w-full rounded-md border border-slate-300 bg-white px-2.5 py-2 text-sm text-brand-navy outline-none focus:border-gold-soft focus:ring-1 focus:ring-gold-soft"
                      />
                    </label>
                  </div>
                </div>
              </article>
            );
          })}
          <AdminPagination
            label="réponses et informations à contrôler"
            offset={page?.offset ?? 0}
            limit={page?.limit ?? ADMIN_PAGE_SIZE}
            total={page?.total ?? 0}
            shown={Math.max(facts.length, messages.length)}
            busy={query.isFetching}
            onOffsetChange={setOffset}
          />
        </div>
      ) : (
        <p className="p-5 text-sm text-ink-soft">Aucune information en attente de contrôle.</p>
      )}
    </section>
  );
}

function shortId(value: string): string {
  return value.slice(0, 8);
}

function rejectedEvidence(value: unknown): Array<{ filename: string; reason: string }> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return [];
  const attachments = (value as Record<string, unknown>).rejected_attachments;
  if (!Array.isArray(attachments)) return [];
  return attachments.filter(
    (item): item is { filename: string; reason: string } =>
      item &&
      typeof item === "object" &&
      typeof item.filename === "string" &&
      typeof item.reason === "string",
  );
}

function factLabel(key: string): string {
  return (
    {
      surface_m2: "Surface",
      land_surface_m2: "Terrain",
      rooms_count: "Pièces",
      occupancy_status: "Occupation",
      visit_information: "Visite",
      starting_price_eur: "Mise à prix",
      sale_date: "Date de vente",
      energy_diagnostics: "Diagnostics énergétiques",
      property_type: "Type de bien",
      address: "Adresse",
      document: "Document",
      photo: "Photo",
    }[key] ?? key
  );
}

/** États de l'analyse d'une pièce jointe ; un autre état reste affiché tel quel. */
const EXTRACTION_STATUS_LABELS: Record<string, string> = {
  queued: "en attente",
  processing: "en cours",
  completed: "terminée",
  needs_password: "protégée par un mot de passe",
  unsupported: "format non pris en charge",
  failed: "en échec",
};

function extractionStatusLabel(status: string | undefined): string {
  return status ? (EXTRACTION_STATUS_LABELS[status] ?? status) : "en attente";
}

function rightsStatusLabel(value: string | undefined): string {
  switch (value) {
    case "authorized":
      return "autorisés";
    case "restricted":
      return "restreints";
    case "unverified":
      return "à vérifier";
    default:
      return "à confirmer";
  }
}

function previewKindForAsset(asset: {
  mime_type?: unknown;
  original_filename?: unknown;
}): "pdf" | "image" | "text" | null {
  const mimeType = typeof asset.mime_type === "string" ? asset.mime_type.toLowerCase() : "";
  if (mimeType === "application/pdf") return "pdf";
  if (["image/jpeg", "image/png", "image/webp"].includes(mimeType)) return "image";
  if (mimeType === "text/plain") return "text";

  const filename =
    typeof asset.original_filename === "string" ? asset.original_filename.toLowerCase() : "";
  if (filename.endsWith(".pdf")) return "pdf";
  if ([".jpg", ".jpeg", ".png", ".webp"].some((extension) => filename.endsWith(extension))) {
    return "image";
  }
  if (filename.endsWith(".txt")) return "text";
  return null;
}

/**
 * Les règles d'extraction portent une valeur fixe, pas une probabilité : on dit comment le fait a
 * été lu. Seule l'IA déclare une confiance, présentée comme telle.
 */
function extractionLabel(method: string | null | undefined, confidence: unknown): string {
  if (method?.startsWith("semantic") || method?.startsWith("photo_semantic")) {
    return `Lu par l’IA · confiance déclarée par le modèle : ${formatShareAsPercent(Number(confidence))}`;
  }
  if (method?.startsWith("deterministic")) return "Extraction automatique par règles";
  return "Extraction automatique";
}

const PROCESSING_STATUS_LABELS: Record<string, string> = {
  queued: "en file d’attente",
  failed: "en échec après plusieurs tentatives",
  review: "à contrôler",
  ignored: "ignoré",
};

const PROCESSING_REASON_LABELS: Record<string, string> = {
  contact_opposed: "opposition enregistrée automatiquement",
  sender_mismatch: "expéditeur différent du contact sollicité",
  sender_authentication_failed: "authentification de l’expéditeur échouée",
  sender_authentication_unverified: "authentification de l’expéditeur non vérifiée",
  auto_reply: "réponse automatique (absence ou accusé de réception) : ignorée",
  wrong_recipient:
    "mauvais destinataire signalé : exclu du pilote automatique, validation manuelle seulement",
  possible_wrong_recipient: "possible mauvais destinataire : à lire avant tout nouvel envoi",
  possible_opposition:
    "possible demande de ne plus être contacté ou de retrait de la fiche : à lire avant toute relance, aucune opposition enregistrée ; un retrait se fait dans le mois (runbook)",
  sale_status_change:
    "PRIORITAIRE : la réponse annonce un report, une annulation, une radiation ou une vente amiable ; à vérifier et à corriger sur la fiche sans attendre, rien n’est publié automatiquement",
  text_in_own_message:
    "texte ajouté ou modifié dans notre message cité : informations proposées à la relecture, jamais publiées automatiquement",
  publication_wording:
    "demande de ne pas publier, ou mention de confidentialité ou de RGPD, dans le message : informations proposées à la relecture, jamais publiées automatiquement",
  unidentified_lot_review: "vente à plusieurs lots : lot non identifié dans la réponse",
  ambiguous_reply_review: "réponse ambiguë à relire",
  possible_prompt_injection:
    "consignes adressées à une IA repérées dans le message : aucune information extraite, à lire par un humain",
  case_closed: "dossier clos",
  case_closed_during_processing: "dossier clos pendant le traitement",
};

function isLotUnidentified(metadata: unknown): boolean {
  return (
    Boolean(metadata) &&
    typeof metadata === "object" &&
    !Array.isArray(metadata) &&
    (metadata as Record<string, unknown>).lot_unidentified === true
  );
}

/** État du traitement automatique d'une réponse : rien n'est montré quand il s'est terminé normalement. */
function ProcessingStatus({ processing }: { processing: Record<string, unknown> | null }) {
  const status = typeof processing?.status === "string" ? processing.status : null;
  if (!status || status === "completed") return null;
  const reason = typeof processing?.reason === "string" ? processing.reason : null;
  const lastError = typeof processing?.last_error === "string" ? processing.last_error : null;
  return (
    <p
      className={`mt-1 text-xs ${
        status === "failed" || reason === "sale_status_change"
          ? "font-medium text-red-800"
          : "text-ink-soft"
      }`}
    >
      Traitement automatique : {PROCESSING_STATUS_LABELS[status] ?? status}
      {reason ? ` (${PROCESSING_REASON_LABELS[reason] ?? reason})` : ""}
      {status === "failed" && lastError ? ` — ${lastError}` : ""}
    </p>
  );
}

function FactProvenance({ source }: { source: InformationAgentFactSource | undefined }) {
  if (!source) return null;
  const channel =
    source.channel === "portal"
      ? "Dépôt via le lien privé (identité non vérifiée)"
      : source.channel === "admin_manual_reply"
        ? "Réponse consignée par un administrateur (expéditeur non vérifié)"
        : "Réponse par e-mail";
  const received = source.receivedAt ? formatShortDateTime(source.receivedAt) : null;
  return (
    <p className="mt-1 text-xs text-ink-soft">
      Provenance : {channel}
      {source.fromEmail ? ` · ${source.fromEmail}` : ""}
      {received ? ` · reçue le ${received}` : ""}
      {source.senderMatchesRecipient === false
        ? source.channel === "portal"
          ? " · adresse déclarée différente du contact sollicité"
          : " · expéditeur différent du contact sollicité"
        : ""}
      {source.channel === TOKENLESS_REPLY_CHANNEL ? (
        <span className="mt-1 block font-medium text-warning">
          Réponse par e-mail sans référence du dossier : vérifiez qu’elle parle de cette vente.
        </span>
      ) : null}
    </p>
  );
}
