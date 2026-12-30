import Link from "next/link";
import { LIST_INSET_CLASSES } from "./list-classes";
import { RankingExplanation } from "./RankingExplanation";

/** Page des audiences des prochains jours, jour par jour et tribunal par tribunal. */
const HEARINGS_PAGE_PATH = "/audiences-a-venir";

/**
 * Aide à la lecture des résultats, au pied de la liste : « Audiences de la semaine » et « Comment sont
 * classées les annonces ? ». La différence entre les types de vente est à côté de leur filtre
 * (`SaleTypeFilter`).
 */
export function ResultsHelp({
  investmentScore = false,
  pepites = false,
}: {
  investmentScore?: boolean;
  pepites?: boolean;
}) {
  return (
    <section aria-label="Aide à la lecture des résultats" className={LIST_INSET_CLASSES}>
      <Link href={HEARINGS_PAGE_PATH} className="ruled-link">
        Audiences de la semaine
      </Link>
      <RankingExplanation investmentScore={investmentScore} pepites={pepites} />
    </section>
  );
}
