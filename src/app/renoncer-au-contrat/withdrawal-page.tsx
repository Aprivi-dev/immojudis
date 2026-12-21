"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { AuthConnectionBanner } from "@/components/AuthConnectionBanner";
import { Badge, buttonClasses, Card, Notice, PageShell } from "@/components/ui/primitives";
import { useAuth } from "@/hooks/use-auth";
import type {
  WithdrawableContract,
  WithdrawalFilingResult,
  WithdrawalPageData,
  WithdrawalReceipt,
} from "@/lib/contract-withdrawal-requests";
import { fetchWithdrawableContracts, fileContractWithdrawalClient } from "@/lib/client-api";
import { formatDate, formatDateTime } from "@/lib/format/dates";
import { publicLegalPublisher } from "@/lib/legal-documents";
import { loginPathWithRedirect, WITHDRAWAL_PAGE_LINK } from "@/lib/navigation";
import {
  WITHDRAWAL_RECEIPT_LABELS,
  withdrawalTargetDetail,
  withdrawalTargetLabel,
} from "@/lib/privacy-request-types";
import * as queryKeys from "@/lib/query-keys";
import { userMessage } from "@/lib/user-messages";

/**
 * Page « Renoncer au contrat » : la fonction de rétractation en ligne. Sans connexion, elle explique
 * comment se connecter ou envoyer sa rétractation par email ; connectée, elle liste les contrats que le
 * serveur propose (`/api/privacy/withdrawal`) et dépose la rétractation.
 *
 * Sans adresse de contact publiée (`NEXT_PUBLIC_LEGAL_CONTACT_EMAIL`), aucune adresse n'est inventée :
 * chaque recours par email renvoie à la page Contact.
 */

const INTRO_FIRST =
  "Vous pouvez exercer ici votre droit de rétractation, sans avoir à donner de motif.";
const INTRO = `${INTRO_FIRST} Cette page est gratuite. Le délai est de 14 jours à compter de la conclusion du contrat : la souscription de l’abonnement Analyse, ou le paiement d’un achat à l’unité. Pour un achat à l’unité, l’article 6 des conditions générales précise quand ce droit ne s’applique plus.`;
const INTRO_STEPS =
  "Vérifiez vos informations, choisissez le contrat, puis confirmez. Un accusé de réception vous est envoyé par email.";
const SESSION_EXPIRED =
  "Votre session a expiré. Reconnectez-vous : votre rétractation n’est pas encore envoyée.";
const LOGIN_HREF = loginPathWithRedirect(WITHDRAWAL_PAGE_LINK.href, {
  mode: "login",
  reason: "renoncer",
});

const linkClass = "font-semibold text-gold-text underline underline-offset-4";

function ContactPageLink({ children = "page Contact" }: { children?: ReactNode }) {
  return (
    <Link href="/contact" className={linkClass}>
      {children}
    </Link>
  );
}

function EmailLink({ email }: { email: string }) {
  return (
    <a href={`mailto:${email}`} className={linkClass}>
      {email}
    </a>
  );
}

/** « par email à {adresse} » ; sans adresse publiée, « depuis la page Contact ». */
function ByEmail({ email }: { email: string | null }) {
  return email ? (
    <>
      par email à <EmailLink email={email} />
    </>
  ) : (
    <>
      depuis la <ContactPageLink />
    </>
  );
}

/** Erreur d'une requête : session expirée (statut 401, ou plus de session dans le navigateur). */
function isSessionError(error: unknown): boolean {
  const { status, message } = (error ?? {}) as { status?: unknown; message?: unknown };
  if (status === 401) return true;
  return status === undefined && typeof message === "string" && /connexion requise/i.test(message);
}

function statusOf(error: unknown): unknown {
  return (error as { status?: unknown } | null)?.status;
}

function sentAt(value: string): string {
  return `${formatDateTime(value)} (heure de Paris)`;
}

