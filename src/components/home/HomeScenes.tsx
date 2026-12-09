import Link from "next/link";
import { formatNumber } from "@/lib/format";
import type { HomeCatalogueSummary } from "@/lib/home-catalogue-summary.server";
import { ArrowRight } from "./HomeIcons";
import { HomePainting } from "./HomePainting";
import { HomeBrowseWithoutAccount, HomePrimaryAction } from "./HomePrimaryAction";
import styles from "./HomePage.module.css";
import scenes from "./HomeScenes.module.css";

/*
 * Les sections peintes de l'accueil (refonte du 24/11/2026, réduites le 09/12/2026 : la scène du
 * dossier, les quatre réponses et le chemin laissent la place à la démonstration et aux profils).
 * Tout est lisible sans script : la scène épinglée du dernier écran, les entrées et les boucles vidéo
 * sont ajoutées par `HomeScrollScenes`, qui lit les attributs `data-home-*` posés ici.
 */

/** Les règles d'une vente au tribunal, telles que la FAQ de la page les détaille (mêmes articles). */
const RULES: ReadonlyArray<{ value: string; label: string; note: string }> = [
  {
    value: "10 %",
    label: "de la mise à prix, remis en garantie à votre avocat avant l’audience",
    note: "3 000 € au minimum · art. R. 322-41",
  },
  {
    value: "10 jours",
    label: "pendant lesquels une surenchère du dixième peut rouvrir la vente",
    note: "art. R. 322-50 et R. 322-51",
  },
  {
    value: "2 mois",
    label: "pour payer le prix et les frais après l’adjudication définitive",
    note: "sinon le bien est remis en vente",
  },
  {
    value: "0",
    label: "condition suspensive de prêt, en principe",
    note: "le financement se prépare avant l’audience",
  },
  {
    value: "1 avocat",
    label: "inscrit au barreau du tribunal, pour porter vos enchères",
    note: "Immojudis ne porte pas d’enchères",
  },
];

/**
 * De l'annonce à l'audience : les quatre gestes en titre, puis les règles du tribunal en cinq
 * repères, à côté de la peinture de la salle d'audience.
 */
export function HomeRules() {
  return (
    <section id="regles" className={scenes.rules} aria-labelledby="rules-title">
      <div className={styles.container}>
        <div className={scenes.rulesTop}>
          <div className={scenes.rulesIntro}>
            <h2 id="rules-title" className={scenes.giant}>
              {["Repérez.", "Lisez.", "Chiffrez.", "Confiez votre limite", "à l’avocat."].map(
                (line) => (
                  <span key={line} data-home-fx="rise">
                    <span>{line}</span>{" "}
                  </span>
                ),
              )}
            </h2>
            <p className={styles.lead}>
              Immojudis ne porte pas d’enchères : au tribunal, un avocat inscrit au barreau enchérit
              pour vous, et vous lui donnez votre limite. Les règles de la vente, elles, ne se
              négocient pas.
            </p>
          </div>
          <div data-home-fx="pop">
            <HomePainting
              name="07-audience"
              alt="Peinture : des avocats en robe et des personnages de la Renaissance regardent le téléphone que tient une femme au centre."
              sizes="(max-width: 960px) 100vw, 45vw"
              className={scenes.rulesPainting}
            />
          </div>
        </div>
        <dl className={scenes.facts}>
          {RULES.map((rule) => (
            <div key={rule.value} className={scenes.fact} data-home-fx="pop">
              <dt>
                {rule.label}
                <small>{rule.note}</small>
              </dt>
              <dd>{rule.value}</dd>
            </div>
          ))}
          <div className={`${scenes.fact} ${scenes.factGuide}`} data-home-fx="pop">
            <dt>Préparez la vente avant d’entrer dans la salle.</dt>
            <dd>
              <Link href="/ventes-immobilieres-judiciaires" className={styles.textLink}>
                Lire le guide <ArrowRight aria-hidden size={16} />
              </Link>
            </dd>
          </div>
        </dl>
      </div>
    </section>
  );
}

/**
 * Dernier écran : la même action principale qu'ailleurs, sur la peinture de la clé. Avec le script,
 * la peinture entre petite puis grandit jusqu'à remplir l'écran pendant que la phrase laisse la
 * place à l'action.
 */
export function HomeClosing({
  summary,
  departments,
}: {
  summary: HomeCatalogueSummary | null;
  departments: number | null;
}) {
  return (
    <section className={scenes.closing} aria-labelledby="closing-title" data-home-scene="closing">
      <div className={scenes.closingPin}>
        <div className={scenes.grow} data-home-grow="">
          <HomePainting name="08-cle" alt="" sizes="100vw" className={scenes.growPainting} />
          <div className={scenes.growText}>
            <h2 id="closing-title" data-home-grow-one="">
              La salle d’audience n’est pas l’endroit où réfléchir.
            </h2>
            <div className={scenes.growAction} data-home-grow-two="">
              <p className={scenes.growLead}>Repérez la vente. Arrivez avec votre limite.</p>
              {summary ? (
                <p>
                  {formatNumber(summary.count)} vente{summary.count > 1 ? "s" : ""} à venir
                  {departments
                    ? ` dans ${formatNumber(departments)} département${departments > 1 ? "s" : ""}`
                    : ""}
                  , sur une seule carte.
                </p>
              ) : null}
              <HomePrimaryAction />
              <HomeBrowseWithoutAccount className={styles.textLink} />
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
