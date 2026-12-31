// @vitest-environment jsdom
// La garantie pour enchérir d'une vente : le même montant et la même origine sur la fiche (panneau de
// décision, organisation de la vente, étapes), dans le rapport (`findConsignation`, dossier de
// financement) et dans le plafond.
// Tout part de la vente d'exemple, sans simulacre : chaque lecteur reçoit la vente telle quelle.
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { SaleProcedurePanel } from "@/components/SaleProcedurePanel";
import {
  buildAuctionCostAnalysis,
  findConsignation,
  saleGuarantee,
} from "@/lib/auction-cost-analysis";
import { buildCeilingHypotheses } from "@/lib/bid-ceiling-defaults";
import { buildCashPlan, computeCeilingPlan } from "@/lib/bid-ceiling-engine";
import { EXAMPLE_SALE } from "@/lib/example-sale";
import { NOTARY_AUCTION_FEE_REGIME, TRIBUNAL_FEE_REGIME, type FeeRegime } from "@/lib/fee-regime";
import { financingDossierBlocks } from "@/lib/property-report/financing-dossier";
import { pdfBlockLines } from "@/test/pdf-block-lines";
import { computeAcquisitionCosts } from "@/lib/profitability";
import { buildTribunalPilot } from "@/lib/professional-pilot-tribunal";
import { getSaleProcedure } from "@/lib/sale-procedure";
import { saleForAiReviewDisplay } from "@/lib/ai-review-display";
import type { AiReviewProjectionReadModel } from "@/lib/ai-review-guard";
import type { AuctionSale } from "@/lib/types";
import { ListingCharacteristics } from "./ListingCharacteristics";
import { SaleDecisionPanel } from "./SaleDecisionPanel";
import { SalePreparationSteps } from "./SalePreparationSteps";

afterEach(cleanup);

const PROCEDURE = EXAMPLE_SALE.source_blocks.sale_procedure;
/** 10 % de la mise à prix de l'exemple (95 000 €). */
const MINIMUM = 9_500;

/** L'exemple, audience à venir, sans montant publié (son bloc source `consignation`). */
function sale(values: Partial<AuctionSale> = {}, blocks: Record<string, unknown> = {}) {
  return {
    ...EXAMPLE_SALE,
    sale_date: "2099-11-19T09:30:00+01:00",
    source_blocks: { ...EXAMPLE_SALE.source_blocks, consignation: undefined, ...blocks },
    ...values,
  } as AuctionSale;
}

function notarySale(guarantee: Record<string, unknown>) {
  return sale({
    sale_venue_type: "notary",
    sale_legal_framework: "voluntary_notarial",
    sale_procedure: {
      ...PROCEDURE,
      venue_type: "notary",
      legal_framework: "voluntary_notarial",
      organizer_type: "notary",
      eligible_bar: null,
      rules: {
        ...PROCEDURE.rules,
        lawyer_required: false,
        guarantee: { amount_eur: null, rate_pct: null, minimum_eur: null, note: "", ...guarantee },
      },
    },
  });
}

const plain = (text: string | null | undefined) => text?.replace(/\s/g, " ") ?? null;
const euros = (amount: number) => `${amount.toLocaleString("fr-FR").replace(/\s/g, " ")} €`;

/** Mise à prix en cours de vérification (relecture IA). */
const PRICE_UNDER_REVIEW: AiReviewProjectionReadModel = {
  auction_sale_id: "sale-1",
  field_key: "sale.starting_price_eur",
  review_state: "unverified",
  citation_status: "unverified",
  is_publishable: false,
  source_name: "Avoventes",
  source_url: "https://avoventes.fr/vente/1",
};

/** La vente que la fiche transmet à ses lecteurs quand la mise à prix est en cours de vérification. */
const priceUnderReview = (item: AuctionSale) =>
  saleForAiReviewDisplay(item, [PRICE_UNDER_REVIEW], "ready");

/** Panneau de décision : la valeur et la note de la ligne « Garantie pour enchérir » ; `null` sans elle. */
function hero(item: AuctionSale, priceBlocked = false): string | null {
  const { container } = render(
    <SaleDecisionPanel
      sale={priceBlocked ? priceUnderReview(item) : item}
      aiReviewProjections={priceBlocked ? [PRICE_UNDER_REVIEW] : undefined}
    />,
  );
  const term = [...container.querySelectorAll("dt")].find(
    (dt) => dt.textContent === "Garantie pour enchérir",
  );
  const values = [...(term?.parentElement?.querySelectorAll("dd") ?? [])];
  const text = values.length ? plain(values.map((dd) => dd.textContent).join("")) : null;
  cleanup();
  return text;
}