export function WithdrawalPage() {
  const { user, loading, authError } = useAuth();
  const queryClient = useQueryClient();
  const contactEmail = publicLegalPublisher().contactEmail;
  const [expired, setExpired] = useState(false);
  const [result, setResult] = useState<WithdrawalFilingResult | null>(null);
  const contracts = useQuery({
    queryKey: queryKeys.withdrawableContracts(user?.id ?? null),
    queryFn: fetchWithdrawableContracts,
    enabled: Boolean(user),
    retry: false,
  });
  const contractsError = contracts.error;
  useEffect(() => {
    if (contractsError && isSessionError(contractsError)) setExpired(true);
  }, [contractsError]);

  const expiredNotice = expired ? (
    <Notice tone="warning" role="alert" className="mb-6">
      <p>{SESSION_EXPIRED}</p>
      <Link
        href={LOGIN_HREF}
        prefetch={false}
        className={buttonClasses({ variant: "secondary", className: "mt-3" })}
      >
        Me connecter
      </Link>
    </Notice>
  ) : null;

  if (result) {
    return (
      <PageShell eyebrow="Droit de rétractation" title="Renoncer au contrat" width="narrow">
        <FiledScreen
          result={result}
          another={
            contracts.data?.contracts.some(
              (contract) => !contract.openWithdrawal && contract.id !== result.receipt.contractId,
            ) ?? false
          }
          onAnother={() => setResult(null)}
        />
      </PageShell>
    );
  }

  if (loading || (user && contracts.isPending && !contractsError)) {
    return (
      <PageShell
        eyebrow="Droit de rétractation"
        title="Renoncer au contrat"
        width="narrow"
        description={<p>{INTRO}</p>}
      >
        <p role="status" className="text-sm text-ink-soft">
          Chargement…
        </p>
      </PageShell>
    );
  }

  if (!user) {
    return (
      <PageShell
        eyebrow="Droit de rétractation"
        title="Renoncer au contrat"
        width="narrow"
        description={<p>{INTRO_FIRST}</p>}
      >
        {expiredNotice}
        {authError ? <AuthConnectionBanner loginHref={LOGIN_HREF} className="mb-6" /> : null}
        <SignedOut contactEmail={contactEmail} />
      </PageShell>
    );
  }

  if (!contracts.data) {
    return (
      <PageShell
        eyebrow="Droit de rétractation"
        title="Renoncer au contrat"
        width="narrow"
        description={<p>{INTRO}</p>}
      >
        {expiredNotice ?? (
          <Notice tone="danger" role="alert">
            <p>{userMessage(contractsError, "Vos contrats sont indisponibles pour le moment.")}</p>
            <p className="mt-2">
              <MissingContract contactEmail={contactEmail} />
            </p>
          </Notice>
        )}
      </PageShell>
    );
  }

  const { account, contracts: listed } = contracts.data;
  if (!listed.length) {
    return (
      <PageShell
        eyebrow="Droit de rétractation"
        title="Renoncer au contrat"
        width="narrow"
        description={<p>{INTRO}</p>}
      >
        <NoContract accountEmail={account.email} contactEmail={contactEmail} />
      </PageShell>
    );
  }

  return (
    <PageShell
      eyebrow="Droit de rétractation"
      title="Renoncer au contrat"
      width="narrow"
      description={
        <>
          <p>{INTRO}</p>
          <p className="mt-3">{INTRO_STEPS}</p>
        </>
      }
    >
      {expiredNotice}
      <WithdrawalForm
        data={contracts.data}
        contactEmail={contactEmail}
        onExpired={() => setExpired(true)}
        onUnavailable={() => void contracts.refetch()}
        onFiled={(filed) => {
          setResult(filed);
          void queryClient.invalidateQueries({
            queryKey: queryKeys.withdrawableContracts(user.id),
          });
          void queryClient.invalidateQueries({ queryKey: queryKeys.privacyRequests() });
        }}
      />
    </PageShell>
  );
}

function MissingContract({ contactEmail }: { contactEmail: string | null }) {
  return (
    <>
      Un contrat manque dans la liste ? Envoyez votre rétractation{" "}
      {contactEmail ? (
        <>
          par email à <EmailLink email={contactEmail} />, ou depuis la <ContactPageLink />
        </>
      ) : (
        <>
          depuis la <ContactPageLink />
        </>
      )}
      . Indiquez vos prénom et nom, l’adresse de votre compte et le contrat concerné, avec sa date.
    </>
  );
}

