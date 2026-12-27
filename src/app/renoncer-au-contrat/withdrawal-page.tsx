"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { AuthConnectionBanner } from "@/components/AuthConnectionBanner";
import { Badge, buttonClasses, Card, Notice, PageShell } from "@/components/ui/primitives";
import { ByEmail, ByEmailOrContactPage, withdrawalLinkClass } from "@/components/WithdrawalByEmail";
import { useAuth } from "@/hooks/use-auth";
import type {
  WithdrawableContract,
  WithdrawalFilingResult,
  WithdrawalPageData,
  WithdrawalReceipt,
} from "@/lib/contract-withdrawal-requests";
import { fetchWithdrawableContracts, fileContractWithdrawalClient } from "@/lib/client-api";
import { SessionRequiredError } from "@/lib/client-api-core";
import { formatDate } from "@/lib/format/dates";
import { publicLegalPublisher } from "@/lib/legal-documents";
import { loginPathWithRedirect, WITHDRAWAL_PAGE_LINK } from "@/lib/navigation";
import {
  WITHDRAWAL_MESSAGE_MAX_LENGTH,
  WITHDRAWAL_RECEIPT_LABELS,
  withdrawalSentAt,
  withdrawalTargetDetail,
  withdrawalTargetLabel,
} from "@/lib/privacy-request-types";
import * as queryKeys from "@/lib/query-keys";
import { SIGNUP_NAME_MAX_LENGTH } from "@/lib/signup-name";

/**
 * Page « Renoncer au contrat » : la fonction de rétractation en ligne. Sans connexion, elle explique
 * comment se connecter ou envoyer sa rétractation par email ; connectée, elle liste les contrats que le
 * serveur propose (`/api/privacy/withdrawal`) et dépose la rétractation.
 *
 * Sans adresse de contact publiée (`NEXT_PUBLIC_LEGAL_CONTACT_EMAIL`), aucune adresse n'est inventée :
 * chaque recours par email renvoie à la page Contact (`WithdrawalByEmail.tsx`).
 */

const INTRO_FIRST =
  "Vous pouvez exercer ici votre droit de rétractation, sans avoir à donner de motif.";
const INTRO = `${INTRO_FIRST} Cette page est gratuite. Le délai est de 14 jours à compter de la conclusion du contrat : la souscription de l’abonnement Analyse, ou le paiement d’un achat à l’unité. Pour un achat à l’unité, l’article 6 des conditions générales précise quand ce droit ne s’applique plus.`;
const INTRO_STEPS =
  "Vérifiez vos informations, choisissez le contrat, puis confirmez. Un accusé de réception vous est envoyé par email.";
const SESSION_EXPIRED =
  "Votre session a expiré. Reconnectez-vous : votre rétractation n’est pas encore envoyée.";
const DETAILS_TO_GIVE =
  "Indiquez vos prénom et nom, l’adresse de votre compte et le contrat concerné, avec sa date.";
const BEFORE_DEADLINE = "Envoyez-la avant la fin du délai de 14 jours.";
const REQUIRED_FIELDS = "Tous les champs sont obligatoires, sauf mention « facultatif ».";
const SENDING = "Envoi en cours…";
const LIST_UNAVAILABLE =
  "Vos contrats ne peuvent pas être affichés pour le moment. Rechargez la page dans quelques minutes. Si le problème continue, envoyez votre rétractation";
const ALL_FILED =
  "Vous avez déjà envoyé une rétractation pour chaque contrat de cette liste. Inutile de l’envoyer de nouveau : vous pouvez les suivre dans";
const INPUT_REFUSED =
  "Votre rétractation n’a pas pu être enregistrée avec ces informations. Vérifiez votre prénom et votre nom, puis cliquez de nouveau sur « Confirmer la rétractation ».";
const LOGIN_HREF = loginPathWithRedirect(WITHDRAWAL_PAGE_LINK.href, {
  mode: "login",
  reason: "renoncer",
});

/** Lien secondaire à côté d'un bouton (cible de 44 px). */
const secondaryLinkClass =
  "inline-flex min-h-11 items-center text-sm font-semibold text-brand-navy underline underline-offset-4";

function Shell({ description, children }: { description?: ReactNode; children: ReactNode }) {
  return (
    <PageShell
      eyebrow="Droit de rétractation"
      title="Renoncer au contrat"
      width="narrow"
      description={description}
    >
      {children}
    </PageShell>
  );
}

