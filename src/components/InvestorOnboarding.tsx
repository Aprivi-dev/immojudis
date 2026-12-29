"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { FieldError } from "@/components/ui/field-error";
import { AUTH_INPUT, AuthAside, AuthField, AuthPage } from "@/components/auth/AuthPage";
import { Button } from "@/components/ui/primitives";
import { useAuth } from "@/hooks/use-auth";
import { useAccessPlan } from "@/hooks/use-access-plan";
import { useCreateAlert } from "@/hooks/use-create-alert";
import { useHasAnalysisAccess } from "@/hooks/use-has-analysis-access";
import { useNotificationPreferencesQuery } from "@/hooks/use-notification-preferences";
import { useTypingField } from "@/hooks/use-typing-field";
import type { AlertEmailConsentTextVersion } from "@/lib/alert-email-consent-texts";
import { ONBOARDING_ALERT_EMAIL_CONSENT_TEXTS } from "@/lib/alert-email-consent-texts/onboarding";
import { ALERT_EMAIL_RECAP_ENABLED_TEXT } from "@/lib/alert-email-recap-enabled";
import { ANALYSIS_TRIAL_DAYS } from "@/lib/analysis-offer";
import { updateNotificationPreferences } from "@/lib/client-api";
import { signupTrialDateLabel } from "@/lib/launch-offer";
import { MARKETING_EMAILS_CONSENT_TEXT } from "@/lib/marketing-emails-consent";
import { pathWithSearch, saleDetailPath } from "@/lib/navigation";
import { firstSearchToUrl, type FirstSearch } from "@/lib/first-search";
import { SALE_CEILING_ANCHOR } from "@/lib/onboarding";
import { numericInputError } from "@/lib/parse-numeric-input";
import * as queryKeys from "@/lib/query-keys";
import { HOME_TYPE_OPTIONS, countActiveSearchFilters } from "@/lib/search/search-filters";
import { placeFromSearchText } from "@/lib/search/french-geo-search";
import { MAX_PRICE_EUR, validateSalesSearch } from "@/lib/search/search-url-state";
import { formatDueDate, formatPrice, formatStartingPrice } from "@/lib/format";
import { saleDueDate } from "@/lib/sale-window";
import { saleDisplayTitle } from "@/lib/sale-title";
import type { AuctionSale } from "@/lib/types";
import type { PlanEntitlements } from "@/lib/plans";
import { UNLOCK_HIGHLIGHTS_INLINE_TEXT } from "@/lib/sale-unlocks";
import { cn } from "@/lib/utils";

const steps = ["Votre secteur", "Vos critères", "Votre première recherche"];
const HELP = "text-sm leading-relaxed text-ink-soft";
const CHECKBOX = "mt-0.5 size-5 shrink-0 accent-[var(--gold)]";

/** L'essai de ce compte est en cours (`trialEndsAt` dans le futur), et non l'interrupteur de l'offre. */
function trialRunning(plan: PlanEntitlements | undefined, now: number): boolean {
  return Boolean(plan?.launchOffer && plan.trialEndsAt && Date.parse(plan.trialEndsAt) > now);
}

/**
 * Ce que le compte ouvre, d'après ses propres droits et non d'après l'interrupteur de l'essai :
 * « votre compte ouvre les outils Analyse » n'est dit que si l'essai de ce compte est en cours
 * (`trialEndsAt` dans le futur). Droits non lus (chargement, erreur) : rien n'est annoncé.
 */
