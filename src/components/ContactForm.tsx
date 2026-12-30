"use client";

import Link from "next/link";
import { useActionState, useEffect, useLayoutEffect, useRef } from "react";
import { sendContactMessage } from "@/app/contact/actions";
import {
  CONTACT_LIMITS,
  CONTACT_RESPONSE_DELAY,
  CONTACT_SUBJECTS,
  type ContactFieldErrors,
  type ContactState,
  type ContactSubject,
} from "@/lib/contact-message";
import { Button, Notice } from "@/components/ui/primitives";
import { publicLegalPublisher } from "@/lib/legal-documents";

const INITIAL: ContactState = { status: "idle" };

export function ContactForm({
  action = sendContactMessage,
  prefill,
}: {
  action?: (previous: ContactState, formData: FormData) => Promise<ContactState>;
  /** Sujet et message de départ (signalement depuis une fiche, voir `contactPrefill`). */
  prefill?: { subject?: ContactSubject; message?: string };
}) {
  const [state, formAction, pending] = useActionState(action, INITIAL);
  const formRef = useRef<HTMLFormElement>(null);
  // Envoi refusé : le premier champ à corriger, dans l'ordre du formulaire.
  useEffect(() => {
    if (!state.fieldErrors) return;
    formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [state]);
  const errors: ContactFieldErrors = state.fieldErrors ?? {};
  const values = state.values ?? {};
  // React n'applique le `defaultValue` d'un `<select>` qu'au montage : un sujet de départ qui change ensuite
  // (préremplissage, envoi refusé) se pose ici, sauf si la personne en a choisi un autre.
  const startingSubject = values.subject ?? prefill?.subject ?? "";
  const subjectRef = useRef<HTMLSelectElement>(null);
  useLayoutEffect(() => {
    if (subjectRef.current) setStartingOption(subjectRef.current, startingSubject);
  }, [startingSubject]);
  const publisher = publicLegalPublisher();
  const controller = publisher.entityName ?? "Immojudis";
  const contactEmail = publisher.contactEmail;

  if (state.status === "sent") {
    return (
      <Notice role="status" tone="success">
        <p className="title-row">Message envoyé</p>
        <p className="mt-2">{state.message}</p>
      </Notice>
    );
  }

  return (
    <form
      ref={formRef}
      action={formAction}
      noValidate
      className="grid max-w-2xl gap-8"
      aria-label="Formulaire de contact"
    >
      <p className="text-ink-soft">Tous les champs sont obligatoires.</p>
      {state.status === "error" && state.message ? (
        <Notice role="alert" tone="danger">
          {state.message}
          {state.delivery === "failed" ? (
            <span className="mt-2 block">
              {contactEmail ? (
                <>
                  Vous pouvez aussi nous écrire directement à{" "}
                  <a
                    href={`mailto:${contactEmail}`}
                    className="font-semibold underline underline-offset-4"
                  >
                    {contactEmail}
                  </a>
                  .
                </>
              ) : (
                "Votre message est resté dans le formulaire : conservez-le et réessayez un peu plus tard."
              )}
            </span>
          ) : null}
        </Notice>
      ) : null}

      <Field label="Nom" name="name" error={errors.name}>
        <input
          id="contact-name"
          name="name"
          autoComplete="name"
          required
          maxLength={CONTACT_LIMITS.name}
          defaultValue={values.name}
          aria-invalid={Boolean(errors.name)}
          aria-describedby={errors.name ? "contact-name-error" : undefined}
          className="field-line"
        />
      </Field>

      <Field label="Adresse email" name="email" error={errors.email}>
        <input
          id="contact-email"
          name="email"
          type="email"
          autoComplete="email"
          required
          maxLength={CONTACT_LIMITS.email}
          defaultValue={values.email}
          aria-invalid={Boolean(errors.email)}
          aria-describedby={errors.email ? "contact-email-error" : undefined}
          className="field-line"
        />
      </Field>

      <Field label="Sujet" name="subject" error={errors.subject}>
        <select
          ref={subjectRef}
          id="contact-subject"
          name="subject"
          required
          defaultValue={startingSubject}
          aria-invalid={Boolean(errors.subject)}
          aria-describedby={errors.subject ? "contact-subject-error" : undefined}
          className="field-line cursor-pointer"
        >
          <option value="" disabled>
            Choisissez un sujet
          </option>
          {CONTACT_SUBJECTS.map((subject) => (
            <option key={subject.value} value={subject.value}>
              {subject.label}
            </option>
          ))}
        </select>
      </Field>

      <Field
        label="Message"
        name="message"
        error={errors.message}
        hint="Indiquez l’identifiant ou l’adresse de la vente concernée, si vous en avez une."
      >
        <textarea
          id="contact-message"
          name="message"
          required
          rows={6}
          maxLength={CONTACT_LIMITS.message}
          defaultValue={values.message ?? prefill?.message}
          aria-invalid={Boolean(errors.message)}
          aria-describedby={[
            errors.message ? "contact-message-error" : null,
            "contact-message-hint",
          ]
            .filter(Boolean)
            .join(" ")}
          className="field-line min-h-40 py-2"
        />
      </Field>

      {/* Piège à robots : invisible et hors parcours clavier. */}
      <div aria-hidden className="absolute -left-[9999px] h-0 w-0 overflow-hidden">
        <label>
          Ne pas remplir
          <input name="website" tabIndex={-1} autoComplete="off" />
        </label>
      </div>

      <p id="contact-response-delay" className="font-semibold">
        Nous répondons par email, {CONTACT_RESPONSE_DELAY}.
      </p>

      <p id="contact-privacy-notice" className="text-sm leading-relaxed text-ink-soft">
        {controller} utilise votre nom, votre email et votre message pour répondre à votre demande
        et, le cas échéant, corriger la fiche concernée (intérêt légitime à répondre aux messages
        reçus). Ils sont conservés dans la boîte de réception de l’éditeur, 12 mois après le dernier
        échange, puis supprimés ; en cas de litige ou de réclamation, le temps de la procédure puis,
        en archive à accès restreint, 5 ans au plus. Voir la{" "}
        <Link href="/privacy" className="font-semibold underline underline-offset-4">
          politique de confidentialité
        </Link>{" "}
        et{" "}
        <Link href="/mes-droits" className="font-semibold underline underline-offset-4">
          Mes droits
        </Link>
        {contactEmail ? (
          <>
            . Sans compte, écrivez à{" "}
            <a
              href={`mailto:${contactEmail}`}
              className="font-semibold underline underline-offset-4"
            >
              {contactEmail}
            </a>
          </>
        ) : null}
        .
      </p>

      <Button
        type="submit"
        variant="primary"
        size="lg"
        disabled={pending}
        className="w-full sm:w-auto sm:justify-self-start"
      >
        {pending ? "Envoi en cours…" : "Envoyer le message"}
      </Button>
    </form>
  );
}

/** Change l'option de départ d'une liste, celle que rétablit aussi la remise à zéro du formulaire. */
function setStartingOption(select: HTMLSelectElement, value: string) {
  const options = [...select.options];
  const untouched = options.find((option) => option.defaultSelected)?.value === select.value;
  const shown = untouched ? value : select.value;
  for (const option of options) option.defaultSelected = option.value === value;
  select.value = shown;
}

function Field({
  label,
  name,
  error,
  hint,
  children,
}: {
  label: string;
  name: string;
  error?: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="grid gap-1">
      <label htmlFor={`contact-${name}`} className="font-semibold">
        {label}
      </label>
      {children}
      {hint ? (
        <p id={`contact-${name}-hint`} className="text-sm text-ink-soft">
          {hint}
        </p>
      ) : null}
      {error ? (
        <p id={`contact-${name}-error`} className="text-sm font-medium text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
