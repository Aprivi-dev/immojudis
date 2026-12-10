// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildCeilingHypotheses } from "@/lib/bid-ceiling-defaults";
import { CEILING_PROFILES, computeCeilingPlan, marginPctFor } from "@/lib/bid-ceiling-engine";
import {
  EXAMPLE_SALE_RECORDS,
  exampleCeilingChoices,
  exampleHeadlineFigures,
} from "@/lib/example-sale";
import { formatPrice } from "@/lib/format";
import { WORKS_SCENARIOS } from "@/lib/profitability";

const mocks = vi.hoisted(() => ({ track: vi.fn() }));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: null, loading: false }) }));
vi.mock("@/hooks/use-launch-offer", () => ({
  useLaunchOffer: () => ({ active: false, pending: false }),
}));
vi.mock("@/lib/product-events", () => ({ trackProductEvent: mocks.track }));

import { HOME_DEMO_DISCLAIMER, homeDemoScenarioIndex } from "./home-demo";
import { HomeDemo, homeDemoCalculations, homeDemoSummary } from "./HomeDemo";
import { HomeDemoControls } from "./HomeDemoControls";

beforeEach(() => mocks.track.mockClear());
afterEach(cleanup);

const { data, choices } = homeDemoCalculations();
const text = (rank: number) => data.texts[rank];
const initial = data.settings.map((setting) => setting.initial);
const scenarioAt = (positions: number[]) =>
  data.scenarios[homeDemoScenarioIndex(data.settings, positions)]!;
const { sale, marketEstimate } = EXAMPLE_SALE_RECORDS.bordeaux;
/** Le plan du moteur pour un réglage, posé sur les choix de départ de l'exemple. */
const engine = (setting: object = {}) =>
  computeCeilingPlan(
    buildCeilingHypotheses(sale, marketEstimate, {
      ...exampleCeilingChoices("bordeaux"),
      ...setting,
    }),
  );

/** Signe écrit devant le montant d'une ligne, suivi d'une espace insécable. */
const SIGN = { minus: "−\u00a0", add: "+\u00a0", start: "", subtotal: "", result: "" } as const;

/** Mots de promesse ou de conseil (avis juridique du 09/12/2026). */
const FORBIDDEN =
  /vous dit jusqu|bonne limite|juste prix|n’enchérissez pas|nous vous conseillons|recommand|sans risque|assurance(?!\s\d)|économie|décote|garanti|conseil|vous pouvez enchérir/i;

describe("démonstration de l'accueil : les calculs", () => {
  it("part du plafond de /annonce-exemple, calculé par le moteur", () => {
    expect(text(scenarioAt(initial).limit)).toBe(formatPrice(engine().maxBid));
    expect(text(scenarioAt(initial).limit)).toBe(formatPrice(exampleHeadlineFigures().ceiling));
  });

  it("propose les niveaux de travaux et les profils du moteur", () => {
    const [works, margin, occupation] = data.settings;
    expect(works!.options).toHaveLength(1 + WORKS_SCENARIOS.length);
    expect(margin!.options.map(text)).toEqual(
      CEILING_PROFILES.map((profile) => {
        const pct = marginPctFor(
          buildCeilingHypotheses(sale, marketEstimate, { profile: profile.key }),
        );
        return `${profile.label} · ${pct}\u00a0% sous la valeur`;
      }),
    );
    // Libre, puis trois délais de libération autour de celui que le moteur retient par défaut.
    const release = buildCeilingHypotheses(sale, marketEstimate).occupation.releaseMonths;
    expect(occupation!.options.map(text)).toContain(`Occupé, libéré en ${release} mois`);
    expect(choices).toHaveLength(data.scenarios.length);
    expect(data.scenarios).toHaveLength(
      data.settings.reduce((count, setting) => count * setting.options.length, 1),
    );
  });

  it("donne pour chaque réglage le plan du moteur, ligne par ligne, sans autre formule", () => {
    choices.forEach((setting, index) => {
      const plan = engine(setting);
      const scenario = data.scenarios[index]!;
      expect(text(scenario.limit)).toBe(
        plan.reachable ? formatPrice(plan.maxBid) : "Aucune enchère",
      );
      expect(text(scenario.summary)).toBe(homeDemoSummary(plan));
      expect(
        scenario.lines.map(([kind, label, amount, detail]) => [
          kind,
          text(label),
          text(amount),
          text(detail),
        ]),
      ).toEqual(
        plan.steps.map((step) => [
          step.kind,
          step.label,
          `${SIGN[step.kind]}${formatPrice(Math.abs(step.amount))}`,
          step.detail,
        ]),
      );
    });
  });

  it("fait bouger le plafond avec chaque curseur", () => {
    const limitAt = (positions: number[]) => text(scenarioAt(positions).limit);
    const base = limitAt(initial);
    data.settings.forEach((setting, rank) => {
      const moved = initial.map((position, index) =>
        index === rank ? (position === 0 ? setting.options.length - 1 : 0) : position,
      );
      expect(limitAt(moved), setting.id).not.toBe(base);
    });
  });

  it("dit le plafond calculé, jamais ce que le visiteur peut enchérir", () => {
    const plan = engine();
    expect(homeDemoSummary(plan)).toBe(
      `Avec ces hypothèses, le plafond calculé est de ${formatPrice(plan.maxBid)}. C’est ${formatPrice(plan.startingPriceGap!)} au-dessus de la mise à prix.`,
    );
    expect(homeDemoSummary({ reachable: true, maxBid: 90_000, startingPriceGap: -5_000 })).toBe(
      `Avec ces hypothèses, le plafond calculé est de ${formatPrice(90_000)}. C’est ${formatPrice(5_000)} sous la mise à prix.`,
    );
  });

  // « assurance 15 €/mois » est un poste du portage (l'assurance du logement), pas une promesse.
  it("n'emploie aucun mot de promesse ou de conseil dans les calculs", () => {
    expect(data.texts.join(" ")).not.toMatch(FORBIDDEN);
  });
});

