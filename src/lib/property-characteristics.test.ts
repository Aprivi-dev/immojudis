import { describe, expect, it } from "vitest";
import {
  getPropertyCharacteristics,
  listingYearBuilt,
  stateListingStatus,
} from "@/lib/property-characteristics";
import type { AuctionSale, SaleVenueType } from "@/lib/types";

const GAP_NOTE = "écart avec le montant calculé, à vérifier dans le cahier des conditions de vente";

// Bloc fictif au format écrit par la pipeline pour les cessions de l'État.
const BLOCK = {
  schema_version: "property_characteristics_v1",
  source: "cessions_etat",
  nature: [{ label: "Terrains nus", code: "terrain_nu", display: "Terrain nu" }],
  category: "Fonciers",
  items: [
    { key: "insee_code", label: "Code INSEE", value: "17990", group: "identification" },
    {
      key: "buildability",
      label: "Constructibilité",
      value: "non constructible",
      group: "urbanisme",
    },
    { key: "soil_type", label: "Type de sol", value: "argileux", group: "urbanisme" },
  ],
  surfaces: {
    land_surface_m2: "16246",
    built_surface_m2: "116.85",
    built_surface_source: "description",
  },
  energy: { dpe_class: "G" },
  media: { photos: 3, plans: 0, virtual_tours: 1 },
  attachments: [
    { label: "Cahier des charges", kind: "cahier_des_charges", kind_label: "Cahier des charges" },
    { label: "Diagnostic reglementaire", kind: "diagnostic", kind_label: "Diagnostic" },
    { label: "Diagnostic reglementaire", kind: "diagnostic", kind_label: "Diagnostic" },
  ],
  procedure: {
    method: "adjudication",
    method_label: "Adjudication",
    deadline: { at: "2026-11-05T14:30:00+01:00", kind: "adjudication" },
    prices: { starting_price_eur: "189525", deposit_eur: "18950" },
    visits: ["Visites sur rendez-vous les 15/10/2026 à 12h00"],
  },
  dates: { published_on: "2026-09-04", modified_on: "2026-09-17" },
  location: { designation: "Parcelles AM 346, 349 à Exempleville", insee_code: "17990" },
  manager: {
    service: "PRIE99 - SERVICE DE GESTION DOMANIALE",
    email: "pole@dgfip.finances.gouv.fr",
  },
};

function sale(overrides: Partial<AuctionSale> = {}): AuctionSale {
  return {
    id: "sale-1",
    source_name: "cessions_etat",
    sale_venue_type: "state",
    status: "upcoming",
    sale_date: null,
    source_blocks: { caracteristiques_bien: BLOCK },
    ...overrides,
  } as unknown as AuctionSale;
}

