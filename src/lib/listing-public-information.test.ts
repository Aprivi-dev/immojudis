import { describe, expect, it } from "vitest";
import { EXAMPLE_SALE } from "./example-sale";
import { getKeyFactReliabilities } from "./fact-reliability";
import { getListingPublicInformation } from "./listing-public-information";
import type { AuctionSale } from "./types";

function sale(overrides: Partial<AuctionSale> = {}): AuctionSale {
  return {
    ...EXAMPLE_SALE,
    raw_payload: {},
    source_blocks: null,
    source_blocks_by_source: null,
    source_description: null,
    description: null,
    documents: [],
    documents_rich: [],
    source_conflicts: [],
    ...overrides,
  };
}

function item(result: ReturnType<typeof getListingPublicInformation>, id: string) {
  return result.items.find((candidate) => candidate.id === id);
}

function observedFeature(
  field: string,
  value: unknown,
  sourceUrl = "https://source.test/annonce/1",
) {
  return {
    field,
    state: "observed",
    value,
    canonical_value: value,
    evidence: [
      {
        grade: "A",
        source_name: "Annonce d'origine",
        source_url: sourceUrl,
        excerpt: `${field} indiqué pour ce lot`,
        page: 4,
        captured_at: "2026-10-02T10:00:00Z",
      },
    ],
  };
}

