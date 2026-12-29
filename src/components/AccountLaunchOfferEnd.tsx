import { SplitSection } from "@/components/SplitSection";
import {
  LAUNCH_OFFER_DATA_TEXT,
  LAUNCH_OFFER_DURATION_TEXT,
  signupTrialDateLabel,
} from "@/lib/launch-offer";
import {
  LAUNCH_OFFER_END_NEEDS_ANALYSIS,
  LAUNCH_OFFER_END_STAYS,
} from "@/lib/launch-offer-end-lists";

/**
 * Ce qui restera au compte à la fin de son essai gratuit, dit à l'avance et sans pression : ni compte
 * à rebours, ni incitation à s'abonner (la date est dans le bloc « Abonnement »). Les listes sont
 * celles de `launch-offer-end-lists.ts`.
 * Affiché dans /compte seulement pendant l'essai (compte sans abonnement réel). `endsAt` : la fin de
 * l'essai du compte (`plan.trialEndsAt`), ou, si l'administrateur l'a prolongé (`extended`), la fin de
 * la prolongation. Un seul email annonce aussi cette fin, à J+5, quand `TRIAL_END_EMAIL_MODE` est ouvert
 * (`trial-end-email.ts`, mêmes listes) ; il n'y a pas d'autre rappel.
 */
export function AccountLaunchOfferEnd({
  endsAt,
  extended = false,
}: {
  endsAt?: string | null;
  extended?: boolean;
} = {}) {
  const stays = LAUNCH_OFFER_END_STAYS;
  const needsAnalysis = LAUNCH_OFFER_END_NEEDS_ANALYSIS;
  return (
    <div data-testid="account-offer-end">
      <SplitSection id="acc-offer-end" title="À la fin de votre essai" className="py-10 lg:py-14">
        {endsAt ? (
          <p data-testid="account-offer-end-date" className="mb-3 font-semibold">
            {extended
              ? "Votre essai gratuit, prolongé, se termine le "
              : "Votre essai gratuit se termine le "}
            {signupTrialDateLabel(endsAt)}.
          </p>
        ) : null}
        <p className="mb-3 leading-relaxed text-ink-soft">{LAUNCH_OFFER_DURATION_TEXT}</p>
        <p className="mb-3 leading-relaxed text-ink-soft">
          {LAUNCH_OFFER_DATA_TEXT} Les fonctions qui se ferment à la fin de l’essai sont listées
          ci-dessous.
        </p>
        <div className="mt-7 grid gap-x-10 gap-y-8 sm:grid-cols-2">
          <div>
            <h3 className="title-row">Ce qui reste gratuit</h3>
            <ul className="mt-3 divide-y divide-rule border-y border-rule text-ink-soft">
              {stays.map((item) => (
                <li key={item} className="py-2.5">
                  {item}
                </li>
              ))}
            </ul>
          </div>
          <div>
            <h3 className="title-row">Ce qui demandera l’offre Analyse</h3>
            <ul className="mt-3 divide-y divide-rule border-y border-rule text-ink-soft">
              {needsAnalysis.map((item) => (
                <li key={item} className="py-2.5">
                  {item}
                </li>
              ))}
            </ul>
          </div>
        </div>
      </SplitSection>
    </div>
  );
}