/**
 * Titre de l'onglet préfixé (« Erreur : … ») tant que `prefix` est posé, rétabli ensuite : l'état de la
 * page s'entend dès le changement d'onglet.
 */
function useTitlePrefix(prefix: string | null) {
  useEffect(() => {
    if (!prefix) return;
    const base = document.title;
    document.title = `${prefix} : ${base}`;
    return () => {
      document.title = base;
    };
  }, [prefix]);
}

/** Encart qui prend le focus à son apparition (sans `role="alert"` : il est lu au focus). */
function FocusedNotice({
  tone,
  className,
  children,
}: {
  tone: "warning" | "danger";
  className?: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.focus();
  }, []);
  return (
    <Notice ref={ref} tone={tone} tabIndex={-1} className={className}>
      {children}
    </Notice>
  );
}

function ExpiredNotice() {
  return (
    <FocusedNotice tone="warning" className="mb-6">
      <p>{SESSION_EXPIRED}</p>
      <Link
        href={LOGIN_HREF}
        prefetch={false}
        className={buttonClasses({ variant: "secondary", className: "mt-3" })}
      >
        Me connecter
      </Link>
    </FocusedNotice>
  );
}

function ConflictMessage({ contactEmail }: { contactEmail: string | null }) {
  return (
    <>
      Ce contrat ne peut plus être choisi sur cette page. Envoyez votre rétractation{" "}
      <ByEmail email={contactEmail} />, en indiquant le contrat et sa date.
    </>
  );
}

/** Session expirée : statut 401 de l'API, ou plus de session dans le navigateur avant l'appel. */
function isSessionError(error: unknown): boolean {
  return error instanceof SessionRequiredError || statusOf(error) === 401;
}

function statusOf(error: unknown): unknown {
  return (error as { status?: unknown } | null)?.status;
}

export function WithdrawalPage() {
  const { user, loading, authError } = useAuth();
  const queryClient = useQueryClient();
  const contactEmail = publicLegalPublisher().contactEmail;
  const [expired, setExpired] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [returning, setReturning] = useState(false);
  const [result, setResult] = useState<WithdrawalFilingResult | null>(null);
  // La session disparaît du navigateur (jeton non renouvelé) : la page le dit dans la vue non connectée.
  const userId = user?.id ?? null;
  const [seenUserId, setSeenUserId] = useState(userId);
  if (userId !== seenUserId) {
    setSeenUserId(userId);
    setExpired(!userId && Boolean(seenUserId));
  }
  const contracts = useQuery({
    queryKey: queryKeys.withdrawableContracts(userId),
    queryFn: fetchWithdrawableContracts,
    enabled: Boolean(user),
    retry: false,
  });
  const contractsError = contracts.error;
  useEffect(() => {
    if (contractsError && isSessionError(contractsError)) setExpired(true);
  }, [contractsError]);

  const expiredNotice = expired ? <ExpiredNotice /> : null;

  if (result) {
    return (
      <Shell>
        <FiledScreen
          result={result}
          another={
            contracts.data?.contracts.some(
              (contract) => !contract.openWithdrawal && contract.id !== result.receipt.contractId,
            ) ?? false
          }
          onAnother={() => {
            setResult(null);
            setReturning(true);
          }}
        />
      </Shell>
    );
  }

  if (loading || (user && contracts.isPending && !contractsError)) {
    return (
      <Shell description={<p>{INTRO}</p>}>
        <p role="status" className="text-sm text-ink-soft">
          Chargement…
        </p>
      </Shell>
    );
  }

  if (!user) {
    return (
      <Shell description={<p>{INTRO_FIRST}</p>}>
        {expiredNotice}
        {authError ? <AuthConnectionBanner loginHref={LOGIN_HREF} className="mb-6" /> : null}
        <SignedOut contactEmail={contactEmail} />
      </Shell>
    );
  }

  if (!contracts.data) {
    return (
      <Shell description={<p>{INTRO}</p>}>
        {expiredNotice ?? (
          <Notice tone="danger" role="alert">
            <p>
              {LIST_UNAVAILABLE} <ByEmailOrContactPage email={contactEmail} />. {DETAILS_TO_GIVE}{" "}
              {BEFORE_DEADLINE}
            </p>
          </Notice>
        )}
      </Shell>
    );
  }

  const { account, contracts: listed } = contracts.data;
  if (!listed.length) {
    return (
      <Shell description={<p>{INTRO}</p>}>
        {conflict ? (
          <FocusedNotice tone="danger" className="mb-6">
            <ConflictMessage contactEmail={contactEmail} />
          </FocusedNotice>
        ) : null}
        <NoContract accountEmail={account.email} contactEmail={contactEmail} />
      </Shell>
    );
  }

  if (listed.every((contract) => contract.openWithdrawal)) {
    return (
      <Shell description={<p>{INTRO}</p>}>
        {expiredNotice}
        <AllFiled contracts={listed} contactEmail={contactEmail} />
      </Shell>
    );
  }

  return (
    <Shell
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
        focusFirstField={returning}
        onExpired={() => setExpired(true)}
        onUnavailable={() => {
          setConflict(true);
          void contracts.refetch();
        }}
        onFiled={(filed) => {
          setResult(filed);
          void queryClient.invalidateQueries({
            queryKey: queryKeys.withdrawableContracts(user.id),
          });
          void queryClient.invalidateQueries({ queryKey: queryKeys.privacyRequests() });
        }}
      />
    </Shell>
  );
}

