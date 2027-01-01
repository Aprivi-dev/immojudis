"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import X from "lucide-react/dist/esm/icons/x.js";
import {
  CONTRIBUTION_LIMITS,
  isContributionFieldName,
  validateContributionDraft,
  type ContributionFieldName,
} from "@/lib/information-agent-contribution-rules";
import { INFORMATION_AGENT_OPT_OUT_PATH } from "@/lib/information-agent-link-paths";
import { legalValue, publicLegalPublisher } from "@/lib/legal-documents";
import { PageShell } from "@/components/PageShell";
import { Button, buttonClasses, Notice } from "@/components/ui/primitives";
import { pathWithSearch } from "@/lib/navigation";
import {
  quickAnswersNote,
  quickQuestionKeys,
  type QuickAnswerValues,
} from "@/lib/information-agent-quick-answers";
import type { InformationAgentAskableQuestionKey } from "@/lib/information-agent-questions";
import {
  asksForDocuments,
  optionalReplyNotice,
} from "@/lib/information-agent/question-first-message";
import { QuickAnswers } from "@/components/information-agent/QuickAnswers";
import { userMessage } from "@/lib/user-messages";
import { apiFetch } from "@/lib/client-api-core";
import { supabase } from "@/integrations/supabase/client";

const TOKEN_PATTERN = /^[a-f0-9]{64}$/;
const MAX_EXTERNAL_LINKS = CONTRIBUTION_LIMITS.linksMax;

const MIME_BY_EXTENSION: Record<string, string> = {
  ".pdf": "application/pdf",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".heic": "image/heic",
  ".heif": "image/heif",
  ".txt": "text/plain",
};

const ACCEPTED_FILE_TYPES =
  ".pdf,.jpg,.jpeg,.png,.webp,.heic,.heif,.txt,application/pdf,image/jpeg,image/png,image/webp,image/heic,image/heif,text/plain";

type ContributionSession = {
  caseReference: string;
  saleReference: string;
  /** Questions de l'email, rappelées pour répondre sans revenir au message. */
  questions: string[];
  /** Questions à choix fermés (demande « question en tête ») ; vide : réponse libre. */
  quickQuestions: InformationAgentAskableQuestionKey[];
  /** Origine de l'adresse du destinataire, rappelée avec les choix fermés. */
  addressOrigin: string | null;
  /** Limites du dépôt : celles du serveur (`informationAgentContributionPage`). */
  maxFiles: number;
  maxFileBytes: number;
  maxSubmissionBytes: number;
  maxPortalBytes: number;
  maxPortalFiles: number;
  optOutPath: string | null;
};

type SelectedFile = {
  file: File;
  mimeType: string;
  key: string;
};

type UploadResult = {
  bucket: string;
  path: string;
  token: string;
  ticket: string;
  remainingBytes: number;
  remainingFiles: number;
};

type PortalQuota = {
  remainingBytes: number;
  remainingFiles: number;
};

type UploadedFile = {
  key: string;
  path: string;
  filename: string;
  mimeType: string;
  size: number;
  ticket: string;
};

type ContributionState = "reading" | "loading" | "ready" | "invalid" | "error" | "sent";

type FieldName = ContributionFieldName;

const INCOMPLETE_LINK_MESSAGE =
  "Ce lien semble incomplet. Rouvrez-le depuis l’email que vous avez reçu, ou répondez simplement à cet email.";
const UNAVAILABLE_MESSAGE = "Service momentanément indisponible.";
const EXPIRED_LINK_HINT = "Répondez simplement à l’email que vous avez reçu pour nous en informer.";
const OPT_OUT_PATH_PREFIX = `${INFORMATION_AGENT_OPT_OUT_PATH}?`;
const ERROR_ALERT_ID = "contribution-error";

// The token lives in sessionStorage (scoped to the tab, never sent in a URL or logged) so that a
// reload or a back navigation does not lose it once it has been removed from the address bar.
function tokenStorageKey(missionId: string): string {
  return `immojudis:contribution-token:${missionId}`;
}

function readStoredToken(missionId: string): string | null {
  try {
    const value = window.sessionStorage.getItem(tokenStorageKey(missionId));
    return value && TOKEN_PATTERN.test(value) ? value : null;
  } catch {
    return null;
  }
}

function storeToken(missionId: string, token: string): void {
  try {
    window.sessionStorage.setItem(tokenStorageKey(missionId), token);
  } catch {
    // Storage can be unavailable (private mode, blocked cookies): the token stays in memory.
  }
}

const submittedStorageKey = (missionId: string) => `immojudis:contribution-sent:${missionId}`;