describe("property characteristics", () => {
  it("builds groups, surfaces, procedure and attachments from the source block", () => {
    const model = getPropertyCharacteristics(sale(), "state")!;

    expect(model.origin).toBe("source");
    expect(model.official).toBe(true);
    expect(model.nature).toEqual(["Terrain nu"]);
    expect(model.groups.map((group) => group.title)).toEqual([
      "Identification",
      "Urbanisme et terrain",
      "Diagnostics",
    ]);
    expect(model.groups[2].items).toEqual([{ label: "Performance énergétique (DPE)", value: "G" }]);
    // Intl sépare les milliers par une espace fine insécable : on compare des espaces simples.
    const surfaces = model.surfaces.map((item) => ({
      ...item,
      value: item.value.replace(/\s/g, " "),
    }));
    expect(surfaces).toEqual([
      { label: "Surface bâtie (descriptif)", value: "116,85 m²" },
      { label: "Terrain", value: "16 246 m²" },
    ]);
    expect(model.media).toEqual([
      { label: "Photos", value: "3" },
      { label: "Visites virtuelles", value: "1" },
    ]);
    expect(model.attachments).toEqual([
      { label: "Cahier des charges", count: 1 },
      { label: "Diagnostic", count: 2 },
    ]);
    expect(model.procedure?.method).toBe("Adjudication");
    expect(model.procedure?.facts.map((fact) => fact.label)).toEqual([
      "Adjudication",
      "Mise à prix",
      "Consignation",
    ]);
    expect(model.procedure?.facts[0].value).toContain("2026");
    expect(model.manager).toEqual({
      service: "PRIE99 - SERVICE DE GESTION DOMANIALE",
      email: "pole@dgfip.finances.gouv.fr",
      heading: null,
    });
    expect(model.attachmentsAccess).toBeNull();
    expect(model.location[0]).toEqual({
      label: "Désignation cadastrale",
      value: "Parcelles AM 346, 349 à Exempleville",
    });
  });

  it("reads a notarial block: offer prices, restricted documents and office heading", () => {
    // Bloc fictif au format écrit par la pipeline pour une vente Immo-Interactif.
    const model = getPropertyCharacteristics(
      sale({
        source_name: "notaires",
        sale_venue_type: "notary",
        source_blocks: {
          caracteristiques_bien: {
            source: "notaires",
            nature: [{ label: "Maison / villa", code: "MAI", display: "Maison / villa" }],
            items: [{ key: "rooms", label: "Pièces", value: "5", group: "identification" }],
            attachments: [
              {
                label: "Diagnostic amiante",
                kind: "diagnostics",
                kind_label: "Diagnostic amiante",
              },
              {
                label: "Diagnostic amiante",
                kind: "diagnostics",
                kind_label: "Diagnostic amiante",
              },
            ],
            attachments_access: {
              restricted: true,
              note: "Pièces réservées aux candidats agréés.",
            },
            procedure: {
              method_label: "Vente Immo-Interactif® à la hausse (offres en ligne)",
              prices: { first_offer_eur: 139000, bid_increment_eur: 2500 },
            },
            manager: { service: "Office fictif", heading: "Office notarial" },
          },
        },
      }),
      "notary",
    )!;
    expect(model.attachments).toEqual([{ label: "Diagnostic amiante", count: 2 }]);
    expect(model.attachmentsAccess).toEqual({
      restricted: true,
      note: "Pièces réservées aux candidats agréés.",
    });
    expect(model.procedure?.facts.map((fact) => fact.label)).toEqual([
      "Première offre possible",
      "Pas des enchères",
    ]);
    expect(model.manager).toEqual({
      service: "Office fictif",
      email: null,
      heading: "Office notarial",
    });
  });

  it("reads a judicial listing block (Avoventes, Vench, Info-Enchères)", () => {
    // Bloc fictif au format écrit par la pipeline pour une annonce judiciaire.
    const model = getPropertyCharacteristics(
      sale({
        source_name: "avoventes",
        sale_venue_type: "tribunal",
        sale_date: "2026-11-12T13:00:00Z",
        source_blocks: {
          caracteristiques_bien: {
            schema_version: "property_characteristics_v1",
            source: "avoventes",
            items: [
              { key: "bedrooms_count", label: "Chambres", value: "3", group: "identification" },
              { key: "heating", label: "Chauffage", value: "Gaz", group: "equipements" },
            ],
            surfaces: { published_surface_m2: "64.7", land_surface_m2: "650" },
            energy: { dpe_class: "D" },
            attachments: [
              { label: "PVD.pdf", kind: "pv_huissier", kind_label: "Procès-verbal descriptif" },
            ],
            procedure: {
              prices: { preliminary_fees_eur: "9777.6", deposit_eur: "5000" },
              notes: [
                { label: "Consignation", value: "5 000,00 € (chèque de banque)" },
                { label: "Faculté de baisse de prix", value: "Oui" },
              ],
              visits: ["Le lundi 5 octobre 2026 de 9h00 à 9h30"],
            },
            location: { designation: "Parcelle V 154 à Exempleville", insee_code: "93066" },
          },
        },
      }),
      "tribunal",
    )!;

    expect(model.official).toBe(false);
    expect(model.groups.map((group) => group.title)).toEqual([
      "Identification",
      "Équipements",
      "Diagnostics",
    ]);
    expect(model.surfaces.map((item) => item.label)).toEqual(["Superficie publiée", "Terrain"]);
    // Le prix `deposit_eur` et la note « Consignation » ne font qu'une ligne, au terme du tribunal.
    expect(model.procedure?.facts.map((fact) => fact.label)).toEqual([
      "Frais préalables",
      "Garantie pour enchérir",
      "Faculté de baisse de prix",
    ]);
    expect(model.procedure?.visits).toEqual(["Le lundi 5 octobre 2026 de 9h00 à 9h30"]);
    expect(model.attachments).toEqual([{ label: "Procès-verbal descriptif", count: 1 }]);
    expect(model.location[0].value).toBe("Parcelle V 154 à Exempleville");
    expect(
      stateListingStatus({ ...sale(), source_name: "avoventes", sale_venue_type: "tribunal" }),
    ).toBeNull();
  });

  describe("sum handed over before bidding", () => {
    function vench(procedure: Record<string, unknown>, items: unknown[] = []): AuctionSale {
      return sale({
        source_name: "vench",
        source_blocks: { caracteristiques_bien: { source: "vench", items, procedure } },
      });
    }
    const factsOf = (venue: SaleVenueType, procedure: Record<string, unknown>) =>
      getPropertyCharacteristics(vench(procedure), venue)?.procedure?.facts ?? [];

    it("names the collected deposit note a guarantee at the tribunal only", () => {
      const note = { notes: [{ label: "Consignation", value: "Chèque de banque de 10 %" }] };
      expect(factsOf("tribunal", note)).toEqual([
        { label: "Garantie pour enchérir", value: "Chèque de banque de 10 %" },
      ]);
      for (const venue of ["notary", "online", "unknown"] as const) {
        expect(factsOf(venue, note)).toEqual([
          { label: "Consignation", value: "Chèque de banque de 10 %" },
        ]);
      }
    });

    it("keeps the deposit price label outside the tribunal", () => {
      const prices = { prices: { deposit_eur: 5000 } };
      expect(factsOf("tribunal", prices).map((fact) => fact.label)).toEqual([
        "Garantie pour enchérir",
      ]);
      expect(factsOf("state", prices).map((fact) => fact.label)).toEqual(["Consignation"]);
    });

    it("leaves any other wording of the listing as published", () => {
      const facts = factsOf("tribunal", {
        notes: [
          { label: "Consignation du prix", value: "Dans les deux mois" },
          { label: "Renseignements", value: "Consignation par chèque de banque" },
        ],
      });
      expect(facts).toEqual([
        { label: "Consignation du prix", value: "Dans les deux mois" },
        { label: "Renseignements", value: "Consignation par chèque de banque" },
      ]);
    });

    it("keeps the label of a deposit note that speaks of paying the price", () => {
      const notes = (value: string) => ({ notes: [{ label: "Consignation", value }] });
      expect(factsOf("tribunal", notes("du prix dans les deux mois"))).toEqual([
        { label: "Consignation", value: "du prix dans les deux mois" },
      ]);
      expect(factsOf("tribunal", notes("Du prix et des frais")).map((fact) => fact.label)).toEqual([
        "Consignation",
      ]);
      expect(factsOf("tribunal", notes("10 % de la mise à prix"))).toEqual([
        { label: "Garantie pour enchérir", value: "10 % de la mise à prix" },
      ]);
    });

    it("keeps the deposit price label when a deposit note of the sale speaks of the price", () => {
      // Le prix `deposit_eur` est tiré du même texte : c'est la consignation du prix, pas la garantie.
      const facts = factsOf("tribunal", {
        prices: { deposit_eur: 12_000 },
        notes: [{ label: "Consignation", value: "du prix d'adjudication, soit 12 000 €" }],
      });
      expect(facts.map((fact) => fact.label)).toEqual(["Consignation"]);
    });

    it("dedupes on the collected labels, so renaming adds or drops no line", () => {
      // Une note déjà intitulée « Garantie pour enchérir » reste à côté du prix renommé.
      const procedure = {
        prices: { deposit_eur: 5000 },
        notes: [
          { label: "Garantie pour enchérir", value: "Caution bancaire" },
          { label: "Consignation", value: "5 000 € (chèque de banque)" },
        ],
      };
      const tribunal = factsOf("tribunal", procedure);
      const notary = factsOf("notary", procedure);
      expect(notary.map((fact) => fact.label)).toEqual(["Consignation", "Garantie pour enchérir"]);
      expect(tribunal.map((fact) => fact.label)).toEqual([
        "Garantie pour enchérir",
        "Garantie pour enchérir",
      ]);
      expect(tribunal.map((fact) => fact.value)).toEqual(notary.map((fact) => fact.value));
    });

    it("notes the gap on the guarantee mentions that cite the published amount only", () => {
      // La tuile sans montant, les frais préalables et la consignation du prix citent ou non 2 000 € :
      // seul le prix `deposit_eur` porte la note.
      const deposit = {
        key: "deposit",
        label: "Consignation pour enchérir",
        value: "Chèque de banque à l'ordre de la CARPA",
        group: "divers",
      };
      const other = { key: "occupancy", label: "Occupation", value: "Libre", group: "divers" };
      const model = getPropertyCharacteristics(
        vench(
          {
            prices: { preliminary_fees_eur: 2_000, deposit_eur: 2_000 },
            notes: [{ label: "Consignation du prix", value: "2 000 € dans les deux mois" }],
          },
          [deposit, other],
        ),
        "tribunal",
        2_000,
      );
      const shown = [...(model?.groups[0].items ?? []), ...(model?.procedure?.facts ?? [])];
      expect(shown.map(({ label, note }) => [label, note ?? null])).toEqual([
        ["Garantie pour enchérir", null],
        ["Occupation", null],
        ["Frais préalables", null],
        ["Garantie pour enchérir", GAP_NOTE],
        ["Consignation du prix", null],
      ]);
      // Le prix `deposit_eur` d'une note qui vise le prix n'est pas la garantie.
      const price = getPropertyCharacteristics(
        vench({
          prices: { deposit_eur: 12_000 },
          notes: [{ label: "Consignation", value: "du prix d'adjudication, soit 12 000 €" }],
        }),
        "tribunal",
        12_000,
      );
      expect(price?.procedure?.facts).toEqual([
        { label: "Consignation", value: expect.stringMatching(/^12\s000\s€$/) },
      ]);
    });

    it.each([
      ["2 000 €", true],
      ["2\u00a0000 €", true],
      ["2\u202f000 €", true],
      ["2000 €", true],
      ["2.000 €", true],
      ["Chèque de banque de 2 000 à l'ordre de la CARPA", true],
      ["12 000 €", false],
      ["2 000 000 €", false],
      ["20 000 €", false],
      ["Chèque de banque à l'ordre de la CARPA", false],
      ["10 % de la mise à prix, minimum 3 000 €", false],
    ])("notes the gap on « %s » when 2 000 € is the published amount: %s", (value, noted) => {
      const tile = { key: "deposit", label: "Consignation pour enchérir", value, group: "divers" };
      const model = getPropertyCharacteristics(vench({}, [tile]), "tribunal", 2_000);
      expect(model?.groups[0].items[0].note ?? null).toBe(noted ? GAP_NOTE : null);
    });

    describe("Licitor tile", () => {
      const tile = {
        key: "deposit",
        label: "Consignation pour enchérir",
        value: "Chèque de banque de 3 000 €",
        group: "divers",
      };
      const labels = (venue: SaleVenueType, item: Record<string, unknown> = tile) =>
        getPropertyCharacteristics(vench({}, [item]), venue)?.groups[0].items.map(
          (shown) => shown.label,
        );

      it("renames the tile keyed `deposit` at the tribunal only", () => {
        expect(labels("tribunal")).toEqual(["Garantie pour enchérir"]);
        expect(labels("notary")).toEqual(["Consignation pour enchérir"]);
        expect(labels("tribunal", { ...tile, key: "other_conditions" })).toEqual([
          "Consignation pour enchérir",
        ]);
      });

      it("renames before the nature suffix", () => {
        expect(labels("tribunal", { ...tile, nature: "lot 1" })).toEqual([
          "Garantie pour enchérir (lot 1)",
        ]);
      });

      it("keeps the tile label when its value speaks of paying the price", () => {
        expect(labels("tribunal", { ...tile, value: "Du prix dans les deux mois" })).toEqual([
          "Consignation pour enchérir",
        ]);
      });
    });
  });

  it("falls back on observed typed facts of any other source", () => {
    const model = getPropertyCharacteristics(
      sale({
        source_name: "licitor",
        source_blocks: {
          listing_completeness: {
            source_property_features: {
              floor: { value: "3", state: "observed" },
              heating: { value: "Gaz", state: "observed" },
              rooms_count: { value: 4, state: "inferred" },
              _extracted: { value: "ignored" },
            },
          },
        },
      }),
      "tribunal",
    )!;
    expect(model.origin).toBe("generic");
    expect(model.groups[0].items).toEqual([
      { label: "Étage", value: "3" },
      { label: "Chauffage", value: "Gaz" },
    ]);
  });

  it("renders nothing without published characteristics", () => {
    expect(getPropertyCharacteristics(sale({ source_blocks: null }), "state")).toBeNull();
    expect(
      getPropertyCharacteristics(sale({ source_blocks: { caracteristiques_bien: {} } }), "state"),
    ).toBeNull();
  });
});