function MissingContract({ contactEmail }: { contactEmail: string | null }) {
  return (
    <>
      Un contrat manque dans la liste ? Envoyez votre rétractation{" "}
      <ByEmailOrContactPage email={contactEmail} />. {DETAILS_TO_GIVE}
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
          <Link href="/mot-de-passe-oublie" prefetch={false} className={secondaryLinkClass}>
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
          rétractation (article 6 des conditions générales). {BEFORE_DEADLINE}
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
        <Link href="/mes-droits" className={withdrawalLinkClass}>
          Mes droits
        </Link>
        .
      </p>
      <p className="mt-3 text-sm leading-relaxed text-foreground">
        <strong>Un contrat manque ?</strong> Envoyez votre rétractation{" "}
        <ByEmailOrContactPage email={contactEmail} />. {DETAILS_TO_GIVE} Vous pouvez utiliser le
        formulaire type de rétractation (article 6 des conditions générales).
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
        <Link href="/contact" className={secondaryLinkClass}>
          Page Contact
        </Link>
      </div>
    </Card>
  );
}

/** Tous les contrats listés ont déjà une rétractation : la liste, sans formulaire. */
function AllFiled({
  contracts,
  contactEmail,
}: {
  contracts: WithdrawableContract[];
  contactEmail: string | null;
}) {
  return (
    <Card as="section" aria-labelledby="withdrawal-all-filed-title" className="sm:p-6">
      <h2 id="withdrawal-all-filed-title" className="text-lg font-semibold text-brand-navy">
        Contrat concerné
      </h2>
      <ul className="mt-4 grid gap-3">
        {contracts.map((contract) => (
          <li
            key={contract.id}
            className="rounded-lg border border-line bg-surface-tint p-4 text-sm text-ink-soft"
          >
            <ContractText contract={contract} idPrefix={`withdrawal-filed-${contract.id}`} />
          </li>
        ))}
      </ul>
      <p className="mt-4 text-sm leading-relaxed text-foreground">
        {ALL_FILED}{" "}
        <Link href="/mes-droits" className={withdrawalLinkClass}>
          Mes droits
        </Link>
        .
      </p>
      <p className="mt-3 text-sm leading-relaxed text-ink-soft">
        <MissingContract contactEmail={contactEmail} />
      </p>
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

const CONTRACT_ERROR_ID = "withdrawal-contract-error";

function WithdrawalForm({
  data,
  contactEmail,
  focusFirstField,
  onExpired,
  onUnavailable,
  onFiled,
}: {
  data: WithdrawalPageData;
  contactEmail: string | null;
  /** Retour depuis la confirmation (« Renoncer à un autre contrat ») : le focus va au premier champ. */
  focusFirstField: boolean;
  onExpired: () => void;
  onUnavailable: () => void;
  onFiled: (result: WithdrawalFilingResult) => void;
}) {
  const selectable = data.contracts.filter((contract) => !contract.openWithdrawal);
  const [firstName, setFirstName] = useState(data.account.firstName);
  const [lastName, setLastName] = useState(data.account.lastName);
  const [contractId, setContractId] = useState(selectable.length === 1 ? selectable[0].id : "");
  const [message, setMessage] = useState("");
  const [errors, setErrors] = useState<FieldErrors>({});
  const [failure, setFailure] = useState<ReactNode>(null);
  const alertRef = useRef<HTMLDivElement>(null);
  const [alertKey, setAlertKey] = useState(0);
  useEffect(() => {
    if (alertKey) alertRef.current?.focus();
  }, [alertKey]);
  useEffect(() => {
    if (focusFirstField) document.getElementById("withdrawal-first-name")?.focus();
  }, [focusFirstField]);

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
          <ConflictMessage contactEmail={contactEmail} />
        ) : status === 400 ? (
          INPUT_REFUSED
        ) : (
          <>
            Votre rétractation n’a pas pu être envoyée. Vérifiez votre connexion, puis cliquez de
            nouveau sur « Confirmer la rétractation ». Si le problème continue, envoyez votre
            rétractation <ByEmail email={contactEmail} />, avec vos prénom et nom et le contrat
            concerné.
          </>
        ),
      );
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
  useTitlePrefix(errorList.length || failure ? "Erreur" : null);
  const fieldTarget: Record<Field, string> = {
    firstName: "withdrawal-first-name",
    lastName: "withdrawal-last-name",
    contract: `withdrawal-contract-${selectable[0].id}`,
  };
  const alertClass =
    "rounded-lg border border-danger/30 bg-danger-tint px-4 py-3 text-sm text-danger focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-danger";

  return (
    <form noValidate onSubmit={submit} className="grid gap-4">
      {/* Résumé et échec prennent le focus à leur apparition : ils sont lus à ce moment-là. */}
      {errorList.length ? (
        <div
          ref={alertRef}
          tabIndex={-1}
          role="group"
          aria-labelledby="withdrawal-error-title"
          className={alertClass}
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
        <div ref={alertRef} tabIndex={-1} className={`${alertClass} leading-relaxed`}>
          {failure}
        </div>
      ) : null}

      <p className="text-sm text-ink-soft">{REQUIRED_FIELDS}</p>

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
        {/* Texte, pas un champ : une adresse longue reste lisible en entier sur un petit écran. */}
        <dl className="mt-4">
          <dt className="text-sm font-semibold text-brand-navy">
            Adresse email pour l’accusé de réception
          </dt>
          <dd className="mt-2 break-words rounded-lg border border-line bg-surface-tint px-3 py-2 text-ink-soft">
            {data.account.email}
          </dd>
        </dl>
        <p className="mt-2 text-sm leading-relaxed text-ink-soft">
          C’est l’adresse de votre compte. Si vous n’y avez plus accès, écrivez-nous depuis la{" "}
          <Link href="/contact" className={withdrawalLinkClass}>
            page Contact
          </Link>
          .
        </p>
      </Card>

      <Card
        as="fieldset"
        className="sm:p-6"
        aria-describedby={`withdrawal-contract-help${errors.contract ? ` ${CONTRACT_ERROR_ID}` : ""}`}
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
          <p id={CONTRACT_ERROR_ID} className="mt-3 text-sm font-semibold text-danger">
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
          maxLength={WITHDRAWAL_MESSAGE_MAX_LENGTH}
          rows={5}
          aria-describedby="withdrawal-message-help"
          className="form-textarea mt-2 w-full font-normal"
        />
      </Card>

      <div className="mt-2">
        {/* Focalisable pendant l'envoi : `submit` ignore un second clic. */}
        <button
          type="submit"
          aria-disabled={mutation.isPending || undefined}
          className={buttonClasses({
            variant: "primary",
            size: "lg",
            // Apparence désactivée pendant l'envoi, sans `disabled` : le bouton garde le focus.
            className: "w-full sm:w-auto aria-disabled:cursor-wait aria-disabled:opacity-60",
          })}
        >
          {mutation.isPending ? SENDING : "Confirmer la rétractation"}
        </button>
        <p role="status" className="sr-only">
          {mutation.isPending ? SENDING : ""}
        </p>
        <p className="mt-3 text-sm leading-relaxed text-ink-soft">
          En cliquant sur « Confirmer la rétractation », vous nous notifiez votre décision de vous
          rétracter du contrat choisi. Un accusé de réception est envoyé à l’adresse de votre
          compte. Il reprend votre déclaration, avec sa date et son heure d’envoi.
        </p>
        <p className="mt-2 text-sm leading-relaxed text-ink-soft">
          Vous voulez seulement arrêter les prochains prélèvements ? Résiliez l’abonnement depuis{" "}
          <Link href="/compte" className={withdrawalLinkClass}>
            Mon compte
          </Link>{" "}
          : la résiliation prend effet à la fin de la période mensuelle en cours.
        </p>
        <p className="mt-2 text-sm leading-relaxed text-ink-soft">
          Règles applicables :{" "}
          <Link href="/conditions-generales" className={withdrawalLinkClass}>
            article 6 des conditions générales
          </Link>
          . Pour vos autres demandes (données personnelles, fermeture du compte) :{" "}
          <Link href="/mes-droits" className={withdrawalLinkClass}>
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
        required
        maxLength={SIGNUP_NAME_MAX_LENGTH}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : undefined}
        className="form-input mt-2 w-full font-normal"
      />
    </div>
  );
}