describe("démonstration de l'accueil : la page", () => {
  it("met l'exemple, sa mention, l'avertissement et le calcul de départ dans le HTML", () => {
    const markup = renderToStaticMarkup(<HomeDemo />);
    expect(markup).toContain('id="exemple"');
    expect(markup).toContain("Exemple fictif : un appartement de 68");
    expect(markup).toContain(formatPrice(exampleHeadlineFigures().ceiling));
    expect(markup).toContain(HOME_DEMO_DISCLAIMER);
    // Sans script, les curseurs ne changeraient rien : ils sont inactifs au rendu serveur, et une
    // phrase le dit.
    expect(markup).toMatch(/<fieldset[^>]*disabled/);
    expect(markup).toMatch(/<noscript>[^]*Les curseurs demandent JavaScript/);
    expect(markup).toMatch(/<a[^>]*href="\/sales"[^>]*>Faire ce calcul sur une vraie vente/);
    expect(markup).toMatch(/<a[^>]*href="\/annonce-exemple"[^>]*>Voir l’analyse complète/);
    // Le compte gratuit débloque de lui-même la première fiche ouverte.
    expect(markup).toContain("la première fiche que vous ouvrez une fois connecté");
    expect(markup).not.toMatch(/que vous choisissez|de votre choix|que vous débloquez/);
  });

  it("n'emploie aucun mot de promesse ou de conseil, hors l'avertissement admis tel quel", () => {
    const markup = renderToStaticMarkup(<HomeDemo />);
    // L'avertissement nie justement le conseil, la recommandation et la garantie : seul admis.
    expect(markup.split(HOME_DEMO_DISCLAIMER)).toHaveLength(2);
    const visible = markup
      .replace(HOME_DEMO_DISCLAIMER, "")
      .replace(/<[^>]+>/g, " ")
      .replace(/&#x27;|&#39;/g, "'");
    expect(visible).not.toMatch(FORBIDDEN);
  });

  it("porte la mention « Exemple fictif » sur la carte du calcul elle-même", () => {
    render(<HomeDemoControls data={data} />);
    const card = screen.getByRole("article");
    expect(within(card).getByText("Exemple fictif")).toBeTruthy();
    expect(within(card).getByText(HOME_DEMO_DISCLAIMER)).toBeTruthy();
  });

  it("refuse un réglage sans calcul au lieu d'en afficher un autre", () => {
    const broken = { ...data, scenarios: data.scenarios.slice(0, 1) };
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(() => render(<HomeDemoControls data={broken} />)).toThrow(/réglage sans calcul/);
    vi.mocked(console.error).mockRestore();
  });
});

describe("démonstration de l'accueil : les curseurs", () => {
  it("se règlent au clavier ou à la souris, avec un libellé et une valeur annoncée", () => {
    render(<HomeDemoControls data={data} />);
    const works = screen.getByRole("slider", { name: "Travaux" }) as HTMLInputElement;
    expect(works.disabled).toBe(false);
    expect(works.getAttribute("aria-valuetext")).toBe(
      text(data.settings[0]!.options[initial[0]!]!),
    );
    expect(screen.getByRole("slider", { name: "Marge de sécurité" })).toBeTruthy();
    expect(screen.getByRole("slider", { name: "Occupation" })).toBeTruthy();

    fireEvent.change(works, { target: { value: "0" } });
    expect(works.getAttribute("aria-valuetext")).toBe("Sans travaux");
    const expected = scenarioAt([0, initial[1]!, initial[2]!]);
    expect(screen.getByRole("status").textContent).toBe(text(expected.summary));
    expect(screen.getByRole("heading", { level: 3 }).textContent).toContain(text(expected.limit));
  });

  it("mesure la première interaction une seule fois (home_example_used)", () => {
    render(<HomeDemoControls data={data} />);
    expect(mocks.track).not.toHaveBeenCalled();
    fireEvent.change(screen.getByRole("slider", { name: "Marge de sécurité" }), {
      target: { value: "2" },
    });
    fireEvent.change(screen.getByRole("slider", { name: "Occupation" }), {
      target: { value: "0" },
    });
    expect(mocks.track.mock.calls).toEqual([["home_example_used"]]);
  });
});