function accessSentence(
  plan: PlanEntitlements | undefined,
  unlockHighlights: string,
  now: number,
): string | null {
  if (!plan) return null;
  if (trialRunning(plan, now) && plan.trialEndsAt) {
    return `Votre essai gratuit de ${ANALYSIS_TRIAL_DAYS} jours court jusqu’au ${signupTrialDateLabel(plan.trialEndsAt)} : votre compte ouvre les outils de l’offre Analyse sur toutes les ventes (contenu selon la vente). Ensuite, votre compte gratuit comprendra le déblocage d’une vente.`;
  }
  if (plan.hasAnalysisAccess) {
    return "Votre compte a l’offre Analyse : elle ouvre toutes les ventes (contenu selon la vente).";
  }
  const unlocks = `Votre compte gratuit comprend le déblocage d’une vente (${unlockHighlights}) : utilisez-le dès la première fiche qui vous intéresse. L’offre Analyse les ouvre toutes.`;
  if (plan.trialEndedAt) {
    return `Votre essai gratuit s’est terminé le ${signupTrialDateLabel(plan.trialEndedAt)} : votre compte est revenu à l’offre Découverte. ${unlocks}`;
  }
  return unlocks;
}

/**
 * Route publique d'aperçu du catalogue (`PREVIEW_SEARCH_API_PATH`). Écrite ici pour ne pas charger
 * le module de la recherche dans l'accueil ; `InvestorOnboarding.test.tsx` vérifie l'égalité.
 */
export const ONBOARDING_PREVIEW_PATH = "/api/catalogue/preview";

/**
 * La première vente du catalogue public qui correspond à la première recherche, lue quand la dernière
 * étape s'affiche (`url` non nul). L'accueil se termine sur elle plutôt que sur la liste : le
 * déblocage du compte gratuit sert surtout le jour de l'inscription. Même route d'aperçu que le catalogue d'un visiteur : rien de réservé, réponse mise en cache. Appel direct,
 * sans le service de recherche (requêtes Supabase, carte, copies de photos : une centaine de Ko pour
 * lire une seule vente).
 * `null` tant qu'elle n'est pas lue, sans résultat, si la route refuse les critères ou en cas de
 * panne : l'accueil mène alors au catalogue, comme avant.
 */
function useSuggestedSale(url: string | null): AuctionSale | null {
  const [found, setFound] = useState<{ url: string; sale: AuctionSale } | null>(null);
  useEffect(() => {
    if (!url) return;
    let active = true;
    fetch(url, { headers: { accept: "application/json" } })
      .then((response) => (response.ok ? response.json() : null))
      .then((body: { items?: unknown } | null) => {
        const sale = Array.isArray(body?.items) ? (body.items[0] as AuctionSale | undefined) : null;
        if (active && sale) setFound({ url, sale });
      })
      .catch(() => {
        // Sans vente proposée, le bouton mène au catalogue.
      });
    return () => {
      active = false;
    };
  }, [url]);
  // Une vente lue pour d'autres critères n'est jamais proposée.
  return url && found?.url === url ? found.sale : null;
}