/** Panneau « Organisation de la vente » : la valeur et le détail du fait de la garantie. */
function panel(item: AuctionSale): { value: string | null; detail: string | null } {
  const { container } = render(<SaleProcedurePanel sale={item} />);
  const term = [...container.querySelectorAll("dt")].find((dt) =>
    /^(Garantie pour enchérir|Consignation)$/.test(dt.textContent?.trim() ?? ""),
  );
  const value = term?.nextElementSibling;
  const result = {
    value: plain(value?.textContent),
    detail: plain(value?.nextElementSibling?.textContent),
  };
  cleanup();
  return result;
}

/** Étapes de préparation : la ligne « Préparer la garantie pour enchérir » ; `null` sans elle. */
function steps(item: AuctionSale, priceBlocked = false): string | null {
  const { container } = render(
    <SalePreparationSteps sale={priceBlocked ? priceUnderReview(item) : item} ceiling={null} />,
  );
  const step = [...container.querySelectorAll("li")].find((li) =>
    li.textContent?.includes("Préparer la garantie pour enchérir"),
  );
  const text = plain(step?.textContent);
  cleanup();
  return text;
}

/** Note d'écart des Caractéristiques, sous la valeur de la mention qui cite le montant publié. */
const GAP_NOTE = "écart avec le montant calculé, à vérifier dans le cahier des conditions de vente";

/** Caractéristiques du bien : la valeur et la note des faits de libellé `label`. */
function characteristics(item: AuctionSale, label = "Garantie pour enchérir") {
  const { container } = render(<ListingCharacteristics sale={item} />);
  const facts = [...container.querySelectorAll("dt")]
    .filter((dt) => dt.textContent === label)
    .map((dt) => ({
      value: plain(dt.nextElementSibling?.firstChild?.textContent),
      note: plain(dt.nextElementSibling?.querySelector("p")?.textContent),
    }));
  cleanup();
  return facts;
}

/** Rapport : ce que `findConsignation` enregistre et la ligne du dossier de financement. */
function report(item: AuctionSale) {
  const consignation = findConsignation(item);
  const procedure = getSaleProcedure(item);
  const guarantee = saleGuarantee(item);
  const blocks = financingDossierBlocks({
    title: "",
    generatedAt: null,
    // Les champs que `buildPropertyReportSnapshot` enregistre pour cette page.
    sale: {
      startingPrice: item.starting_price_eur,
      venueType: procedure.venueType,
      venueVerificationStatus: procedure.verificationStatus,
      legalFramework: procedure.legalFramework,
      guaranteeRatePct:
        guarantee?.origin === "calculated" && guarantee.rateRead ? guarantee.ratePct : null,
    },
    ceiling: {},
    acquisitionCosts: {},
    announcedGuarantee: consignation ?? {},
    worksNote: null,
    occupancy: {},
    documentsCount: null,
  });
  // Hors du tribunal, la ligne qui rappelle que la règle de 10 % ne vise pas la vente est sautée.
  const line = pdfBlockLines(blocks).find(
    (text) =>
      /^(Garantie (pour enchérir|de 10 %)|Montant (indiqué|calculé))/.test(text) &&
      !text.includes("ne vise que"),
  );
  return { consignation, line: plain(line) };
}

/** Plafond : la ligne de la garantie du calendrier de trésorerie et la source du montant. */
function ceiling(
  item: AuctionSale,
  regime: FeeRegime = TRIBUNAL_FEE_REGIME,
  choices: Parameters<typeof buildCeilingHypotheses>[2] = {},
) {
  const hypotheses = buildCeilingHypotheses(item, null, choices, regime);
  const step = buildCashPlan(hypotheses, computeCeilingPlan(hypotheses), 100_000).find(
    (entry) => entry.label === regime.labels.cash.consignation?.label,
  );
  return {
    amount: step?.amount,
    detail: plain(step?.detail),
    source: hypotheses.feesSource.consignation,
  };
}

