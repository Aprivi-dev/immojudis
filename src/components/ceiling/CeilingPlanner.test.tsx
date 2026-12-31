// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { buildCeilingHypotheses, type CeilingUserChoices } from "@/lib/bid-ceiling-defaults";
import { computeCeilingPlan, type CeilingHypotheses } from "@/lib/bid-ceiling-engine";
import {
  NOTARY_AUCTION_FEE_REGIME,
  NOTARY_ONLINE_FEE_REGIME,
  TRIBUNAL_FEE_REGIME,
  type FeeRegime,
} from "@/lib/fee-regime";
import { formatPrice } from "@/lib/format";
import type { MarketEstimate } from "@/lib/market.server";
import { PARTIAL_RIGHTS_MENTION } from "@/lib/partial-rights";
import { builtSurfaceGap } from "@/lib/surface";
import type { AuctionSale } from "@/lib/types";
import { CeilingPlanner } from "./CeilingPlanner";

afterEach(cleanup);

const sale = {
  id: "sale-1",
  department: "34",
  property_type: "apartment",
  occupancy_status: "vacant",
  starting_price_eur: 30_000,
  app_surface_m2: 80,
  app_surface_kind: "habitable",
} as unknown as AuctionSale;

const estimate = {
  actionable: true,
  estimatedValueEur: 160_000,
  medianPricePerM2: 2_000,
  p75PricePerM2: 2_200,
  qualityLabel: "forte",
  sampleSize: 20,
} as unknown as MarketEstimate;

function renderPlanner({
  saleOverride = sale,
  choices = {},
  customised = false,
  market = estimate,
  tweak,
  valueReason,
  onEditWorks,
  partialRights,
}: {
  saleOverride?: AuctionSale;
  choices?: CeilingUserChoices;
  customised?: boolean;
  market?: MarketEstimate | null;
  tweak?: (hypotheses: CeilingHypotheses) => CeilingHypotheses;
  valueReason?: string;
  onEditWorks?: () => void;
  partialRights?: boolean;
} = {}) {
  const built = buildCeilingHypotheses(saleOverride, market, choices);
  const hypotheses = tweak ? tweak(built) : built;
  return render(
    <CeilingPlanner
      hypotheses={hypotheses}
      plan={computeCeilingPlan(hypotheses)}
      choices={choices}
      customised={customised}
      onChoicesChange={() => undefined}
      onReset={() => undefined}
      valueReason={valueReason}
      onEditWorks={onEditWorks}
      partialRights={partialRights}
      surfaceGap={builtSurfaceGap(saleOverride)}
    />,
  );
}

const RENT_WARNING =
  "Loyer non renseigné : le plafond ne tient pas compte du rendement. Saisissez un loyer.";

/** 44 px de haut : la classe Tailwind, ou `text-action` (hauteur gardée par `design-system.test.ts`). */
const TOUCH_TARGET = /\b(?:min-h-11|text-action)\b/;

describe("CeilingPlanner : un calcul à vos hypothèses", () => {
  it.each([
    ["tribunal", TRIBUNAL_FEE_REGIME],
    ["vente à la bougie", NOTARY_AUCTION_FEE_REGIME],
    ["vente par offres", NOTARY_ONLINE_FEE_REGIME],
  ])("dit que le plafond est une aide calculée, avec le profil choisi (%s)", (_name, regime) => {
    const { container } = renderPlanner({ tweak: (built) => ({ ...built, regime }) });
    expect(container.textContent).toContain(
      "Aide à la décision calculée avec vos hypothèses : elle ne remplace ni la lecture",
    );
    expect(container.textContent).toMatch(/Aucun prix (?:d’adjudication )?n’est garanti\./);
    const profiles = within(screen.getByRole("radiogroup", { name: "Niveau de prudence" }));
    expect(profiles.getByRole("radio", { checked: true }).textContent).toMatch(/^Équilibré/);
  });
});

describe("CeilingPlanner droit partiel mentionné", () => {
  it("calcule sur le prix au m² saisi, avec l'avertissement à côté du montant", () => {
    renderPlanner({ market: null, choices: { manualPricePerM2: 2_000 }, partialRights: true });
    expect(screen.getByTestId("partial-rights-price").textContent).toBe(
      "L’annonce mentionne une nue-propriété, un usufruit ou une quote-part : votre prix au m² est appliqué comme pour une pleine propriété.",
    );
  });

  it("n'avertit ni sans prix saisi, ni sans droit partiel", () => {
    renderPlanner({ market: null, partialRights: true });
    expect(screen.queryByTestId("partial-rights-price")).toBeNull();
    cleanup();
    renderPlanner({ market: null, choices: { manualPricePerM2: 2_000 } });
    expect(screen.queryByTestId("partial-rights-price")).toBeNull();
  });
});