describe("state listing status", () => {
  it("labels an undated pending state procedure", () => {
    const pending = sale({
      source_blocks: { caracteristiques_bien: { ...BLOCK, procedure: { pending: true } } },
    });
    expect(stateListingStatus(pending)?.label).toBe("Procédure à venir");
  });

  it("points to the tender documents when the deadline is not published", () => {
    const open = sale({
      source_blocks: {
        caracteristiques_bien: {
          ...BLOCK,
          procedure: { method_label: "Appel d'offres", listing_end_estimate: "2026-11-27" },
        },
      },
    });
    const status = stateListingStatus(open)!;
    expect(status.label).toBe("Date limite au cahier des charges");
    expect(status.detail).toContain("27 novembre 2026");
  });

  it("uses the generic badge on the public preview and ignores dated or other sales", () => {
    expect(stateListingStatus(sale({ source_blocks: null }))?.label).toBe("Procédure à venir");
    expect(stateListingStatus(sale({ sale_date: "2026-11-05T13:30:00Z" }))).toBeNull();
    expect(stateListingStatus(sale({ status: "past" }))).toBeNull();
    expect(
      stateListingStatus(sale({ source_name: "licitor", sale_venue_type: "tribunal" })),
    ).toBeNull();
  });
});

describe("année de construction de l'annonce", () => {
  const item = (value: unknown) => ({
    caracteristiques_bien: {
      items: [{ key: "year_built", label: "Année de construction", value }],
    },
  });
  const claim = (fact: object) => ({
    listing_completeness: { source_property_features: { year_built: fact } },
  });
  it.each([
    [item("1985"), 1985],
    [item(1985), 1985],
    [item("avant 1949"), null],
    [claim({ state: "observed", value: 1972 }), 1972],
    [claim({ value: 1972 }), 1972],
    [claim({ state: "unknown", value: 1972 }), null],
    [null, null],
  ])("%j : %s", (source_blocks, year) => {
    expect(listingYearBuilt({ source_blocks } as never)).toBe(year);
  });
});