describe("getListingPublicInformation", () => {
  it("projects a short buyer-facing catalogue and groups location and surface once", () => {
    const result = getListingPublicInformation(sale());

    expect(result.sections.map((section) => section.id)).toEqual([
      "property",
      "amenities",
      "energy",
      "occupancy",
      "sale",
    ]);
    expect(result.items.length).toBeLessThan(130);
    expect(result.items.filter((candidate) => candidate.id === "location")).toHaveLength(1);
    expect(result.items.filter((candidate) => candidate.id === "surface")).toHaveLength(1);
    expect(item(result, "surface")?.value).toContain("68");
    expect(result.priorityItems).toHaveLength(
      result.items.filter((candidate) => candidate.status !== "sourced").length,
    );
    expect(item(result, "adjudication_price_eur")).toBeUndefined();
    expect(JSON.stringify(result)).not.toContain("source_property_features");
    expect(JSON.stringify(result)).not.toContain("[object Object]");
  });

  it("keeps a canonical value reported when no field evidence is attached", () => {
    const result = getListingPublicInformation(
      sale({ bedrooms_count: 3, raw_payload: { source_property_features: {} } }),
    );

    expect(item(result, "bedrooms_count")).toMatchObject({
      value: "3 chambres",
      status: "reported",
      explanation: "Information disponible, source à préciser.",
      sources: [],
    });
  });

  it("marks a field sourced only when its own evidence has a safe URL and locator", () => {
    const result = getListingPublicInformation(
      sale({
        bedrooms_count: 3,
        raw_payload: {
          source_property_features: {
            bedrooms_count: observedFeature("bedrooms_count", 3),
          },
        },
      }),
    );
    const bedrooms = item(result, "bedrooms_count");

    expect(bedrooms?.status).toBe("sourced");
    expect(bedrooms?.sources).toEqual([
      expect.objectContaining({
        label: "Annonce d'origine",
        url: "https://source.test/annonce/1",
        excerpt: "bedrooms_count indiqué pour ce lot",
        page: 4,
        kind: "listing",
      }),
    ]);

    const unsafe = getListingPublicInformation(
      sale({
        bedrooms_count: 3,
        raw_payload: {
          source_property_features: {
            bedrooms_count: {
              ...observedFeature("bedrooms_count", 3, "javascript:alert(1)"),
              evidence: [
                {
                  grade: "A",
                  source_url: "javascript:alert(1)",
                  excerpt: "Trois chambres",
                },
              ],
            },
          },
        },
      }),
    );
    expect(item(unsafe, "bedrooms_count")).toMatchObject({ status: "reported", sources: [] });
  });

  it("preserves conflicts, including when a canonical value is present", () => {
    const sourceSale = sale({
      starting_price_eur: 92_000,
      source_conflicts: [
        {
          field: "starting_price_eur",
          selected: "92000",
          alternative: "95000",
          selected_source: "Annonce",
          alternative_source: "Document",
        },
      ],
    });
    const facts = getKeyFactReliabilities(sourceSale);
    const result = getListingPublicInformation(sourceSale, facts);

    expect(item(result, "starting_price_eur")).toMatchObject({
      value: "92 000 €",
      status: "conflict",
    });
    expect(result.priorityItems.map((candidate) => candidate.id)).toContain("starting_price_eur");
  });

  it("normalizes missing markers and labels the selected surface kind", () => {
    const result = getListingPublicInformation(
      sale({ occupancy_status: "À confirmer", app_surface_kind: "Carrez" }),
    );

    expect(item(result, "occupancy_status")).toMatchObject({ value: null, status: "missing" });
    expect(item(result, "surface")).toMatchObject({ label: "Surface Carrez" });
  });

  it("keeps zero counts when the source explicitly proves them", () => {
    const result = getListingPublicInformation(
      sale({
        rooms_count: 0,
        raw_payload: {
          source_property_features: {
            rooms_count: observedFeature("rooms_count", 0),
          },
        },
      }),
    );

    expect(item(result, "rooms_count")).toMatchObject({
      value: "0 pièces",
      status: "sourced",
    });
  });

  it("does not use evidence for a related field as proof for the displayed field", () => {
    const result = getListingPublicInformation(
      sale({
        bathrooms_count: 2,
        raw_payload: {
          source_property_features: {
            shower_rooms_count: observedFeature("shower_rooms_count", 1),
          },
        },
      }),
    );

    expect(item(result, "bathrooms_count")).toMatchObject({
      value: "2 salles de bains · 1 salle d’eau",
      status: "reported",
    });
    expect(item(result, "bathrooms_count")?.sources).toHaveLength(1);
  });

  it("formats payment deadlines and explains inaccessible sources", () => {
    const result = getListingPublicInformation(
      sale({
        source_blocks: EXAMPLE_SALE.source_blocks,
        source_presence: { dpe_class: { availability: "page_inaccessible" } },
      }),
    );

    expect(item(result, "payment_terms")?.value).toBe("60 jours");
    expect(item(result, "dpe_class")).toMatchObject({
      value: null,
      status: "missing",
      explanation: "La source ou le document n'est pas accessible pour le moment.",
    });
  });

  it("does not turn an unproved false boolean into a public negative fact", () => {
    const result = getListingPublicInformation(
      sale({ has_garden: false, has_garage: false, raw_payload: { source_property_features: {} } }),
    );

    expect(item(result, "garden")).toMatchObject({ value: null, status: "missing" });
    expect(item(result, "garage")).toMatchObject({ value: null, status: "missing" });
  });

  it("shows the building garden as a shared garden, never as a private one", () => {
    const shared = getListingPublicInformation(
      sale({
        has_garden: false,
        raw_payload: { source_property_features: {}, shared_garden: true },
      }),
    );
    expect(item(shared, "garden")).toMatchObject({ value: "Commun (copropriété)" });

    const own = getListingPublicInformation(
      sale({
        has_garden: true,
        raw_payload: { source_property_features: {}, shared_garden: true },
      }),
    );
    expect(item(own, "garden")).toMatchObject({ value: "Oui" });
  });

  it("labels inferred surface as estimated and keeps the three counters exhaustive", () => {
    const result = getListingPublicInformation(
      sale({
        app_surface_m2: null,
        habitable_surface_m2: null,
        carrez_surface_m2: null,
        land_surface_m2: null,
        rooms_count: 1,
        property_type: "apartment",
      }),
    );

    expect(item(result, "surface")).toMatchObject({ status: "estimated", value: "20 m²" });
    expect(result.sourcedCount + result.missingCount + result.toConfirmCount).toBe(result.total);
    expect(
      result.items.every((candidate) =>
        ["sourced", "reported", "estimated", "missing", "conflict"].includes(candidate.status),
      ),
    ).toBe(true);
  });

  it("does not leak masked canonical values from raw observations", () => {
    const sourceSale = sale({
      starting_price_eur: 92_000,
      raw_payload: {
        source_property_features: {
          starting_price_eur: observedFeature("starting_price_eur", 92_000),
        },
      },
    });
    const facts = getKeyFactReliabilities(sourceSale);
    const masked = sale({
      starting_price_eur: null,
      raw_payload: sourceSale.raw_payload,
    });

    expect(item(getListingPublicInformation(masked, facts), "starting_price_eur")).toMatchObject({
      value: null,
      status: "missing",
      sources: [],
    });
  });

  it("allows the display adapter to block masked fields after projection", () => {
    const result = getListingPublicInformation(
      sale({
        rooms_count: 1,
        app_surface_m2: null,
        habitable_surface_m2: null,
        carrez_surface_m2: null,
        raw_payload: {
          source_property_features: {
            bedrooms_count: observedFeature("bedrooms_count", 3),
          },
        },
      }),
      null,
      { blockedFieldIds: new Set(["bedrooms_count", "surface"]) },
    );

    expect(item(result, "bedrooms_count")).toMatchObject({
      value: null,
      status: "reported",
      sources: [],
      explanation: "Cette information reste à confirmer avant de pouvoir être affichée.",
    });
    expect(item(result, "surface")).toMatchObject({ value: null, status: "reported", sources: [] });
  });

  it("uses the verified sale window when an online or state sale has no sale date", () => {
    const result = getListingPublicInformation(
      sale({
        sale_date: null,
        sale_venue_type: "online",
        sale_legal_framework: "unknown",
        sale_procedure: {
          venue_type: "online",
          legal_framework: "unknown",
          verification: { status: "cross_checked" },
          sale_window: {
            opens_at: "2026-10-15T09:30:00+02:00",
            closes_at: "2026-10-20T17:00:00+02:00",
          },
        },
      }),
    );
    const date = item(result, "sale_date");

    expect(date?.value).toContain("Du");
    expect(date?.value).toContain("au");
    expect(date?.status).toBe("reported");
    expect(date?.sources).toEqual([]);
  });

  it("writes a window end at Paris midnight as the day it closes", () => {
    const value = (closes_at: string) =>
      item(
        getListingPublicInformation(
          sale({
            sale_date: null,
            sale_procedure: { sale_window: { opens_at: "2026-12-20T08:00:00Z", closes_at } },
          }),
        ),
        "sale_date",
      )?.value;

    expect(value("2026-12-24T23:00:00Z")).toMatch(/au 24 décembre 2026$/);
    expect(value("2026-12-24T16:00:00Z")).toMatch(/au 24 décembre 2026 à 17 h 00$/);
  });

  it("keeps the canonical sale date and only its matching evidence when a schedule differs", () => {
    const result = getListingPublicInformation(
      sale({
        sale_date: "2026-10-15T09:30:00+02:00",
        sale_venue_type: "online",
        sale_legal_framework: "unknown",
        sale_procedure: {
          venue_type: "online",
          legal_framework: "unknown",
          verification: { status: "cross_checked" },
          sale_window: {
            opens_at: "2027-10-15T09:30:00+02:00",
            closes_at: "2027-10-20T17:00:00+02:00",
          },
        },
        raw_payload: {
          source_sale_schedule: {
            canonical_value: {
              opens_at: "2027-10-15T09:30:00+02:00",
              closes_at: "2027-10-20T17:00:00+02:00",
            },
            state: "observed",
            evidence: [
              {
                grade: "A",
                source_url: "https://source.test/schedule/1",
                excerpt: "Fenêtre de vente en ligne en octobre 2027",
                page: 7,
              },
            ],
          },
        },
      }),
    );

    expect(item(result, "sale_date")).toMatchObject({
      value: "15 octobre 2026 à 9 h 30",
      status: "reported",
      sources: [],
    });
  });

  it("groups bathrooms and shower rooms without claiming full sourcing from one proof", () => {
    const partial = getListingPublicInformation(
      sale({
        bathrooms_count: 2,
        raw_payload: {
          source_property_features: {
            bathrooms_count: observedFeature("bathrooms_count", 2),
            shower_rooms_count: observedFeature("shower_rooms_count", 1),
          },
        },
      }),
    );
    expect(item(partial, "bathrooms_count")).toMatchObject({
      value: "2 salles de bains · 1 salle d’eau",
      status: "sourced",
    });

    const oneProof = getListingPublicInformation(
      sale({
        bathrooms_count: 2,
        raw_payload: {
          source_property_features: {
            shower_rooms_count: observedFeature("shower_rooms_count", 1),
          },
        },
      }),
    );
    expect(item(oneProof, "bathrooms_count")).toMatchObject({
      value: "2 salles de bains · 1 salle d’eau",
      status: "reported",
    });
  });

  it("uses land criteria on a terrain and excludes housing-only facts", () => {
    const result = getListingPublicInformation(
      sale({
        property_type: "land",
        app_surface_m2: null,
        app_surface_kind: "land",
        habitable_surface_m2: null,
        carrez_surface_m2: null,
        land_surface_m2: 500,
        rooms_count: null,
        bedrooms_count: null,
      }),
    );

    expect(item(result, "surface")).toMatchObject({
      label: "Surface du terrain",
      value: "500 m² de terrain",
    });
    expect(item(result, "bedrooms_count")).toBeUndefined();
    expect(item(result, "dpe_class")).toBeUndefined();
    expect(item(result, "occupancy_status")).toBeUndefined();
  });

  // Caractérisation (lot 10) : le terrain se lit par la famille du type (`propertyFamily`), comme
  // partout ; seul un code de terrain écarte les critères de logement.
  it.each([
    ["land", false],
    ["Terrain à bâtir", false],
    ["house", true],
    ["apartment", true],
    ["Maison avec terrain", true],
    ["unknown", true],
  ])("keeps housing-only facts for the type %s: %s", (property_type, housing) => {
    const result = getListingPublicInformation(sale({ property_type, rooms_count: 3 }));
    expect(item(result, "rooms_count") !== undefined, property_type).toBe(housing);
  });

  it("does not let an unrelated PDF hide a missing conditions document", () => {
    const result = getListingPublicInformation(
      sale({
        documents: [],
        documents_rich: [
          {
            url: "https://docs.test/diagnostics.pdf",
            label: "Diagnostics techniques",
            type: "diagnostics_techniques",
            extraction_status: "ready",
          },
        ],
      }),
    );

    expect(item(result, "documents")).toMatchObject({
      value: "1 document disponible",
      status: "sourced",
      sources: [expect.objectContaining({ kind: "document", page: null })],
    });
    expect(item(result, "conditions_sale")).toMatchObject({
      value: null,
      status: "missing",
      explanation: "Cette information n’est pas disponible dans notre dossier à ce jour.",
      sources: [],
    });
  });
});