describe("CeilingPlanner droit partiel sans prix saisi", () => {
  it("dit « Non calculé », et que le prix au m² peut être saisi", () => {
    renderPlanner({ market: null, partialRights: true });
    expect(screen.getByText(`Non calculé : ${PARTIAL_RIGHTS_MENTION}`)).toBeTruthy();
    expect(
      screen.getByText(
        "Saisissez votre prix au m² dans les hypothèses ci-dessus pour calculer un plafond.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/compléter|Complétez/i)).toBeNull();
  });
});

describe("CeilingPlanner prix au m² saisi sans estimation", () => {
  function Planner() {
    const [choices, setChoices] = useState<CeilingUserChoices>({});
    const hypotheses = buildCeilingHypotheses(sale, null, choices);
    return (
      <CeilingPlanner
        hypotheses={hypotheses}
        plan={computeCeilingPlan(hypotheses)}
        choices={choices}
        customised={false}
        onChoicesChange={setChoices}
        onReset={() => setChoices({})}
      />
    );
  }

  it("garde les hypothèses ouvertes et le même champ pendant toute la saisie", () => {
    render(<Planner />);
    const field = screen.getByLabelText<HTMLInputElement>(/Prix au m² du bien/);
    field.focus();
    for (const typed of ["2", "20", "200", "2000"]) {
      fireEvent.change(field, { target: { value: typed } });
      expect(screen.getByLabelText(/Prix au m² du bien/)).toBe(field);
      expect(document.activeElement).toBe(field);
    }
    expect(field.value).toBe("2000");
    // Le plafond est calculé : le bouton permet maintenant de fermer le panneau.
    fireEvent.click(screen.getByRole("button", { name: "Masquer les hypothèses" }));
    expect(screen.queryByLabelText(/Prix au m² du bien/)).toBeNull();
  });
});

describe("CeilingPlanner taxe foncière", () => {
  it("dit près du plafond que la taxe foncière n'est pas comptée quand elle n'est pas renseignée", () => {
    renderPlanner();
    expect(screen.getByTestId("property-tax-missing").textContent).toBe(
      "Taxe foncière non comptée",
    );
  });

  it("n'en dit rien une fois la taxe foncière saisie", () => {
    renderPlanner({ choices: { annualPropertyTax: 1_200 } });
    expect(screen.queryByTestId("property-tax-missing")).toBeNull();
  });
});

describe("CeilingPlanner textes du régime de frais", () => {
  it("garde les textes du tribunal sans régime, et avec le régime tribunal", () => {
    for (const regime of [undefined, TRIBUNAL_FEE_REGIME]) {
      renderPlanner({ tweak: (built) => ({ ...built, regime }) });
      expect(screen.getByText(/votre enchère plafond est de/)).toBeTruthy();
      expect(screen.getByText("Prix d’adjudication")).toBeTruthy();
      expect(screen.getByText("Émoluments de l’avocat poursuivant")).toBeTruthy();
      expect(screen.getByText("À vérifier avant l’audience")).toBeTruthy();
      cleanup();
    }
  });

  it("lit les textes du régime porté par les hypothèses", () => {
    const regime: FeeRegime = {
      ...TRIBUNAL_FEE_REGIME,
      labels: {
        ...TRIBUNAL_FEE_REGIME.labels,
        ceilingTerm: "offre plafond",
        planner: {
          ...TRIBUNAL_FEE_REGIME.labels.planner,
          checklistTitle: "À vérifier avant la séance",
          priceLabel: "Prix d’adjudication notariale",
        },
      },
    };
    renderPlanner({ tweak: (built) => ({ ...built, regime }) });

    expect(screen.getByText(/votre offre plafond est de/)).toBeTruthy();
    expect(screen.getByRole("heading", { name: "À vérifier avant la séance" })).toBeTruthy();
    expect(screen.getByText("Prix d’adjudication notariale")).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/votre enchère plafond/);
  });
});

describe("CeilingPlanner verdict", () => {
  it("warns when a rental project has no reference rent for the department", () => {
    renderPlanner({
      saleOverride: { ...sale, department: "23" } as unknown as AuctionSale,
      choices: { project: "louer" },
    });

    expect(screen.getByText(RENT_WARNING)).toBeTruthy();
  });

  it("warns when the rent is 0", () => {
    renderPlanner({
      choices: { project: "louer" },
      tweak: (h) => ({ ...h, rent: { ...h.rent, monthly: 0, source: "saisi" } }),
    });

    expect(screen.getByText(RENT_WARNING)).toBeTruthy();
  });

  it("does not warn when the rent is known, or for other projects", () => {
    const { unmount } = renderPlanner({ choices: { project: "louer" } });
    expect(screen.queryByText(RENT_WARNING)).toBeNull();
    unmount();

    renderPlanner({
      saleOverride: { ...sale, department: "23" } as unknown as AuctionSale,
      choices: { project: "habiter" },
    });
    expect(screen.queryByText(RENT_WARNING)).toBeNull();
  });
});

describe("CeilingPlanner headline", () => {
  it("shows the ceiling when it is computed", () => {
    renderPlanner();

    expect(screen.queryByText(/À compléter/)).toBeNull();
    expect(screen.queryByText(/Aucun prix ne tient/)).toBeNull();
  });

  it("says that no price holds, with the reason, instead of showing « Aucune »", () => {
    renderPlanner({ choices: { works: { key: "devis", amount: 400_000 } } });

    expect(screen.getByText("Aucun prix ne tient")).toBeTruthy();
    expect(screen.queryByText("Aucune")).toBeNull();
    expect(
      screen.getByText(
        "Les frais, les travaux et la libération dépassent déjà le budget que permettent la valeur du bien et vos objectifs.",
      ),
    ).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/rentable|Marge de sécurité non tenue/);
  });

  it("says how far above the starting price the ceiling stands, in words", () => {
    renderPlanner({
      saleOverride: { ...sale, starting_price_eur: 1_000 } as unknown as AuctionSale,
    });
    const verdict = screen.getByText(/Selon vos hypothèses, votre enchère plafond est de/);
    expect(verdict.textContent).toMatch(
      /^Selon vos hypothèses, votre enchère plafond est de .+€, soit .+€ au-dessus de la mise à prix\./,
    );
    expect(verdict.textContent).not.toContain("Peu d’écart");
  });

  it("flags a narrow margin above the starting price", () => {
    const maxBid = computeCeilingPlan(buildCeilingHypotheses(sale, estimate)).maxBid;
    renderPlanner({
      saleOverride: { ...sale, starting_price_eur: maxBid - 1_000 } as unknown as AuctionSale,
    });

    const verdict = screen.getByText(
      /^Peu d’écart avec la mise à prix : selon vos hypothèses, votre enchère plafond est de/,
    );
    expect(verdict.textContent).toMatch(/, soit 1\s000\s€ au-dessus de la mise à prix\./);
  });

  it("states the shortfall in euros and percent when the ceiling is under the starting price", () => {
    const maxBid = computeCeilingPlan(buildCeilingHypotheses(sale, estimate)).maxBid;
    renderPlanner({
      saleOverride: { ...sale, starting_price_eur: maxBid * 2 } as unknown as AuctionSale,
    });

    const verdict = screen.getByText(/Avec ces hypothèses, votre enchère plafond \(/);
    expect(verdict.textContent).toMatch(
      /^Avec ces hypothèses, votre enchère plafond \(.+€\) est .+€ \(50\s%\) sous la mise à prix : le bien ne tient pas à son prix de départ\.$/,
    );
  });

  it("starts the simulator at the ceiling, not the starting price, when the ceiling is below it", () => {
    const maxBid = computeCeilingPlan(buildCeilingHypotheses(sale, estimate)).maxBid;
    renderPlanner({
      saleOverride: { ...sale, starting_price_eur: maxBid * 2 } as unknown as AuctionSale,
    });

    const input = screen.getByRole("textbox", {
      name: /Montant de l’enchère simulée/,
    }) as HTMLInputElement;
    expect(Number(input.value)).toBe(maxBid);
    const quickBids = screen
      .getAllByRole("button")
      .filter((button) => /^(Plafond|Mise à prix) · /.test(button.textContent ?? ""));
    expect(quickBids.map((button) => button.textContent?.split(" · ")[0])).toEqual([
      "Plafond",
      "Mise à prix",
    ]);
  });

  it("montre le focus du montant simulé par un contour de 2 px, pas une bordure de 1 px", () => {
    renderPlanner();
    const input = screen.getByRole("textbox", { name: /Montant de l’enchère simulée/ });
    const field = input.closest("label")!;
    expect(field.className).toContain("focus-within:outline-2");
    expect(field.className).toContain("focus-within:outline-offset-2");
    expect(field.className).toContain("focus-within:outline-gold-soft");
  });

  it("follows the ceiling when it crosses the starting price, instead of staying frozen", () => {
    const maxBid = computeCeilingPlan(buildCeilingHypotheses(sale, estimate)).maxBid;
    const planner = (startingPrice: number) => {
      const hypotheses = buildCeilingHypotheses(
        { ...sale, starting_price_eur: startingPrice } as unknown as AuctionSale,
        estimate,
        {},
      );
      return (
        <CeilingPlanner
          hypotheses={hypotheses}
          plan={computeCeilingPlan(hypotheses)}
          choices={{}}
          customised={false}
          onChoicesChange={() => undefined}
          onReset={() => undefined}
        />
      );
    };
    const input = () =>
      screen.getByRole("textbox", { name: /Montant de l’enchère simulée/ }) as HTMLInputElement;

    const { rerender } = render(planner(30_000));
    expect(Number(input().value)).toBe(30_000);

    rerender(planner(maxBid * 2));
    expect(Number(input().value)).toBe(maxBid);

    rerender(planner(30_000));
    expect(Number(input().value)).toBe(30_000);
  });

  it("shows no cash calendar when no price holds", () => {
    renderPlanner({ choices: { works: { key: "devis", amount: 400_000 } } });

    expect(screen.getByText("Aucun prix ne tient")).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Trésorerie à prévoir" })).toBeNull();
    expect(screen.queryByTestId("cash-summary")).toBeNull();
  });

  it("shows the money to gather under the ceiling, without unfolding anything", () => {
    renderPlanner({});

    const summary = within(screen.getByTestId("cash-summary"));
    expect(summary.getByRole("heading", { name: /^L’argent à réunir pour / })).toBeTruthy();
    expect(summary.getByText("Avant l’audience")).toBeTruthy();
    expect(summary.getByText("Sous 2 mois")).toBeTruthy();
    expect(summary.getByText("Total à réunir")).toBeTruthy();
    expect(summary.getByText(/Aucune condition suspensive de prêt/)).toBeTruthy();
    expect(screen.getByTestId("cash-summary").closest("details")).toBeNull();
  });

  it("does not ask to read the preliminary fees, nor call them a default, once the user entered them", () => {
    const { container, unmount } = renderPlanner();
    expect(container.textContent).toContain("Fiabilité : À consolider");
    expect(container.textContent).toContain(
      "Lisez dans le cahier des conditions de vente le montant des frais préalables",
    );
    unmount();

    const entered = renderPlanner({ choices: { fpt: 6_000 } });
    expect(entered.container.textContent).toContain("Fiabilité : Solide");
    expect(entered.container.textContent).not.toContain("Lisez dans le cahier des conditions");
    expect(entered.container.textContent).not.toContain("Reste à confirmer : frais préalables");
  });

  it("keeps starting the simulator at the starting price when the ceiling is above it", () => {
    renderPlanner();

    const input = screen.getByRole("textbox", {
      name: /Montant de l’enchère simulée/,
    }) as HTMLInputElement;
    expect(Number(input.value)).toBe(30_000);
  });

  it("gives the reason when the ceiling cannot be computed", () => {
    const { unmount } = renderPlanner({
      saleOverride: {
        ...sale,
        app_surface_m2: null,
        property_type: "other",
      } as unknown as AuctionSale,
    });
    expect(screen.getByText("À compléter : surface manquante")).toBeTruthy();
    unmount();

    renderPlanner({ market: null, valueReason: "estimation en cours" });
    expect(screen.getByText("À compléter : estimation en cours")).toBeTruthy();
  });
});

describe("CeilingPlanner sans surface publiée", () => {
  const studio = {
    ...sale,
    title: "Studio",
    property_type: "apartment",
    app_surface_m2: null,
  } as unknown as AuctionSale;

  it("surface provisoire et prix au m² saisi : pas de plafond, et la raison", () => {
    const { container } = renderPlanner({
      saleOverride: studio,
      market: null,
      choices: { manualPricePerM2: 3_000 },
    });
    expect(screen.getByText("À compléter : surface manquante")).toBeTruthy();
    expect(container.textContent).toContain(
      "Un prix au m² ne suffit pas : votre plafond se calcule aussi sur la surface du bien.",
    );
  });

  it("terrain : non calculé, sans rien demander", () => {
    const { container } = renderPlanner({
      saleOverride: { ...studio, title: "Terrain", property_type: "land", land_surface_m2: 800 },
      market: null,
    });
    expect(screen.getByText("Non calculé : terrain")).toBeTruthy();
    expect(container.textContent).toContain("il ne s’applique pas à un terrain.");
    expect(container.textContent).not.toContain("Un prix au m² ne suffit pas");
  });
});

describe("CeilingPlanner readability", () => {
  it("uses one wording for the maximal total budget", () => {
    const { container } = renderPlanner({ choices: { works: { key: "devis", amount: 400_000 } } });
    expect(container.textContent).not.toMatch(/coût total (?:acceptable|maximal)/i);
    expect(container.textContent).toContain("Vous dépassez votre budget total maximal de ");
  });

  it("calls the maximal budget the same way in the calculation steps", () => {
    renderPlanner();

    expect(screen.getByText("Budget total maximal")).toBeTruthy();
    expect(
      screen.getByText(/sous votre budget total maximal|dépassez votre budget total maximal/),
    ).toBeTruthy();
  });

  it("shows a chevron on every line of the calculation", () => {
    const { container } = renderPlanner();
    const summaries = container.querySelectorAll("#why-this-ceiling summary");

    expect(summaries.length).toBeGreaterThan(3);
    for (const summary of summaries) expect(summary.querySelector("svg")).not.toBeNull();
  });

  it("defines the trade terms in an accessible popover that links to the guide", async () => {
    renderPlanner();
    const simulator = screen
      .getByRole("heading", { name: "Si vous l’emportez à…" })
      .closest("details")!;

    for (const name of ["adjudication", "émoluments"]) {
      expect(within(simulator).getByRole("button", { name: `Définition : ${name}` })).toBeTruthy();
    }
    const trigger = within(simulator).getByRole("button", { name: "Définition : adjudication" });
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(trigger);
    const note = await within(simulator).findByRole("note");
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(note.textContent).toContain("Attribution du bien au dernier enchérisseur");
    expect(within(note).getByRole("link", { name: "En savoir plus" }).getAttribute("href")).toBe(
      "/ventes-immobilieres-judiciaires#lexique-adjudication",
    );
  });
});

describe("CeilingPlanner : vocabulaire du plafond", () => {
  it("dit que le bien ne tient pas à son prix de départ quand le plafond est sous la mise à prix, sans conseiller", () => {
    const { container } = renderPlanner({
      saleOverride: { ...sale, starting_price_eur: 300_000 } as unknown as AuctionSale,
    });
    const verdict = screen.getByText(/Avec ces hypothèses, votre enchère plafond \(/);
    expect(verdict.textContent).toMatch(
      /sous la mise à prix : le bien ne tient pas à son prix de départ\./,
    );
    expect(container.textContent).not.toContain("mieux vaut");
    expect(container.textContent).not.toMatch(/conseillée/);
  });

  it("définit les termes de procédure de la liste de vérifications et du simulateur", () => {
    renderPlanner({ choices: { project: "louer" } });
    const checklist = screen
      .getByRole("heading", { name: "À vérifier avant l’audience" })
      .closest("details")!;
    expect(
      within(checklist).getByRole("button", { name: "Définition : droit de préemption" }),
    ).toBeTruthy();
    expect(
      within(checklist).getByRole("button", { name: "Définition : frais préalables" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Définition : cahier des conditions de vente" }),
    ).toBeTruthy();
    const simulator = screen
      .getByRole("heading", { name: "Si vous l’emportez à…" })
      .closest("details")!;
    expect(
      within(simulator).getByRole("button", { name: "Définition : frais préalables" }),
    ).toBeTruthy();
    expect(checklist.textContent).toContain(
      "Selon la situation du bien, la commune (ou un autre titulaire prévu par la loi) peut exercer un droit de préemption et se substituer à l’adjudicataire dans les 30 jours de l’adjudication. Demandez à votre avocat si le bien est concerné.",
    );
    expect(checklist.textContent).not.toContain("dans le mois");
  });

  it("définit le procès-verbal descriptif quand l'occupation est inconnue", () => {
    renderPlanner({
      saleOverride: { ...sale, occupancy_status: null } as unknown as AuctionSale,
    });
    const checklist = screen
      .getByRole("heading", { name: "À vérifier avant l’audience" })
      .closest("details")!;
    expect(checklist.textContent).toContain(
      "Vérifiez l’occupation dans le procès-verbal descriptif.",
    );
    expect(
      within(checklist).getAllByRole("button", { name: "Définition : procès-verbal descriptif" })
        .length,
    ).toBeGreaterThan(0);
  });

  it("donne une hauteur tactile d'au moins 44 px aux boutons du plafond", () => {
    renderPlanner();
    // Rien à annuler tant qu'aucune hypothèse n'a changé.
    expect(screen.queryByRole("button", { name: "Revenir aux hypothèses Immojudis" })).toBeNull();
    cleanup();
    renderPlanner({ choices: { fpt: 4_200 }, customised: true });
    expect(
      screen.getByRole("button", { name: "Revenir aux hypothèses Immojudis" }).className,
    ).toMatch(TOUCH_TARGET);
    expect(screen.getByRole("button", { name: "Modifier les hypothèses" }).className).toMatch(
      TOUCH_TARGET,
    );
    expect(screen.getByRole("button", { name: /^Plafond · / }).className).toMatch(TOUCH_TARGET);
  });

  it("garde le focus dans le bloc quand « Revenir aux hypothèses Immojudis » disparaît", () => {
    renderPlanner({ choices: { fpt: 4_200 }, customised: true });
    fireEvent.click(screen.getByRole("button", { name: "Revenir aux hypothèses Immojudis" }));
    expect(document.activeElement?.id).toBe("ceiling-planner-title");
  });

  it("dit que les travaux sont gardés par le retour aux hypothèses, seulement quand il y en a", () => {
    const kept = "Vos travaux sont gardés.";
    const works = { key: "confort", amount: 72_000 } as const;
    renderPlanner({ choices: { fpt: 4_200, works }, customised: true });
    const button = screen.getByRole("button", { name: "Revenir aux hypothèses Immojudis" });
    const note = document.getElementById(button.getAttribute("aria-describedby")!);
    expect(note?.textContent).toBe(kept);
    cleanup();
    renderPlanner({ choices: { fpt: 4_200 }, customised: true });
    expect(screen.queryByText(kept)).toBeNull();
    cleanup();
    renderPlanner({ choices: { works } });
    expect(screen.queryByText(kept)).toBeNull();
  });

  it("garde les mots et les montants entiers dans les tableaux du calcul", () => {
    const { container } = renderPlanner({ choices: { works: { key: "confort", amount: 72_000 } } });
    // La fiche coupe les mots n'importe où (`overflow-wrap: anywhere`) : le bloc revient aux mots entiers.
    expect(screen.getByRole("region", { name: "Vos hypothèses" }).className).toContain(
      "wrap-break-word",
    );
    const amounts = [...container.querySelectorAll("dd, td, ol > li > span:last-child")].filter(
      (cell) => /€$/.test(cell.textContent ?? ""),
    );
    expect(amounts.length).toBeGreaterThan(15);
    for (const cell of amounts) expect(cell.className, cell.textContent!).toContain("nowrap");
  });
});

describe("CeilingPlanner : simulateur d'enchère", () => {
  const field = () => screen.getByLabelText(/Montant de l’enchère simulée/) as HTMLInputElement;

  it("accepte un champ vide pendant la saisie au lieu de le ramener à 0", () => {
    renderPlanner();
    expect(field().value).toBe("30000");
    fireEvent.change(field(), { target: { value: "" } });
    expect(field().value).toBe("");
    fireEvent.change(field(), { target: { value: "4" } });
    expect(field().value).toBe("4");
    fireEvent.change(field(), { target: { value: "45000" } });
    expect(field().value).toBe("45000");
  });

  it("calcule avec 0 € tant que le champ est vide, puis réaffiche le montant en quittant le champ", () => {
    renderPlanner();
    const simulator = screen
      .getByRole("heading", { name: "Si vous l’emportez à…" })
      .closest("details")!;
    const before = simulator.textContent;
    fireEvent.change(field(), { target: { value: "" } });
    expect(field().value).toBe("");
    expect(simulator.textContent).not.toBe(before);
    fireEvent.blur(field());
    expect(field().value).toBe("0");
  });

  it("un choix rapide remplace le texte en cours de saisie", () => {
    renderPlanner();
    fireEvent.change(field(), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: /^Mise à prix · / }));
    expect(field().value).toBe("30000");
  });

  it("donne une cible de 44 px à « Choisir les travaux »", () => {
    renderPlanner({ onEditWorks: () => undefined });
    expect(screen.getByRole("button", { name: "Choisir les travaux" }).className).toMatch(
      TOUCH_TARGET,
    );
  });
});

describe("CeilingPlanner : ventes notariales", () => {
  const onlineSale = {
    ...sale,
    sale_venue_type: "notary",
    sale_conditions: {
      procedure: "online_tender",
      first_offer_eur: 30_000,
      negotiation_fee_rate: 0.045,
      negotiation_fee_payer: "ACQUEREUR",
      advertising_fees_eur: 1_200,
    },
  } as unknown as AuctionSale;
  const auctionSale = {
    ...sale,
    sale_venue_type: "notary",
    sale_conditions: { procedure: "notarial_auction", deposit_eur: 12_000, overbid_allowed: true },
  } as unknown as AuctionSale;

  function renderNotarial(item: AuctionSale, regime: FeeRegime, choices: CeilingUserChoices = {}) {
    const hypotheses = buildCeilingHypotheses(item, estimate, choices, regime);
    return render(
      <CeilingPlanner
        hypotheses={hypotheses}
        plan={computeCeilingPlan(hypotheses)}
        choices={choices}
        customised={false}
        onChoicesChange={() => undefined}
        onReset={() => undefined}
      />,
    );
  }

  it("écrit « offre plafond », la première offre possible et la mention du vendeur pour la vente interactive", () => {
    renderNotarial(onlineSale, NOTARY_ONLINE_FEE_REGIME);

    expect(screen.getByText(/votre offre plafond est de/)).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Si votre offre est retenue à…" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "À vérifier avant votre offre" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Première offre possible · / })).toBeTruthy();
    // Mention obligatoire, dans le verdict et dans la liste de vérifications.
    expect(
      screen.getAllByText(
        "Le vendeur n’est pas tenu de retenir la meilleure offre ; prix de réserve inconnu.",
      ).length,
    ).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByText(/Hors débours et formalités du notaire/).length).toBeGreaterThan(0);
    // Ni enchère ni adjudication dans les titres, les étapes et le calendrier.
    const headings = screen.getAllByRole("heading").map((node) => node.textContent ?? "");
    expect(headings.join(" | ")).not.toMatch(/ench[èe]re|adjudication/i);
    const steps = within(document.getElementById("why-this-ceiling")!).getAllByRole("listitem");
    expect(steps.map((step) => step.textContent).join(" | ")).not.toMatch(
      /ench[èe]re|adjudication/i,
    );
    const cash = within(
      screen.getByRole("heading", { name: "Trésorerie à prévoir" }).closest("details")!,
    );
    expect(cash.getByText("Avant-contrat")).toBeTruthy();
    expect(cash.queryByText(/surenchère|Honoraires de votre avocat|Garantie/)).toBeNull();
    expect(cash.getByText(/^Pour une offre retenue à /)).toBeTruthy();
  });

  it("garde « enchère plafond » et la garantie pour la vente à la bougie, sans avocat ni frais préalables", () => {
    renderNotarial(auctionSale, NOTARY_AUCTION_FEE_REGIME);

    expect(screen.getByText(/votre enchère plafond est de/)).toBeTruthy();
    expect(screen.getByRole("heading", { name: "À vérifier avant la vente" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Mise à prix · / })).toBeTruthy();
    const cash = within(
      screen.getByRole("heading", { name: "Trésorerie à prévoir" }).closest("details")!,
    );
    expect(cash.getByText("Garantie à déposer")).toBeTruthy();
    expect(cash.getByText("Fin du délai de surenchère")).toBeTruthy();
    expect(cash.getByText("Solde du prix, droits et frais")).toBeTruthy();
    expect(cash.queryByText(/Honoraires de votre avocat|Frais préalables/)).toBeNull();
    const text = document.body.textContent ?? "";
    expect(text).not.toMatch(/avocat poursuivant|R\. ?322|sous 2 mois/);
    expect(text).toContain("Frais d’organisation et de publicité");
  });

  it("signale « Frais estimés, à confirmer » en toutes lettres, jamais par la couleur seule", () => {
    renderNotarial(
      {
        ...onlineSale,
        sale_conditions: { procedure: "online_tender", first_offer_eur: 30_000 },
      } as never,
      NOTARY_ONLINE_FEE_REGIME,
    );
    const badge = screen.getByText("Frais estimés, à confirmer");
    expect(badge.parentElement?.textContent).toContain("honoraires de négociation");
    cleanup();
    // Les honoraires lus dans l'annonce : plus de pastille.
    renderNotarial(onlineSale, NOTARY_ONLINE_FEE_REGIME);
    expect(screen.queryByText("Frais estimés, à confirmer")).toBeNull();
  });

  it("n'appelle pas « frais » la garantie estimée", () => {
    renderNotarial(
      {
        ...onlineSale,
        sale_conditions: { procedure: "notarial_auction" },
        starting_price_eur: 100_000,
      } as never,
      NOTARY_AUCTION_FEE_REGIME,
    );
    const badge = screen.getByText("Montants estimés, à confirmer");
    expect(badge.parentElement?.textContent).toContain("garantie à déposer");
    expect(screen.queryByText("Frais estimés, à confirmer")).toBeNull();
  });

  it("signale les frais préalables par défaut au tribunal, et plus une fois saisis", () => {
    renderPlanner();
    const badge = screen.getByText("Frais estimés, à confirmer");
    expect(badge.parentElement?.textContent).toContain("frais préalables");
    cleanup();
    renderPlanner({ choices: { fpt: 4_000 } });
    expect(screen.queryByText("Frais estimés, à confirmer")).toBeNull();
  });

  it("écrit la sensibilité aux frais : +1 000 € de frais = −X € d'enchère (ou d'offre) plafond", () => {
    renderPlanner();
    const tribunal = screen.getByTestId("fee-sensitivity").textContent ?? "";
    expect(tribunal).toMatch(/^\+1 000 € de frais = −[\d\s\u202f\u00a0]+€ d’enchère plafond/);
    expect(tribunal).toContain("ce n’est pas une fourchette");
    cleanup();
    renderNotarial(onlineSale, NOTARY_ONLINE_FEE_REGIME);
    expect(screen.getByTestId("fee-sensitivity").textContent).toMatch(
      /^\+1 000 € de frais = −[\d\s\u202f\u00a0]+€ d’offre plafond/,
    );
  });
});

describe("CeilingPlanner : coût d'un dépassement du plafond", () => {
  it("écrit sous le plafond le coût de 10 000 € d'enchère en plus (bloc chargé à part)", async () => {
    renderPlanner();
    const block = await screen.findByTestId("ceiling-overrun");
    expect(block.textContent).toMatch(
      /^10\s000\s€ d’enchère au-dessus de votre enchère plafond = [\d\s]+€ de coût total en plus, frais (et portage )?compris/u,
    );
    // Même garde que la trésorerie : les deux blocs se rapportent au même plafond.
    expect(screen.getByTestId("cash-summary")).toBeTruthy();
  });

  it("ne réserve aucune place au bloc quand le plafond est sous la mise à prix", () => {
    renderPlanner({ saleOverride: { ...sale, starting_price_eur: 400_000 } as AuctionSale });
    expect(screen.getByText(/sous la mise à prix/)).toBeTruthy();
    expect(screen.queryByTestId("ceiling-overrun")).toBeNull();
    // Pas de place réservée pendant le chargement (`loading`) : rien n'apparaît puis ne disparaît.
    const result = screen.getByTestId("cash-summary").parentElement!;
    expect(result.querySelector("div[aria-hidden].min-h-11")).toBeNull();
  });

  it("n'écrit ni le coût d'un dépassement ni la trésorerie pendant l'estimation", () => {
    render(
      <CeilingPlanner
        hypotheses={buildCeilingHypotheses(sale, estimate, {})}
        plan={computeCeilingPlan(buildCeilingHypotheses(sale, estimate, {}))}
        choices={{}}
        customised={false}
        onChoicesChange={() => undefined}
        onReset={() => undefined}
        marketLoading
      />,
    );
    expect(screen.queryByTestId("ceiling-overrun")).toBeNull();
    expect(screen.queryByTestId("cash-summary")).toBeNull();
  });
});

describe("CeilingPlanner : rendement d'un loyer ANIL", () => {
  // 2 EUR/m2 : le loyer est le seul à limiter le plafond du projet « louer ».
  const lowAnil = {
    rentPerM2: 2,
    source: "anil_commune" as const,
    reliability: "reliable" as const,
    segment: "apt_all" as const,
    communeCode: "34172",
    lowPerM2: null,
    highPerM2: null,
    observations: 900,
    vintage: 2025,
    sourceUpdatedOn: "2025-12-11",
  };
  const withAnil = (choices: CeilingUserChoices) =>
    renderPlanner({
      choices,
      tweak: () => buildCeilingHypotheses(sale, estimate, choices, null, lowAnil),
    });

  it("parle d'un rendement brut, charges comprises, tant que les charges récupérables sont vides", () => {
    withAnil({ project: "louer" });

    expect(document.body.textContent).toMatch(
      /c’est le loyer qui limite le plafond \(rendement brut visé [\d.,]+ %, charges comprises\)/,
    );
    expect(document.body.textContent).not.toMatch(/rendement net visé/);
  });

  it("revient à « net » dès que les charges récupérables sont saisies", () => {
    withAnil({ project: "louer", recoverableCharges: 10 });

    expect(document.body.textContent).toMatch(/rendement net visé [\d.,]+ %\)/);
    expect(document.body.textContent).not.toMatch(/charges comprises\)/);
  });
});

