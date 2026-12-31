import { describe, expect, it } from "vitest";
import {
  buildAuctionCostAnalysis,
  findConsignation,
  guaranteeGapEur,
  guaranteeOverriddenEur,
  saleGuarantee,
} from "@/lib/auction-cost-analysis";
import { EXAMPLE_SALE } from "@/lib/example-sale";
import { computeAcquisitionCosts } from "@/lib/profitability";
import type { AuctionSale } from "@/lib/types";

describe("auction cost analysis", () => {
  it("shows the fee clause instead of a long source heading and ignores property rights", () => {
    const sale = {
      ...EXAMPLE_SALE,
      source_blocks: null,
      source_blocks_by_source: null,
      risks: [],
      documents_rich: [],
      source_description: "Vente des biens et droits immobiliers par adjudication.",
    };
    const acquisition = computeAcquisitionCosts({ price: 50000 });
    expect(buildAuctionCostAnalysis({ sale, acquisition }).sourceFeeSignals).toEqual([]);
    const analysis = buildAuctionCostAnalysis({
      sale: {
        ...sale,
        source_description:
          "Présentation du bien. ".repeat(30) + "Frais préalables : 3 200 € à confirmer.",
      },
      acquisition,
    });
    expect(analysis.sourceFeeSignals[0]).toContain("Frais préalables : 3 200 €");
    expect(analysis.sourceFeeSignals[0].length).toBeLessThan(220);
  });

  it("does not label a personal simulated cost as a cost at the starting price", () => {
    const acquisition = computeAcquisitionCosts({ price: 80000, works: 31000 });
    const analysis = buildAuctionCostAnalysis({
      sale: { ...EXAMPLE_SALE, starting_price_eur: 50000 },
      acquisition,
    });
    expect(analysis.totalCostAtStartingPriceEur).toBeNull();
    expect(analysis.totalCostAtSimulatedPriceEur).toBe(Math.round(acquisition.totalCost));
    expect(analysis.summary).toContain("coût complet au prix simulé");
    expect(analysis.summary).not.toContain("coût complet mise à prix");
  });

  it("does not present generic page text or generated summaries as evidence of this property's fees", () => {
    const analysis = buildAuctionCostAnalysis({
      sale: {
        ...EXAMPLE_SALE,
        source_description: "Appartement. Frais préalables à confirmer au cahier.",
        source_blocks: {
          description: "Vente aux enchères Terrain. Frais préalables : 4 049,49 €",
          page_text: "Autres annonces : frais préalables 4 049,49 €",
          frais_preliminaires: "Frais taxés à confirmer.",
        },
        source_blocks_by_source: null,
        llm_display_description: "Frais garantis 999 €",
        about_description: "Frais garantis 999 €",
        investment_summary: "Frais garantis 999 €",
        risks: [],
      },
      acquisition: computeAcquisitionCosts({ price: 50000 }),
    });
    const signals = analysis.sourceFeeSignals.join(" ");
    expect(signals).toContain("Frais taxés à confirmer");
    expect(signals).toContain("Frais préalables à confirmer");
    expect(signals).not.toMatch(/Terrain|4 049|999/);
  });

  it("ignores deposits in generic pages and related listings", () => {
    const sale = {
      ...EXAMPLE_SALE,
      source_description: "Appartement. Consignation à confirmer.",
      source_blocks_by_source: null,
      source_blocks: {
        page_text: "Autre vente : consignation 5 000 €",
        related: [{ consignation: 9000 }],
      },
    };
    const acquisition = computeAcquisitionCosts({ price: 50000 });
    expect(buildAuctionCostAnalysis({ sale, acquisition }).consignation).toBeNull();
    expect(
      buildAuctionCostAnalysis({
        sale: { ...sale, source_blocks: { ...sale.source_blocks, consignation: 7000 } },
        acquisition,
      }).consignation?.amountEur,
    ).toBe(7000);
  });

  it("does not mistake the starting price for a later deposit", () => {
    const analysis = buildAuctionCostAnalysis({
      sale: {
        ...EXAMPLE_SALE,
        source_blocks: null,
        source_description:
          "Mise à prix : 50 000 €. Frais préalables : 4 049,49 €. Consignation : 5 000 €.",
        description: null,
      },
      acquisition: computeAcquisitionCosts({ price: 50_000 }),
    });
    expect(analysis.consignation?.amountEur).toBe(5000);
  });
  it("does not turn a percentage, generic instruction or conflicting amounts into a confirmed deposit", () => {
    for (const text of [
      "Mise à prix 50 000 €. Consignation à vérifier.",
      "Consignation de 10 % de la mise à prix de 50 000 €.",
      "Consignation : 5 000 €. Autre consignation : 7 000 €.",
    ]) {
      const analysis = buildAuctionCostAnalysis({
        sale: { ...EXAMPLE_SALE, source_blocks: null, source_description: text, description: null },
        acquisition: computeAcquisitionCosts({ price: 50_000 }),
      });
      expect(analysis.consignation).toBeNull();
    }
  });
  it("combines simulated judicial auction fees with source consignation", () => {
    const acquisition = computeAcquisitionCosts({ price: 120_000, fpt: 3_000 });
    const analysis = buildAuctionCostAnalysis({
      sale: {
        ...EXAMPLE_SALE,
        starting_price_eur: 120_000,
        source_blocks: {
          consignation: 12_000,
          seance_paiement: "Paiement selon cahier des conditions, surenchère sous délai légal.",
        },
      },
      acquisition,
    });

    expect(analysis).toMatchObject({
      available: true,
      status: "costed_with_consignation",
      confidence: "high",
      startingPriceEur: 120_000,
      estimatedFeesEur: Math.round(acquisition.acquisitionFeesTotal),
      consignation: {
        amountEur: 12_000,
        source: "Données source",
      },
    });
    expect(analysis.paymentTerms).toEqual(
      expect.arrayContaining([expect.stringContaining("Paiement selon cahier")]),
    );
    expect(analysis.limitations).toContain(
      "La simulation de frais ne remplace pas le décompte exact du cahier des conditions ou de votre avocat.",
    );
  });

  it("detects consignation from source text when no structured field exists", () => {
    const acquisition = computeAcquisitionCosts({ price: 92_000, fpt: 3_000 });
    const analysis = buildAuctionCostAnalysis({
      sale: {
        ...EXAMPLE_SALE,
        source_blocks: null,
        source_blocks_by_source: {
          source: {
            conditions: "Chèque de banque de consignation de 9 200 EUR à remettre avant audience.",
          },
        },
      },
      acquisition,
    });

    expect(analysis.consignation).toMatchObject({
      amountEur: 9_200,
      label: "Garantie",
      source: "Données source source",
    });
    expect(analysis.sourceFeeSignals.length).toBeGreaterThan(0);
  });

  it.each([
    ["inférieur à la règle légale", 2_000],
    ["seul minimum de la règle", 3_000],
  ])("ne compte pas comme garantie confirmée un montant publié %s", (_label, amount) => {
    const analysis = buildAuctionCostAnalysis({
      sale: { ...EXAMPLE_SALE, source_blocks: { consignation: amount } },
      acquisition: computeAcquisitionCosts({ price: 95_000 }),
    });
    // Le montant reste le fait de source enregistré ; la confiance suit la garantie de la fiche.
    expect(analysis).toMatchObject({
      consignation: { amountEur: amount },
      status: "costed",
      confidenceLabel: "Simulation des frais",
    });
    expect(analysis.limitations).toContain(
      "Le montant de la garantie ou certains frais source ne sont pas encore confirmés.",
    );
  });

  it("keeps source-only fee signals explicit when the starting price is unavailable", () => {
    const analysis = buildAuctionCostAnalysis({
      sale: {
        ...EXAMPLE_SALE,
        starting_price_eur: null,
        source_description: null,
        source_blocks: null,
        description: "Frais préalables et frais taxés à vérifier dans le cahier des conditions.",
      },
      acquisition: computeAcquisitionCosts({ price: 0 }),
    });

    expect(analysis).toMatchObject({
      available: true,
      status: "source_signals",
      confidence: "low",
      estimatedFeesEur: null,
      totalCostAtStartingPriceEur: null,
    });
    expect(analysis.nextActions).toEqual(
      expect.arrayContaining(["Identifier le montant de la garantie exigée avant l'audience."]),
    );
  });
});

