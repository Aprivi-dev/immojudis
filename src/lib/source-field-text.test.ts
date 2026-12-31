import { describe, expect, it } from "vitest";
import { flattenKeyValues } from "@/lib/analysis-text";
import { buildAuctionCostAnalysis } from "@/lib/auction-cost-analysis";
import { EXAMPLE_SALE } from "@/lib/example-sale";
import { buildOccupancyAnalysis } from "@/lib/occupation-analysis";
import { computeAcquisitionCosts } from "@/lib/profitability";
import { shownSourceField } from "@/lib/source-field-text";
import type { AuctionSale } from "@/lib/types";

const UNREAD = "Information présente dans les données source";

function shown(path: string, value: unknown): string {
  return shownSourceField({ path, value }).replace(/[\u00a0\u202f]/g, " ");
}

/** Le bloc que `attach_source_property_features` (`extraction_profiles.py`) ajoute à chaque annonce. */
const LISTING_COMPLETENESS = {
  source_property_features: {
    schema_version: "vench_features_v1",
    occupancy_physical: {
      value: "tenant_occupied",
      state: "present",
      provenance: "explicit",
      subject_scope: "asset",
      evidence: "La partie commerciale est louée et la partie habitation est occupée.",
    },
    legal_possession: {
      value: "free",
      state: "present",
      provenance: "explicit",
      subject_scope: "asset",
      evidence: "Occupation : libre de toute occupation",
    },
  },
  source_field_observations: {
    occupancy_status: {
      value: "vacant",
      state: "observed",
      evidence: [
        {
          source_url: "https://www.example.test/annonce/1",
          locator: "source_text",
          quote: "Le bien est vide de toute occupation.",
          grade: "A",
          captured_at: null,
          processing_at: null,
        },
      ],
      provenance: "explicit",
      subject_scope: "asset",
    },
    consignation: {
      value: { methods: ["bank_cheque", "consignation"], rate_pct: 10 },
      state: "observed",
      evidence: [
        {
          source_url: "https://www.example.test/annonce/1",
          locator: "https://www.example.test/annonce/1#text",
          quote: "Consignation pour enchérir : chèque de banque de 10 % de la mise à prix.",
          grade: "A",
          captured_at: null,
          processing_at: null,
        },
      ],
      provenance: "explicit",
      subject_scope: "sale",
    },
    visits: { value: null, state: "unknown", provenance: "unavailable", subject_scope: "sale" },
  },
  source_procedure_profile: {
    schema_version: "source_procedure_profile_v1",
    family: "judicial",
    verification_status: "pending_verification",
    source_hint: "licitor",
    priorities: ["audience", "tribunal", "visits"],
    missing_priority_fields: ["bid", "consignation"],
    evidence: [{ field: "visits", excerpt: "coownership.is_coownership=True" }],
  },
};

describe("bloc de complétude de la collecte", () => {
  const texts = flattenKeyValues({ listing_completeness: LISTING_COMPLETENESS }).map((field) =>
    shownSourceField(field),
  );

  it("n'affiche aucun code ni mot anglais", () => {
    expect(texts.join("\n")).not.toMatch(
      /\b(?:explicit|unavailable|sale|asset|vacant|occupied|free|consignation|source_text|observed|present|judicial|licitor|visits|bid|audience|A)$|_|=/m,
    );
  });

  it("garde les phrases de l'annonce et dit l'occupation en français", () => {
    expect(texts).toEqual(
      expect.arrayContaining([
        "La partie commerciale est louée et la partie habitation est occupée.",
        "Consignation pour enchérir : chèque de banque de 10 % de la mise à prix.",
        "Loué",
        "Libre",
      ]),
    );
  });

  it("à travers les analyses de l'occupation et des frais", () => {
    const sale: AuctionSale = {
      ...(EXAMPLE_SALE as unknown as AuctionSale),
      description: null,
      source_description: null,
      source_blocks: { listing_completeness: LISTING_COMPLETENESS },
      source_blocks_by_source: {},
      documents_rich: [],
      risks: [],
    };
    const costs = buildAuctionCostAnalysis({
      sale,
      acquisition: computeAcquisitionCosts({ price: 95_000 }),
    });
    const said = [
      ...buildOccupancyAnalysis(sale).evidence.map(({ excerpt }) => excerpt),
      ...costs.sourceFeeSignals,
      ...costs.paymentTerms,
    ];
    expect(said.length).toBeGreaterThan(3);
    expect(said.join("\n")).not.toMatch(
      /(?:^|· )(?:explicit|unavailable|sale|asset|vacant|occupied|free|consignation|A)$/m,
    );
  });
});

describe("valeurs publiées", () => {
  it.each([
    ["frais_acheteur_pct", 14.28, "Frais à la charge de l’acheteur : 14,28 %"],
    ["frais_acheteur_pct", 8.4, "Frais à la charge de l’acheteur : 8,4 %"],
    ["frais_acheteur_pct", 5, "Frais à la charge de l’acheteur : 5 %"],
    ["consignation", 3500.5, "Garantie : 3 500,50 €"],
    ["frais_prealables", "3 500,50", "Frais préalables : 3 500,50 €"],
    ["consignation", 9500, "Garantie : 9 500 €"],
    ["dpe_value", 200, "Consommation énergétique : 200 kWh/m²/an"],
    ["ges_value", 41, "Émissions de GES : 41 kg CO₂/m²/an"],
    ["charges_copropriete_annuelles_eur", 1200, "Charges annuelles de copropriété : 1 200 €"],
    ["charges_annuelles_copropriete", 1200, "Charges annuelles de copropriété : 1 200 €"],
    ["coownership_charges_annual_eur", 1200, "Charges annuelles de copropriété : 1 200 €"],
    ["copropriete_nb_lots", 12, UNREAD],
    ["dpe_score_interne", 230, UNREAD],
    ["surenchere", "OUI", "Surenchère possible : oui"],
    ["surenchere", "Surenchère du dixième", "Surenchère du dixième"],
    ["surenchere", "jusqu’au 12 octobre", "Surenchère : jusqu’au 12 octobre"],
    ["occupation", "LOUE", "Occupation : Loué"],
    ["occupation", "LIBRE", "Occupation : Libre"],
    ["occupation", "OCCUPE", "Occupation : Occupé"],
    ["occupancy_scope", "ambiguous", UNREAD],
    ["dpe_class.value", "C", "Classe DPE : C"],
  ])("%s = %s : « %s »", (path, value, text) => {
    expect(shown(path, value)).toBe(text);
  });
});
