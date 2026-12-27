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
import { Card, Notice, PageShell, buttonClasses } from "@/components/ui/primitives";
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

const TOGGLE_CLASS =
  "mt-3 flex items-center justify-between gap-3 rounded-lg border border-border bg-muted/20 px-4 py-3 text-sm";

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
  // Plan Analyse grâce à l'essai à l'inscription : pas d'abonnement, donc ni portail ni période payée.
  const launchOffer = plan?.launchOffer === true;
  const trialStatus = plan ? signupTrialStatusText(plan) : null;
  // Abonnement Analyse encore tenu chez Stripe (actif, résiliation programmée, essai, paiement en
  // retard, suspendu) : condition du bloc « Arrêter l'abonnement ou y renoncer ».
  const liveSubscription = hasLiveStripeSubscription(plan?.billing, plan?.currentPeriodEnd);
  const portal = billingPortalActions(plan);
  const subscriptionNotice = plan ? subscriptionProblem(plan, portal) : null;

  return (
    <PageShell
      eyebrow="Mon espace"
      title="Mon compte"
      description="Gérez votre abonnement, votre moyen de paiement et vos données personnelles."
      width="narrow"
    >
      <Card as="section" aria-labelledby="acc-id">
        <h2 id="acc-id" className="text-lg font-semibold text-foreground">
          Connexion
        </h2>
        <p className="mt-2 text-sm text-muted-foreground">
          Adresse email : <strong className="text-foreground">{user?.email ?? "—"}</strong>
        </p>
      </Card>

      <Card as="section" className="mt-6" aria-labelledby="acc-space">
        <h2 id="acc-space" className="text-lg font-semibold text-foreground">
          Mon espace
        </h2>
        <ul className="mt-3 grid gap-3 sm:grid-cols-2">
          {spaceLinks.map((link, index) => (
            <li key={link.href}>
              <Link
                href={link.href}
                aria-labelledby={`space-label-${index}`}
                aria-describedby={`space-description-${index}`}
                className="block h-full rounded-lg border border-border px-4 py-3 hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold-soft"
              >
                <span
                  id={`space-label-${index}`}
                  className="block text-sm font-semibold text-foreground"
                >
                  {link.label}
                </span>
                <span
                  id={`space-description-${index}`}
                  className="mt-0.5 block text-xs leading-relaxed text-muted-foreground"
                >
                  {spaceDescriptions[link.href]}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </Card>

      {user ? <AccountShareLinks userId={user.id} fallbackFocus={notificationsHeading} /> : null}

      <Card as="section" className="mt-6" aria-labelledby="acc-notifications">
        <h2
          id="acc-notifications"
          ref={notificationsHeading}
          tabIndex={-1}
          className="text-lg font-semibold text-foreground outline-none"
        >
          Notifications
        </h2>
        <p className="mt-2 text-sm text-muted-foreground">
          Les nouvelles ventes de vos alertes s’affichent dans la cloche de l’en-tête. L’email
          récapitulatif n’est envoyé que si vous l’activez ici ou depuis la cloche.
        </p>
        {user ? (
          <>
            <AlertEmailRecapToggle userId={user.id} className={TOGGLE_CLASS} />
            <SaleRemindersToggle userId={user.id} className={TOGGLE_CLASS} />
            <SaleResultsToggle userId={user.id} className={TOGGLE_CLASS} />
            <WeeklyDigestToggle userId={user.id} className={TOGGLE_CLASS} />
            <MarketingEmailsToggle userId={user.id} className={TOGGLE_CLASS} />
          </>
        ) : null}
      </Card>

      <Card as="section" className="mt-6" aria-labelledby="acc-investor">
        <h2 id="acc-investor" className="text-lg font-semibold text-foreground">
          Mon profil d’investisseur
        </h2>
        <p className="mt-2 text-sm text-muted-foreground">
          Facultatif. Ces hypothèses préremplissent le calcul de l’enchère plafond de chaque vente ;
          vous les modifiez ensuite vente par vente. Ce sont des simulations : elles ne garantissent
          aucun prix d’adjudication.
        </p>
        <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
          Donnée financière personnelle : elle n’est visible que de vous, jamais envoyée par email
          ni communiquée à des tiers (seul notre hébergeur, Supabase, la stocke). Elle est effacée
          avec votre compte, ou dès que vous cliquez sur « Effacer mon profil ». Voir la{" "}
          <Link href="/privacy" className="text-gold-text underline">
            politique de confidentialité
          </Link>
          .
        </p>
        {user ? <InvestorProfileForm userId={user.id} /> : null}
      </Card>

      {user ? <ExcludedPointsForm userId={user.id} /> : null}

      <Card as="section" className="mt-6" aria-labelledby="acc-sub">
        <h2 id="acc-sub" className="text-lg font-semibold text-foreground">
          Abonnement
        </h2>
        {planQuery.isError ? (
          <>
            <p role="alert" className="mt-2 text-sm text-danger">
              Impossible de lire votre abonnement pour le moment. Réessayez dans un instant.
            </p>
            <button
              type="button"
              disabled={planQuery.isFetching}
              onClick={() => void planQuery.refetch()}
              className={buttonClasses({ className: "mt-3 w-full sm:w-auto" })}
            >
              Réessayer
            </button>
          </>
        ) : (
          <p className="mt-2 text-sm text-muted-foreground">
            Offre actuelle :{" "}
            <strong className="text-foreground">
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
          <p data-testid="account-renewal" className="mt-1 text-sm font-medium text-foreground">
            {renewal.kind === "renews"
              ? `Prochain prélèvement : ${formatEuroCents(renewal.amountCents)} TTC le ${periodEnd}.`
              : `Résiliation enregistrée. Accès ouvert jusqu’au ${periodEnd}, aucun autre prélèvement.`}
          </p>
        ) : null}
        {launchOffer ? (
          <p
            role="status"
            data-testid="account-launch-offer"
            className="mt-3 rounded-lg border border-gold/30 bg-gold/10 p-3 text-sm leading-relaxed text-foreground"
          >
            {trialStatus ?? LAUNCH_OFFER_ACCOUNT_TEXT}
          </p>
        ) : trialStatus && !subscriptionNotice ? (
          // Abonné suspendu ou en impayé : la fin de son essai ne le concerne plus.
          <p
            role="status"
            data-testid="account-trial-ended"
            className="mt-3 rounded-lg border border-border bg-muted/40 p-3 text-sm leading-relaxed text-foreground"
          >
            {trialStatus}
          </p>
        ) : null}
        {subscriptionNotice}
        {plan && !plan.hasAnalysisAccess ? (
          <div className="mt-3 text-sm text-muted-foreground" data-testid="account-unlocks">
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
        <BillingActions openingSource="account_page" className="mt-4" hideHelper />
        {portal.manage ? (
          <p className="mt-3 text-xs leading-relaxed text-muted-foreground">
            « Gérer mon abonnement » ouvre le portail sécurisé Stripe : vous y changez de carte et
            téléchargez vos factures.
            {!portal.cancel
              ? null
              : " « Résilier mon abonnement » ouvre directement le formulaire de résiliation, à tout moment. La résiliation prend effet à la fin de la période mensuelle en cours."}
          </p>
        ) : portal.pastInvoices ? (
          <p className="mt-3 text-xs leading-relaxed text-muted-foreground">
            « Voir mes factures » ouvre le portail sécurisé Stripe, où vous téléchargez les factures
            de votre ancien abonnement.
          </p>
        ) : null}
        {liveSubscription ? (
          <div className="mt-5 border-t border-border pt-4" data-testid="account-withdrawal">
            <h3 className="text-base font-semibold text-foreground">
              {cancelled ? "Renoncer à l’abonnement" : "Arrêter l’abonnement ou y renoncer"}
            </h3>
            {cancelled ? null : (
              <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
                <strong className="text-foreground">Résilier</strong> : vous arrêtez les prochains
                prélèvements. La résiliation prend effet à la fin de la période mensuelle en cours.
              </p>
            )}
            <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
              <strong className="text-foreground">Renoncer au contrat</strong> : vous exercez votre
              droit de rétractation, dans le délai de 14 jours prévu à l’article 6 des conditions
              générales.
            </p>
            <Link
              href={WITHDRAWAL_PAGE_LINK.href}
              className={buttonClasses({ variant: "secondary", className: "mt-3" })}
            >
              {WITHDRAWAL_PAGE_LINK.label}
            </Link>
          </div>
        ) : null}
      </Card>

      {launchOffer && !liveSubscription ? (
        <AccountLaunchOfferEnd
          endsAt={plan?.trialEndsAt}
          extended={plan?.trialExtension === true}
        />
      ) : null}

      <Card as="section" className="mt-6" aria-labelledby="acc-data">
        <h2 id="acc-data" className="text-lg font-semibold text-foreground">
          Mes données
        </h2>
        <p className="mt-2 text-sm text-muted-foreground">
          Demandez l’accès, la rectification ou l’effacement de vos données.
        </p>
        <p className="mt-2 text-sm text-muted-foreground">
          Ce que nous faisons de vos données, dont votre profil d’investisseur, est expliqué dans la{" "}
          <Link href="/privacy" className="text-gold-text underline">
            politique de confidentialité
          </Link>
          .
        </p>
        <div className="mt-4 flex flex-wrap gap-3">
          <Link href="/mes-droits" className={buttonClasses()}>
            Exercer mes droits
          </Link>
          <Link href="/mes-droits" className={buttonClasses({ variant: "danger" })}>
            Demander la suppression de mon compte
          </Link>
        </div>
      </Card>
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
        className="mt-3"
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
      <Notice role="status" tone="warning" className="mt-3">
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
      <Notice role="status" tone="warning" className="mt-3" data-testid="account-suspension">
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