function SignedOut({ contactEmail }: { contactEmail: string | null }) {
  return (
    <div className="grid gap-4">
      <Card as="section" aria-labelledby="withdrawal-login-title" className="sm:p-6">
        <h2 id="withdrawal-login-title" className="text-lg font-semibold text-brand-navy">
          Connectez-vous pour renoncer au contrat
        </h2>
        <p className="mt-2 text-sm leading-relaxed text-ink-soft">
          Vos contrats s’affichent après connexion, avec vos informations déjà remplies.
        </p>
        <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-2">
          <Link
            href={LOGIN_HREF}
            prefetch={false}
            className={buttonClasses({ variant: "primary" })}
          >
            Me connecter
          </Link>
          <Link
            href="/mot-de-passe-oublie"
            prefetch={false}
            className="inline-flex min-h-11 items-center text-sm font-semibold text-brand-navy underline underline-offset-4"
          >
            Mot de passe oublié ?
          </Link>
        </div>
      </Card>
      <Card as="section" aria-labelledby="withdrawal-email-title" className="sm:p-6">
        <h2 id="withdrawal-email-title" className="text-lg font-semibold text-brand-navy">
          Vous ne pouvez pas vous connecter ?
        </h2>
        <p className="mt-2 text-sm leading-relaxed text-ink-soft">
          Envoyez votre rétractation <ByEmail email={contactEmail} />
          {contactEmail ? ", de préférence depuis l’adresse de votre compte" : ""}. Indiquez vos
          prénom et nom, l’adresse de votre compte et le contrat concerné (abonnement Analyse ou
          achat d’une vente à l’unité), avec sa date. Vous pouvez utiliser le formulaire type de
          rétractation (article 6 des conditions générales). Envoyez-la avant la fin du délai de 14
          jours.
        </p>
      </Card>
    </div>
  );
}

function NoContract({
  accountEmail,
  contactEmail,
}: {
  accountEmail: string;
  contactEmail: string | null;
}) {
  return (
    <Card as="section" aria-labelledby="withdrawal-none-title" className="sm:p-6">
      <h2 id="withdrawal-none-title" className="text-lg font-semibold text-brand-navy">
        Aucun contrat récent sur votre compte
      </h2>
      <p className="mt-3 text-sm leading-relaxed text-foreground">
        Aucun abonnement Analyse ni achat à l’unité récent n’apparaît sur le compte {accountEmail}.
        Un paiement fait il y a quelques minutes peut mettre un peu de temps à apparaître :
        rechargez la page.
      </p>
      <p className="mt-3 text-sm leading-relaxed text-ink-soft">
        Le compte gratuit Découverte n’est pas un contrat payant : cette page ne le concerne pas.
        Pour fermer votre compte, utilisez{" "}
        <Link href="/mes-droits" className={linkClass}>
          Mes droits
        </Link>
        .
      </p>
      <p className="mt-3 text-sm leading-relaxed text-foreground">
        <strong>Un contrat manque ?</strong> Envoyez votre rétractation{" "}
        {contactEmail ? (
          <>
            par email à <EmailLink email={contactEmail} />, ou depuis la <ContactPageLink />
          </>
        ) : (
          <>
            depuis la <ContactPageLink />
          </>
        )}
        . Indiquez vos prénom et nom, l’adresse de votre compte et le contrat concerné, avec sa
        date. Vous pouvez utiliser le formulaire type de rétractation (article 6 des conditions
        générales).
      </p>
      <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-2">
        {contactEmail ? (
          <a
            href={`mailto:${contactEmail}?subject=${encodeURIComponent("Rétractation")}`}
            className={buttonClasses({ variant: "primary" })}
          >
            Écrire à Immojudis
          </a>
        ) : null}
        <Link
          href="/contact"
          className="inline-flex min-h-11 items-center text-sm font-semibold text-brand-navy underline underline-offset-4"
        >
          Page Contact
        </Link>
      </div>
    </Card>
  );
}