describe("garantie publiée par l'annonce", () => {
  const cases: Array<[string, AuctionSale, number]> = [
    ["dans un bloc source, différente du minimum", sale({}, { consignation: 12_000 }), 12_000],
    [
      "seulement dans le texte de l'annonce",
      sale({ source_description: "Vente sur saisie. Consignation : 11 000 €." }),
      11_000,
    ],
    [
      "dans la tuile Licitor et le prix deposit_eur des Caractéristiques",
      sale(
        {},
        {
          caracteristiques_bien: {
            items: [
              {
                key: "deposit",
                label: "Consignation pour enchérir",
                value: "Chèque de banque de 10 500 € à l'ordre de la CARPA",
                group: "conditions",
              },
            ],
            procedure: { prices: { deposit_eur: 10_500 } },
          },
        },
      ),
      10_500,
    ],
  ];

  it.each(cases)("%s : le montant publié partout, avec sa provenance", (_label, item, amount) => {
    expect(saleGuarantee(item)).toMatchObject({ amountEur: amount, origin: "published" });

    expect(hero(item)).toBe(
      `${euros(amount)}Montant indiqué dans l’annonce : à confirmer dans le cahier`,
    );
    // Pas de taux de repli à côté d'un montant publié.
    expect(panel(item)).toEqual({
      value: euros(amount),
      detail:
        "Montant indiqué dans l’annonce : à confirmer dans le cahier des conditions de vente.",
    });
    expect(steps(item)).toContain(
      `irrévocable de ${euros(amount)} (montant indiqué dans l’annonce), remis à votre avocat : à confirmer dans le cahier des conditions de vente`,
    );

    const { consignation, line } = report(item);
    expect(consignation).toMatchObject({ amountEur: amount, origin: "published" });
    expect(line).toBe(
      `Garantie pour enchérir: ${euros(amount)} (montant indiqué dans l’annonce : à confirmer dans le cahier des conditions de vente)`,
    );

    expect(ceiling(item)).toMatchObject({ amount, source: "document" });
    expect(ceiling(item).detail).toBe(
      "Montant indiqué dans l’annonce, à remettre à votre avocat (chèque de banque ou caution bancaire irrévocable) : à confirmer dans le cahier des conditions de vente. Restituée si vous ne l’emportez pas.",
    );
  });

  it("montre dans les Caractéristiques le montant du panneau de décision, sans mention d'écart", () => {
    const [, item, amount] = cases[2];
    expect(characteristics(item)).toEqual([{ value: euros(amount), note: null }]);
  });

  it("deux montants publiés qui se contredisent : aucun n'est choisi, le minimum calculé est à confirmer", () => {
    const item = sale(
      { source_description: "Consignation : 11 000 €." },
      { caracteristiques_bien: { procedure: { prices: { deposit_eur: 10_500 } } } },
    );
    expect(findConsignation(item)).toBeNull();
    expect(saleGuarantee(item)).toMatchObject({ amountEur: MINIMUM, origin: "calculated" });
    expect(hero(item)).toContain(
      "10 % de la mise à prix, 3 000 € minimum : à confirmer dans le cahier",
    );
    expect(ceiling(item)).toMatchObject({ amount: MINIMUM, source: "regle" });
  });
});

