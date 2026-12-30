"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import type * as React from "react";
import { useId, useState } from "react";
import { toast } from "@/lib/toast";
import { GateLoading, GateScreen } from "@/components/GateScreen";
import { PageShell } from "@/components/PageShell";
import { SplitSection } from "@/components/SplitSection";
import { buttonClasses, Notice } from "@/components/ui/primitives";
import { FieldError } from "@/components/ui/field-error";
import { useTypingField } from "@/hooks/use-typing-field";
import { useAuth } from "@/hooks/use-auth";
import { isProfessionalAccount } from "@/lib/account";
import {
  PROFESSIONAL_ACCESS_REQUEST_HREF,
  PROFESSIONAL_ONLY_GATE,
  PROFESSIONAL_WORKSPACE_HREF,
} from "@/lib/professional-access";
import { submitPublicationRequestClient } from "@/lib/publication-requests-client";
import { numericInputError } from "@/lib/parse-numeric-input";
import { PROMOTION_OPTIONS } from "@/lib/publication-promotion-options";
import { userMessage } from "@/lib/user-messages";
import * as queryKeys from "@/lib/query-keys";
import { formatFileSize } from "@/lib/format-file-size";
import { counted } from "@/lib/format/counted";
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
};

const CHECKBOX = "size-5 shrink-0 accent-[var(--gold)]";

const DOCUMENT_TYPES = [
  "Cahier des conditions de vente",
  "Procès-verbal descriptif",
  "Diagnostics techniques",
  "Photos du bien",
  "Plans ou annexes",
] as const;

type CheckedField =
  | "title"
  | "location"
  | "description"
  | "startingPrice"
  | "hearingDate"
  | "documents";

/** Ce qui manque à une demande ou ne se lit pas, dans l'ordre du formulaire. */
function missingFields(
  draft: PublishDraft,
  fileCount: number,
  startingPriceError: string | null,
  hearingDateIncomplete: boolean,
): Partial<Record<CheckedField, string>> {
  return {
    ...(draft.title.trim() ? {} : { title: "Donnez un titre à l’annonce." }),
    ...(draft.location.trim() ? {} : { location: "Indiquez une adresse ou un secteur." }),
    ...(startingPriceError ? { startingPrice: startingPriceError } : {}),
    ...(hearingDateIncomplete ? { hearingDate: "Date incomplète : jour, mois et année." } : {}),
    ...(draft.description.trim() ? {} : { description: "Décrivez le bien." }),
    ...(draft.selectedDocuments.length || fileCount
      ? {}
      : { documents: "Cochez au moins un type de document, ou joignez une pièce." }),
  };
}