type Field = "firstName" | "lastName" | "contract";
type FieldErrors = Partial<Record<Field, string>>;

const FIELD_MESSAGES: Record<Field, string> = {
  firstName: "Indiquez votre prénom.",
  lastName: "Indiquez votre nom.",
  contract: "Choisissez le contrat auquel vous renoncez.",
};

function WithdrawalForm({
  data,
  contactEmail,
  onExpired,
  onUnavailable,
  onFiled,
}: {
  data: WithdrawalPageData;
  contactEmail: string | null;
  onExpired: () => void;
  onUnavailable: () => void;
  onFiled: (result: WithdrawalFilingResult) => void;
}) {
  const selectable = data.contracts.filter((contract) => !contract.openWithdrawal);
  const [firstName, setFirstName] = useState(data.account.firstName);
  const [lastName, setLastName] = useState(data.account.lastName);
  // Un seul contrat à choisir : il est présélectionné ; plusieurs : aucun.
  const [contractId, setContractId] = useState(selectable.length === 1 ? selectable[0].id : "");
  const [message, setMessage] = useState("");
  const [errors, setErrors] = useState<FieldErrors>({});
  const [failure, setFailure] = useState<ReactNode>(null);
  const alertRef = useRef<HTMLDivElement>(null);
  const [alertKey, setAlertKey] = useState(0);
  useEffect(() => {
    if (alertKey) alertRef.current?.focus();
  }, [alertKey]);

  const mutation = useMutation({
    mutationFn: () => fileContractWithdrawalClient({ contractId, firstName, lastName, message }),
    onSuccess: onFiled,
    onError: (error) => {
      if (isSessionError(error)) {
        onExpired();
        setFailure(null);
        return;
      }
      const status = statusOf(error);
      if (status === 409) onUnavailable();
      setFailure(
        status === 429 ? (
          <>
            Trop d’envois en peu de temps. Réessayez dans quelques minutes, ou envoyez votre
            rétractation <ByEmail email={contactEmail} />.
          </>
        ) : status === 409 ? (
          <>
            Ce contrat ne peut plus être choisi sur cette page. Envoyez votre rétractation{" "}
            <ByEmail email={contactEmail} />, en indiquant le contrat et sa date.
          </>
        ) : (
          <>
            Votre rétractation n’a pas pu être envoyée. Vérifiez votre connexion, puis cliquez de
            nouveau sur « Confirmer la rétractation ». Si le problème continue, envoyez votre
            rétractation <ByEmail email={contactEmail} />, avec vos prénom et nom et le contrat
            concerné.
          </>
        ),
      );
      setErrors({});
      setAlertKey((key) => key + 1);
    },
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (mutation.isPending) return;
    const found: FieldErrors = {};
    if (!firstName.trim()) found.firstName = FIELD_MESSAGES.firstName;
    if (!lastName.trim()) found.lastName = FIELD_MESSAGES.lastName;
    if (!selectable.some((contract) => contract.id === contractId)) {
      found.contract = FIELD_MESSAGES.contract;
    }
    setErrors(found);
    setFailure(null);
    if (Object.keys(found).length) {
      setAlertKey((key) => key + 1);
      return;
    }
    mutation.mutate();
  }

  const errorList = (Object.keys(FIELD_MESSAGES) as Field[]).filter((field) => errors[field]);
  const firstContractInput = `withdrawal-contract-${(selectable[0] ?? data.contracts[0]).id}`;
  const fieldTarget: Record<Field, string> = {
    firstName: "withdrawal-first-name",
    lastName: "withdrawal-last-name",
    contract: errors.contract ? firstContractInput : "",
  };

  return (
    <form noValidate onSubmit={submit} className="grid gap-4">
      {errorList.length ? (
        <div
          ref={alertRef}
          tabIndex={-1}
          role="alert"
          aria-labelledby="withdrawal-error-title"
          className="rounded-lg border border-danger/30 bg-danger-tint px-4 py-3 text-sm text-danger focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-danger"
        >
          <p id="withdrawal-error-title" className="font-semibold">
            Votre rétractation n’est pas encore envoyée.{" "}
            {errorList.length > 1 ? "Corrigez ces points :" : "Corrigez ce point :"}
          </p>
          <ul className="mt-1">
            {errorList.map((field) => (
              <li key={field}>
                <a
                  href={`#${fieldTarget[field]}`}
                  className="inline-flex min-h-11 items-center underline underline-offset-4"
                >
                  {errors[field]}
                </a>
              </li>
            ))}
          </ul>
        </div>
      ) : failure ? (
        <div
          ref={alertRef}
          tabIndex={-1}
          role="alert"
          className="rounded-lg border border-danger/30 bg-danger-tint px-4 py-3 text-sm leading-relaxed text-danger focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-danger"
        >
          {failure}
        </div>
      ) : null}

      <Card as="fieldset" className="sm:p-6">
        {/* Légende flottante : elle se place comme un titre, pas sur la bordure du cadre. */}
        <legend className="float-left w-full text-lg font-semibold text-brand-navy">
          Vos informations
        </legend>
        <div className="clear-both grid gap-4 pt-4 sm:grid-cols-2">
          <TextField
            id="withdrawal-first-name"
            label="Prénom"
            value={firstName}
            onChange={setFirstName}
            autoComplete="given-name"
            error={errors.firstName}
          />
          <TextField
            id="withdrawal-last-name"
            label="Nom"
            value={lastName}
            onChange={setLastName}
            autoComplete="family-name"
            error={errors.lastName}
          />
        </div>
        <label
          htmlFor="withdrawal-email"
          className="mt-4 block text-sm font-semibold text-brand-navy"
        >
          Adresse email pour l’accusé de réception
        </label>
        <input
          id="withdrawal-email"
          type="email"
          readOnly
          value={data.account.email}
          aria-describedby="withdrawal-email-help"
          className="form-input mt-2 w-full bg-surface-tint font-normal text-ink-soft"
        />
        <p id="withdrawal-email-help" className="mt-2 text-sm leading-relaxed text-ink-soft">
          C’est l’adresse de votre compte. Pour en changer, modifiez-la d’abord dans{" "}
          <Link href="/compte" className={linkClass}>
            Mon compte
          </Link>
          .
        </p>
      </Card>

      <Card
        as="fieldset"
        className="sm:p-6"
        aria-describedby={`withdrawal-contract-help${errors.contract ? " withdrawal-contract-error" : ""}`}
      >
        <legend className="float-left w-full text-lg font-semibold text-brand-navy">
          Contrat concerné
        </legend>
        <p
          id="withdrawal-contract-help"
          className="clear-both pt-2 text-sm leading-relaxed text-ink-soft"
        >
          Vos abonnements et achats récents, du plus récent au plus ancien.
        </p>
        {errors.contract ? (
          <p id="withdrawal-contract-error" className="mt-3 text-sm font-semibold text-danger">
            {errors.contract}
          </p>
        ) : null}
        <div className="mt-4 grid gap-3">
          {data.contracts.map((contract) => (
            <ContractChoice
              key={contract.id}
              contract={contract}
              checked={contractId === contract.id}
              invalid={Boolean(errors.contract)}
              onChoose={() => setContractId(contract.id)}
            />
          ))}
        </div>
        <p className="mt-4 text-sm leading-relaxed text-ink-soft">
          <MissingContract contactEmail={contactEmail} />
        </p>
      </Card>

      <Card className="sm:p-6">
        <label htmlFor="withdrawal-message" className="block text-lg font-semibold text-brand-navy">
          Précisions <span className="text-sm font-normal text-ink-soft">(facultatif)</span>
        </label>
        <p id="withdrawal-message-help" className="mt-2 text-sm leading-relaxed text-ink-soft">
          Inutile de justifier votre décision ou de donner vos coordonnées bancaires. Ce texte est
          repris dans l’accusé de réception.
        </p>
        <textarea
          id="withdrawal-message"
          value={message}
          onChange={(event) => setMessage(event.target.value)}
          maxLength={4000}
          rows={5}
          aria-describedby="withdrawal-message-help"
          className="form-textarea mt-2 w-full font-normal"
        />
      </Card>

      <div className="mt-2">
        <button
          type="submit"
          disabled={mutation.isPending}
          className={buttonClasses({
            variant: "primary",
            size: "lg",
            className: "w-full sm:w-auto",
          })}
        >
          {mutation.isPending ? "Envoi en cours…" : "Confirmer la rétractation"}
        </button>
        <p className="mt-3 text-sm leading-relaxed text-ink-soft">
          En cliquant sur « Confirmer la rétractation », vous nous notifiez votre décision de vous
          rétracter du contrat choisi. Un accusé de réception est envoyé à l’adresse de votre
          compte. Il reprend votre déclaration, avec sa date et son heure d’envoi.
        </p>
        <p className="mt-2 text-sm leading-relaxed text-ink-soft">
          Vous voulez seulement arrêter les prochains prélèvements ? Résiliez l’abonnement depuis{" "}
          <Link href="/compte" className={linkClass}>
            Mon compte
          </Link>{" "}
          : la résiliation prend effet à la fin de la période mensuelle en cours.
        </p>
        <p className="mt-2 text-sm leading-relaxed text-ink-soft">
          Règles applicables :{" "}
          <Link href="/conditions-generales" className={linkClass}>
            article 6 des conditions générales
          </Link>
          . Pour vos autres demandes (données personnelles, fermeture du compte) :{" "}
          <Link href="/mes-droits" className={linkClass}>
            Mes droits
          </Link>
          .
        </p>
      </div>
    </form>
  );
}

function TextField({
  id,
  label,
  value,
  onChange,
  autoComplete,
  error,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  autoComplete: string;
  error?: string;
}) {
  return (
    <div>
      <label htmlFor={id} className="block text-sm font-semibold text-brand-navy">
        {label}
      </label>
      {error ? (
        <p id={`${id}-error`} className="mt-1 text-sm font-semibold text-danger">
          {error}
        </p>
      ) : null}
      <input
        id={id}
        type="text"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        autoComplete={autoComplete}
        maxLength={80}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : undefined}
        className="form-input mt-2 w-full font-normal"
      />
    </div>
  );
}

