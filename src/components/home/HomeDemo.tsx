import { buildCeilingHypotheses, type CeilingUserChoices } from "@/lib/bid-ceiling-defaults";
import {
  computeCeilingPlan,
  type CeilingPlan,
  type OccupationCase,
} from "@/lib/bid-ceiling-engine";
import { UNPROFITABLE_EXPLANATION } from "@/lib/bid-ceiling-gaps";
import { describeCeilingStartGap } from "@/lib/ceiling-start-gap";
import { EXAMPLE_SALE_RECORDS } from "@/lib/example-sale";
import { formatNumber, formatPrice } from "@/lib/format";
import { estimateWorksBudget, WORKS_SCENARIOS, type WorksScenarioKey } from "@/lib/profitability";
import {
  HOME_DEMO_ANCHOR,
  type HomeDemoData,
  type HomeDemoLine,
  type HomeDemoSetting,
} from "./home-demo";
import { HomeDemoControls } from "./HomeDemoControls";
import { HomeDemoActions } from "./HomePrimaryAction";
import styles from "./HomePage.module.css";

/*
 * La démonstration de l'accueil : l'exemple fictif de Bordeaux (celui de /annonce-exemple), dont
 * trois réglages font varier l'enchère plafond. Chaque réglage est calculé ici, au rendu de la page,
 * par le moteur du plafond (`buildCeilingHypotheses`, `computeCeilingPlan`) avec les mêmes choix de
 * départ que /annonce-exemple : le navigateur reçoit les résultats, ni le moteur ni l'exemple.
 */

const EXAMPLE = EXAMPLE_SALE_RECORDS.bordeaux;

/** Travaux : les niveaux du moteur, chiffrés comme sur la fiche (prix au m² × surface). */
type WorksLevel = "aucun" | WorksScenarioKey;
const WORKS_LEVELS: readonly WorksLevel[] = ["aucun", "rafraichissement", "confort", "premium"];
/** Marge de sécurité sous la valeur, en % : celles des profils Offensif, Équilibré, Prudent. */
const MARGIN_LEVELS: readonly number[] = [5, 10, 15];
/** Occupation : libre, ou occupé avec un délai de libération (le moteur en compte 12 par défaut). */
const OCCUPATION_LEVELS: ReadonlyArray<{ occupation: OccupationCase; releaseMonths?: number }> = [
  { occupation: "libre" },
  { occupation: "occupe", releaseMonths: 6 },
  { occupation: "occupe", releaseMonths: 12 },
  { occupation: "occupe", releaseMonths: 18 },
];
/** Réglage de départ : celui de /annonce-exemple (rafraîchissement, profil équilibré, occupé). */
const INITIAL = { works: 1, margin: 1, occupation: 2 } as const;

function worksAmount(key: WorksLevel): number {
  return key === "aucun" ? 0 : estimateWorksBudget(EXAMPLE.sale.app_surface_m2, key);
}

function worksLabel(key: WorksLevel): string {
  const scenario = WORKS_SCENARIOS.find((item) => item.key === key);
  return scenario ? `${scenario.label} · ${formatPrice(worksAmount(key))}` : "Aucuns travaux";
}

function signedAmount(kind: HomeDemoLine[0], amount: number): string {
  const sign = kind === "minus" ? "−\u00a0" : kind === "add" ? "+\u00a0" : "";
  return `${sign}${formatPrice(Math.abs(amount))}`;
}

/** Les textes de la démonstration, chacun envoyé une fois : `add` rend son rang. */
function textTable() {
  const texts: string[] = [];
  const ranks = new Map<string, number>();
  const add = (text: string) => {
    let rank = ranks.get(text);
    if (rank === undefined) {
      rank = texts.push(text) - 1;
      ranks.set(text, rank);
    }
    return rank;
  };
  return { texts, add };
}

function planFor(works: WorksLevel, margin: number, level: (typeof OCCUPATION_LEVELS)[number]) {
  const choices: CeilingUserChoices = {
    works: { key: works, amount: worksAmount(works) },
    customMarginPct: margin,
    occupation: level.occupation,
    releaseMonths: level.releaseMonths ?? null,
  };
  return computeCeilingPlan(buildCeilingHypotheses(EXAMPLE.sale, EXAMPLE.marketEstimate, choices));
}

/** Tous les réglages des trois curseurs, calculés par le moteur. */
export function homeDemoData(): HomeDemoData {
  const { texts, add } = textTable();
  const settings: HomeDemoSetting[] = [
    {
      id: "works",
      label: add("Travaux"),
      options: WORKS_LEVELS.map((key) => add(worksLabel(key))),
      initial: INITIAL.works,
    },
    {
      id: "margin",
      label: add("Marge de sécurité"),
      options: MARGIN_LEVELS.map((margin) => add(`${formatNumber(margin)}\u00a0% sous la valeur`)),
      initial: INITIAL.margin,
    },
    {
      id: "occupation",
      label: add("Occupation"),
      options: OCCUPATION_LEVELS.map((level) =>
        add(
          level.occupation === "libre"
            ? "Libre"
            : `Occupé, libéré en ${formatNumber(level.releaseMonths ?? 0)} mois`,
        ),
      ),
      initial: INITIAL.occupation,
    },
  ];
  const scenarios = WORKS_LEVELS.flatMap((works) =>
    MARGIN_LEVELS.flatMap((margin) =>
      OCCUPATION_LEVELS.map((level) => scenario(planFor(works, margin, level), add)),
    ),
  );
  return { texts, settings, scenarios };
}

function scenario(plan: CeilingPlan, add: (text: string) => number) {
  const lines = plan.steps.map(
    (step): HomeDemoLine => [
      step.kind,
      add(step.label),
      add(signedAmount(step.kind, step.amount)),
      add(step.detail),
    ],
  );
  const summary =
    describeCeilingStartGap(plan, EXAMPLE.sale.starting_price_eur)?.text ??
    UNPROFITABLE_EXPLANATION;
  return {
    limit: add(plan.reachable ? formatPrice(plan.maxBid) : "Aucune enchère"),
    summary: add(summary),
    lines,
  };
}

/**
 * La démonstration, deuxième section de l'accueil. Le texte, l'exemple et le calcul de départ sont
 * dans le HTML ; les curseurs ne font que choisir un calcul déjà fait.
 */
export function HomeDemo() {
  const { sale } = EXAMPLE;
  return (
    <section
      id={HOME_DEMO_ANCHOR}
      className={`${styles.section} ${styles.demoSection}`}
      aria-labelledby="demo-title"
    >
      <div className={styles.container}>
        <div className={styles.head}>
          <p className={styles.eyebrow}>Démonstration sur un exemple fictif</p>
          <h2 id="demo-title" className={styles.h2}>
            Réglez trois curseurs. Votre limite bouge.
          </h2>
          <p className={styles.lead}>
            Exemple fictif : un appartement de {formatNumber(sale.app_surface_m2 ?? 0)}&nbsp;m² à{" "}
            {sale.city}, mise à prix {formatPrice(sale.starting_price_eur ?? 0)}. Changez les
            travaux, la marge de sécurité ou l’occupation : l’enchère plafond se recalcule, et
            chaque ligne dit d’où elle vient.
          </p>
        </div>
        <HomeDemoControls data={homeDemoData()} />
        <div className={styles.demoActions}>
          <HomeDemoActions />
        </div>
      </div>
    </section>
  );
}
