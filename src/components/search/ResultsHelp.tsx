import Link from "next/link";
import { LIST_INSET_CLASSES } from "./list-classes";
import { RankingExplanation } from "./RankingExplanation";

/** Page qui explique les types de vente (tribunal, notaire, domaniales). */
export const SALE_TYPES_HELP_PATH = "/ventes-immobilieres-judiciaires#differences";

/** Page des audiences des prochains jours, jour par jour et tribunal par tribunal. */
const HEARINGS_PAGE_PATH = "/audiences-a-venir";

/**
 * Aide à la lecture des résultats, au pied de la liste : les trois liens qui occupaient une ligne
 * (et parfois deux, sur mobile) avant la première annonce. « Quelle différence entre les types de
 * vente ? », « Audiences de la semaine » et « Comment sont classées les annonces ? » restent à un
 * défilement, sans repousser les annonces sous la ligne de flottaison.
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
      <Link
        href={SALE_TYPES_HELP_PATH}
        // Affiché sur chaque visite de /sales : pas de préchargement de la page d'explication.
        prefetch={false}
        className="ruled-link"
      >
        Quelle différence entre les types de vente ?
      </Link>
      <Link href={HEARINGS_PAGE_PATH} className="ruled-link">
        Audiences de la semaine
      </Link>
      <RankingExplanation investmentScore={investmentScore} pepites={pepites} />
    </section>
  );
}