describe("CeilingPlanner accessibilité", () => {
  function renderWithChoices(market: MarketEstimate | null = estimate) {
    const calls: CeilingUserChoices[] = [];
    const hypotheses = buildCeilingHypotheses(sale, market, {});
    render(
      <CeilingPlanner
        hypotheses={hypotheses}
        plan={computeCeilingPlan(hypotheses)}
        choices={{}}
        customised={false}
        onChoicesChange={(change) => calls.push(change({}))}
        onReset={() => undefined}
      />,
    );
    return calls;
  }

  it("n'a qu'un arrêt de Tab par groupe de radios, sur le choix coché", () => {
    renderWithChoices();
    for (const name of ["Votre projet", "Niveau de prudence"]) {
      const radios = within(screen.getByRole("radiogroup", { name })).getAllByRole("radio");
      const stops = radios.filter((radio) => radio.getAttribute("tabindex") === "0");
      expect(stops).toHaveLength(1);
      expect(stops[0].getAttribute("aria-checked")).toBe("true");
    }
  });

  it("change de projet et de prudence avec les flèches, Début et Fin", () => {
    const calls = renderWithChoices();
    const projects = within(screen.getByRole("radiogroup", { name: "Votre projet" })).getAllByRole(
      "radio",
    );
    const current = projects.findIndex((radio) => radio.getAttribute("aria-checked") === "true");
    fireEvent.keyDown(projects[current], { key: "ArrowRight" });
    expect(document.activeElement).toBe(projects[(current + 1) % projects.length]);
    expect(calls.at(-1)?.project).toBeTruthy();

    const profiles = within(
      screen.getByRole("radiogroup", { name: "Niveau de prudence" }),
    ).getAllByRole("radio");
    fireEvent.keyDown(profiles[0], { key: "End" });
    expect(document.activeElement).toBe(profiles[profiles.length - 1]);
    fireEvent.keyDown(profiles[profiles.length - 1], { key: "ArrowRight" });
    expect(document.activeElement).toBe(profiles[0]);
    expect(calls.at(-1)?.customMarginPct).toBeNull();
  });

  it("place « Modifier les hypothèses » sous les choix du projet et de la prudence, avant le simulateur", () => {
    renderWithChoices();
    const toggle = screen.getByRole("button", { name: "Modifier les hypothèses" });
    const profiles = screen.getByRole("radiogroup", { name: "Niveau de prudence" });
    const simulator = screen.getByLabelText(/Montant de l’enchère simulée/);
    expect(
      profiles.compareDocumentPosition(toggle) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      toggle.compareDocumentPosition(simulator) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("relie le bouton des hypothèses à son panneau", () => {
    renderWithChoices();
    const toggle = screen.getByRole("button", { name: "Modifier les hypothèses" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggle);
    const open = screen.getByRole("button", { name: "Masquer les hypothèses" });
    expect(open.getAttribute("aria-expanded")).toBe("true");
    expect(document.getElementById(open.getAttribute("aria-controls") ?? "")).not.toBeNull();
  });

  it("n'offre pas « Masquer les hypothèses » quand le plan est indisponible", () => {
    renderWithChoices(null);
    expect(screen.queryByRole("button", { name: /hypothèses$/ })).toBeNull();
    // Les champs restent ouverts pour compléter le calcul.
    expect(screen.getByLabelText(/^Prix au m² du bien/)).toBeTruthy();
  });
});

describe("CeilingPlanner : ce qui entre dans les montants affichés", () => {
  const budgetLine = () => screen.getByText(/^Budget retenu : /).textContent;

  it("ne parle d'imprévus que pour un budget qui en reçoit", () => {
    renderPlanner({ choices: { works: { key: "devis", amount: 30_000 } } });
    expect(budgetLine()).toMatch(/^Budget retenu : 30\s000\s€\.$/);
    cleanup();
    renderPlanner({ choices: { works: { key: "confort", amount: 115_200 } } });
    expect(budgetLine()).toMatch(/, plus 10 % d’imprévus\.$/);
  });

  it("dit sous le total à réunir le portage qui n'y est pas compris", () => {
    renderPlanner({ choices: { works: { key: "devis", amount: 10_000 } } });
    const hypotheses = buildCeilingHypotheses(sale, estimate, {
      works: { key: "devis", amount: 10_000 },
    });
    const plan = computeCeilingPlan(hypotheses);
    const note = within(screen.getByTestId("cash-summary")).getByText(/^Portage non compris/);
    expect(note.textContent).toBe(
      `Portage non compris : ${formatPrice(plan.carryingFixed + plan.financingAtMaxBid)} sur ${plan.carryMonths} mois.`,
    );
    cleanup();
    renderPlanner();
    expect(screen.queryByText(/^Portage non compris/)).toBeNull();
  });

  it("lit l'enchère simulée écrite avec un point de milliers et refuse l'illisible", () => {
    renderPlanner();
    const field = screen.getByRole<HTMLInputElement>("textbox", {
      name: /Montant de l’enchère simulée/,
    });
    const total = () => screen.getByText("Coût total de l’opération").nextSibling?.textContent;
    fireEvent.change(field, { target: { value: "50000" } });
    const expected = total();
    fireEvent.change(field, { target: { value: "50.000" } });
    expect(total()).toBe(expected);
    fireEvent.blur(field);
    fireEvent.change(field, { target: { value: "cinquante" } });
    fireEvent.blur(field);
    expect(screen.getByRole("alert").textContent).toMatch(/^Montant illisible/);
    expect(total()).toBe(expected);
  });
});

describe("CeilingPlanner : un bouton efface l'erreur d'une saisie abandonnée", () => {
  it("« Mise à prix » repose le même montant sans garder le message", () => {
    renderPlanner();
    const field = screen.getByRole("textbox", { name: /Montant de l’enchère simulée/ });
    fireEvent.change(field, { target: { value: "trente" } });
    fireEvent.blur(field);
    expect(field.getAttribute("aria-invalid")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: /^Mise à prix · 30/ }));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(field.getAttribute("aria-invalid")).toBeNull();
  });

  it.each([
    ["button", "Revenir aux hypothèses Immojudis"],
    ["radio", /^Équilibré/],
  ] as const)("%s « %s » efface celui des hypothèses", (role, name) => {
    renderPlanner({ choices: { fpt: 4_200 }, customised: true });
    fireEvent.click(screen.getByRole("button", { name: "Modifier les hypothèses" }));
    const fees = () => screen.getByLabelText(/^Frais préalables \(/);
    fireEvent.change(fees(), { target: { value: "cinq mille" } });
    fireEvent.blur(fees());
    expect(screen.getByRole("alert")).toBeTruthy();
    fireEvent.click(screen.getByRole(role, { name }));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(fees().getAttribute("aria-invalid")).toBeNull();
  });
});
