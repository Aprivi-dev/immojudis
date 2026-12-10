import "server-only";
import { buildCeilingHypotheses, type CeilingUserChoices } from "@/lib/bid-ceiling-defaults";
import {
  CEILING_PROFILES,
  computeCeilingPlan,
  marginPctFor,
  type CeilingHypotheses,
  type CeilingPlan,
  type CeilingStep,
} from "@/lib/bid-ceiling-engine";
import { UNPROFITABLE_EXPLANATION } from "@/lib/bid-ceiling-gaps";
import { EXAMPLE_SALE_RECORDS, exampleCeilingChoices } from "@/lib/example-sale";
import { formatNumber, formatPrice } from "@/lib/format";
import { estimateWorksBudget, WORKS_SCENARIOS } from "@/lib/profitability";
import {
  HOME_DEMO_ANCHOR,
  homeDemoScenarioIndex,
  type HomeDemoData,
  type HomeDemoLine,
  type HomeDemoSetting,
} from "./home-demo";
import { HomeDemoControls } from "./HomeDemoControls";
import { HomeDemoActions } from "./HomePrimaryAction";
import styles from "./HomePage.module.css";

/*
 * La démonstration de l'accueil : l'exemple fictif de Bordeaux (celui de /annonce-exemple), dont
 * trois réglages font varier l'enchère plafond. Chaque réglage s'ajoute aux choix de départ de
 * l'exemple (`exampleCeilingChoices`) et passe par le moteur du plafond (`buildCeilingHypotheses`,
 * `computeCeilingPlan`), au rendu de la page : le navigateur reçoit les résultats, ni le moteur ni
 * l'exemple. Les positions de départ sont celles que donnent les choix de départ, si bien que la
 * démonstration s'ouvre sur le plafond de /annonce-exemple.
 */

const EXAMPLE = EXAMPLE_SALE_RECORDS.bordeaux;

/** Une donnée de l'exemple sans laquelle la démonstration serait fausse : le rendu s'arrête. */
function required(value: number | null | undefined, what: string): number {
  if (value == null || !Number.isFinite(value) || value <= 0) {
    throw new Error(`Démonstration de l'accueil : ${what} de l'exemple manquante.`);
  }
  return value;
}

const SURFACE = required(EXAMPLE.sale.app_surface_m2, "surface");
const STARTING_PRICE = required(EXAMPLE.sale.starting_price_eur, "mise à prix");

/** Les hypothèses du moteur pour un réglage, posé sur les choix de départ de l'exemple. */
function hypothesesFor(setting: CeilingUserChoices): CeilingHypotheses {
  return buildCeilingHypotheses(EXAMPLE.sale, EXAMPLE.marketEstimate, {
    ...exampleCeilingChoices("bordeaux"),
    ...setting,
  });
}

/** Une position d'un curseur : son texte, le réglage qu'elle pose, et comment la reconnaître. */
type DemoOption = {
  text: string;
  choices: CeilingUserChoices;
  matches: (h: CeilingHypotheses) => boolean;
};

type DemoSetting = { id: HomeDemoSetting["id"]; label: string; options: readonly DemoOption[] };

/** Écart entre deux délais de libération proposés, autour du délai que le moteur retient. */
const RELEASE_STEP_MONTHS = 6;

function demoSettings(start: CeilingHypotheses): readonly DemoSetting[] {
  const release = start.occupation.releaseMonths;
  const occupied = [release - RELEASE_STEP_MONTHS, release, release + RELEASE_STEP_MONTHS];
  if (occupied[0]! <= 0)
    throw new Error("Démonstration de l'accueil : délai de libération trop court.");
  return [
    {
      id: "works",
      label: "Travaux",
      // Les niveaux du moteur, chiffrés comme sur la fiche (prix au m² × surface).
      options: [
        {
          text: "Sans travaux",
          choices: { works: { key: "aucun", amount: 0 } },
          matches: (h) => h.works.key === "aucun",
        },
        ...WORKS_SCENARIOS.map(
          (scenario): DemoOption => ({
            text: `${scenario.label} · ${formatPrice(estimateWorksBudget(SURFACE, scenario.key))}`,
            choices: {
              works: { key: scenario.key, amount: estimateWorksBudget(SURFACE, scenario.key) },
            },
            matches: (h) => h.works.key === scenario.key,
          }),
        ),
      ],
    },
    {
      id: "margin",
      label: "Marge de sécurité",
      // Les profils du simulateur, avec la marge que le moteur leur donne pour ce projet.
      options: CEILING_PROFILES.map(
        (profile): DemoOption => ({
          text: `${profile.label} · ${formatNumber(
            marginPctFor(hypothesesFor({ profile: profile.key })),
          )}\u00a0% sous la valeur`,
          choices: { profile: profile.key },
          matches: (h) => h.profile === profile.key && h.customMarginPct == null,
        }),
      ),
    },
    {
      id: "occupation",
      label: "Occupation",
      options: [
        {
          text: "Libre",
          choices: { occupation: "libre" },
          matches: (h) => h.occupation.case === "libre",
        },
        ...occupied.map(
          (months): DemoOption => ({
            text: `Occupé, libéré en ${formatNumber(months)} mois`,
            choices: { occupation: "occupe", releaseMonths: months },
            matches: (h) => h.occupation.case === "occupe" && h.occupation.releaseMonths === months,
          }),
        ),
      ],
    },
  ];
}