/** Référence du dossier déjà transmis dans cet onglet : un rechargement le dit au lieu d'alarmer. */
function readSubmittedReference(missionId: string): string | null {
  try {
    return window.sessionStorage.getItem(submittedStorageKey(missionId));
  } catch {
    return null;
  }
}

function storeSubmittedReference(missionId: string, reference: string): void {
  try {
    window.sessionStorage.setItem(submittedStorageKey(missionId), reference);
  } catch {
    // Without storage, a reload shows the incomplete-link message as before.
  }
}

function clearStoredToken(missionId: string): void {
  try {
    window.sessionStorage.removeItem(tokenStorageKey(missionId));
  } catch {
    // Nothing to clear.
  }
}

class ContributionHttpError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** Champ que le serveur désigne comme fautif (400), pour le mettre en évidence. */
    readonly field: FieldName | null = null,
  ) {
    super(message);
    this.name = "ContributionHttpError";
  }
}

// The server answers 404 (unknown / expired link) or 410 (case closed) once it has checked the token.
function isLinkRejectedByServer(error: unknown): boolean {
  return error instanceof ContributionHttpError && (error.status === 404 || error.status === 410);
}

export function InformationAgentContributionForm({ missionId }: { missionId: string }) {
  const publisher = publicLegalPublisher();
  const initializedMission = useRef<string | null>(null);
  const requestVersion = useRef(0);
  const [state, setState] = useState<ContributionState>("reading");
  const [token, setToken] = useState<string | null>(null);
  const [session, setSession] = useState<ContributionSession | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [senderName, setSenderName] = useState("");
  const [senderEmail, setSenderEmail] = useState("");
  const [note, setNote] = useState("");
  const [quickAnswers, setQuickAnswers] = useState<QuickAnswerValues>({});
  const [linksText, setLinksText] = useState("");
  const [files, setFiles] = useState<SelectedFile[]>([]);
  const [authorizedToTransmit, setAuthorizedToTransmit] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [opposed, setOpposed] = useState(false);
  const [submissionId, setSubmissionId] = useState<string | null>(null);
  const [uploadedFiles, setUploadedFiles] = useState<UploadedFile[]>([]);
  const [portalQuota, setPortalQuota] = useState<PortalQuota | null>(null);
  const [errorField, setErrorField] = useState<FieldName | null>(null);
  const [errorNonce, setErrorNonce] = useState(0);
  const errorRef = useRef<HTMLDivElement | null>(null);
  const successTitleRef = useRef<HTMLHeadingElement | null>(null);

  const loadSession = useCallback(
    (activeToken: string, version: number) => {
      setState("loading");
      setError(null);
      void postJson<ContributionSession>(
        `/api/information-agent/contributions/${encodeURIComponent(missionId)}`,
        { token: activeToken },
      )
        .then((data) => {
          if (version !== requestVersion.current) return;
          setSession({
            caseReference: data.caseReference,
            saleReference: data.saleReference,
            questions: Array.isArray(data.questions)
              ? data.questions.filter((item): item is string => typeof item === "string")
              : [],
            quickQuestions: quickQuestionKeys(data.quickQuestions),
            addressOrigin: typeof data.addressOrigin === "string" ? data.addressOrigin : null,
            maxFiles: data.maxFiles,
            maxFileBytes: data.maxFileBytes,
            maxSubmissionBytes: data.maxSubmissionBytes,
            maxPortalBytes: data.maxPortalBytes,
            maxPortalFiles: data.maxPortalFiles,
            optOutPath: safeOptOutPath(data.optOutPath),
          });
          setState("ready");
        })
        .catch((cause: unknown) => {
          if (version !== requestVersion.current) return;
          if (isLinkRejectedByServer(cause)) {
            // Expiry confirmed by the server: the stored token is useless, forget it.
            clearStoredToken(missionId);
            setToken(null);
            setState("invalid");
            setError(
              `${errorMessage(cause, "Ce lien de dépôt n’est plus valide.")} ${EXPIRED_LINK_HINT}`,
            );
            return;
          }
          setState("error");
          setError(UNAVAILABLE_MESSAGE);
        });
    },
    [missionId],
  );

  useEffect(() => {
    if (initializedMission.current === missionId) return;
    initializedMission.current = missionId;
    const version = ++requestVersion.current;
    const fragment = window.location.hash.slice(1);

    // The token is read from the address fragment, which is removed before any network request so
    // it cannot remain in browser history or referrers. A copy is kept in sessionStorage (this tab
    // only, see storeToken) so that a reload does not lose it; it is erased once the link is
    // rejected, the contribution is sent or the contributor leaves through the opposition link.
    window.history.replaceState(
      window.history.state,
      "",
      `${window.location.pathname}${window.location.search}`,
    );

    setToken(null);
    setSession(null);
    setError(null);
    setStatus(null);
    setSubmitted(false);
    setSubmissionId(null);
    setUploadedFiles([]);
    setPortalQuota(null);
    setFiles([]);

    // A reload, a back navigation or a reopened tab no longer carries the fragment: fall back to
    // the token kept for this tab.
    const activeToken = TOKEN_PATTERN.test(fragment) ? fragment : readStoredToken(missionId);
    const sentReference = activeToken ? null : readSubmittedReference(missionId);
    if (sentReference) {
      setState("sent");
      setStatus(`Votre réponse au dossier ${sentReference} a déjà été transmise.`);
      return;
    }
    if (!activeToken) {
      setState("invalid");
      setError(INCOMPLETE_LINK_MESSAGE);
      return;
    }

    storeToken(missionId, activeToken);
    setToken(activeToken);
    loadSession(activeToken, version);
  }, [missionId, loadSession]);

  useEffect(() => {
    if (errorNonce === 0) return;
    const alert = errorRef.current;
    if (!alert) return;
    if (typeof alert.scrollIntoView === "function") alert.scrollIntoView({ block: "center" });
    alert.focus({ preventScroll: true });
  }, [errorNonce]);

  useEffect(() => {
    if (!submitted) return;
    window.scrollTo({ top: 0 });
    successTitleRef.current?.focus({ preventScroll: true });
  }, [submitted]);

  const retryLoad = () => {
    if (!token) return;
    loadSession(token, ++requestVersion.current);
  };

  // Reports a validation error next to a focus move to the alert, so that it is announced and
  // visible even though the submit button sits far below it.
  const fail = (message: string, field: FieldName | null = null) => {
    setError(message);
    setErrorField(field);
    setErrorNonce((value) => value + 1);
  };

  // A changed answer is a new submission (new id), but files already sent stay sent: they are
  // tracked by their own key, and sending them again would reserve capacity a second time.
  const resetSubmissionProgress = () => {
    setSubmissionId(null);
  };

  const addFiles = (incoming: File[]) => {
    if (!session) return;
    setError(null);
    const normalized = incoming.map((file) => ({
      file,
      mimeType: mimeTypeForFile(file),
      key: crypto.randomUUID(),
    }));
    const invalidName = normalized.find((item) => item.file.name.length > 180);
    if (invalidName) {
      fail(`Le nom du fichier ${invalidName.file.name} dépasse 180 caractères.`, "files");
      return;
    }
    const emptyFile = normalized.find((item) => item.file.size === 0);
    if (emptyFile) {
      fail(`Le fichier ${emptyFile.file.name} est vide.`, "files");
      return;
    }
    const invalidType = normalized.find((item) => !isAllowedMimeType(item.mimeType));
    if (invalidType) {
      fail(
        `Format non pris en charge : ${invalidType.file.name}. Enregistrez le document en PDF (Word, Excel et archives ne sont pas acceptés), puis joignez-le de nouveau.`,
        "files",
      );
      return;
    }
    const tooLarge = normalized.find((item) => item.file.size > session.maxFileBytes);
    if (tooLarge) {
      fail(
        `Le fichier ${tooLarge.file.name} dépasse la limite de ${formatLimit(session.maxFileBytes)}.`,
        "files",
      );
      return;
    }
    if (files.length + normalized.length > session.maxFiles) {
      fail(`Vous pouvez joindre au maximum ${session.maxFiles} fichiers.`, "files");
      return;
    }
    const totalBytes = [...files, ...normalized].reduce((total, item) => total + item.file.size, 0);
    if (totalBytes > session.maxSubmissionBytes) {
      fail(
        `Le dépôt dépasse la limite totale de ${formatLimit(session.maxSubmissionBytes)}.`,
        "files",
      );
      return;
    }
    resetSubmissionProgress();
    setFiles((current) => [...current, ...normalized]);
  };

  const removeFile = (key: string) => {
    resetSubmissionProgress();
    setUploadedFiles((current) => current.filter((item) => item.key !== key));
    setFiles((current) => current.filter((item) => item.key !== key));
    setError(null);
  };

  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!token || !session || submitted || submitting) return;

    const cleanName = senderName.trim();
    const cleanEmail = senderEmail.trim();
    const cleanNote = quickAnswersNote(session.quickQuestions, quickAnswers, note.trim());
    const links = parseLinks(linksText);

    setError(null);
    setStatus(null);
    // Les contrôles du serveur, appliqués avant tout téléversement : un refus tardif aurait déjà
    // consommé le quota de pièces du dossier.
    const invalid = validateContributionDraft({
      senderName: cleanName,
      senderEmail: cleanEmail,
      note: cleanNote,
      links,
      fileCount: files.length,
      authorizedToTransmit,
    });
    if (invalid) {
      fail(invalid.message, invalid.field);
      return;
    }

    setSubmitting(true);
    try {
      const activeSubmissionId = submissionId ?? crypto.randomUUID();
      let completedUploads = uploadedFiles;
      if (!submissionId) setSubmissionId(activeSubmissionId);

      for (const [index, selected] of files.entries()) {
        if (completedUploads.some((uploaded) => uploaded.key === selected.key)) continue;
        setStatus(`Préparation de la pièce ${index + 1} sur ${files.length}…`);
        const prepared = await postJson<UploadResult>(
          `/api/information-agent/contributions/${encodeURIComponent(missionId)}/upload`,
          {
            token,
            filename: selected.file.name,
            mimeType: selected.mimeType,
            size: selected.file.size,
          },
        );
        setPortalQuota({
          remainingBytes: prepared.remainingBytes,
          remainingFiles: prepared.remainingFiles,
        });
        const { error: uploadError } = await supabase.storage
          .from(prepared.bucket)
          .uploadToSignedUrl(prepared.path, prepared.token, selected.file);
        if (uploadError) throw uploadError;
        const completedUpload: UploadedFile = {
          key: selected.key,
          path: prepared.path,
          filename: selected.file.name,
          mimeType: selected.mimeType,
          size: selected.file.size,
          ticket: prepared.ticket,
        };
        completedUploads = [...completedUploads, completedUpload];
        setUploadedFiles(completedUploads);
      }

      setStatus("Transmission de votre réponse…");
      const result = await postJson<{ ok: true; opposed?: boolean }>(
        `/api/information-agent/contributions/${encodeURIComponent(missionId)}/submit`,
        {
          token,
          submissionId: activeSubmissionId,
          senderName: cleanName,
          senderEmail: cleanEmail,
          note: cleanNote,
          externalLinks: links,
          authorizedToTransmit: true,
          files: completedUploads.map((file) => ({
            path: file.path,
            filename: file.filename,
            mimeType: file.mimeType,
            size: file.size,
            ticket: file.ticket,
          })),
        },
      );
      clearStoredToken(missionId);
      storeSubmittedReference(missionId, session.caseReference);
      setOpposed(result?.opposed === true);
      setSubmitted(true);
      setToken(null);
      setStatus(
        result?.opposed === true
          ? "Votre demande est enregistrée : Immojudis ne vous sollicitera plus."
          : "Votre réponse a bien été transmise.",
      );
      setFiles([]);
      setSubmissionId(null);
      setUploadedFiles([]);
      setNote("");
      setLinksText("");
    } catch (cause: unknown) {
      if (isLinkRejectedByServer(cause)) clearStoredToken(missionId);
      // Un refus de validation du serveur désigne un champ : son message est écrit pour le
      // visiteur (il ne passe pas par le filtre des messages techniques).
      const rejected = cause instanceof ContributionHttpError && cause.field ? cause : null;
      const rejectedField = rejected?.field ?? null;
      fail(
        rejected
          ? rejected.message
          : errorMessage(cause, "Impossible de transmettre votre réponse."),
        rejectedField,
      );
      setStatus(null);
    } finally {
      setSubmitting(false);
    }
  };

  const invalidField = error ? errorField : null;
  const fieldA11y = (field: FieldName, hintId?: string) => ({
    "aria-invalid": invalidField === field ? true : undefined,
    "aria-describedby":
      [hintId, invalidField === field ? ERROR_ALERT_ID : null].filter(Boolean).join(" ") ||
      undefined,
  });

  const quick = Boolean(session?.quickQuestions.length);
  const asksDocuments = asksForDocuments(session?.quickQuestions ?? []);
  /** Champs repliés sous « Ajouter une précision… » quand la demande a des choix fermés. */
  const foldedFields: readonly FieldName[] = asksDocuments
    ? ["note", "externalLinks"]
    : ["note", "externalLinks", "files"];
  const dataReminder = (
    <p id="contribution-data-reminder" className="leading-relaxed">
      Votre réponse et vos pièces sont lues par l’équipe Immojudis, avec l’aide d’un outil d’IA,
      puis relues avant toute utilisation sur une fiche. Rien n’est publié sans cette relecture.
    </p>
  );
  const freeAnswer = session ? (
    <>
      <Field label={quick ? "Précision" : "Votre réponse"} htmlFor="contribution-note">
        <textarea
          id="contribution-note"
          name="note"
          rows={6}
          {...fieldA11y("note")}
          value={note}
          onChange={(event) => {
            resetSubmissionProgress();
            setNote(event.target.value);
          }}
          className={`${inputClassName} resize-y`}
        />
      </Field>

      <Field
        label="Liens utiles"
        htmlFor="external-links"
        hint={`Un lien par ligne, ${MAX_EXTERNAL_LINKS} maximum. http:// et https:// uniquement.`}
      >
        <textarea
          id="external-links"
          name="externalLinks"
          rows={3}
          {...fieldA11y("externalLinks", "external-links-hint")}
          value={linksText}
          onChange={(event) => {
            resetSubmissionProgress();
            setLinksText(event.target.value);
          }}
          className={`${inputClassName} resize-y`}
          placeholder="https://…"
        />
      </Field>
    </>
  ) : null;
  const filesField = session ? (
    <div>
      {/* Relecture juridique (J15) : aucune pièce n'est demandée ; celles du cahier sont acceptées si la demande porte
          sur elles. */}
      <p id="files-warning" className="mb-6 leading-relaxed">
        {asksDocuments
          ? "Le cahier et ses annexes peuvent être joints s’ils sont librement remis aux candidats acquéreurs."
          : "Inutile de joindre des pièces."}{" "}
        N’envoyez ni procès-verbal descriptif, ni bail, ni document qui nomme les occupants ou le
        débiteur.
      </p>
      <label className="block font-semibold" htmlFor="contribution-files">
        {asksDocuments ? "Pièces jointes (facultatif)" : "Pièces jointes"}
      </label>
      <p id="files-help" className="mt-1 text-sm leading-relaxed text-ink-soft">
        {`PDF, JPEG, PNG, WebP, HEIC, HEIF ou TXT · ${formatLimit(session.maxFileBytes)} par fichier · ${formatLimit(session.maxSubmissionBytes)} au total. Un document Word ou Excel : enregistrez-le d’abord en PDF.`}
      </p>
      {portalQuota && portalQuota.remainingFiles <= 3 ? (
        <p id="files-quota" role="status" className="mt-1 text-sm leading-relaxed text-ink-soft">
          {portalQuota.remainingFiles > 0
            ? `Ce dossier peut encore recevoir ${portalQuota.remainingFiles} ${
                portalQuota.remainingFiles > 1 ? "fichiers" : "fichier"
              }. Au-delà, répondez simplement à l’email reçu.`
            : "Ce dossier ne peut plus recevoir de fichier : répondez simplement à l’email reçu."}
        </p>
      ) : null}
      <label
        htmlFor="contribution-files"
        className="mt-4 flex min-h-28 cursor-pointer flex-col items-start justify-center bg-sand px-6 py-5 transition-colors hover:bg-surface has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-gold-soft"
      >
        <span className="font-semibold underline underline-offset-[5px]">Choisir des fichiers</span>
        <span className="mt-1.5 text-sm text-ink-soft">
          Ils sont stockés dans un espace privé, accessible à l’équipe Immojudis.
        </span>
        <input
          id="contribution-files"
          name="files"
          type="file"
          multiple
          accept={ACCEPTED_FILE_TYPES}
          {...fieldA11y("files", "files-warning files-help")}
          className="sr-only"
          onChange={(event) => {
            addFiles(Array.from(event.currentTarget.files ?? []));
            event.currentTarget.value = "";
          }}
        />
      </label>
      {files.length ? (
        <ul
          className="mt-4 divide-y divide-rule border-y border-rule"
          aria-label="Fichiers sélectionnés"
        >
          {files.map((selected) => (
            <li key={selected.key} className="flex items-center gap-5 py-1.5">
              <span className="min-w-0 flex-1 truncate">{selected.file.name}</span>
              <span className="shrink-0 text-ink-soft">{formatBytes(selected.file.size)}</span>
              <button
                type="button"
                onClick={() => removeFile(selected.key)}
                className="inline-flex min-h-11 min-w-11 items-center justify-center text-ink-soft hover:text-brand-navy"
                aria-label={`Retirer ${selected.file.name}`}
              >
                <X className="size-4" aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  ) : null;

  return (
    <PageShell title="Transmettre les informations demandées">
      <div className="border-t-2 border-brand-navy pt-9 lg:pt-12">
        {state === "reading" || state === "loading" ? (
          <StatusLine>Vérification du lien sécurisé…</StatusLine>
        ) : state === "sent" ? (
          <StatusLine role="status">
            {status} Pour ajouter ou corriger une information, répondez simplement à l’email reçu.
          </StatusLine>
        ) : state === "invalid" || state === "error" ? (
          <StatusLine
            role="alert"
            action={
              state === "error" && token ? <Button onClick={retryLoad}>Réessayer</Button> : null
            }
          >
            {error ?? "Ce lien de dépôt est indisponible."}
          </StatusLine>
        ) : session ? (
          <section aria-labelledby="contribution-title">
            <h2 id="contribution-title" className="sr-only">
              Réponse au dossier
            </h2>
            {submitted ? (
              <>
                <div className="max-w-3xl">
                  <h2 ref={successTitleRef} tabIndex={-1} className="title-section outline-none">
                    Réponse reçue
                  </h2>
                  <p role="status" aria-live="polite" className="mt-5 text-lg leading-relaxed">
                    {status ?? "Votre réponse a bien été transmise."}
                  </p>
                  {opposed ? null : (
                    <p className="mt-3 leading-relaxed">
                      Notre équipe la relit avant toute mise à jour de la fiche : rien n’est publié
                      sans cette relecture. Pour corriger ou retirer un envoi, répondez simplement à
                      l’email reçu (référence {session.caseReference}). Vous pouvez fermer cette
                      page.
                    </p>
                  )}
                </div>
                {/* Montrée seulement après une réponse volontaire, jamais dans l'email ni après une
                    opposition : voir docs/audits/2026-10-22-agent-information.md. */}
                {opposed || !professionalInvitationEnabled() ? null : (
                  <ProfessionalDepositInvitation />
                )}
              </>
            ) : (
              <div className="grid gap-x-20 gap-y-12 lg:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)]">
                <div className="self-start lg:sticky lg:top-28">
                  <p className="font-semibold">Vente concernée</p>
                  <p className="title-section mt-2">{session.saleReference}</p>
                  <p className="mt-4 text-ink-soft">
                    Référence de suivi :{" "}
                    <span className="font-semibold text-brand-navy">{session.caseReference}</span>
                  </p>
                  {session.questions.length && !quick ? (
                    <div className="mt-9">
                      <h3 className="title-row">Ce que nous vous avons demandé</h3>
                      <ul className="mt-4 divide-y divide-rule border-y border-rule leading-relaxed [&>li]:py-3">
                        {session.questions.map((question, index) => (
                          <li key={`${index}-${question.slice(0, 24)}`}>{question}</li>
                        ))}
                      </ul>
                      <p className="mt-4 text-sm leading-relaxed text-ink-soft">
                        Une réponse partielle suffit. Ce lien est propre à ce dossier : vous pouvez
                        le transmettre au collaborateur qui le suit.
                      </p>
                    </div>
                  ) : null}
                </div>

                <form className="grid gap-9" onSubmit={submit} noValidate>
                  <p className="leading-relaxed text-ink-soft">
                    Les champs marqués{" "}
                    <span aria-hidden="true" className="font-semibold text-gold-text">
                      *
                    </span>
                    <span className="sr-only">d’un astérisque</span> sont obligatoires.
                  </p>
                  {quick ? null : dataReminder}
                  {error ? (
                    <Notice
                      tone="danger"
                      ref={errorRef}
                      id={ERROR_ALERT_ID}
                      tabIndex={-1}
                      role="alert"
                      className="outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold-soft"
                    >
                      {error}
                    </Notice>
                  ) : null}
                  {status ? (
                    <Notice tone="neutral" role="status" aria-live="polite">
                      {status}
                    </Notice>
                  ) : null}

                  {quick ? (
                    <>
                      <QuickAnswers
                        questions={session.quickQuestions}
                        answers={quickAnswers}
                        onChange={(answers) => {
                          resetSubmissionProgress();
                          setQuickAnswers(answers);
                        }}
                        documentsUpload={filesField}
                      />
                      <p id="contribution-optional-notice" className="leading-relaxed">
                        {optionalReplyNotice(asksDocuments)} {session.addressOrigin}
                      </p>
                      {dataReminder}
                    </>
                  ) : null}

                  <div className="grid gap-x-10 gap-y-9 sm:grid-cols-2 sm:items-end">
                    <Field label="Nom ou cabinet" htmlFor="sender-name" required>
                      <input
                        id="sender-name"
                        name="senderName"
                        autoComplete="name"
                        required
                        {...fieldA11y("senderName")}
                        value={senderName}
                        onChange={(event) => {
                          resetSubmissionProgress();
                          setSenderName(event.target.value);
                        }}
                        className={inputClassName}
                      />
                    </Field>
                    <Field
                      label="Adresse e-mail"
                      htmlFor="sender-email"
                      required
                      hint="Pour pouvoir vous répondre si une précision est nécessaire."
                    >
                      <input
                        id="sender-email"
                        name="senderEmail"
                        type="email"
                        autoComplete="email"
                        required
                        {...fieldA11y("senderEmail", "sender-email-hint")}
                        value={senderEmail}
                        onChange={(event) => {
                          resetSubmissionProgress();
                          setSenderEmail(event.target.value);
                        }}
                        className={inputClassName}
                      />
                    </Field>
                  </div>

                  {quick ? (
                    // Un refus sur un champ replié rouvre le volet.
                    <details open={foldedFields.some((name) => name === invalidField) || undefined}>
                      <summary className="min-h-11 cursor-pointer font-semibold">
                        {asksDocuments
                          ? "Ajouter une précision ou un autre lien (facultatif)"
                          : "Ajouter une précision, un lien ou une pièce (facultatif)"}
                      </summary>
                      <div className="mt-6 grid gap-9">
                        {freeAnswer}
                        {asksDocuments ? null : filesField}
                      </div>
                    </details>
                  ) : (
                    <>
                      {freeAnswer}
                      {filesField}
                    </>
                  )}

                  <label
                    className="flex cursor-pointer items-start gap-3 border-t border-rule pt-7"
                    htmlFor="authorized-to-transmit"
                  >
                    <input
                      id="authorized-to-transmit"
                      name="authorizedToTransmit"
                      type="checkbox"
                      {...fieldA11y("authorizedToTransmit")}
                      checked={authorizedToTransmit}
                      onChange={(event) => {
                        resetSubmissionProgress();
                        setAuthorizedToTransmit(event.target.checked);
                      }}
                      className="mt-0.5 size-5 shrink-0 accent-brand-navy"
                    />
                    <span>
                      J’atteste être autorisé à transmettre ces informations et pièces à Immojudis.
                      <span className="mt-1 block text-sm leading-relaxed text-ink-soft">
                        Cette attestation concerne le droit de transmission au dossier. Elle ne vaut
                        pas autorisation de diffusion publique de la pièce.
                      </span>
                    </span>
                  </label>

                  <p
                    id="contribution-privacy-notice"
                    className="text-sm leading-relaxed text-ink-soft"
                  >
                    Immojudis ({legalValue(publisher.entityName)}) utilise ces informations pour
                    répondre à votre demande et vérifier les informations d’une vente, sur la base
                    de son intérêt légitime. Elles sont lues par l’équipe, avec l’aide d’un outil
                    d’IA (prestataire établi aux États-Unis), puis relues avant toute utilisation
                    sur une fiche ; celles qui sont retenues peuvent être affichées sur la fiche
                    publique de la vente, sans votre nom ; si vous êtes l’avocat poursuivant,
                    certaines portent la mention de source décrite dans notre message, qui vous rend
                    identifiable. Conservation : 12 à 24 mois. Vous pouvez vous opposer, demander
                    l’accès, la rectification ou l’effacement et saisir la CNIL :{" "}
                    <Link
                      href="/privacy"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="font-semibold underline underline-offset-2 hover:text-gold-text"
                    >
                      Politique de confidentialité
                    </Link>
                    .
                  </p>

                  <button
                    type="submit"
                    className={buttonClasses({
                      variant: "primary",
                      size: "lg",
                      className: "justify-self-start",
                    })}
                    disabled={submitting}
                  >
                    {submitting ? "Transmission en cours…" : "Transmettre ma réponse"}
                  </button>
                </form>
              </div>
            )}
          </section>
        ) : null}

        <nav
          aria-label="Vie privée"
          className="mt-16 flex flex-wrap items-center gap-x-6 border-t border-rule pt-5"
        >
          {/* Le formulaire porte déjà ce lien, dans sa notice. */}
          {session && !submitted ? null : (
            <Link href="/privacy" target="_blank" rel="noopener noreferrer" className="text-action">
              Politique de confidentialité
            </Link>
          )}
          {session?.optOutPath ? (
            <>
              {/* A button rather than a link: the signed opposition address stays in memory and is
                  never written into the markup as a persistent href. */}
              <button
                type="button"
                onClick={() => {
                  // The page is left for the opposition one: forget the token kept for this tab.
                  clearStoredToken(missionId);
                  window.location.assign(session.optOutPath ?? "");
                }}
                className="text-action"
              >
                Ne plus être contacté par Immojudis
              </button>
            </>
          ) : (
            <>
              {/* No signed opposition link (expired or invalid link): the published contact
                  address takes the opposition and the exercise of the rights. */}
              <span
                id="contribution-rights-contact"
                className="inline-flex min-h-11 flex-wrap items-center text-ink-soft"
              >
                Pour vous opposer ou exercer vos droits :{" "}
                {publisher.contactEmail ? (
                  <a
                    href={`mailto:${publisher.contactEmail}`}
                    className="ml-1 underline underline-offset-4"
                  >
                    {publisher.contactEmail}
                  </a>
                ) : (
                  <span className="ml-1">{legalValue(publisher.contactEmail)}</span>
                )}
              </span>
            </>
          )}
        </nav>
      </div>
    </PageShell>
  );
}

/**
 * Invitation à déposer ses prochaines ventes, après une contribution volontaire. Désactivée par
 * défaut : seule la valeur exacte `NEXT_PUBLIC_INFORMATION_AGENT_PRO_INVITATION=true` l'affiche.
 * Sans « gratuit » tant que des conditions professionnelles ne le garantissent pas, sans « mise en
 * avant » ni « visibilité ».
 */
function professionalInvitationEnabled(): boolean {
  return process.env.NEXT_PUBLIC_INFORMATION_AGENT_PRO_INVITATION === "true";
}

function ProfessionalDepositInvitation() {
  return (
    <aside
      aria-labelledby="professional-invitation-title"
      className="mt-12 max-w-3xl border-t border-rule pt-8"
    >
      <h3 id="professional-invitation-title" className="title-row">
        Vous menez régulièrement des ventes aux enchères ?
      </h3>
      <p className="mt-3 leading-relaxed">
        Vous pouvez déposer vous-même vos prochaines ventes sur Immojudis, avec leurs pièces, depuis
        un compte professionnel. Notre équipe valide chaque compte professionnel et contrôle chaque
        demande avant sa mise en ligne ; une demande peut être refusée. Le dépôt ne donne aucune
        priorité de classement.
      </p>
      <Link
        href={pathWithSearch("/login", { mode: "professional", redirect: "/publish" })}
        className="text-action mt-2"
      >
        Créer un accès professionnel
      </Link>
    </aside>
  );
}

function Field({
  label,
  htmlFor,
  required = false,
  hint,
  children,
}: {
  label: string;
  htmlFor: string;
  required?: boolean;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <div>
      <label htmlFor={htmlFor} className="block font-semibold">
        {label}{" "}
        {required ? (
          <span aria-hidden="true" className="text-gold-text">
            *
          </span>
        ) : null}
      </label>
      {hint ? (
        <p id={`${htmlFor}-hint`} className="mt-1 text-sm leading-relaxed text-ink-soft">
          {hint}
        </p>
      ) : null}
      <div className="mt-2">{children}</div>
    </div>
  );
}

function StatusLine({
  children,
  role,
  action,
}: {
  children: React.ReactNode;
  role?: "alert" | "status";
  action?: React.ReactNode;
}) {
  return (
    <div
      className="max-w-3xl text-lg leading-relaxed"
      role={role}
      aria-live={role === "status" ? "polite" : undefined}
    >
      <p>{children}</p>
      {action ? <div className="mt-6">{action}</div> : null}
    </div>
  );
}

const inputClassName = "field-line block";

async function postJson<T>(url: string, body: unknown): Promise<T> {
  const response = await apiFetch(url, { method: "POST", body, anonymous: true });
  const raw = await response.text();
  let payload: unknown;
  try {
    payload = raw ? JSON.parse(raw) : null;
  } catch {
    payload = null;
  }
  if (!response.ok) {
    const message =
      payload && typeof payload === "object" && !Array.isArray(payload) && "error" in payload
        ? (payload as { error?: unknown }).error
        : null;
    const field =
      payload && typeof payload === "object" && !Array.isArray(payload)
        ? (payload as { field?: unknown }).field
        : null;
    throw new ContributionHttpError(
      typeof message === "string" ? message : "La demande n’a pas abouti.",
      response.status,
      isContributionFieldName(field) ? field : null,
    );
  }
  return payload as T;
}

// Only same-origin opposition paths are followed; anything else coming back is ignored.
function safeOptOutPath(value: unknown): string | null {
  return typeof value === "string" && value.startsWith(OPT_OUT_PATH_PREFIX) ? value : null;
}

function mimeTypeForFile(file: File): string {
  const declared = file.type.trim().toLowerCase();
  if (isAllowedMimeType(declared)) return declared;
  const extension = `.${file.name.split(".").at(-1)?.toLowerCase() ?? ""}`;
  return MIME_BY_EXTENSION[extension] ?? declared;
}

function isAllowedMimeType(value: string): boolean {
  return new Set(Object.values(MIME_BY_EXTENSION)).has(value);
}

function parseLinks(value: string): string[] {
  return value
    .split(/\r?\n/)
    .map((item) => item.trim())
    .filter(Boolean);
}

/** Limite en Mo entiers (« 20 Mo »), telle que la session la fixe. */
function formatLimit(value: number): string {
  return `${Math.round(value / (1024 * 1024))} Mo`;
}

function formatBytes(value: number): string {
  if (value >= 1024 * 1024) return `${(value / (1024 * 1024)).toFixed(1)} Mo`;
  return `${Math.max(1, Math.round(value / 1024))} Ko`;
}

function errorMessage(error: unknown, fallback: string): string {
  return userMessage(error, fallback);
}