describe("valeurs transmises par l'avocat poursuivant", () => {
  const manual = (key: NonNullable<AuctionSale["lawyer_fact_sources"]>[number]["key"]) => ({
    key,
    receivedOn: "2026-11-12",
    mode: "manual" as const,
    sender: "lawyer" as const,
  });

  it("présente la valeur comme transmise par l'avocat, jamais rattachée à l'annonce", () => {
    const result = getListingPublicInformation(
      sale({ lawyer_fact_sources: [manual("rooms_count"), manual("starting_price_eur")] }),
    );
    expect(item(result, "rooms_count")).toMatchObject({
      status: "reported",
      sources: [],
      lawyerSource: manual("rooms_count"),
      explanation:
        "Source : avocat poursuivant, message du 12/11/2026. À confirmer dans le cahier des conditions de vente, comme toute donnée de la fiche.",
    });
    expect(item(result, "starting_price_eur")).toMatchObject({
      status: "reported",
      sources: [],
      lawyerSource: manual("starting_price_eur"),
    });
    expect(item(result, "bedrooms_count")?.lawyerSource).toBeUndefined();
  });

  it("ne change rien sans réponse de l'avocat", () => {
    const result = getListingPublicInformation(sale());
    expect(result.items.some((fact) => fact.lawyerSource)).toBe(false);
  });
});

