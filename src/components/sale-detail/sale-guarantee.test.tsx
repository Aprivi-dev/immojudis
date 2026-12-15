// @vitest-environment jsdom
// La garantie pour enchérir d'une vente : le même montant et la même origine sur la fiche (tête,
// panneau, étapes), dans le rapport (`findConsignation`, dossier de financement) et dans le plafond.
// Tout part de la vente d'exemple, sans simulacre : chaque lecteur reçoit la vente telle quelle.
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { SaleProcedurePanel } from "@/components/SaleProcedurePanel";
import { findConsignation, saleGuarantee } from "@/lib/auction-cost-analysis";
import { buildCeilingHypotheses } from "@/lib/bid-ceiling-defaults";
import { buildCashPlan, computeCeilingPlan } from "@/lib/bid-ceiling-engine";
import { EXAMPLE_SALE } from "@/lib/example-sale";
import { NOTARY_AUCTION_FEE_REGIME, TRIBUNAL_FEE_REGIME, type FeeRegime } from "@/lib/fee-regime";
import { financingDossierLines } from "@/lib/property-report/financing-dossier";
import { getPropertyCharacteristics } from "@/lib/property-characteristics";
import { getSaleProcedure } from "@/lib/sale-procedure";
import type { AuctionSale } from "@/lib/types";
import { ListingOverview } from "./SaleListing";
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

/** Tête de fiche : la valeur et la note du fait « Garantie pour enchérir » ; `null` sans ce fait. */
function hero(item: AuctionSale): string | null {
  const { container } = render(<ListingOverview sale={item} />);
  const term = [...container.querySelectorAll("dt")].find(
    (dt) => dt.textContent === "Garantie pour enchérir",
  );
  const text = plain(term?.nextElementSibling?.textContent);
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
function steps(item: AuctionSale): string | null {
  const { container } = render(<SalePreparationSteps sale={item} ceiling={null} />);
  const step = [...container.querySelectorAll("li")].find((li) =>
    li.textContent?.includes("Préparer la garantie pour enchérir"),
  );
  const text = plain(step?.textContent);
  cleanup();
  return text;
}

/** Rapport : ce que `findConsignation` enregistre et la ligne du dossier de financement. */
function report(item: AuctionSale) {
  const consignation = findConsignation(item);
  const procedure = getSaleProcedure(item);
  const lines = financingDossierLines({
    title: "",
    generatedAt: null,
    // Les champs que `buildPropertyReportSnapshot` enregistre pour cette page.
    sale: {
      startingPrice: item.starting_price_eur,
      venueType: procedure.venueType,
      venueVerificationStatus: procedure.verificationStatus,
      legalFramework: procedure.legalFramework,
    },
    ceiling: {},
    acquisitionCosts: {},
    announcedGuarantee: consignation ?? {},
    documentsCount: null,
  });
  const line = lines.find((text) =>
    /^(Garantie (pour enchérir|de 10 %)|Montant indiqué)/.test(text),
  );
  return { consignation, line: plain(line) };
}

/** Plafond : la ligne de la garantie du calendrier de trésorerie et la source du montant. */
function ceiling(item: AuctionSale, regime: FeeRegime = TRIBUNAL_FEE_REGIME) {
  const hypotheses = buildCeilingHypotheses(item, null, {}, regime);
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
      `${euros(amount)}montant indiqué dans l’annonce : à confirmer dans le cahier, chèque de banque ou caution bancaire remis à votre avocat`,
    );
    // Pas de taux de repli à côté d'un montant publié.
    expect(panel(item)).toEqual({
      value: euros(amount),
      detail:
        "Montant indiqué dans l’annonce : à confirmer dans le cahier des conditions de vente.",
    });
    expect(steps(item)).toContain(`d’au moins ${euros(amount)}, remis à votre avocat`);

    const { consignation, line } = report(item);
    expect(consignation).toMatchObject({ amountEur: amount, origin: "published" });
    expect(line).toBe(
      `Garantie pour enchérir: ${euros(amount)} (montant indiqué dans l’annonce : à confirmer dans le cahier des conditions de vente)`,
    );

    expect(ceiling(item)).toMatchObject({ amount, source: "document" });
    expect(ceiling(item).detail).toMatch(/^Montant indiqué dans l’annonce/);
  });

  it("montre dans les Caractéristiques le montant de la tête de fiche", () => {
    const [, item, amount] = cases[2];
    const characteristics = getPropertyCharacteristics(item, "tribunal");
    expect(characteristics?.procedure?.facts).toContainEqual({
      label: "Garantie pour enchérir",
      value: expect.stringMatching(new RegExp(`^${euros(amount).replace(/ /g, "\\s")}$`)),
    });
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
      `${euros(MINIMUM)}10 % de la mise à prix, 3 000 € minimum : à confirmer dans le cahier, chèque de banque ou caution bancaire remis à votre avocat`,
    );
    expect(panel(item).value).toBe(`${euros(MINIMUM)} · 10 % de la mise à prix`);
    expect(steps(item)).toContain(`d’au moins ${euros(MINIMUM)}, remis à votre avocat`);

    const { consignation, line } = report(item);
    expect(consignation).toBeNull();
    expect(line).toBe(
      `Garantie de 10 % de la mise à prix, minimum 3 000 € (vente au tribunal): ${euros(MINIMUM)} (montant calculé : à confirmer dans le cahier des conditions de vente)`,
    );

    expect(ceiling(item)).toMatchObject({ amount: MINIMUM, source: "regle" });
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
    expect(panel(item).value).toBe("10 % de la mise à prix · minimum 3 000 €");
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
        "Montant à confirmer dans le cahier des conditions de vente, à remettre à votre avocat (chèque de banque ou caution bancaire). Restituée si vous ne l’emportez pas.",
    });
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
    expect(panel(item).value).toBe(`${euros(MINIMUM)} · 10 % de la mise à prix`);
    expect(report(item).consignation).toBeNull();

    expect(ceiling(item, NOTARY_AUCTION_FEE_REGIME)).toEqual({
      amount: MINIMUM,
      source: "document",
      detail:
        "10 % de la mise à prix, taux indiqué dans l’annonce : montant à confirmer dans les conditions de la vente.",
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
});
