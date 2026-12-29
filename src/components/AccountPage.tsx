"use client";

import Link from "next/link";
import { useRef, type ReactNode } from "react";
import { AccountLaunchOfferEnd } from "@/components/AccountLaunchOfferEnd";
import { AccountShareLinks } from "@/components/AccountShareLinks";
import { AlertEmailRecapToggle } from "@/components/AlertEmailRecapToggle";
import { BillingActions } from "@/components/BillingActions";
import { ExcludedPointsForm } from "@/components/ExcludedPointsForm";
import { InvestorProfileForm } from "@/components/InvestorProfileForm";
import { MarketingEmailsToggle } from "@/components/MarketingEmailsToggle";
import { SaleRemindersToggle } from "@/components/SaleRemindersToggle";
import { SaleResultsToggle } from "@/components/SaleResultsToggle";
import { WeeklyDigestToggle } from "@/components/WeeklyDigestToggle";
import { PageShell } from "@/components/PageShell";
import { LoadErrorNotice } from "@/components/LoadErrorNotice";
import { SplitSection } from "@/components/SplitSection";
import { Notice, buttonClasses } from "@/components/ui/primitives";
import { useAccessPlanQuery } from "@/hooks/use-access-plan";
import { useAuth } from "@/hooks/use-auth";
import { useSaleUnlocksOverview } from "@/hooks/use-sale-unlocks";
import { formatDate } from "@/lib/format/dates";
import { accountLinksFor, WITHDRAWAL_PAGE_LINK } from "@/lib/navigation";
import { LAUNCH_OFFER_ACCOUNT_TEXT, signupTrialStatusText } from "@/lib/launch-offer";
import {
  billingPortalActions,
  hasLiveStripeSubscription,
  type PlanEntitlements,
} from "@/lib/plans";
import { formatEuroCents } from "@/lib/sale-unlock-offer-texts";
import { unlockCreditsLine, unlockUsageLine } from "@/lib/sale-unlocks";

const SECTION = "py-10 lg:py-14";
const TOGGLE_CLASS = "flex items-start justify-between gap-8 border-t border-rule py-5";

/** Ce que l'on retrouve derrière chaque entrée de « Mon espace ». */
const SPACE_DESCRIPTIONS: Readonly<Record<string, string>> = {
  "/favoris": "Les ventes que vous suivez, sur tous vos appareils.",
  "/alertes": "Vos recherches enregistrées et les nouvelles ventes qui y correspondent.",
  "/compte/ventes-debloquees": "Les ventes que vous avez ouvertes en détail.",
  "/comparaisons": "Vos ventes mises côte à côte.",
};

/** Un compte gratuit retrouve aussi dans « Mes ventes » celles qu'il a débloquées une à une. */
const FREE_ACCOUNT_SPACE_DESCRIPTIONS: typeof SPACE_DESCRIPTIONS = {
  ...SPACE_DESCRIPTIONS,
  "/favoris": "Vos ventes suivies et débloquées, sur tous vos appareils.",
};