export function InvestorOnboarding({
  returnTo,
  initialArea = "",
  unlockHighlights = UNLOCK_HIGHLIGHTS_INLINE_TEXT,
}: {
  /** La fiche d'où part l'inscription : le dernier bouton y ramène, sur son plafond. */
  returnTo?: string;
  /** Secteur prérempli : le département de la vente d'origine (`onboardingAreaForSale`). */
  initialArea?: string;
  /**
   * Ce qu'un déblocage ouvre, composé par la page serveur avec les régimes de frais ouverts
   * (`unlockHighlightsInlineText`) ; absent : le texte des régimes ouverts par défaut.
   */
  unlockHighlights?: string;
} = {}) {
  const router = useRouter();
  const [step, setStep] = useState(0);
  const [search, setSearch] = useState<FirstSearch>({
    area: initialArea,
    maxPrice: "",
    homeType: "",
  });
  // Jamais pré-cochées : la première alerte, puis son email récapitulatif, sont deux choix explicites.
  const [wantsAlert, setWantsAlert] = useState(false);
  // La version du texte sous lequel la case de l'email a été cochée : c'est elle qui est envoyée, et
  // une autre variante affichée ensuite (droits lus après coup) n'est pas cochée sans nouveau geste.
  const [emailRecapVersion, setEmailRecapVersion] = useState<AlertEmailConsentTextVersion | null>(
    null,
  );
  // Jamais pré-cochée non plus : les nouveautés et offres ont leur propre consentement (prospection
  // commerciale), proposé seulement quand `MARKETING_EMAILS_MODE` l'ouvre à cette personne.
  const [wantsMarketing, setWantsMarketing] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const priceInput = useRef<HTMLInputElement>(null);
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const preferences = useNotificationPreferencesQuery(user?.id).data;
  const marketingOffered =
    preferences?.marketingEmailsAvailable === true &&
    !preferences.preferences.marketingEmailsEnabled;
  const hasAnalysisAccess = useHasAnalysisAccess(user?.id);
  const plan = useAccessPlan(user?.id);
  // L'heure de l'ouverture de la page suffit pour juger si l'essai est en cours.
  const [now] = useState(() => Date.now());
  const { createAlertFromSearch, saving } = useCreateAlert({ returnTo: "/bienvenue" });
  // Posé dès le début de `finish` : un second clic ne relance ni l'alerte ni la navigation.
  const [finishing, setFinishing] = useState(false);
  const busy = saving || finishing;

  useEffect(() => {
    heading.current?.focus();
  }, [step]);

  const priceError = numericInputError(search.maxPrice, "amount", {
    min: 1,
    max: MAX_PRICE_EUR,
    unit: "€",
  });
  const { typing, track } = useTypingField<"maxPrice">();
  const shownPriceError = typing ? null : priceError;
  const criteria = firstSearchToUrl(search);
  const alertSearch = validateSalesSearch(criteria);
  // L'alerte gratuite suit un seul lieu : une région ou une liste de départements reste du texte, qu'elle
  // n'accepte pas. Sans aucun critère, elle préviendrait de tout.
  const alertUnavailable: string | null =
    countActiveSearchFilters(alertSearch) === 0
      ? "Indiquez un secteur, un type de bien ou une mise à prix maximale pour créer une alerte."
      : hasAnalysisAccess === false && placeFromSearchText(alertSearch.query).query
        ? "L’alerte gratuite suit une ville ou un département : indiquez son nom, le numéro du département (ex. 33) ou un code postal pour la créer."
        : null;
  // Alerte devenue indisponible (critères changés, droits lus après coup) : les choix faits pour
  // d'autres critères ne reviennent pas cochés sans nouveau geste.
  if (alertUnavailable !== null && (wantsAlert || emailRecapVersion !== null)) {
    setWantsAlert(false);
    setEmailRecapVersion(null);
  }
  const alertWanted = wantsAlert && alertUnavailable === null;
  // Le consentement vaut pour le compte : déjà donné, la nouvelle alerte part aussi par email et la
  // case laisse place à une phrase. Tant que les préférences ne sont pas lues, la case reste inactive.
  const alertEmailEnabled = preferences?.preferences.alertEmailEnabled === true;
  // Pendant l'essai, la première alerte est quotidienne ; après l'essai, elle repasse en hebdomadaire
  // (`alert-matches.ts`). Le récapitulatif part le lendemain ou le lundi suivant : le premier plafond
  // ne doit pas attendre (`timing`, sous la case de l'email).
  const firstAlert = trialRunning(plan, now)
    ? {
        frequency: "daily" as const,
        consentText: ONBOARDING_ALERT_EMAIL_CONSENT_TEXTS.trial,
        timing:
          "Pendant votre essai, le récapitulatif part chaque jour, puis chaque lundi après l’essai, s’il y a de nouvelles ventes qui correspondent à vos critères. En attendant, ouvrez une fiche pour voir son plafond.",
      }
    : {
        frequency: "weekly" as const,
        consentText: ONBOARDING_ALERT_EMAIL_CONSENT_TEXTS.weekly,
        timing:
          "Le récapitulatif part le lundi, s’il y a de nouvelles ventes qui correspondent à vos critères. En attendant, ouvrez une fiche pour voir son plafond.",
      };
  // Seule la case de l'email vaut consentement, et elle n'a de sens qu'avec l'alerte.
  const emailRecapWanted =
    alertWanted && !alertEmailEnabled && emailRecapVersion === firstAlert.consentText.version;
  const emailBoxDisabled = !alertWanted || preferences === undefined || busy;
  // Inscription lancée depuis une fiche : c'est elle que l'on retrouve, aucune autre n'est proposée.
  const suggestedSale = useSuggestedSale(
    step === steps.length - 1 && !returnTo
      ? pathWithSearch(ONBOARDING_PREVIEW_PATH, criteria)
      : null,
  );

  const suggestedDue = suggestedSale ? saleDueDate(suggestedSale) : null;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (step === 1 && priceError) {
      priceInput.current?.focus();
      return;
    }
    if (step < steps.length - 1) {
      setStep((current) => current + 1);
      return;
    }
    void finish("sale");
  }

  /**
   * Fin de l'accueil : l'alerte si elle est demandée, puis la vente proposée (`sale`, le bouton
   * principal) ou le catalogue filtré (`catalogue`, « Voir toutes les ventes »).
   */
  async function finish(destination: "sale" | "catalogue") {
    if (finishing) return;
    setFinishing(true);
    if (alertWanted) {
      // En cas d'échec, `createAlertFromSearch` a déjà affiché le message : la personne reste ici pour
      // réessayer ou décocher.
      const result = await createAlertFromSearch(alertSearch, {
        frequency: firstAlert.frequency,
        ...(emailRecapWanted && emailRecapVersion ? { emailRecap: emailRecapVersion } : {}),
      });
      if (result.status !== "created") {
        setFinishing(false);
        return;
      }
    }
    if (user && marketingOffered && wantsMarketing) {
      // Case facultative, retrouvée dans « Mon compte » : un échec d'enregistrement ne bloque pas la
      // fin de l'accueil.
      await updateNotificationPreferences({ marketingEmailsEnabled: true }).then(
        () =>
          void queryClient.invalidateQueries({
            queryKey: queryKeys.notificationPreferences(user.id),
          }),
        () => undefined,
      );
    }
    // Inscription lancée depuis une fiche : retour à la vente, sur son plafond. Sinon la vente
    // proposée, sur son plafond aussi, ou le catalogue.
    router.push(
      returnTo
        ? `${returnTo}#${SALE_CEILING_ANCHOR}`
        : suggestedSale && destination === "sale"
          ? `${saleDetailPath(suggestedSale.id)}#${SALE_CEILING_ANCHOR}`
          : pathWithSearch("/sales", criteria),
    );
  }

  return (
    <AuthPage
      aside={
        <AuthAside
          title={
            trialRunning(plan, now)
              ? "Votre essai de l’offre Analyse a commencé"
              : "Bienvenue dans votre compte Découverte"
          }
        />
      }
    >
      <ol aria-label="Étapes de démarrage" className="flex gap-2">
        {steps.map((label, index) => (
          <li
            key={label}
            aria-current={step === index ? "step" : undefined}
            className={cn(
              "size-3.5 border-[1.5px]",
              index <= step ? "border-gold bg-gold" : "border-current",
            )}
          >
            <span className="sr-only">
              {index + 1}. {label}
            </span>
          </li>
        ))}
      </ol>
      <p className="mt-4 text-ink-soft">
        Étape {step + 1} sur {steps.length}
      </p>
      <h1 ref={heading} tabIndex={-1} className="title-section mt-2 outline-none">
        {steps[step]}
      </h1>

      <form onSubmit={submit} className="mt-8 grid max-w-xl gap-9">
        {step === 0 && (
          <div className="grid gap-7">
            <p className="leading-relaxed">
              Choisissez où chercher. Tous les champs sont facultatifs et vos filtres resteront
              modifiables dans le catalogue.
            </p>
            <AuthField label="Ville, département ou région">
              <input
                className={AUTH_INPUT}
                value={search.area}
                onChange={(event) =>
                  setSearch((current) => ({ ...current, area: event.target.value }))
                }
                placeholder="Ex. Bordeaux, 33 ou Nouvelle-Aquitaine"
                maxLength={120}
                autoComplete="off"
              />
            </AuthField>
            <p className={HELP}>
              Les annonces disponibles dépendent des sources suivies. L’absence de résultat ne
              signifie pas qu’aucune vente n’existe dans votre secteur.
            </p>
          </div>
        )}
        {step === 1 && (
          <div className="grid gap-8">
            <AuthField label="Type de bien">
              <select
                className={AUTH_INPUT}
                value={search.homeType}
                onChange={(event) =>
                  setSearch((current) => ({ ...current, homeType: event.target.value }))
                }
              >
                <option value="">Tous les types</option>
                {HOME_TYPE_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </AuthField>
            <div className="grid gap-2">
              <AuthField label="Mise à prix maximale (€)">
                <input
                  ref={priceInput}
                  inputMode="decimal"
                  autoComplete="off"
                  className={AUTH_INPUT}
                  value={search.maxPrice}
                  {...track("maxPrice")}
                  onChange={(event) =>
                    setSearch((current) => ({ ...current, maxPrice: event.target.value }))
                  }
                  placeholder="Sans plafond"
                  aria-invalid={shownPriceError ? true : undefined}
                  aria-describedby={`starting-price-help${shownPriceError ? " starting-price-error" : ""}`}
                />
              </AuthField>
              <FieldError id="starting-price-error" message={shownPriceError} />
            </div>
            <p id="starting-price-help" className={HELP}>
              C’est le point de départ des enchères, hors frais et travaux. Le prix final peut le
              dépasser : ce filtre n’est pas votre budget total d’acquisition.
            </p>
          </div>
        )}
        {step === 2 && (
          <div className="grid gap-7">
            <dl className="divide-y divide-rule border-y border-rule">
              <div className="flex flex-wrap justify-between gap-x-6 gap-y-1 py-3.5">
                <dt className="text-ink-soft">Secteur</dt>
                <dd className="font-semibold">
                  {criteria.query ??
                    (criteria.department
                      ? `Département ${criteria.department}`
                      : "Tous les secteurs couverts")}
                </dd>
              </div>
              <div className="flex flex-wrap justify-between gap-x-6 gap-y-1 py-3.5">
                <dt className="text-ink-soft">Type de bien</dt>
                <dd className="font-semibold">
                  {HOME_TYPE_OPTIONS.find((option) => option.value === search.homeType)?.label ??
                    "Tous les types"}
                </dd>
              </div>
              <div className="flex flex-wrap justify-between gap-x-6 gap-y-1 py-3.5">
                <dt className="text-ink-soft">Mise à prix maximale</dt>
                <dd className="font-semibold">
                  {typeof criteria.maxPrice === "number"
                    ? formatPrice(criteria.maxPrice)
                    : "Sans plafond"}
                </dd>
              </div>
            </dl>
            <p className="leading-relaxed">
              Ouvrez une fiche pour vérifier la date, la localisation et les caractéristiques du
              bien. {accessSentence(plan, unlockHighlights, now)}
            </p>
            <Link href="/annonce-exemple" className="text-action justify-self-start">
              Comprendre une analyse sur l’annonce exemple gratuite
            </Link>
            <div className="border-y border-rule py-5">
              <label
                className={`flex min-h-11 items-start gap-3 font-semibold ${
                  alertUnavailable !== null || busy ? "text-ink-soft" : "cursor-pointer"
                }`}
              >
                <input
                  type="checkbox"
                  checked={alertWanted}
                  disabled={alertUnavailable !== null || busy}
                  onChange={(event) => {
                    setWantsAlert(event.target.checked);
                    if (!event.target.checked) setEmailRecapVersion(null);
                  }}
                  aria-describedby="first-alert-help"
                  className={CHECKBOX}
                />
                <span>Créer ma première alerte avec ces critères</span>
              </label>
              <p id="first-alert-help" className={`mt-1 pl-8 ${HELP}`}>
                {alertUnavailable ??
                  "Facultatif. Les nouvelles ventes qui correspondent à ces critères apparaîtront dans les alertes de votre compte."}
              </p>
              <div className="mt-3 pl-8">
                {alertEmailEnabled ? (
                  <p className={HELP}>{ALERT_EMAIL_RECAP_ENABLED_TEXT}</p>
                ) : (
                  <>
                    <label
                      className={`flex min-h-11 items-start gap-3 font-semibold ${
                        emailBoxDisabled ? "text-ink-soft" : "cursor-pointer"
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={emailRecapWanted}
                        disabled={emailBoxDisabled}
                        onChange={(event) =>
                          setEmailRecapVersion(
                            event.target.checked ? firstAlert.consentText.version : null,
                          )
                        }
                        aria-describedby={
                          alertWanted
                            ? "first-alert-email-help"
                            : "first-alert-email-prerequisite first-alert-email-help"
                        }
                        className={CHECKBOX}
                      />
                      <span>{firstAlert.consentText.label}</span>
                    </label>
                    {alertWanted ? null : (
                      <p id="first-alert-email-prerequisite" className={`mt-1 pl-8 ${HELP}`}>
                        Cochez d’abord la case de l’alerte.
                      </p>
                    )}
                    <p id="first-alert-email-help" className={`mt-1 pl-8 ${HELP}`}>
                      {firstAlert.consentText.help}
                    </p>
                  </>
                )}
                {emailRecapWanted || (alertWanted && alertEmailEnabled) ? (
                  <p
                    data-testid="first-alert-timing"
                    className={`mt-3 leading-relaxed ${alertEmailEnabled ? "" : "pl-8"}`}
                  >
                    {firstAlert.timing}
                  </p>
                ) : null}
              </div>
              {marketingOffered ? (
                <label
                  className={`mt-4 flex min-h-11 items-start gap-3 font-semibold ${
                    busy ? "text-ink-soft" : "cursor-pointer"
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={wantsMarketing}
                    disabled={busy}
                    onChange={(event) => setWantsMarketing(event.target.checked)}
                    className={CHECKBOX}
                  />
                  <span>{MARKETING_EMAILS_CONSENT_TEXT}</span>
                </label>
              ) : null}
            </div>
            {suggestedSale && suggestedDue ? (
              <div data-testid="onboarding-suggested-sale" className="leading-relaxed">
                <p className="font-semibold">
                  Pour finir : ouvrez cette vente et voyez son plafond (contenu selon la vente).
                </p>
                <p className="title-row mt-4 text-[clamp(28px,2.7vw,42px)]">
                  {saleDisplayTitle(suggestedSale)}
                </p>
                <p className="mt-2 text-ink-soft">
                  {[
                    suggestedSale.city,
                    `Mise à prix : ${formatStartingPrice(suggestedSale.starting_price_eur)}`,
                    `${suggestedDue.closing ? "" : "Vente : "}${formatDueDate(suggestedDue)}`,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
              </div>
            ) : (
              <p data-testid="onboarding-next-action" className="font-semibold leading-relaxed">
                Pour finir : ouvrez une vente{" "}
                {criteria.department ? "de votre département" : "du catalogue"} et voyez le plafond
                (contenu selon la vente).
              </p>
            )}
          </div>
        )}
        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
          {step > 0 ? (
            <button
              type="button"
              onClick={() => setStep((current) => current - 1)}
              className="text-action"
            >
              Retour
            </button>
          ) : (
            <span />
          )}
          <div className="flex flex-wrap items-center justify-end gap-3">
            {suggestedSale ? (
              <Button size="lg" onClick={() => void finish("catalogue")} disabled={busy}>
                Voir toutes les ventes
              </Button>
            ) : null}
            <Button type="submit" variant="primary" size="lg" disabled={busy}>
              {saving
                ? "Création de l’alerte…"
                : step === steps.length - 1
                  ? returnTo
                    ? "Revenir à cette vente"
                    : suggestedSale
                      ? "Ouvrir cette vente"
                      : "Voir les biens"
                  : "Continuer"}
            </Button>
          </div>
        </div>
      </form>
      <Link href={returnTo ?? "/sales"} className="text-action mt-8 self-start">
        {returnTo ? "Passer et revenir à la fiche" : "Passer et explorer le catalogue"}
      </Link>
    </AuthPage>
  );
}