const WAIVER_REMINDER =
  "Avant le paiement, vous avez demandé l’accès immédiat à l’analyse de cette vente et reconnu perdre votre droit de rétractation une fois l’accès fourni (article 2 bis des conditions générales). L’analyse de cette vente a été ouverte. Vous pouvez envoyer votre rétractation ; nous vous répondrons par email.";

/**
 * Le contrat tel que la liste le montre : sa première ligne (`${idPrefix}-label`), puis sa seconde
 * ligne, le rappel de la renonciation et la rétractation déjà envoyée, chacun avec son identifiant.
 */
function ContractText({
  contract,
  idPrefix,
}: {
  contract: WithdrawableContract;
  idPrefix: string;
}) {
  const detail = withdrawalTargetDetail(contract.target);
  return (
    <span className="min-w-0">
      <span id={`${idPrefix}-label`} className="block font-semibold text-foreground">
        {withdrawalTargetLabel(contract.target)}
      </span>
      {detail ? (
        <span id={`${idPrefix}-detail`} className="mt-1 block text-ink-soft">
          {detail}
        </span>
      ) : null}
      {contract.waiverReminder ? (
        <span id={`${idPrefix}-reminder`} className="mt-2 block leading-relaxed text-foreground">
          {WAIVER_REMINDER}
        </span>
      ) : null}
      {contract.openWithdrawal ? (
        <Badge id={`${idPrefix}-badge`} tone="success" className="mt-2">
          Rétractation déjà envoyée le {withdrawalSentAt(contract.openWithdrawal.submittedAt)}
        </Badge>
      ) : null}
    </span>
  );
}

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
  const disabled = Boolean(contract.openWithdrawal);
  const flagged = invalid && !disabled;
  // Nom court (la première ligne), le reste en description : chaque flèche ne relit pas toute la carte.
  const describedBy = [
    withdrawalTargetDetail(contract.target) ? `${id}-detail` : null,
    contract.waiverReminder ? `${id}-reminder` : null,
    contract.openWithdrawal ? `${id}-badge` : null,
    flagged ? CONTRACT_ERROR_ID : null,
  ].filter(Boolean);
  return (
    <label
      htmlFor={id}
      className={[
        "flex min-h-11 gap-3 rounded-lg border bg-white p-4 text-sm",
        disabled
          ? "cursor-not-allowed border-line bg-surface-tint text-ink-soft"
          : "cursor-pointer has-[:checked]:border-brand-navy has-[:checked]:ring-1 has-[:checked]:ring-brand-navy",
        flagged ? "border-danger" : "border-line",
      ].join(" ")}
    >
      <input
        id={id}
        type="radio"
        name="withdrawal-contract"
        value={contract.id}
        checked={checked}
        disabled={disabled}
        required={!disabled}
        onChange={onChoose}
        aria-labelledby={`${id}-label`}
        aria-describedby={describedBy.length ? describedBy.join(" ") : undefined}
        aria-invalid={flagged ? true : undefined}
        className="mt-0.5 size-5 shrink-0 accent-brand-navy"
      />
      <ContractText contract={contract} idPrefix={id} />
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
  useTitlePrefix(created ? "Rétractation enregistrée" : "Rétractation déjà enregistrée");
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
          <p className="mt-2 text-sm text-ink-soft">
            Envoyée le {withdrawalSentAt(receipt.submittedAt)}.
          </p>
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
            envoyée le {withdrawalSentAt(receipt.submittedAt)}. Inutile de l’envoyer de nouveau.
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
    [WITHDRAWAL_RECEIPT_LABELS.sentAt, withdrawalSentAt(receipt.submittedAt)],
    [
      WITHDRAWAL_RECEIPT_LABELS.message,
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