const ACCESS_PROVIDED_REMINDER =
  "Avant le paiement, vous avez demandé l’accès immédiat à l’analyse de cette vente et reconnu perdre votre droit de rétractation une fois l’accès fourni (article 2 bis des conditions générales). L’analyse de cette vente a été ouverte. Vous pouvez envoyer votre rétractation ; nous vous répondrons par email.";

function ContractChoice({
  contract,
  checked,
  invalid,
  onChoose,
}: {
  contract: WithdrawableContract;
  checked: boolean;
  invalid: boolean;
  onChoose: () => void;
}) {
  const id = `withdrawal-contract-${contract.id}`;
  const detail = withdrawalTargetDetail(contract.target);
  const disabled = Boolean(contract.openWithdrawal);
  return (
    <label
      htmlFor={id}
      className={[
        "flex min-h-11 gap-3 rounded-lg border bg-white p-4 text-sm",
        disabled
          ? "cursor-not-allowed border-line bg-surface-tint text-ink-soft"
          : "cursor-pointer has-[:checked]:border-brand-navy has-[:checked]:ring-1 has-[:checked]:ring-brand-navy",
        invalid && !disabled ? "border-danger" : "border-line",
      ].join(" ")}
    >
      <input
        id={id}
        type="radio"
        name="withdrawal-contract"
        value={contract.id}
        checked={checked}
        disabled={disabled}
        onChange={onChoose}
        aria-invalid={invalid && !disabled ? true : undefined}
        className="mt-0.5 size-5 shrink-0 accent-brand-navy"
      />
      <span className="min-w-0">
        <span className="block font-semibold text-foreground">
          {withdrawalTargetLabel(contract.target)}
        </span>
        {detail ? <span className="mt-1 block text-ink-soft">{detail}</span> : null}
        {contract.accessProvided ? (
          <span className="mt-2 block leading-relaxed text-foreground">
            {ACCESS_PROVIDED_REMINDER}
          </span>
        ) : null}
        {contract.openWithdrawal ? (
          <Badge tone="success" className="mt-2">
            Rétractation déjà envoyée le {sentAt(contract.openWithdrawal.submittedAt)}
          </Badge>
        ) : null}
      </span>
    </label>
  );
}