/** La position que les choix de départ donnent à un curseur ; aucune : le rendu s'arrête. */
function startPosition(setting: DemoSetting, start: CeilingHypotheses): number {
  const position = setting.options.findIndex((option) => option.matches(start));
  if (position < 0) {
    throw new Error(`Démonstration de l'accueil : aucun réglage « ${setting.label} » de départ.`);
  }
  return position;
}

/**
 * Le réglage de chaque combinaison de positions, dans l'ordre de `homeDemoScenarioIndex` (le premier
 * curseur varie le plus lentement).
 */
function combinations(settings: readonly DemoSetting[]): CeilingUserChoices[] {
  return settings.reduce<CeilingUserChoices[]>(
    (done, setting) =>
      done.flatMap((choices) =>
        setting.options.map((option) => ({ ...choices, ...option.choices })),
      ),
    [{}],
  );
}

/**
 * La phrase sous le plafond, propre à l'accueil : le montant que donnent les hypothèses, puis sa
 * place par rapport à la mise à prix. Jamais « vous pouvez enchérir jusqu'à » : la démonstration
 * montre un calcul, elle ne fixe la limite de personne.
 */
export function homeDemoSummary(
  plan: Pick<CeilingPlan, "reachable" | "maxBid" | "startingPriceGap">,
): string {
  if (!plan.reachable) return UNPROFITABLE_EXPLANATION;
  const amount = `Avec ces hypothèses, le plafond calculé est de ${formatPrice(plan.maxBid)}.`;
  const gap = plan.startingPriceGap;
  if (gap == null) return amount;
  if (gap === 0) return `${amount} C’est exactement la mise à prix.`;
  return gap > 0
    ? `${amount} C’est ${formatPrice(gap)} au-dessus de la mise à prix.`
    : `${amount} C’est ${formatPrice(-gap)} sous la mise à prix.`;
}

/**
 * Montant d'une ligne du calcul, signé : « − 12 000 € » pour ce qui se retire, « + 3 000 € » pour ce
 * qui s'ajoute, rien pour un départ, un sous-total ou le résultat ; espace insécable après le signe.
 * Le simulateur de la fiche (`CeilingPlanner`) écrit le même signe en ligne : le partager alourdissait
 * le JavaScript de la fiche au-delà de son budget.
 */
function homeDemoStepAmount(step: Pick<CeilingStep, "kind" | "amount">): string {
  const sign = step.kind === "minus" ? "−\u00a0" : step.kind === "add" ? "+\u00a0" : "";
  return `${sign}${formatPrice(Math.abs(step.amount))}`;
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

function scenario(plan: CeilingPlan, add: (text: string) => number) {
  const lines = plan.steps.map(
    (step): HomeDemoLine => [
      step.kind,
      add(step.label),
      add(homeDemoStepAmount(step)),
      add(step.detail),
    ],
  );
  return {
    limit: add(plan.reachable ? formatPrice(plan.maxBid) : "Aucune enchère"),
    summary: add(homeDemoSummary(plan)),
    lines,
  };
}

/**
 * Tous les réglages des trois curseurs, calculés par le moteur. `choices` : le réglage de chaque
 * calcul, dans le même ordre que `scenarios` (lu par les tests, jamais envoyé au navigateur).
 */
export function homeDemoCalculations(): { data: HomeDemoData; choices: CeilingUserChoices[] } {
  const start = hypothesesFor({});
  const settings = demoSettings(start);
  const { texts, add } = textTable();
  const shown: HomeDemoSetting[] = settings.map((setting) => ({
    id: setting.id,
    label: add(setting.label),
    options: setting.options.map((option) => add(option.text)),
    initial: startPosition(setting, start),
  }));
  const choices = combinations(settings);
  const plans = choices.map((setting) => computeCeilingPlan(hypothesesFor(setting)));
  // Les positions de départ désignent le calcul des choix de départ, sinon les rangs sont décalés.
  const initial =
    plans[
      homeDemoScenarioIndex(
        shown,
        shown.map((setting) => setting.initial),
      )
    ];
  if (!initial || initial.maxBid !== computeCeilingPlan(start).maxBid) {
    throw new Error("Démonstration de l'accueil : le calcul de départ ne correspond pas.");
  }
  const scenarios = plans.map((plan) => scenario(plan, add));
  return { data: { texts, settings: shown, scenarios }, choices };
}

/** Ce que reçoit le navigateur : les textes, les curseurs et les calculs. */
export function homeDemoData(): HomeDemoData {
  return homeDemoCalculations().data;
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
            Exemple fictif : un appartement de {formatNumber(SURFACE)}&nbsp;m² à {sale.city}, mise à
            prix {formatPrice(STARTING_PRICE)}. Changez les travaux, la marge de sécurité ou
            l’occupation : l’enchère plafond se recalcule, et chaque ligne dit d’où elle vient.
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
