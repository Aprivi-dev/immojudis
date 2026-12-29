"use client";

import Link from "next/link";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type * as React from "react";
import { useId, useMemo, useState } from "react";
import { formatShortDate } from "@/lib/format/dates";
import { toast } from "@/lib/toast";
import { GateLoading, GateScreen } from "@/components/GateScreen";
import { PageShell } from "@/components/PageShell";
import { PointStrip } from "@/components/PointStrip";
import { SplitSection } from "@/components/SplitSection";
import { buttonClasses, Notice } from "@/components/ui/primitives";
import { FieldError } from "@/components/ui/field-error";
import { useTypingField } from "@/hooks/use-typing-field";
import { useAuth } from "@/hooks/use-auth";
import { getProfessionalStatus, isProfessionalAccount } from "@/lib/account";
import {
  PROFESSIONAL_ACCESS_REQUEST_HREF,
  PROFESSIONAL_WORKSPACE_HREF,
} from "@/lib/professional-access";
import {
  fetchPublicationRequestsClient,
  submitPublicationRequestClient,
  type PublicationRequestSummary,
} from "@/lib/publication-requests-client";
import { numericInputError } from "@/lib/parse-numeric-input";
import { userMessage } from "@/lib/user-messages";
import * as queryKeys from "@/lib/query-keys";
import { formatFileSize } from "@/lib/format-file-size";
import { PublicationStatusPill as StatusPill } from "@/components/PublicationStatusPill";
import { counted } from "@/lib/format/counted";
import type { PointGrid } from "@/lib/point-grid";
import { cn } from "@/lib/utils";

type PublishDraft = {
  title: string;
  location: string;
  startingPrice: string;
  hearingDate: string;
  court: string;
  description: string;
  strengths: string;
  cautions: string;
  anonymizeDocuments: boolean;
  selectedDocuments: string[];
  selectedPromotions: string[];
  fileCount: number;
};

const INITIAL_DRAFT: PublishDraft = {
  title: "",
  location: "",
  startingPrice: "",
  hearingDate: "",
  court: "",
  description: "",
  strengths: "",
  cautions: "",
  anonymizeDocuments: true,
  selectedDocuments: [],
  // Aucune option n'est cochée d'office: chacune est une demande adressée à l'équipe.
  selectedPromotions: [],
  fileCount: 0,
};

const CHECKBOX = "size-5 shrink-0 accent-[var(--gold)]";
/** Un point : un pour cent. */
const COMPLETION_GRID: PointGrid = { rows: 5, size: 14, gap: 6 };

const DOCUMENT_TYPES = [
  "Cahier des conditions de vente",
  "Procès-verbal descriptif",
  "Diagnostics techniques",
  "Photos du bien",
  "Plans ou annexes",
] as const;

const PROMOTION_OPTIONS = [
  {
    id: "featured",
    label: "Demander une mise en avant éditoriale (sélections et contenus Immojudis)",
    desc: "L'équipe étudie une présentation dans les sélections et contenus éditoriaux d'Immojudis. Cette option n'a aucun effet sur l'ordre des résultats de recherche : le classement ne dépend d'aucune rémunération ni demande. Si une contrepartie est convenue, le contenu concerné est signalé comme publicité.",
  },
  {
    id: "seo",
    label: "Demander une préparation SEO",
    desc: "L'équipe peut préparer les éléments de visibilité après validation du dossier.",
  },
  {
    id: "partners",
    label: "Demander un relais partenaire",
    desc: "Une diffusion externe éventuelle reste soumise à une validation séparée.",
  },
] as const;