export function AccountPage() {
  const { user } = useAuth();
  // Section suivante : reçoit le focus quand « Mes liens de partage » disparaît avec son dernier lien.
  const notificationsHeading = useRef<HTMLHeadingElement>(null);
  const planQuery = useAccessPlanQuery(user?.id);
  const plan = planQuery.data?.plan;
  // Le déblocage du compte gratuit : seul un compte qui n'a pas déjà toutes les ventes le consomme.
  const unlocksQuery = useSaleUnlocksOverview(
    user?.id,
    Boolean(user) && plan != null && !plan.hasAnalysisAccess,
  );
  const unlockStatus = unlocksQuery.data?.status;
  // « Mon espace » : les mêmes entrées que le menu « Mon compte », sans cette page elle-même.
  const spaceLinks = accountLinksFor(plan?.hasAnalysisAccess).filter(
    (link) => link.href in SPACE_DESCRIPTIONS,
  );
  const spaceDescriptions =
    plan && !plan.hasAnalysisAccess ? FREE_ACCOUNT_SPACE_DESCRIPTIONS : SPACE_DESCRIPTIONS;
  const periodEnd = plan?.currentPeriodEnd ? formatDate(plan.currentPeriodEnd) : null;
  const renewal = plan?.hasAnalysisAccess ? plan.billing?.renewal : undefined;
  const cancelled = renewal?.kind === "ends";
  // Plan Analyse grâce à un essai prolongé : pas d'abonnement, donc ni portail ni période payée.
  const launchOffer = plan?.launchOffer === true;
  const trialStatus = plan ? signupTrialStatusText(plan) : null;
  // Abonnement Analyse encore tenu chez Stripe (actif, résiliation programmée, essai, paiement en
  // retard, suspendu) : condition du bloc « Arrêter l'abonnement ou y renoncer ».
  const liveSubscription = hasLiveStripeSubscription(plan?.billing, plan?.currentPeriodEnd);
  const portal = billingPortalActions(plan);
  const subscriptionNotice = plan ? subscriptionProblem(plan, portal) : null;

  return (
    <PageShell
      title="Mon compte"
      description="Gérez votre abonnement, votre moyen de paiement et vos données personnelles."
    >
      <SplitSection id="acc-id" title="Connexion" className={SECTION}>
        <p className="text-ink-soft">
          Adresse email : <strong className="text-brand-navy">{user?.email ?? "—"}</strong>
        </p>
      </SplitSection>

      <SplitSection id="acc-space" title="Mon espace" className={SECTION}>
        <ul className="border-b border-rule">
          {spaceLinks.map((link, index) => (
            <li key={link.href}>
              <Link
                href={link.href}
                aria-labelledby={`space-label-${index}`}
                aria-describedby={`space-description-${index}`}
                className="ruled-link py-4"
              >
                <span>
                  <span id={`space-label-${index}`} className="title-row block">
                    {link.label}
                  </span>
                  <span
                    id={`space-description-${index}`}
                    className="mt-1 block font-normal text-ink-soft"
                  >
                    {spaceDescriptions[link.href]}
                  </span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </SplitSection>

      {user ? <AccountShareLinks userId={user.id} fallbackFocus={notificationsHeading} /> : null}

      <SplitSection
        id="acc-notifications"
        title="Notifications"
        headingRef={notificationsHeading}
        className={SECTION}
      >
        <p className="text-ink-soft">
          Les nouvelles ventes de vos alertes s’affichent dans la cloche de l’en-tête. L’email
          récapitulatif n’est envoyé que si vous l’activez ici ou depuis la cloche.
        </p>
        {user ? (
          <div className="mt-7 border-b border-rule">
            <AlertEmailRecapToggle userId={user.id} className={TOGGLE_CLASS} />
            <SaleRemindersToggle userId={user.id} className={TOGGLE_CLASS} />
            <SaleResultsToggle userId={user.id} className={TOGGLE_CLASS} />
            <WeeklyDigestToggle userId={user.id} className={TOGGLE_CLASS} />
            <MarketingEmailsToggle userId={user.id} className={TOGGLE_CLASS} />
          </div>
        ) : null}
      </SplitSection>

      <SplitSection id="acc-investor" title="Mon profil d’investisseur" className={SECTION}>
        <p className="text-ink-soft">
          Facultatif. Ces hypothèses préremplissent le calcul de l’enchère plafond de chaque vente ;
          vous les modifiez ensuite vente par vente. Ce sont des simulations : elles ne garantissent
          aucun prix d’adjudication.
        </p>
        <p className="mt-3 text-sm leading-relaxed text-ink-soft">
          Donnée financière personnelle : elle n’est visible que de vous, jamais envoyée par email
          ni communiquée à des tiers (seul notre hébergeur, Supabase, la stocke). Elle est effacée
          avec votre compte, ou dès que vous cliquez sur « Effacer mon profil ». Voir la{" "}
          <Link
            href="/privacy"
            className="font-semibold text-brand-navy underline underline-offset-4"
          >
            politique de confidentialité
          </Link>
          .
        </p>
        {user ? <InvestorProfileForm userId={user.id} /> : null}
      </SplitSection>

      {user ? <ExcludedPointsForm userId={user.id} /> : null}

      <SplitSection id="acc-sub" title="Abonnement" className={SECTION}>
        {planQuery.isError ? (
          <LoadErrorNotice
            title="Impossible de lire votre abonnement pour le moment. Réessayez dans un instant."
            onRetry={() => void planQuery.refetch()}
            retrying={planQuery.isFetching}
          />
        ) : (
          <p className="mt-2 text-ink-soft">
            Offre actuelle :{" "}
            <strong className="text-brand-navy">
              {plan
                ? launchOffer
                  ? `${plan.label} · essai gratuit${plan.trialExtension ? " prolongé" : ""}`
                  : plan.label
                : "Chargement…"}
            </strong>
            {plan?.hasAnalysisAccess &&
            periodEnd &&
            !launchOffer &&
            !renewal &&
            !subscriptionNotice ? (
              liveSubscription ? (
                // Abonnement mensuel, sans savoir s'il se renouvelle ou s'arrête (`renewal` absent) :
                // la date est l'échéance, pas la fin d'un accès à durée fixe.
                <> · abonnement mensuel, prochaine échéance le {periodEnd}</>
              ) : (
                <> · accès jusqu’au {periodEnd}</>
              )
            ) : null}
          </p>
        )}
        {renewal && periodEnd ? (
          <p data-testid="account-renewal" className="mt-2 font-semibold text-brand-navy">
            {renewal.kind === "renews"
              ? `Prochain prélèvement : ${formatEuroCents(renewal.amountCents)} TTC le ${periodEnd}.`
              : `Résiliation enregistrée. Accès ouvert jusqu’au ${periodEnd}, aucun autre prélèvement.`}
          </p>
        ) : null}
        {launchOffer ? (
          <p
            role="status"
            data-testid="account-launch-offer"
            className="mt-5 bg-sand px-5 py-4 leading-relaxed text-brand-navy"
          >
            {trialStatus ?? LAUNCH_OFFER_ACCOUNT_TEXT}
          </p>
        ) : trialStatus && !subscriptionNotice ? (
          // Abonné suspendu ou en impayé : la fin de son essai ne le concerne plus.
          <p
            role="status"
            data-testid="account-trial-ended"
            className="mt-5 bg-sand px-5 py-4 leading-relaxed text-brand-navy"
          >
            {trialStatus}
          </p>
        ) : null}
        {subscriptionNotice}
        {plan && !plan.hasAnalysisAccess ? (
          <div className="mt-3 text-ink-soft" data-testid="account-unlocks">
            {unlocksQuery.isError ? (
              <p role="alert" className="text-danger">
                Le suivi de votre déblocage est indisponible pour le moment.
              </p>
            ) : unlockStatus ? (
              unlockStatus.analysisAccess ? null : (
                <>
                  <p>{unlockUsageLine(unlockStatus)}</p>
                  {unlockCreditsLine(unlockStatus) ? (
                    <p data-testid="account-unlock-credits">{unlockCreditsLine(unlockStatus)}</p>
                  ) : null}
                </>
              )
            ) : (
              <p>Chargement de votre déblocage…</p>
            )}
          </div>
        ) : null}
        <BillingActions openingSource="account_page" className="mt-6" hideHelper />
        {portal.manage ? (
          <p className="mt-4 text-sm leading-relaxed text-ink-soft">
            « Gérer mon abonnement » ouvre le portail sécurisé Stripe : vous y changez de carte et
            téléchargez vos factures.
            {!portal.cancel
              ? null
              : " « Résilier mon abonnement » ouvre directement le formulaire de résiliation, à tout moment. La résiliation prend effet à la fin de la période mensuelle en cours."}
          </p>
        ) : portal.pastInvoices ? (
          <p className="mt-4 text-sm leading-relaxed text-ink-soft">
            « Voir mes factures » ouvre le portail sécurisé Stripe, où vous téléchargez les factures
            de votre ancien abonnement.
          </p>
        ) : null}
        {liveSubscription ? (
          <div className="mt-9 border-t border-rule pt-6" data-testid="account-withdrawal">
            <h3 className="title-row">
              {cancelled ? "Renoncer à l’abonnement" : "Arrêter l’abonnement ou y renoncer"}
            </h3>
            {cancelled ? null : (
              <p className="mt-3 leading-relaxed text-ink-soft">
                <strong className="text-brand-navy">Résilier</strong> : vous arrêtez les prochains
                prélèvements. La résiliation prend effet à la fin de la période mensuelle en cours.
              </p>
            )}
            <p className="mt-3 leading-relaxed text-ink-soft">
              <strong className="text-brand-navy">Renoncer au contrat</strong> : vous exercez votre
              droit de rétractation, dans le délai de 14 jours prévu à l’article 6 des conditions
              générales.
            </p>
            <Link
              href={WITHDRAWAL_PAGE_LINK.href}
              className={buttonClasses({ variant: "secondary", className: "mt-5" })}
            >
              {WITHDRAWAL_PAGE_LINK.label}
            </Link>
          </div>
        ) : null}
      </SplitSection>

      {launchOffer && !liveSubscription ? (
        <AccountLaunchOfferEnd
          endsAt={plan?.trialEndsAt}
          extended={plan?.trialExtension === true}
        />
      ) : null}

      <SplitSection id="acc-data" title="Mes données" className={SECTION}>
        <p className="text-ink-soft">
          Demandez l’accès, la rectification ou l’effacement de vos données.
        </p>
        <p className="mt-2 text-ink-soft">
          Ce que nous faisons de vos données, dont votre profil d’investisseur, est expliqué dans la{" "}
          <Link
            href="/privacy"
            className="font-semibold text-brand-navy underline underline-offset-4"
          >
            politique de confidentialité
          </Link>
          .
        </p>
        <div className="mt-6 flex flex-wrap gap-3">
          <Link href="/mes-droits" className={buttonClasses()}>
            Exercer mes droits
          </Link>
          <Link href="/mes-droits" className={buttonClasses({ variant: "danger" })}>
            Demander la suppression de mon compte
          </Link>
        </div>
      </SplitSection>
    </PageShell>
  );
}

/** Le message de l'abonnement qui n'ouvre pas (ou bientôt plus) l'accès : un seul par état. */
function subscriptionProblem(
  { billing, hasAnalysisAccess }: PlanEntitlements,
  /** Boutons affichés sous le message : il ne cite qu'eux. */
  portal: ReturnType<typeof billingPortalActions>,
): ReactNode {
  const contactLink = (
    <Link href="/contact" className="underline">
      la page Contact
    </Link>
  );
  if (billing?.suspendedByDispute) {
    return (
      <Notice
        role="status"
        tone="warning"
        className="mt-5"
        data-testid="account-dispute-suspension"
      >
        <strong className="block">Abonnement suspendu</strong> Votre banque nous a informés de la
        contestation d’un paiement de votre abonnement. Votre accès Analyse est suspendu jusqu’à la
        fin de la contestation, et aucun prélèvement n’est effectué pendant cette suspension.{" "}
        {portal.cancel
          ? "Vous pouvez résilier à tout moment avec le bouton « Résilier mon abonnement » ci-dessous ; votre compte Découverte et vos données restent accessibles."
          : "Votre compte Découverte et vos données restent accessibles."}
      </Notice>
    );
  }
  if (billing?.status === "past_due") {
    const graceEnd = billing.graceEndsAt ? formatDate(billing.graceEndsAt) : null;
    return (
      <Notice role="status" tone="warning" className="mt-5">
        {hasAnalysisAccess ? (
          <>
            Votre dernier paiement a échoué. Mettez à jour votre moyen de paiement
            {graceEnd ? <> avant le {graceEnd}</> : null} pour conserver l’accès aux outils Analyse.
          </>
        ) : (
          <>
            Votre dernier paiement a échoué et votre accès aux outils Analyse est fermé
            {graceEnd ? <> depuis le {graceEnd}</> : null}. Pour le retrouver,{" "}
            {portal.manage ? (
              "mettez à jour votre moyen de paiement avec « Gérer mon abonnement » ci-dessous"
            ) : (
              <>écrivez-nous depuis {contactLink}</>
            )}
            .
          </>
        )}
      </Notice>
    );
  }
  if (billing?.status === "paused" && !hasAnalysisAccess) {
    return (
      <Notice role="status" tone="warning" className="mt-5" data-testid="account-suspension">
        <strong className="block">Abonnement suspendu</strong> Votre accès aux outils Analyse est
        suspendu : un paiement n’a pas abouti, ou l’abonnement a été mis en pause.{" "}
        {portal.manage
          ? "Vérifiez votre moyen de paiement avec « Gérer mon abonnement » ci-dessous. Si tout est en ordre, écrivez-nous"
          : "Écrivez-nous"}{" "}
        depuis {contactLink}.
      </Notice>
    );
  }
  return null;
}
