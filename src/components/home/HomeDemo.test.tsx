// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildCeilingHypotheses } from "@/lib/bid-ceiling-defaults";
import { computeCeilingPlan } from "@/lib/bid-ceiling-engine";
import { EXAMPLE_SALE_RECORDS, exampleHeadlineFigures } from "@/lib/example-sale";
import { formatPrice } from "@/lib/format";
import { estimateWorksBudget } from "@/lib/profitability";

const mocks = vi.hoisted(() => ({ track: vi.fn() }));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: null, loading: false }) }));
vi.mock("@/hooks/use-launch-offer", () => ({
  useLaunchOffer: () => ({ active: false, pending: false }),
}));
vi.mock("@/lib/product-events", () => ({ trackProductEvent: mocks.track }));

import { HOME_DEMO_DISCLAIMER, homeDemoScenarioIndex } from "./home-demo";
import { HomeDemo, homeDemoData } from "./HomeDemo";
import { HomeDemoControls } from "./HomeDemoControls";

beforeEach(() => mocks.track.mockClear());
afterEach(cleanup);

const data = homeDemoData();
const text = (rank: number) => data.texts[rank];
const initial = data.settings.map((setting) => setting.initial);
const scenarioAt = (positions: number[]) =>
  data.scenarios[homeDemoScenarioIndex(data.settings, positions)]!;

describe("démonstration de l'accueil : les calculs", () => {
  it("part du plafond de /annonce-exemple, calculé par le moteur", () => {
    expect(text(scenarioAt(initial).limit)).toBe(formatPrice(exampleHeadlineFigures().ceiling));
  });

  it("donne pour chaque réglage le plafond du moteur, sans autre formule", () => {
    const { sale, marketEstimate } = EXAMPLE_SALE_RECORDS.bordeaux;
    const works = ["aucun", "rafraichissement", "confort", "premium"] as const;
    const margins = [5, 10, 15];
    const occupations = [
      { occupation: "libre" as const, releaseMonths: null },
      { occupation: "occupe" as const, releaseMonths: 6 },
      { occupation: "occupe" as const, releaseMonths: 12 },
      { occupation: "occupe" as const, releaseMonths: 18 },
    ];
    expect(data.scenarios).toHaveLength(works.length * margins.length * occupations.length);
    works.forEach((key, w) =>
      margins.forEach((margin, m) =>
        occupations.forEach((level, o) => {
          const plan = computeCeilingPlan(
            buildCeilingHypotheses(sale, marketEstimate, {
              works: {
                key,
                amount: key === "aucun" ? 0 : estimateWorksBudget(sale.app_surface_m2, key),
              },
              customMarginPct: margin,
              ...level,
            }),
          );
          const scenario = scenarioAt([w, m, o]);
          expect(text(scenario.limit)).toBe(
            plan.reachable ? formatPrice(plan.maxBid) : "Aucune enchère",
          );
          expect(scenario.lines.map(([, label]) => text(label))).toEqual(
            plan.steps.map((step) => step.label),
          );
        }),
      ),
    );
  });

  it("fait bouger le plafond avec chaque curseur", () => {
    const limitAt = (positions: number[]) => text(scenarioAt(positions).limit);
    const base = limitAt(initial);
    expect(limitAt([3, initial[1]!, initial[2]!])).not.toBe(base);
    expect(limitAt([initial[0]!, 2, initial[2]!])).not.toBe(base);
    expect(limitAt([initial[0]!, initial[1]!, 0])).not.toBe(base);
  });

  // « assurance 15 €/mois » est un poste du portage (l'assurance du logement), pas une promesse.
  it("n'emploie aucun mot de promesse ou de conseil", () => {
    const all = data.texts.join(" ");
    expect(all).not.toMatch(
      /vous dit jusqu|bonne limite|juste prix|nous vous conseillons|recommandé|sans risque|assurance(?!\s\d)|économie|décote|garanti/i,
    );
  });
});

describe("démonstration de l'accueil : la page", () => {
  it("met l'exemple, sa mention, l'avertissement et le calcul de départ dans le HTML", () => {
    const markup = renderToStaticMarkup(<HomeDemo />);
    expect(markup).toContain('id="exemple"');
    expect(markup).toContain("Exemple fictif : un appartement de 68");
    expect(markup).toContain(formatPrice(exampleHeadlineFigures().ceiling));
    expect(markup).toContain(HOME_DEMO_DISCLAIMER);
    // Sans script, les curseurs ne changeraient rien : ils sont inactifs au rendu serveur.
    expect(markup).toMatch(/<fieldset[^>]*disabled/);
    expect(markup).toMatch(/<a[^>]*href="\/sales"[^>]*>Faire ce calcul sur une vraie vente/);
    expect(markup).toMatch(/<a[^>]*href="\/annonce-exemple"[^>]*>Voir l’analyse complète/);
    // Le compte gratuit débloque de lui-même la première fiche ouverte.
    expect(markup).toContain("la première fiche que vous ouvrez");
    expect(markup).not.toMatch(/que vous choisissez|de votre choix/);
  });

  it("porte la mention « Exemple fictif » sur la carte du calcul elle-même", () => {
    render(<HomeDemoControls data={data} />);
    const card = screen.getByRole("article");
    expect(within(card).getByText("Exemple fictif")).toBeTruthy();
    expect(within(card).getByText(HOME_DEMO_DISCLAIMER)).toBeTruthy();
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
    expect(works.getAttribute("aria-valuetext")).toBe("Aucuns travaux");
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