function FiledScreen({
  result,
  another,
  onAnother,
}: {
  result: WithdrawalFilingResult;
  another: boolean;
  onAnother: () => void;
}) {
  const { receipt } = result;
  const titleRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    titleRef.current?.focus();
  }, [result]);
  const created = result.outcome === "created";
  return (
    <Card as="section" aria-labelledby="withdrawal-filed-title" className="sm:p-6">
      <h2
        id="withdrawal-filed-title"
        ref={titleRef}
        tabIndex={-1}
        className="font-display text-2xl font-semibold text-brand-navy focus:outline-none"
      >
        {created ? "Votre rétractation est enregistrée" : "Cette rétractation est déjà enregistrée"}
      </h2>
      {created ? (
        <>
          <p className="mt-2 text-sm text-ink-soft">Envoyée le {sentAt(receipt.submittedAt)}.</p>
          <ReceiptSummary receipt={receipt} />
          <p className="mt-4 text-sm leading-relaxed text-foreground">
            Un accusé de réception qui reprend ces informations est envoyé à{" "}
            {receipt.acknowledgementEmail}. Nous vous répondrons par email au plus tard le{" "}
            {formatDate(receipt.dueAt)}.
          </p>
          <p className="mt-2 text-sm leading-relaxed text-ink-soft">
            Vous ne le trouvez pas ? Regardez dans vos courriers indésirables. Votre rétractation
            reste visible dans Mes droits.
          </p>
        </>
      ) : (
        <>
          <p className="mt-3 text-sm leading-relaxed text-foreground">
            Votre rétractation pour le contrat « {withdrawalTargetLabel(receipt.target)} » a été
            envoyée le {sentAt(receipt.submittedAt)}. Inutile de l’envoyer de nouveau.
          </p>
          <p className="mt-3 text-sm leading-relaxed text-ink-soft">
            L’accusé de réception est envoyé à {receipt.acknowledgementEmail}. Nous vous répondrons
            par email au plus tard le {formatDate(receipt.dueAt)}. Vous pouvez suivre cette
            rétractation dans Mes droits.
          </p>
        </>
      )}
      <div className="mt-5 flex flex-wrap gap-3">
        <Link href="/mes-droits" className={buttonClasses({ variant: "primary" })}>
          Suivre ma rétractation dans Mes droits
        </Link>
        {another ? (
          <button type="button" onClick={onAnother} className={buttonClasses()}>
            Renoncer à un autre contrat
          </button>
        ) : null}
      </div>
    </Card>
  );
}