export function PublishPage() {
  const { user, profile, loading } = useAuth();
  const [draft, setDraft] = useState<PublishDraft>(INITIAL_DRAFT);
  const [files, setFiles] = useState<File[]>([]);
  /** Une date à moitié saisie laisse `value` vide : seul le navigateur le sait. */
  const [hearingDateIncomplete, setHearingDateIncomplete] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const queryClient = useQueryClient();
  const router = useRouter();

  const isProfessional = isProfessionalAccount(user, profile);
  const startingPriceError = numericInputError(draft.startingPrice, "amount");
  const formId = useId();
  const { typing, track } = useTypingField<"startingPrice">();
  /** Un envoi a été refusé : ce qui manque se lit sous chaque champ, jusqu'à ce qu'il soit rempli. */
  const [refused, setRefused] = useState(false);
  const missingWith = (dateIncomplete: boolean) =>
    missingFields(draft, files.length, startingPriceError, dateIncomplete);
  const missing = missingWith(hearingDateIncomplete);
  const shownErrors = refused ? missing : { startingPrice: missing.startingPrice };
  const errorId = (field: CheckedField) => `${formId}-${field}-error`;
  const errorOf = (field: CheckedField) =>
    (field === "startingPrice" && typing ? null : shownErrors[field]) ?? null;
  const fieldA11y = (field: CheckedField) => ({
    "aria-invalid": errorOf(field) ? true : undefined,
    "aria-describedby": errorOf(field) ? errorId(field) : undefined,
  });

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
    setFiles(Array.from(event.currentTarget.files ?? []));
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

    // Envoi avec Entrée depuis le champ : la date n'a pas été relue à sa sortie.
    const dateIncomplete =
      event.currentTarget.querySelector<HTMLInputElement>('[data-field="hearingDate"]')?.validity
        .badInput ?? false;
    setHearingDateIncomplete(dateIncomplete);
    const [firstMissing] = Object.keys(missingWith(dateIncomplete));
    if (firstMissing) {
      setRefused(true);
      event.currentTarget.querySelector<HTMLElement>(`[data-field="${firstMissing}"]`)?.focus();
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
      // L'envoi reste bloqué jusqu'au changement de page : un second clic créerait une demande en double.
      router.push(PROFESSIONAL_WORKSPACE_HREF);
    } catch (error) {
      toast.error(userMessage(error, "Impossible d'enregistrer la demande de publication."));
      setSubmitting(false);
    }
  };

  if (loading) {
    return <GateLoading>Vérification de l'accès pro…</GateLoading>;
  }

  if (!isProfessional) {
    // La page est derrière `AuthGate` : la personne est connectée. `/login?mode=professional`
    // l'aurait renvoyée ici aussitôt (boucle) : la demande d'accès passe par le contact.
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

  return (
    <PageShell title="Déposer une annonce">
      <form onSubmit={submitRequest} noValidate>
        {!user?.email?.trim() ? (
          <Notice tone="warning" role="alert" className="mb-10">
            Une adresse email confirmée est obligatoire avant tout dépôt. Ajoutez-la à votre compte
            puis revenez ici pour envoyer la demande.
          </Notice>
        ) : null}
        <SplitSection id="publish-facts" title="Informations de l'annonce">
          <div className="grid gap-x-10 gap-y-8 md:grid-cols-2">
            <div className="grid content-start gap-2">
              <Field label="Titre de l'annonce" required>
                <input
                  data-field="title"
                  required
                  {...fieldA11y("title")}
                  value={draft.title}
                  onChange={(event) => updateDraft("title", event.target.value)}
                  className="field-line"
                  placeholder="Appartement T3 avec terrasse"
                />
              </Field>
              <FieldError id={errorId("title")} message={errorOf("title")} />
            </div>
            <div className="grid content-start gap-2">
              <Field label="Adresse ou secteur" required>
                <input
                  data-field="location"
                  required
                  {...fieldA11y("location")}
                  value={draft.location}
                  onChange={(event) => updateDraft("location", event.target.value)}
                  className="field-line"
                  placeholder="Bordeaux, département 33"
                />
              </Field>
              <FieldError id={errorId("location")} message={errorOf("location")} />
            </div>
            <div className="grid content-start gap-2">
              <Field label="Mise à prix">
                <input
                  value={draft.startingPrice}
                  onChange={(event) => updateDraft("startingPrice", event.target.value)}
                  {...track("startingPrice")}
                  data-field="startingPrice"
                  {...fieldA11y("startingPrice")}
                  className="field-line"
                  inputMode="decimal"
                  placeholder="340000"
                />
              </Field>
              <FieldError id={errorId("startingPrice")} message={errorOf("startingPrice")} />
            </div>
            <div>
              <Field label="Date de vente">
                <input
                  value={draft.hearingDate}
                  onChange={(event) => updateDraft("hearingDate", event.target.value)}
                  onBlur={(event) => setHearingDateIncomplete(event.target.validity.badInput)}
                  data-field="hearingDate"
                  {...fieldA11y("hearingDate")}
                  className="field-line"
                  type="date"
                />
              </Field>
              <FieldError id={errorId("hearingDate")} message={errorOf("hearingDate")} />
            </div>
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
            <div className="grid gap-2">
              <Field label="Description détaillée" required>
                <textarea
                  data-field="description"
                  required
                  {...fieldA11y("description")}
                  value={draft.description}
                  onChange={(event) => updateDraft("description", event.target.value)}
                  className="field-line min-h-32 py-2"
                  placeholder="Décrire le bien, son contexte, les surfaces, annexes et conditions de visite."
                />
              </Field>
              <FieldError id={errorId("description")} message={errorOf("description")} />
            </div>
            <div className="grid gap-x-10 gap-y-9 md:grid-cols-2">
              <Field label="Atouts à mettre en avant">
                <textarea
                  value={draft.strengths}
                  onChange={(event) => updateDraft("strengths", event.target.value)}
                  className="field-line min-h-28 py-2"
                  placeholder="Terrasse, cave, stationnement, emplacement..."
                />
              </Field>
              <Field label="Points à signaler">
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
          <p id={`${formId}-documents-label`} className="text-lg">
            Cochez les documents de votre dossier.
          </p>
          <div className="mt-2">
            <FieldError id={errorId("documents")} message={errorOf("documents")} />
          </div>

          <ul
            aria-labelledby={`${formId}-documents-label`}
            className="mt-5 grid gap-x-10 border-b border-rule sm:grid-cols-2"
          >
            {DOCUMENT_TYPES.map((name, index) => (
              <li key={name} className="border-t border-rule">
                <label className="flex min-h-13 cursor-pointer items-center gap-3 py-2">
                  <input
                    type="checkbox"
                    data-field={index === 0 ? "documents" : undefined}
                    {...fieldA11y("documents")}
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
                Vos pièces restent dans un espace privé. L'anonymisation se fait pendant la
                validation.
              </span>
            </span>
          </label>
        </SplitSection>

        <SplitSection id="publish-promotion" title="Visibilité (facultatif)">
          <ul className="divide-y divide-rule border-y border-rule">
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
            Votre demande et ses pièces sont enregistrées en attente de validation. L'équipe
            Immojudis les vérifie, peut les compléter, puis valide la mise en ligne.
          </p>
          <div className="mt-7 flex flex-wrap gap-3">
            <button
              type="submit"
              disabled={submitting || !user?.email?.trim()}
              className={buttonClasses({ variant: "primary", size: "lg" })}
            >
              {submitting ? "Envoi…" : "Envoyer pour validation"}
            </button>
            <Link href={PROFESSIONAL_WORKSPACE_HREF} className={buttonClasses({ size: "lg" })}>
              Voir mes publications
            </Link>
          </div>
        </SplitSection>
      </form>
    </PageShell>
  );
}

function Field({
  label,
  required = false,
  children,
}: {
  label: string;
  required?: boolean;
  children: React.ReactNode;
}) {
  return (
    <label className="grid content-start">
      <span className="text-sm font-semibold">
        {label}
        {required ? <span className="font-normal text-ink-soft"> (obligatoire)</span> : null}
      </span>
      {children}
    </label>
  );
}