describe("findConsignation: typed facts before text", () => {
  const procedure = (guarantee: Record<string, unknown>) => ({
    schema_version: "sale_procedure_v1",
    ruleset_version: "test",
    venue_type: "notary",
    state_sale_method: "unknown",
    legal_framework: "voluntary_notarial",
    venue_name: null,
    venue_address: null,
    participation_mode: "unknown",
    organizer_name: null,
    organizer_type: "notary",
    organizer_contact: null,
    eligible_bar: null,
    rules: {
      lawyer_required: false,
      lawyer_note: "",
      bid_method: "direct_or_sale_specific",
      guarantee: { rate_pct: null, minimum_eur: null, note: "", ...guarantee },
      financing_condition: false,
      cooling_off_period: false,
      payment_deadline_days: null,
      overbid: { allowed: null, minimum_increase_pct: null, window_days: null, note: "" },
    },
    verification: {
      status: "verified",
      verified_at: null,
      case_source_count: 0,
      case_sources: [],
      regulatory_sources: [],
      facts: [],
      issues: [],
    },
  });
  const textSale = (overrides: Partial<AuctionSale> = {}): AuctionSale => ({
    ...EXAMPLE_SALE,
    source_blocks: null,
    source_blocks_by_source: null,
    description: null,
    source_description: "Consignation : 5 000 €.",
    ...overrides,
  });

  it("reads the amount of a case-verified guarantee first", () => {
    const sale = textSale({
      sale_procedure: procedure({ amount_eur: 12_000, status: "case_verified" }),
      raw_payload: { source_property_features: { sale_conditions: { deposit_eur: 8_000 } } },
    });

    expect(findConsignation(sale)).toEqual({
      amountEur: 12_000,
      label: "Garantie",
      source: "Procédure de vente vérifiée",
      origin: "sale",
    });
  });

  it("ignores a guarantee that is only the regulatory minimum", () => {
    const sale = textSale({
      sale_procedure: procedure({ amount_eur: 9_500, status: "regulatory_verified" }),
    });

    expect(findConsignation(sale)).toMatchObject({
      amountEur: 5_000,
      source: "Description source",
    });
  });

  it("ignores a case-verified guarantee that has a rate but no amount", () => {
    const sale = textSale({
      sale_procedure: procedure({ amount_eur: null, rate_pct: 10, status: "case_verified" }),
    });

    expect(findConsignation(sale)).toMatchObject({ amountEur: 5_000 });
  });

  it("reads deposit_eur of the notarial announcement when the procedure gives no amount", () => {
    const sale = textSale({
      sale_procedure: procedure({ amount_eur: null, status: "pending_case_document" }),
      raw_payload: { source_property_features: { sale_conditions: { deposit_eur: 12_000 } } },
    });

    expect(findConsignation(sale)).toEqual({
      amountEur: 12_000,
      label: "Garantie",
      source: "Annonce notariale",
      origin: "published",
    });
  });

  it("reads deposit_eur from the projection the browser receives, as a record or an observed claim", () => {
    // Sans procédure, la vente d'exemple est une vente au tribunal : la source n'est pas « notariale ».
    const projected = (value: unknown) =>
      textSale({
        source_blocks: {
          listing_completeness: { source_property_features: { sale_conditions: value } },
        },
      });

    for (const value of [
      { deposit_eur: 12_000 },
      { state: "observed", value: { deposit_eur: 12_000 } },
    ]) {
      expect(findConsignation(projected(value))).toEqual({
        amountEur: 12_000,
        label: "Garantie",
        source: "Annonce de la vente",
        origin: "published",
      });
    }
    // A claim that is not observed is not a fact: back to the text.
    expect(
      findConsignation(projected({ state: "unknown", value: { deposit_eur: 12_000 } })),
    ).toMatchObject({ amountEur: 5_000, source: "Description source" });
  });

  it("does not take a zero or non-numeric deposit_eur", () => {
    for (const deposit of [0, "12000", null]) {
      const sale = textSale({
        raw_payload: { source_property_features: { sale_conditions: { deposit_eur: deposit } } },
      });

      expect(findConsignation(sale)).toMatchObject({ amountEur: 5_000 });
    }
  });

  it("keeps the text and blocks behaviour without typed facts, ambiguity included", () => {
    expect(findConsignation(textSale())).toMatchObject({ amountEur: 5_000 });
    expect(
      findConsignation(
        textSale({ source_description: "Consignation : 5 000 €. Consignation : 7 000 €." }),
      ),
    ).toBeNull();
  });

  it("takes only a positive case-verified amount or rate", () => {
    const zero = procedure({ amount_eur: 0, rate_pct: 0, status: "case_verified" });
    expect(findConsignation(textSale({ sale_procedure: zero }))).toMatchObject({
      amountEur: 5_000,
      source: "Description source",
    });
    expect(saleGuarantee(textSale({ sale_procedure: zero, source_description: null }))).toBeNull();
    const rate = procedure({ amount_eur: null, rate_pct: 10, status: "case_verified" });
    expect(
      saleGuarantee(textSale({ sale_procedure: rate, source_description: null })),
    ).toMatchObject({ origin: "calculated", ratePct: 10, rateRead: true });
  });
});