describe("garantie calculée ou inconnue au tribunal", () => {
  it("rien de publié : le minimum légal, présenté comme calculé et à confirmer", () => {
    const item = sale();
    expect(saleGuarantee(item)).toMatchObject({ amountEur: MINIMUM, origin: "calculated" });

    expect(hero(item)).toBe(
      `${euros(MINIMUM)}10 % de la mise à prix, 3 000 € minimum : à confirmer dans le cahier`,
    );
    expect(panel(item)).toEqual({
      value: `${euros(MINIMUM)} · 10 % de la mise à prix, 3 000 € minimum`,
      detail: "Calculé sur la règle légale : à confirmer dans le cahier des conditions de vente.",
    });
    expect(steps(item)).toContain(
      `irrévocable de ${euros(MINIMUM)} (10 % de la mise à prix, 3 000 € minimum), remis à votre avocat : à confirmer dans le cahier des conditions de vente`,
    );

    const { consignation, line } = report(item);
    expect(consignation).toBeNull();
    expect(line).toBe(
      `Garantie de 10 % de la mise à prix, minimum 3 000 € (vente au tribunal): ${euros(MINIMUM)} (montant calculé : à confirmer dans le cahier des conditions de vente)`,
    );

    expect(ceiling(item)).toEqual({
      amount: MINIMUM,
      source: "regle",
      detail:
        "10 % de la mise à prix, 3 000 € minimum, par chèque de banque ou caution bancaire irrévocable : à confirmer dans le cahier des conditions de vente. Restituée si vous ne l’emportez pas.",
    });
  });

  it("petite mise à prix : le minimum de 3 000 € joue, et le libellé le dit", () => {
    const item = sale({ starting_price_eur: 15_000 });
    expect(saleGuarantee(item)).toMatchObject({ amountEur: 3_000, origin: "calculated" });

    expect(hero(item)).toMatch(/^3 000 €10 % de la mise à prix, 3 000 € minimum : à confirmer/);
    expect(panel(item).value).toBe("3 000 € · 10 % de la mise à prix, 3 000 € minimum");
    expect(steps(item)).toContain(
      "irrévocable de 3 000 € (10 % de la mise à prix, 3 000 € minimum)",
    );
    expect(report(item).line).toMatch(/minimum 3 000 € \(vente au tribunal\): 3 000 € \(/);
    expect(ceiling(item)).toMatchObject({ amount: 3_000, source: "regle" });
  });

  it.each([
    ["sans mise à prix", sale({ starting_price_eur: null })],
    [
      "vente au tribunal non confirmée",
      sale({
        sale_verification_status: "pending",
        sale_procedure: {
          ...PROCEDURE,
          verification: { ...PROCEDURE.verification, status: "pending" },
        },
      }),
    ],
  ])("%s : aucun montant nulle part, le plafond le dit à confirmer", (_label, item) => {
    expect(saleGuarantee(item)).toBeNull();

    expect(hero(item)).toBeNull();
    // La règle de la procédure, sans montant.
    expect(panel(item).value).toBe("10 % de la mise à prix, 3 000 € minimum");
    const step = steps(item);
    if (step) expect(step).not.toMatch(/\d/);

    const { consignation, line } = report(item);
    expect(consignation).toBeNull();
    expect(line).toBe(
      "Garantie de 10 % de la mise à prix, minimum 3 000 € (vente au tribunal): non renseigné",
    );

    // Ni 3 000 € ni 10 % d'une mise à prix inconnue : rien n'est compté.
    expect(ceiling(item)).toEqual({
      amount: null,
      source: "absente",
      detail:
        "Montant à confirmer dans le cahier des conditions de vente, à remettre à votre avocat (chèque de banque ou caution bancaire irrévocable). Restituée si vous ne l’emportez pas.",
    });
  });
});

describe("montant publié inférieur à la règle légale", () => {
  const below = (blocks: Record<string, unknown>, values: Partial<AuctionSale> = {}) =>
    sale(values, blocks);

  it.each([
    ["dans un bloc source", below({ consignation: 4_000 }), 4_000],
    [
      "dans deposit_eur",
      below({ caracteristiques_bien: { procedure: { prices: { deposit_eur: 2_000 } } } }),
      2_000,
    ],
  ])("%s : le montant calculé partout, avec le montant de l'annonce en note", (_l, item, low) => {
    expect(saleGuarantee(item)).toMatchObject({
      amountEur: MINIMUM,
      origin: "calculated",
      publishedEur: low,
    });

    expect(hero(item)).toBe(
      `${euros(MINIMUM)}10 % de la mise à prix, 3 000 € minimum ; l’annonce indique ${euros(low)} : écart à vérifier dans le cahier`,
    );
    expect(panel(item)).toEqual({
      value: `${euros(MINIMUM)} · 10 % de la mise à prix, 3 000 € minimum`,
      detail: `L’annonce indique ${euros(low)} : écart à vérifier dans le cahier des conditions de vente.`,
    });
    expect(steps(item)).toContain(
      `irrévocable de ${euros(MINIMUM)} (10 % de la mise à prix, 3 000 € minimum ; l’annonce indique ${euros(low)}), remis à votre avocat : écart à vérifier dans le cahier des conditions de vente`,
    );

    // Le rapport garde le montant de l'annonce comme fait de source ; l'analyse et le dossier
    // suivent la fiche.
    const { consignation, line } = report(item);
    expect(consignation).toMatchObject({ amountEur: low, origin: "published" });
    const analysis = buildAuctionCostAnalysis({
      sale: item,
      acquisition: computeAcquisitionCosts({ price: 95_000 }),
    });
    expect(plain(analysis.summary)).toContain(
      `garantie calculée ${euros(MINIMUM)} (l’annonce indique ${euros(low)} : écart à vérifier dans le cahier des conditions de vente)`,
    );
    expect(line).toBe(
      `Garantie de 10 % de la mise à prix, minimum 3 000 € (vente au tribunal): ${euros(MINIMUM)} (montant calculé ; l’annonce indique ${euros(low)} : écart à vérifier dans le cahier des conditions de vente)`,
    );

    expect(ceiling(item)).toEqual({
      amount: MINIMUM,
      source: "regle",
      detail: `10 % de la mise à prix, 3 000 € minimum, par chèque de banque ou caution bancaire irrévocable ; l’annonce indique ${euros(low)} : écart à vérifier dans le cahier des conditions de vente. Restituée si vous ne l’emportez pas.`,
    });
    const pilot = buildTribunalPilot(item).facts.find((f) => f.label === "Garantie pour enchérir");
    expect(plain(pilot?.detail)).toBe(
      `Minimum légal calculé sur la mise à prix ; l'annonce indique ${euros(low)} : écart à vérifier dans le cahier des conditions de vente.`,
    );
  });

  it.each([
    [
      "le prix deposit_eur (Info-Enchères)",
      { procedure: { prices: { deposit_eur: 2_000 } } },
      [{ value: euros(2_000), note: GAP_NOTE }],
    ],
    [
      "la tuile Licitor",
      {
        groups: { conditions: "Conditions de la vente" },
        items: [
          {
            key: "deposit",
            label: "Consignation pour enchérir",
            value: "Chèque de banque de 2 000 € à l'ordre de la CARPA",
            group: "conditions",
          },
        ],
        procedure: { prices: { deposit_eur: 2_000 } },
      },
      [
        { value: "Chèque de banque de 2 000 € à l'ordre de la CARPA", note: GAP_NOTE },
        { value: euros(2_000), note: GAP_NOTE },
      ],
    ],
  ])("Caractéristiques : %s porte la note d'écart sous sa valeur", (_l, block, facts) => {
    const item = below({ caracteristiques_bien: block });
    expect(saleGuarantee(item)).toMatchObject({ origin: "calculated", publishedEur: 2_000 });
    expect(characteristics(item)).toEqual(facts);
  });

  it.each([
    [
      "une tuile sans montant, le montant publié étant dans la description",
      below(
        {
          caracteristiques_bien: {
            groups: { conditions: "Conditions de la vente" },
            items: [
              {
                key: "deposit",
                label: "Consignation pour enchérir",
                value: "Chèque de banque à l'ordre de la CARPA",
                group: "conditions",
              },
            ],
          },
        },
        { source_description: "Vente sur saisie. Consignation : 2 000 €." },
      ),
      2_000,
      [{ value: "Chèque de banque à l'ordre de la CARPA", note: null }],
    ],
    [
      "la règle et son minimum, le montant publié étant dans un bloc source",
      below({
        consignation: 4_000,
        caracteristiques_bien: {
          groups: { conditions: "Conditions de la vente" },
          items: [
            {
              key: "deposit",
              label: "Consignation pour enchérir",
              value: "10 % de la mise à prix, minimum 3 000 €",
              group: "conditions",
            },
          ],
          procedure: { prices: { deposit_eur: 3_000 } },
        },
      }),
      4_000,
      [
        { value: "10 % de la mise à prix, minimum 3 000 €", note: null },
        { value: euros(3_000), note: null },
      ],
    ],
  ])("Caractéristiques : %s, sans note d'écart", (_l, item, published, facts) => {
    expect(saleGuarantee(item)).toMatchObject({ origin: "calculated", publishedEur: published });
    expect(characteristics(item)).toEqual(facts);
  });

  // Les Caractéristiques recopient le montant de l'annonce : sous le panneau de décision à 9 500 €, le
  // minimum publié porte la note d'écart, seulement quand il est lu comme le montant publié.
  it.each([
    [
      "dans deposit_eur (Info-Enchères)",
      below({ caracteristiques_bien: { procedure: { prices: { deposit_eur: 3_000 } } } }),
      GAP_NOTE,
    ],
    [
      "dans deposit_eur, la description donnant la règle (Info-Enchères)",
      below(
        { caracteristiques_bien: { procedure: { prices: { deposit_eur: 3_000 } } } },
        {
          source_description:
            "Consignation : 10 % de la mise à prix avec un minimum de 3 000 €. Visites sur place.",
        },
      ),
      null,
    ],
  ])("le seul minimum de 3 000 € publié %s : la règle, sans écart", (_l, item, note) => {
    const guarantee = saleGuarantee(item);
    expect(guarantee).toMatchObject({ amountEur: MINIMUM, origin: "calculated" });
    expect(guarantee).not.toHaveProperty("publishedEur");
    expect(steps(item)).not.toContain("écart");
    expect(hero(item)).toMatch(
      new RegExp(`^${euros(MINIMUM)}10 % de la mise à prix, 3 000 € minimum : à confirmer`),
    );
    expect(panel(item).detail).toBe(
      "Calculé sur la règle légale : à confirmer dans le cahier des conditions de vente.",
    );
    expect(report(item).line).toBe(
      `Garantie de 10 % de la mise à prix, minimum 3 000 € (vente au tribunal): ${euros(MINIMUM)} (montant calculé : à confirmer dans le cahier des conditions de vente)`,
    );
    const analysis = buildAuctionCostAnalysis({
      sale: item,
      acquisition: computeAcquisitionCosts({ price: 95_000 }),
    });
    expect(analysis.summary).not.toContain("écart");
    expect(ceiling(item)).toEqual({
      amount: MINIMUM,
      source: "regle",
      detail:
        "10 % de la mise à prix, 3 000 € minimum, par chèque de banque ou caution bancaire irrévocable : à confirmer dans le cahier des conditions de vente. Restituée si vous ne l’emportez pas.",
    });
    expect(characteristics(item)).toEqual([{ value: euros(3_000), note }]);
  });

  it("le seul minimum de 3 000 € dans deposit_eur reste le montant écarté que la note signale", () => {
    const item = below({
      caracteristiques_bien: { procedure: { prices: { deposit_eur: 3_000 } } },
    });
    expect(saleGuarantee(item)).toMatchObject({ amountEur: MINIMUM, overriddenEur: 3_000 });
  });

  /** Tuile Licitor de clé `deposit` dont la valeur est `value`. */
  const depositTile = (value: string) => ({
    groups: { conditions: "Conditions de la vente" },
    items: [{ key: "deposit", label: "Consignation pour enchérir", value, group: "conditions" }],
  });
  const RULE_TILE = "10 % de la mise à prix, minimum 3 000 €";

  // L'annonce qui énonce la règle en pourcentage ne publie pas « seulement 3 000 € » : le minimum
  // qu'elle cite aussi ailleurs n'est pas un montant écarté.
  it.each([
    [
      "un bloc source et une tuile qui énonce la règle",
      below({ consignation: 3_000, caracteristiques_bien: depositTile(RULE_TILE) }),
      [{ value: RULE_TILE, note: null }],
    ],
    [
      "la description et une note « Consignation » qui énonce la règle",
      below(
        {
          caracteristiques_bien: {
            procedure: {
              notes: [
                {
                  label: "Consignation",
                  value: "10 % de la mise à prix avec un minimum de 3 000 €",
                },
              ],
            },
          },
        },
        { source_description: "Vente sur saisie. Consignation : 3 000 €." },
      ),
      [{ value: "10 % de la mise à prix avec un minimum de 3 000 €", note: null }],
    ],
    [
      "les conditions de la vente et une tuile qui énonce la règle",
      below(
        { caracteristiques_bien: depositTile(RULE_TILE) },
        { sale_conditions: { deposit_eur: 3_000 } },
      ),
      [{ value: RULE_TILE, note: null }],
    ],
    [
      "un bloc source et une tuile « chèque de banque » qui énonce la règle",
      below({
        consignation: 3_000,
        caracteristiques_bien: depositTile(
          "Chèque de banque de 10 % du montant de la mise à prix, avec un minimum de 3 000 €",
        ),
      }),
      [
        {
          value:
            "Chèque de banque de 10 % du montant de la mise à prix, avec un minimum de 3 000 €",
          note: null,
        },
      ],
    ],
    [
      "deposit_eur, la description énonçant la règle et citant le minimum",
      below(
        { caracteristiques_bien: { procedure: { prices: { deposit_eur: 3_000 } } } },
        {
          source_description: "Garantie : 10 % de la mise à prix (garantie de 3 000 € au minimum).",
        },
      ),
      [{ value: euros(3_000), note: null }],
    ],
  ])("minimum de 3 000 € publié dans %s : aucun écart, aucune note", (_l, item, facts) => {
    const guarantee = saleGuarantee(item);
    expect(guarantee).toMatchObject({ amountEur: MINIMUM, origin: "calculated" });
    expect(guarantee).not.toHaveProperty("overriddenEur");
    expect(guarantee).not.toHaveProperty("publishedEur");
    expect(characteristics(item)).toEqual(facts);
  });

  it("une mention qui énonce la règle ne porte pas la note, même si elle cite le montant écarté", () => {
    const value = "10 % de la mise à prix, minimum 2 000 €";
    const item = below({ consignation: 2_000, caracteristiques_bien: depositTile(value) });
    expect(saleGuarantee(item)).toMatchObject({ overriddenEur: 2_000, publishedEur: 2_000 });
    expect(characteristics(item)).toEqual([{ value, note: null }]);
  });

  it("petite mise à prix, minimum de 3 000 € publié : le montant publié, sans note d'écart", () => {
    const item = below(
      { caracteristiques_bien: { procedure: { prices: { deposit_eur: 3_000 } } } },
      { starting_price_eur: 25_000 },
    );
    expect(saleGuarantee(item)).toMatchObject({ amountEur: 3_000, origin: "published" });
    expect(characteristics(item)).toEqual([{ value: euros(3_000), note: null }]);
  });

  it("un montant lu pour la vente, même inférieur à la règle, reste affiché", () => {
    const item = sale({
      sale_procedure: {
        ...PROCEDURE,
        rules: {
          ...PROCEDURE.rules,
          guarantee: { ...PROCEDURE.rules.guarantee, amount_eur: 2_000, status: "case_verified" },
        },
      },
    });
    expect(saleGuarantee(item)).toMatchObject({ amountEur: 2_000, origin: "sale" });
    expect(panel(item).value).toBe(euros(2_000));
    expect(report(item).line).toContain(`Garantie pour enchérir: ${euros(2_000)}`);
  });

  it("chez le notaire, le montant publié reste affiché", () => {
    const item = {
      ...notarySale({ rate_pct: 10, status: "case_verified" }),
      sale_conditions: { deposit_eur: 4_000 },
    } as AuctionSale;
    expect(saleGuarantee(item)).toMatchObject({ amountEur: 4_000, origin: "published" });
    expect(panel(item).value).toBe(euros(4_000));
    expect(ceiling(item, NOTARY_AUCTION_FEE_REGIME)).toMatchObject({
      amount: 4_000,
      source: "document",
    });
  });

  it("au tribunal non confirmé, le montant publié reste affiché, modalités à confirmer", () => {
    const item = sale(
      {
        sale_verification_status: "pending",
        sale_procedure: {
          ...PROCEDURE,
          verification: { ...PROCEDURE.verification, status: "pending" },
        },
      },
      { consignation: 4_000 },
    );
    expect(saleGuarantee(item)).toMatchObject({ amountEur: 4_000, origin: "published" });

    // Ni forme, ni avocat, ni article tant que la procédure n'est pas confirmée.
    expect(hero(item)).toBe(
      `${euros(4_000)}Montant indiqué dans l’annonce : modalités à confirmer`,
    );
    expect(panel(item)).toEqual({
      value: euros(4_000),
      detail: "Montant indiqué dans l’annonce : modalités à confirmer.",
    });
    expect(report(item).line).toBe(
      `Garantie pour enchérir: ${euros(4_000)} (montant indiqué dans l’annonce : modalités à confirmer)`,
    );
    expect(ceiling(item)).toMatchObject({ amount: 4_000, source: "document" });
  });
});

describe("lecture des sources", () => {
  it.each([
    [
      "une note « Consignation du prix »",
      { notes: [{ label: "Consignation du prix", value: "95 000 €" }] },
    ],
    [
      "une note « Consignation » qui vise le prix, et le prix deposit_eur tiré du même texte",
      {
        notes: [{ label: "Consignation", value: "du prix de 95 000 € dans les deux mois" }],
        prices: { deposit_eur: 95_000 },
      },
    ],
  ])("%s n'est jamais lue comme la garantie", (_label, procedure) => {
    const item = sale({}, { caracteristiques_bien: { procedure } });
    expect(findConsignation(item)).toBeNull();
    expect(saleGuarantee(item)).toMatchObject({ amountEur: MINIMUM, origin: "calculated" });
  });

  it("le minimum de deposit_eur n'est pas lu quand la description donne la règle en pourcentage", () => {
    const item = sale(
      {
        source_description:
          "Consignation : 10 % de la mise à prix avec un minimum de 3 000 €. Visites sur place.",
      },
      { caracteristiques_bien: { procedure: { prices: { deposit_eur: 3_000 } } } },
    );
    expect(findConsignation(item)).toBeNull();
    // Sans la description, le même prix est lu comme publié.
    expect(findConsignation({ ...item, source_description: null })).toMatchObject({
      amountEur: 3_000,
      origin: "published",
    });
  });

  it("le dépôt de garantie d'un bail n'est pas la garantie pour enchérir", () => {
    const lease = "Bien loué, bail du 1er mars 2020, dépôt de garantie de 1 200 € versé.";
    expect(findConsignation(sale({ source_description: lease }))).toBeNull();
    expect(
      findConsignation(sale({ source_description: `Consignation : 11 000 €. ${lease}` })),
    ).toMatchObject({ amountEur: 11_000 });
    // Hors d'une phrase sur un bail, un dépôt de garantie reste lu.
    expect(
      findConsignation(
        sale({ source_description: "Dépôt de garantie de 11 000 € pour enchérir." }),
      ),
    ).toMatchObject({ amountEur: 11_000 });
  });
});

describe("mise à prix en cours de vérification", () => {
  // La fiche transmet aux quatre lecteurs la même vente, sans la mise à prix bloquée
  // (`saleForAiReviewDisplay`) : aucun montant n'est calculé ni comparé sur elle.
  it.each([
    ["supérieur à la règle", 12_000],
    ["inférieur à la règle", 2_000],
  ])("un montant publié %s s'affiche comme publié sur les quatre lecteurs", (_l, amount) => {
    const item = sale({}, { consignation: amount });
    const shown = priceUnderReview(item);

    expect(saleGuarantee(shown)).toMatchObject({ amountEur: amount, origin: "published" });
    expect(hero(item, true)).toBe(
      `${euros(amount)}Montant indiqué dans l’annonce : à confirmer dans le cahier`,
    );
    expect(panel(shown)).toEqual({
      value: euros(amount),
      detail:
        "Montant indiqué dans l’annonce : à confirmer dans le cahier des conditions de vente.",
    });
    expect(steps(item, true)).toContain(`irrévocable de ${euros(amount)} (montant indiqué`);
    expect(ceiling(shown)).toMatchObject({ amount, source: "document" });
  });

  it.each([2_000, 3_000])(
    "un montant publié de %i €, inférieur à la règle, ne porte pas de note dans les Caractéristiques",
    (amount) => {
      const item = sale(
        {},
        { caracteristiques_bien: { procedure: { prices: { deposit_eur: amount } } } },
      );
      expect(saleGuarantee(item)).toMatchObject({ origin: "calculated", overriddenEur: amount });
      expect(characteristics(priceUnderReview(item))).toEqual([
        { value: euros(amount), note: null },
      ]);
    },
  );

  it("un montant calculé ne s'affiche ni dans le panneau de décision ni dans les étapes", () => {
    const item = sale();
    expect(hero(item, true)).toBeNull();
    expect(steps(item, true)).not.toMatch(/\d/);
  });
});

describe("montant saisi", () => {
  it.each([
    [
      TRIBUNAL_FEE_REGIME,
      "Montant que vous avez saisi : à confirmer dans le cahier des conditions de vente.",
    ],
    [
      NOTARY_AUCTION_FEE_REGIME,
      "Montant que vous avez saisi : à confirmer dans les conditions de la vente.",
    ],
  ])("le plafond dit que le montant vient de vous ($key)", (regime, detail) => {
    expect(ceiling(sale(), regime, { consignation: 7_000 })).toEqual({
      amount: 7_000,
      source: "saisie",
      detail,
    });
  });

  it("un montant publié inférieur à la règle ne change pas le texte du montant saisi", () => {
    const item = sale({}, { consignation: 2_000 });
    expect(saleGuarantee(item)).toMatchObject({ origin: "calculated", publishedEur: 2_000 });
    const detail =
      "Montant que vous avez saisi : à confirmer dans le cahier des conditions de vente.";
    expect(ceiling(item, TRIBUNAL_FEE_REGIME, { consignation: 7_000 })).toEqual({
      amount: 7_000,
      source: "saisie",
      detail,
    });

    const hypotheses = buildCeilingHypotheses(
      item,
      null,
      { consignation: 7_000 },
      TRIBUNAL_FEE_REGIME,
    );
    expect(hypotheses).not.toHaveProperty("consignationPublishedEur");
    // Des hypothèses qui portent aussi le montant publié gardent le texte du montant saisi.
    const both = { ...hypotheses, consignationPublishedEur: 2_000 };
    const step = buildCashPlan(both, computeCeilingPlan(both), 100_000).find(
      (entry) => entry.label === TRIBUNAL_FEE_REGIME.labels.cash.consignation?.label,
    );
    expect(plain(step?.detail)).toBe(detail);
  });
});

describe("vente notariale", () => {
  it("taux lu dans l'annonce : le plafond l'applique, avec le libellé du panneau", () => {
    const item = notarySale({ rate_pct: 10, status: "case_verified" });
    expect(saleGuarantee(item)).toMatchObject({
      amountEur: MINIMUM,
      origin: "calculated",
      rateRead: true,
    });

    expect(hero(item)).toBeNull();
    // Sans minimum : celui de 3 000 € est celui du tribunal.
    expect(panel(item)).toEqual({
      value: `${euros(MINIMUM)} · 10 % de la mise à prix`,
      detail:
        "Calculé sur le taux indiqué dans l’annonce : à confirmer dans les conditions de vente.",
    });
    const { consignation, line } = report(item);
    expect(consignation).toBeNull();
    expect(line).toBe(
      `Montant calculé sur le taux indiqué dans l’annonce (10 % de la mise à prix): ${euros(MINIMUM)} (à confirmer dans les conditions de vente)`,
    );

    expect(ceiling(item, NOTARY_AUCTION_FEE_REGIME)).toEqual({
      amount: MINIMUM,
      source: "document",
      detail:
        "10 % de la mise à prix, taux indiqué dans l’annonce : montant à confirmer dans les conditions de la vente.",
    });
  });

  it("petite mise à prix : le taux lu s'applique sans le minimum de 3 000 € du tribunal", () => {
    const item = {
      ...notarySale({ rate_pct: 10, status: "case_verified" }),
      starting_price_eur: 15_000,
    };
    expect(saleGuarantee(item)).toMatchObject({
      amountEur: 1_500,
      origin: "calculated",
      minimumEur: 0,
    });
    expect(panel(item).value).toBe(`${euros(1_500)} · 10 % de la mise à prix`);
    expect(ceiling(item, NOTARY_AUCTION_FEE_REGIME)).toMatchObject({
      amount: 1_500,
      source: "document",
    });
  });

  it("rien dans l'annonce : 20 % par défaut, toujours estimé", () => {
    const item = notarySale({ status: "pending_case_document" });
    expect(saleGuarantee(item)).toBeNull();

    expect(panel(item).value).toBe("Montant à confirmer");
    expect(report(item).consignation).toBeNull();
    expect(ceiling(item, NOTARY_AUCTION_FEE_REGIME)).toMatchObject({
      amount: 19_000,
      source: "defaut",
    });
  });
  it.each([2_000, 3_000])(
    "un montant publié de %i €, inférieur au taux, ne porte pas de note dans les Caractéristiques",
    (amount) => {
      const base = notarySale({ rate_pct: 10, status: "case_verified" });
      const item = {
        ...base,
        source_blocks: {
          ...base.source_blocks,
          caracteristiques_bien: { procedure: { prices: { deposit_eur: amount } } },
        },
      } as AuctionSale;
      expect(saleGuarantee(item)).toMatchObject({ amountEur: amount, origin: "published" });
      expect(characteristics(item, "Consignation")).toEqual([{ value: euros(amount), note: null }]);
    },
  );
});