it.each([
  ["heating_mode", "collective", "Collectif"],
  ["heating_energy", "electricity", "Électrique"],
  ["heating_energy", "fuel_oil", "Fioul"],
  ["heating_energy", "heat_pump", "Pompe à chaleur"],
  ["heating_energy", "solar", "Solaire"],
  ["heating_distribution", "radiators", "Radiateurs"],
  ["heating_distribution", "boiler", "Chaudière"],
  ["heating_distribution", "convectors", "Convecteurs"],
  ["heating_distribution", "underfloor", "Plancher chauffant"],
  // Valeur que la collecte ne normalise pas : telle qu'écrite dans l'annonce.
  ["heating_energy", "réseau de chaleur", "réseau de chaleur"],
])("écrit le chauffage en français : %s « %s »", (field, value, shown) => {
  const result = getListingPublicInformation(
    sale({
      source_blocks: {
        listing_completeness: {
          source_property_features: { [field]: observedFeature(field, value) },
        },
      },
    }),
  );
  expect(item(result, "heating_mode")?.value).toBe(shown);
});

describe("chauffage : tout ce que la vente en porte", () => {
  type Values = [mode: string | null, energy: string | null, distribution: string | null];
  const heating = (values: Values) => {
    const fields = ["heating_mode", "heating_energy", "heating_distribution"];
    const features = fields.flatMap((field, index) =>
      values[index] ? [[field, observedFeature(field, values[index])]] : [],
    );
    return item(
      getListingPublicInformation(
        sale({
          source_blocks: {
            listing_completeness: { source_property_features: Object.fromEntries(features) },
          },
        }),
      ),
      "heating_mode",
    );
  };

  it.each<[Values, string]>([
    [["individual", "gas", "radiators"], "Individuel · Gaz · Radiateurs"],
    [["collective", null, "underfloor"], "Collectif · Plancher chauffant"],
    // Une valeur contenue dans une autre ne se répète pas, dans un ordre comme dans l'autre.
    [["Individuel au gaz", "gas", null], "Individuel au gaz"],
    [[null, "gas", "chaudière à gaz"], "chaudière à gaz"],
    [
      ["individual", "individuel par chaudière à condensation", null],
      "individuel par chaudière à condensation",
    ],
    [["individual", "INDIVIDUEL", null], "Individuel"],
    // Une valeur négative ne s'ajoute pas à une vraie ; seule, elle reste dite.
    [["individual", "Néant", "aucun"], "Individuel"],
    [["sans objet", "gas", "non"], "Gaz"],
    [[null, "Aucun", "néant"], "Aucun"],
  ])("%j : « %s »", (values, shown) => {
    expect(heating(values)).toMatchObject({ value: shown, status: "sourced" });
  });

  it.each<[Values]>([
    [["collective", "INDIVIDUEL", null]],
    [["individual", "Collectif au gaz", null]],
  ])("deux modes contraires se vérifient : %j", (values) => {
    expect(heating(values)?.status).toBe("conflict");
  });

  it("un mode qui réunit les deux ne se contredit pas", () => {
    expect(heating(["collectif avec compteurs individuels", "gas", null])?.status).toBe("sourced");
  });

  it.each<[Values, string[]]>([
    [["individual", "INDIVIDUEL", null], ["heating_mode"]],
    [
      ["individual", "gas", "aucun"],
      ["heating_mode", "heating_energy"],
    ],
    [[null, "gas", "chaudière à gaz"], ["heating_distribution"]],
  ])("ne donne que la preuve des valeurs affichées : %j", (values, proven) => {
    expect(heating(values)?.sources.map((source) => source.excerpt)).toEqual(
      proven.map((field) => `${field} indiqué pour ce lot`),
    );
  });
});

describe("pièces attendues d'un dossier", () => {
  const present = (label: string) => {
    const result = getListingPublicInformation(
      sale({
        documents: [],
        documents_rich: [
          { url: "https://docs.test/piece.pdf", label, type: "pdf", extraction_status: "ready" },
        ],
      }),
    );
    return ["conditions_sale", "pv_description", "diagnostics_documents"].filter(
      (id) => item(result, id)?.value,
    );
  };

  it.each([
    ["Relevé des charges", []],
    ["Conditions de visite", []],
    ["PV d'assemblée générale", []],
    ["Cahier des conditions de vente", ["conditions_sale"]],
    ["PV descriptif", ["pv_description"]],
    ["Diagnostics techniques", ["diagnostics_documents"]],
  ])("%s", (label, expected) => {
    expect(present(label)).toEqual(expected);
  });
});