describe("findConsignation: the characteristics of the listing", () => {
  const characteristics = (block: Record<string, unknown>, description: string | null = null) => ({
    ...EXAMPLE_SALE,
    source_blocks: { caracteristiques_bien: block },
    source_blocks_by_source: null,
    description: null,
    source_description: description,
  });

  it("reads deposit_eur of the procedure prices (Vench, Avoventes, Info-Enchères)", () => {
    const sale = characteristics({
      procedure: {
        prices: { deposit_eur: "9000" },
        notes: [{ label: "Consignation", value: "9.000 euros (chèque de banque)" }],
      },
    });
    expect(findConsignation(sale)).toEqual({
      amountEur: 9_000,
      label: "Garantie",
      source: "Caractéristiques de l’annonce",
      origin: "published",
    });
  });

  it("reads the Licitor tile of key deposit, alone or with deposit_eur", () => {
    const tile = { key: "deposit", label: "Consignation pour enchérir", group: "conditions" };
    expect(
      findConsignation(characteristics({ items: [{ ...tile, value: "18 950 €" }] })),
    ).toMatchObject({
      amountEur: 18_950,
      origin: "published",
    });
    expect(
      findConsignation(
        characteristics({
          items: [{ ...tile, value: "Consignation : 18 950 € par chèque de banque" }],
          procedure: { prices: { deposit_eur: 18_950 } },
        }),
      ),
    ).toMatchObject({ amountEur: 18_950 });
  });

  it("does not take the minimum of a published percentage for the amount", () => {
    const sale = characteristics({
      procedure: {
        prices: { deposit_eur: "3000" },
        notes: [
          {
            label: "Consignation",
            value: "10 % du montant de la mise à prix avec un minimum de 3 000 €",
          },
        ],
      },
    });
    expect(findConsignation(sale)).toBeNull();
  });

  it("retains no amount when the characteristics and the text disagree", () => {
    const sale = characteristics(
      { procedure: { prices: { deposit_eur: 10_500 } } },
      "Consignation : 11 000 €.",
    );
    expect(findConsignation(sale)).toBeNull();
    expect(
      findConsignation(
        characteristics(
          { procedure: { prices: { deposit_eur: 11_000 } } },
          "Consignation : 11 000 €.",
        ),
      ),
    ).toMatchObject({ amountEur: 11_000 });
  });
});