function ReceiptSummary({ receipt }: { receipt: WithdrawalReceipt }) {
  const detail = withdrawalTargetDetail(receipt.target);
  const rows: Array<[string, ReactNode]> = [
    [
      WITHDRAWAL_RECEIPT_LABELS.contract,
      <>
        {withdrawalTargetLabel(receipt.target)}
        {detail ? <span className="block font-normal text-ink-soft">{detail}</span> : null}
      </>,
    ],
    ...(receipt.declarant
      ? [[WITHDRAWAL_RECEIPT_LABELS.declarant, receipt.declarant] as [string, ReactNode]]
      : []),
    ["Adresse de l’accusé de réception", receipt.acknowledgementEmail],
    [WITHDRAWAL_RECEIPT_LABELS.sentAt, sentAt(receipt.submittedAt)],
    [
      "Vos précisions",
      receipt.message ? (
        <span className="whitespace-pre-line font-normal">{receipt.message}</span>
      ) : (
        "Aucune"
      ),
    ],
  ];
  return (
    <dl className="mt-4 divide-y divide-line rounded-lg border border-line text-sm">
      {rows.map(([label, value]) => (
        <div key={label} className="grid gap-1 px-4 py-3 sm:grid-cols-[12rem_1fr] sm:gap-4">
          <dt className="text-ink-soft">{label}</dt>
          <dd className="min-w-0 break-words font-semibold text-foreground">{value}</dd>
        </div>
      ))}
    </dl>
  );
}