export function PublishPage() {
  const { user, profile, loading } = useAuth();
  const [draft, setDraft] = useState<PublishDraft>(INITIAL_DRAFT);
  const [files, setFiles] = useState<File[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const queryClient = useQueryClient();

  const isProfessional = isProfessionalAccount(user, profile);
  const professionalStatus = getProfessionalStatus(profile);

  const { data: recentRequestsData, isLoading: requestsLoading } = useQuery({
    queryKey: queryKeys.publicationRequests(user?.id),
    enabled: Boolean(user?.id && isProfessional),
    queryFn: () => fetchPublicationRequestsClient(1),
  });
  const recentRequests = recentRequestsData?.requests ?? [];

  const completion = useMemo(() => {
    const checks = [
      draft.title.trim(),
      draft.location.trim(),
      draft.startingPrice.trim(),
      draft.hearingDate.trim(),
      draft.court.trim(),
      draft.description.trim(),
      draft.selectedDocuments.length > 0 ? "documents" : "",
      draft.fileCount > 0 ? "files" : "",
    ];

    return Math.round((checks.filter(Boolean).length / checks.length) * 100);
  }, [draft]);

  const startingPriceError = numericInputError(draft.startingPrice, "amount");
  const startingPriceErrorId = useId();
  const { typing, track } = useTypingField<"startingPrice">();
  const shownPriceError = typing ? null : startingPriceError;

  const updateDraft = <K extends keyof PublishDraft>(key: K, value: PublishDraft[K]) => {
    setDraft((current) => ({ ...current, [key]: value }));
  };

  const toggleDocument = (name: string) => {
    setDraft((current) => ({
      ...current,
      selectedDocuments: current.selectedDocuments.includes(name)
        ? current.selectedDocuments.filter((item) => item !== name)
        : [...current.selectedDocuments, name],
    }));
  };

  const togglePromotion = (id: string) => {
    setDraft((current) => ({
      ...current,
      selectedPromotions: current.selectedPromotions.includes(id)
        ? current.selectedPromotions.filter((item) => item !== id)
        : [...current.selectedPromotions, id],
    }));
  };

  const handleFilesChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const nextFiles = Array.from(event.currentTarget.files ?? []);
    setFiles(nextFiles);
    updateDraft("fileCount", nextFiles.length);
  };

  const submitRequest = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();

    if (!user || !isProfessional) {
      toast.error("Seuls les comptes professionnels peuvent demander une publication.");
      return;
    }

    if (!user.email?.trim()) {
      toast.error("Une adresse email est obligatoire avant tout dépôt.");
      return;
    }

    if (!draft.title.trim() || !draft.location.trim() || !draft.description.trim()) {
      toast.error("Ajoutez au minimum un titre, une localisation et une description.");
      return;
    }

    if (startingPriceError) {
      toast.error(`Mise à prix : ${startingPriceError}`);
      return;
    }

    if (!draft.selectedDocuments.length && !files.length) {
      toast.error("Ajoutez au moins un type de document ou une pièce transmise.");
      return;
    }

    setSubmitting(true);

    try {
      await submitPublicationRequestClient({
        title: draft.title.trim(),
        location: draft.location.trim(),
        startingPrice: draft.startingPrice,
        hearingDate: draft.hearingDate,
        court: draft.court.trim(),
        description: draft.description.trim(),
        strengths: draft.strengths.trim(),
        cautions: draft.cautions.trim(),
        anonymizeDocuments: draft.anonymizeDocuments,
        documentTypes: draft.selectedDocuments,
        promotionOptions: draft.selectedPromotions,
        files,
      });

      await queryClient.invalidateQueries({ queryKey: queryKeys.publicationRequestsAll() });
      toast.success("Demande envoyée. Elle attend maintenant la validation de l'équipe Immojudis.");
      setDraft(INITIAL_DRAFT);
      setFiles([]);
    } catch (error) {
      toast.error(userMessage(error, "Impossible d'enregistrer la demande de publication."));
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) {
    return <GateLoading>Vérification de l'accès pro...</GateLoading>;
  }

  if (!isProfessional) {
    // La page est derrière `AuthGate` : la personne est connectée. `/login?mode=professional`
    // l'aurait renvoyée ici aussitôt (boucle) : la demande d'accès passe par le contact.
    return (
      <GateScreen
        note="Accès professionnel"
        title="La publication d'annonce est réservée aux comptes pro."
        description="Les comptes Découverte conservent l'accès au catalogue et les comptes Analyse aux outils de suivi. Pour référencer une vente, créez un compte professionnel avocat, notaire, commissaire de justice ou tribunal."
      >
        <Link
          href={PROFESSIONAL_ACCESS_REQUEST_HREF}
          className={buttonClasses({ variant: "primary", size: "lg" })}
        >
          Demander un accès pro
        </Link>
      </GateScreen>
    );
  }

  return (
    <PageShell
      title="Transmettre une annonce complète pour validation Immojudis."
      description="Votre demande et ses pièces sont enregistrées en attente de validation. L'équipe Immojudis les vérifie, peut les compléter, puis valide la mise en ligne."
    >
      <div className="grid items-end gap-x-20 gap-y-6 border-t-2 border-brand-navy pt-7 pb-12 lg:grid-cols-[1fr_1.25fr] lg:pb-16">
        <div>
          <p className="font-semibold">Préparation</p>
          <p className="figure mt-1 text-[clamp(72px,8vw,128px)] leading-[0.9]">{completion}%</p>
        </div>
        <div>
          <div
            role="progressbar"
            aria-label="Préparation de la demande"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={completion}
          >
            <PointStrip
              segments={[
                { points: completion, className: "text-(--gold)" },
                { points: 100 - completion, hollow: true },
              ]}
              grid={COMPLETION_GRID}
              className="h-auto max-w-full"
            />
          </div>
          <p className="mt-5 max-w-xl leading-relaxed text-ink-soft">
            Statut pro : {professionalStatusLabel(professionalStatus)}. La publication reste soumise
            à validation interne avant diffusion.
          </p>
        </div>
      </div>

      <form onSubmit={submitRequest}>
        {!user?.email?.trim() ? (
          <Notice tone="warning" role="alert" className="mb-10">
            Une adresse email confirmée est obligatoire avant tout dépôt. Ajoutez-la à votre compte
            puis revenez ici pour envoyer la demande.
          </Notice>
        ) : null}
        <SplitSection id="publish-facts" title="Informations de l'annonce">
          <p className="text-lg">Les éléments qui structurent la lecture investisseur.</p>

          <div className="mt-8 grid gap-x-10 gap-y-8 md:grid-cols-2">
            <Field label="Titre de l'annonce">
              <input
                value={draft.title}
                onChange={(event) => updateDraft("title", event.target.value)}
                className="field-line"
                placeholder="Appartement T3 avec terrasse..."
              />
            </Field>
            <Field label="Adresse ou secteur">
              <input
                value={draft.location}
                onChange={(event) => updateDraft("location", event.target.value)}
                className="field-line"
                placeholder="Bordeaux, département 33"
              />
            </Field>
            <div className="grid content-start gap-2">
              <Field label="Mise à prix">
                <input
                  value={draft.startingPrice}
                  onChange={(event) => updateDraft("startingPrice", event.target.value)}
                  {...track("startingPrice")}
                  aria-invalid={shownPriceError ? true : undefined}
                  aria-describedby={shownPriceError ? startingPriceErrorId : undefined}
                  className="field-line"
                  inputMode="decimal"
                  placeholder="340000"
                />
              </Field>
              <FieldError id={startingPriceErrorId} message={shownPriceError} />
            </div>
            <Field label="Date de vente">
              <input
                value={draft.hearingDate}
                onChange={(event) => updateDraft("hearingDate", event.target.value)}
                className="field-line"
                type="date"
              />
            </Field>
            <Field label="Tribunal">
              <input
                value={draft.court}
                onChange={(event) => updateDraft("court", event.target.value)}
                className="field-line"
                placeholder="TJ Bordeaux"
              />
            </Field>
            <Field label="Pièces transmises">
              <label
                className={buttonClasses({
                  className:
                    "mt-1 cursor-pointer justify-self-start focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-gold-soft",
                })}
              >
                <span>{files.length > 0 ? counted(files.length, "fichier") : "Ajouter"}</span>
                <input
                  type="file"
                  accept="image/*,application/pdf"
                  multiple
                  className="sr-only"
                  onChange={handleFilesChange}
                />
              </label>
            </Field>
          </div>

          {files.length ? (
            <div className="mt-8">
              <p className="text-sm font-semibold">Fichiers prêts à envoyer</p>
              <ul className="mt-2 divide-y divide-rule border-y border-rule">
                {files.map((file) => (
                  <li
                    key={`${file.name}-${file.size}`}
                    className="flex items-center justify-between gap-6 py-2.5"
                  >
                    <span className="truncate">{file.name}</span>
                    <span className="shrink-0 text-ink-soft">{formatFileSize(file.size)}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          <div className="mt-9 grid gap-9">
            <Field label="Description détaillée">
              <textarea
                value={draft.description}
                onChange={(event) => updateDraft("description", event.target.value)}
                className="field-line min-h-32 py-2"
                placeholder="Décrire le bien, son contexte, les surfaces, annexes et conditions de visite."
              />
            </Field>
            <div className="grid gap-x-10 gap-y-9 md:grid-cols-2">
              <Field label="Atouts à mettre en avant">
                <textarea
                  value={draft.strengths}
                  onChange={(event) => updateDraft("strengths", event.target.value)}
                  className="field-line min-h-28 py-2"
                  placeholder="Terrasse, cave, stationnement, emplacement..."
                />
              </Field>
              <Field label="Points à contextualiser">
                <textarea
                  value={draft.cautions}
                  onChange={(event) => updateDraft("cautions", event.target.value)}
                  className="field-line min-h-28 py-2"
                  placeholder="Occupation, travaux, servitude, diagnostics..."
                />
              </Field>
            </div>
          </div>
        </SplitSection>

        <SplitSection id="publish-documents" title="Documents et confidentialité">
          <p className="text-lg">
            Les pièces sont conservées dans un espace privé avant validation.
          </p>

          <ul className="mt-7 grid gap-x-10 border-b border-rule sm:grid-cols-2">
            {DOCUMENT_TYPES.map((name) => (
              <li key={name} className="border-t border-rule">
                <label className="flex min-h-13 cursor-pointer items-center gap-3 py-2">
                  <input
                    type="checkbox"
                    checked={draft.selectedDocuments.includes(name)}
                    onChange={() => toggleDocument(name)}
                    className={CHECKBOX}
                  />
                  <span>{name}</span>
                </label>
              </li>
            ))}
          </ul>

          <label className="mt-8 flex cursor-pointer items-start gap-3">
            <input
              type="checkbox"
              checked={draft.anonymizeDocuments}
              onChange={(event) => updateDraft("anonymizeDocuments", event.target.checked)}
              className={cn(CHECKBOX, "mt-0.5")}
            />
            <span>
              <span className="block font-semibold">Demander l'anonymisation avant diffusion</span>
              <span className="mt-1 block leading-relaxed text-ink-soft">
                Les pièces restent privées. Cette demande sera traitée lors de la validation ; la
                diffusion publique ne doit conserver que les éléments utiles à l'investisseur.
              </span>
            </span>
          </label>
        </SplitSection>

        <SplitSection id="publish-promotion" title="Promotion">
          <p className="text-lg">Choisir comment donner de la visibilité au dossier.</p>
          <ul className="mt-7 divide-y divide-rule border-y border-rule">
            {PROMOTION_OPTIONS.map((option) => (
              <li key={option.id}>
                <label className="flex cursor-pointer items-start gap-3 py-4">
                  <input
                    type="checkbox"
                    checked={draft.selectedPromotions.includes(option.id)}
                    onChange={() => togglePromotion(option.id)}
                    className={cn(CHECKBOX, "mt-0.5")}
                  />
                  <span>
                    <span className="block font-semibold">{option.label}</span>
                    <span className="mt-1 block leading-relaxed text-ink-soft">{option.desc}</span>
                  </span>
                </label>
              </li>
            ))}
          </ul>
        </SplitSection>

        <SplitSection id="publish-send" title="Envoyer à la validation">
          <p className="text-lg leading-relaxed">
            L'équipe Immojudis reçoit la demande et les fichiers associés, et les contrôle avant
            toute publication.
          </p>
          <div className="mt-7 flex flex-wrap gap-3">
            <button
              type="submit"
              disabled={submitting || !user?.email?.trim()}
              className={buttonClasses({ variant: "primary", size: "lg" })}
            >
              {submitting ? "Envoi en cours" : "Envoyer pour validation"}
            </button>
            <Link href={PROFESSIONAL_WORKSPACE_HREF} className={buttonClasses({ size: "lg" })}>
              Ouvrir mon espace pro
            </Link>
          </div>
        </SplitSection>
      </form>

      <SplitSection id="publish-recent-title" title="Mes demandes">
        {recentRequests.length ? (
          <ul className="divide-y divide-rule border-y border-rule">
            {recentRequests.map((request) => (
              <PublicationRequestLine key={request.id} request={request} />
            ))}
          </ul>
        ) : requestsLoading ? (
          <p role="status" className="text-ink-soft">
            Chargement…
          </p>
        ) : (
          <p className="text-ink-soft">Aucune demande encore transmise depuis ce compte.</p>
        )}
      </SplitSection>
    </PageShell>
  );
}

function PublicationRequestLine({ request }: { request: PublicationRequestSummary }) {
  return (
    <li className="py-5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
        <p className="title-row">{request.title}</p>
        <StatusPill status={request.status} />
      </div>
      <p className="mt-1.5 text-ink-soft">{request.location ?? "Localisation à préciser"}</p>
      <p className="mt-1 flex flex-wrap gap-x-5 text-ink-soft">
        <span>{counted(request.documentCount, "fichier")}</span>
        <span>{formatShortDate(request.createdAt)}</span>
      </p>
      {request.publishedUrl ? (
        <Link href={request.publishedUrl} className="text-action">
          Voir la vente publiée
        </Link>
      ) : null}
    </li>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="grid content-start">
      <span className="text-sm font-semibold">{label}</span>
      {children}
    </label>
  );
}

function professionalStatusLabel(status: ReturnType<typeof getProfessionalStatus>) {
  if (status === "approved") return "validé";
  if (status === "rejected") return "refusé";
  if (status === "pending") return "en cours de revue";
  return "professionnel";
}