describe("signaux de frais montrés", () => {
  const signals = (source_blocks: Record<string, unknown>, extra: Partial<AuctionSale> = {}) =>
    buildAuctionCostAnalysis({
      sale: {
        ...EXAMPLE_SALE,
        source_description: null,
        description: null,
        source_blocks,
        source_blocks_by_source: null,
        documents_rich: [],
        risks: [],
        ...extra,
      },
      acquisition: computeAcquisitionCosts({ price: 95_000 }),
    });
  const shown = (blocks: Record<string, unknown>, extra?: Partial<AuctionSale>) =>
    signals(blocks, extra).sourceFeeSignals.map((text) => text.replace(/[\u00a0\u202f]/g, " "));

  it.each([
    ["consignation", 9_500, "Données source · Garantie : 9 500 €"],
    ["taxe_fonciere", 1_200, "Données source · Taxe foncière : 1 200 €"],
    ["frais_acheteur_pct", 5, "Données source · Frais à la charge de l’acheteur : 5 %"],
    ["surenchere", "OUI", "Données source · Surenchère possible : oui"],
    [
      "frais_prealables",
      "3 200 € à confirmer",
      "Données source · Frais préalables : 3 200 € à confirmer",
    ],
    [
      "frais_prealables",
      "Frais préalables : 3 200 €",
      "Données source · Frais préalables : 3 200 €",
    ],
  ])("dit ce qu'est la valeur du champ %s (%s)", (key, value, text) => {
    expect(shown({ [key]: value })).toEqual([text]);
  });

  it("n'écrit pas un nombre dont le champ ne dit pas le sens, sans changer le reste", () => {
    const blocks = { frais_prealables: "3 200 €", taxe_fonciere_annee: 2025, frais_divers: 480 };
    expect(shown(blocks)).toEqual(["Données source · Frais préalables : 3 200 €"]);
    const only = signals({ frais_divers: 480 });
    expect(only.sourceFeeSignals).toEqual([
      "Mention de frais ou de paiement à lire dans l’annonce.",
    ]);
    expect(only.nextActions).toContain(
      "Ajouter les frais spécifiques trouvés dans les sources à la simulation de plafond.",
    );
  });

  it("nomme la source et la pièce, sans clé de collecte ni type de pièce", () => {
    expect(
      shown(
        {},
        {
          source_blocks_by_source: {
            "licitor:primary": { frais_prealables: "3 200 €" },
            source_1: { frais_de_vente: "480 €" },
          },
          documents_rich: [
            {
              url: null,
              label: "État des frais",
              type: "conditions_vente",
              document_type: "conditions_vente",
            },
          ] as never,
        },
      ),
    ).toEqual([
      "Données source Licitor · Frais préalables : 3 200 €",
      "Données source · Frais de vente : 480 €",
      "Pièces du dossier · État des frais",
    ]);
  });
});

describe("garantie du bail et garantie pour enchérir", () => {
  const read = (description: string, source_blocks: Record<string, unknown> = {}) =>
    findConsignation({
      ...EXAMPLE_SALE,
      title: "Appartement",
      description,
      source_description: null,
      sale_conditions: null,
      raw_payload: null,
      source_blocks,
      source_blocks_by_source: null,
    } as AuctionSale)?.amountEur ?? null;

  it.each([
    "Appartement loué 650 € par mois. Dépôt de garantie : 650 €.",
    "Loyer mensuel : 650 €. Caution : 650 €.",
    "Studio en location. Caution de 480 €.",
    "Bail en cours depuis 2021. Garantie : 900 €.",
    "Bien loué, loyer 700 €, dépôt de garantie 700 €, mise à prix 50 000 €.",
    "Loyer 650 €, caution 650 €, chèque de banque de 5 000 € pour enchérir.",
    "Loyer 650 €. Le dépôt de garantie de 650 € sera à remettre au locataire en fin de bail.",
    "Loyer 650 €. L'adjudicataire devra remettre au locataire son dépôt de garantie de 650 €.",
    "Bien loué 3 500 €. Chèque du locataire remis en dépôt de garantie : 3 500 €.",
    "Bail commercial, loyer 1 500 € par mois. Caution bancaire de 4 500 € fournie par le preneur.",
    "Local commercial, loyer 3 500 €, caution 3 500 €.",
    "Loyer mensuel : 3 500 €. Caution : 3 500 €.",
    "Loyer de 1 500 € par mois. Garantie : 4 500 €.",
    "Mise à prix 150 000 €. Loyer 5 000 €, dépôt de garantie 15 000 €.",
    "Loyer annuel : 30 000 €. Garantie : 7 500 €.",
    "Bail commercial. Caution bancaire de 20 000 € fournie par le preneur.",
    "Premier lot : appartement loué. Garantie : 8 000 €. Second lot : parking loué. Garantie : 2 000 €.",
    "Bien libre. Consignation préalable de 4 200 € à valoir sur les frais.",
    "Bien libre. Consignation obligatoire de 4 200 € au titre des frais taxés.",
    "Bien libre. Consignation préalable de 4 200 € sur les frais.",
    "Caution obligatoire de 12 000 € pour le preneur.",
    "Bien loué 700 € par mois. Caution à verser : 1 400 €.",
  ])("ne lit pas la caution du bail : %s", (description) => {
    expect(read(description)).toBeNull();
  });

  it.each([
    ["Consignation de 10 000 € pour enchérir. Appartement loué 650 € par mois.", 10_000],
    [
      "Appartement loué 650 € par mois, dépôt de garantie 650 €. Consignation de 10 000 € pour enchérir.",
      10_000,
    ],
    ["Appartement loué. Caution de 10 000 € pour enchérir.", 10_000],
    ["Appartement loué. Caution pour enchérir : 10 000 €.", 10_000],
    ["Bien loué, garantie de 12 000 €, par chèque de banque, 48 h avant l'audience.", 12_000],
    ["Bail commercial en cours. Caution bancaire irrévocable de 8 000 €.", 8_000],
    ["Bien loué 700 € par mois. Garantie : 10 000 €.", 10_000],
    ["Bien loué, mise à prix 100 000 €. Caution : 10 000 €.", 10_000],
    ["Consignation obligatoire de 10 000 € pour enchérir.", 10_000],
    ["Consignation préalable de 5 000 €.", 5_000],
    ["Garantie exigée : 6 000 €.", 6_000],
    ["Garantie à verser avant la visite : 5 000 €.", 5_000],
    ["Dépôt de garantie : 5 000 €. Appartement libre.", 5_000],
    ["Aucun locataire. Garantie : 5 000 €.", 5_000],
    ["Libre de tout bail. Garantie : 5 000 €.", 5_000],
    ["Local loué. Dépôt de garantie : 3 500 €.", 3_500],
    [
      "Première offre possible 80 000 €. Dépôt de garantie 8 000 € par virement. Vendu loué.",
      8_000,
    ],
    ["Les enchérisseurs verseront un dépôt de garantie de 15 000 €. Bien loué 900 €.", 15_000],
    [
      "Un dépôt de garantie de 15 000 € est exigé pour porter les enchères. Bien loué 900 €.",
      15_000,
    ],
    ["Bien loué. Dépôt de garantie de 5 000 € à l'ordre de la CARPA.", 5_000],
    ["Appartement T3 loué 700 € par mois\nMise à prix : 50 000 €\nGarantie : 10 000 €", 10_000],
    ["Garantie à verser avant la visite : 200 €. Consignation 10 000 €", 10_000],
    ["Garage loué 80 € par mois. Dépôt de garantie : 2 500 € pour participer à la vente.", 2_500],
    ["Bail en cours (loyer 400 €), garantie de 5 000 € à remettre avant l'audience", 5_000],
    ["Bien loué 900 €. Dépôt de garantie de 2 700 € à remettre avant la vente.", 2_700],
    ["Loyer 1 000 €. Garantie : 3 000 €. Mise à prix 12 000 €", 3_000],
    ["Bien loué 5 000 €. Mise à prix 150 000 €. Garantie : 15 000 €", 15_000],
    ["Consignation préalable de 2 500 € pour les frais. Consignation : 10 000 €", 10_000],
    ["Mise à prix : 80 000 €, loyer 650 €, garantie 8 000 €, visite le 12 mars.", 8_000],
    ["Mise à prix : 80 000 € / Loyer : 650 € / Garantie : 8 000 € / Visite : 12/03/2027", 8_000],
    ["Appartement T3 • loyer 650 € • mise à prix 80 000 € • garantie 8 000 €", 8_000],
    ["Appartement avec locataire - Mise à prix : 60 000 € - Garantie : 6 000 € - Visite", 6_000],
    ["loyer : 650 €\nmise à prix : 80 000 €\ngarantie : 8 000 €\nvisite le 12 mars", 8_000],
    ["Mise à prix 80 000 €, loyer 700 €, garantie : 10 000 €. Visite.", 10_000],
    ["Studio loué 1 000 € par mois. Mise à prix fixée à 28 000 €. Garantie : 3 000 €.", 3_000],
    ["Loué 2 000 € par mois. Garantie : 6 000 €. Prix de départ : 60 000 €.", 6_000],
    [
      "Loué 2 000 € par mois. Mise à prix : SOIXANTE MILLE EUROS (60 000 €). Garantie : 6 000 €.",
      6_000,
    ],
    ["Créance garantie : 120 000 €. Garantie : 10 000 €.", 10_000],
    ["Créance.\nGarantie : 10 000 €.", 10_000],
  ])("lit la garantie pour enchérir : %s", (description, amount) => {
    expect(read(description)).toBe(amount);
  });

  it.each(["Créance garantie : 120 000 €.", "Créance hypothécaire garantie : 120 000 €."])(
    "ne prend pas une dette pour la garantie : %s",
    (description) => {
      expect(read(description)).toBeNull();
    },
  );

  it("hors tribunal, le minimum légal n'écarte rien, un mois de loyer reste la caution du bail", () => {
    const venues = {
      notary: { sale_venue_type: "notary", sale_legal_framework: "voluntary_notarial" },
      state: { sale_venue_type: "state", sale_legal_framework: "state_sale" },
    };
    const readAt = (venue: keyof typeof venues, description: string, source_blocks = {}) =>
      findConsignation({
        ...EXAMPLE_SALE,
        ...venues[venue],
        sale_verification_status: "cross_checked",
        tribunal: null,
        tribunal_code: null,
        tribunal_name: null,
        title: "Bien",
        starting_price_eur: 35_000,
        description,
        source_description: null,
        sale_conditions: null,
        raw_payload: null,
        source_blocks,
        source_blocks_by_source: null,
      } as unknown as AuctionSale)?.amountEur ?? null;
    const garage =
      "Vente interactive. Garage loué 60 € par mois. Dépôt de garantie : 1 000 €. Première offre : 20 000 €.";
    const studio =
      "Studio loué 310 € par mois. Dépôt de garantie : 1 750 €. Première offre : 35 000 €.";
    expect(readAt("notary", garage)).toBe(1_000);
    expect(readAt("notary", studio)).toBe(1_750);
    const land = "Terrain grevé d'un bail rural.";
    expect(readAt("state", `${land} Dépôt de garantie : 1 000 €.`)).toBe(1_000);
    expect(readAt("state", land, { caution: "1 000 €" })).toBe(1_000);
    const lease = "Appartement loué 720 €, dépôt de garantie : 720 €.";
    expect(readAt("notary", lease)).toBeNull();
    expect(readAt("state", lease)).toBeNull();
    expect(read(lease)).toBeNull();
  });

  it.each([
    ["mentions répétées", "loué garantie de 4 000 € a ".repeat(1_500)],
    ["retours à la ligne", `Garantie : 5 000 €${"\n".repeat(40_000)}fin`],
    ["retours et espaces", `Garantie : 5 000 €${"\n   ".repeat(10_000)}fin`],
  ])("reste rapide sur un long texte : %s", (_, text) => {
    const start = performance.now();
    read(text);
    // Large marge : une recherche qui relit tout le texte à chaque mention prend plus d'une seconde.
    expect(performance.now() - start).toBeLessThan(500);
  });

  it("un champ « caution » d'un bien loué se juge à son montant, un champ « consignation » jamais", () => {
    expect(read("Appartement loué.", { caution: 650 })).toBeNull();
    expect(read("Appartement loué.", { consignation: 900 })).toBe(900);
    expect(read("Appartement loué 700 € par mois.", { garantie: 10_000 })).toBe(10_000);
    expect(read("Loyer mensuel : 3 500 €.", { caution: 3_500 })).toBeNull();
    expect(read("Local commercial.", { bail: { caution: 9_000 } })).toBeNull();
    expect(read("Appartement libre.", { caution: 9_000 })).toBe(9_000);
  });

  it("au tribunal, la caution du bail ne crée pas d'écart avec la garantie calculée", () => {
    const guarantee = saleGuarantee({
      ...EXAMPLE_SALE,
      starting_price_eur: 90_000,
      description: "Appartement loué 650 € par mois. Dépôt de garantie : 650 €.",
      source_description: null,
      sale_conditions: null,
      raw_payload: null,
      source_blocks: {},
      source_blocks_by_source: null,
    } as AuctionSale);
    expect(guaranteeGapEur(guarantee)).toBeNull();
    expect(guaranteeOverriddenEur(guarantee)).toBeNull();
  });
});
