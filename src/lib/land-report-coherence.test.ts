import { describe, expect, it } from "vitest";
import {
  communalRisksText,
  compareListingZone,
  landConstraintsOverview,
  documentDoubt,
  landParcelCertainty,
  landZoneVerdict,
  listingPluZone,
  noZoneText,
  parcelCertaintyText,
  parcelSurfaceGap,
  rulesUnavailableReason,
} from "./land-report-coherence";

import type { LandParcel } from "./land-report-types";

describe("listingPluZone", () => {
  it("reads the zone quoted next to the PLU", () => {
    expect(
      listingPluZone(
        "Jardin à l’arrière Cadastrée section SE n°11 pour 112 m². Zone UP1*1L40 du PLU.",
      ),
    ).toBe("UP1*1L40");
    expect(listingPluZone("Terrain classé en zone UB au PLUi de la métropole.")).toBe("UB");
    expect(listingPluZone("Selon le P.L.U. : zone Nh, constructions limitées.")).toBe("Nh");
    expect(listingPluZone(null, "Le terrain est situé en zone A du PLU.")).toBe("A");
  });

  it.each([
    ["Terrain en zone Nord du PLU."],
    ["Secteur Sud du PLU, belle vue."],
    ["Le PLU classe la zone Est en réserve."],
    ["Zone NATURELLE au PLU."],
    ["Selon le PLU, zone Ouest de la commune."],
  ])("does not take a word for a zone code: %s", (text) => {
    expect(listingPluZone(text)).toBeNull();
  });

  it.each([
    ["Zone AUs du PLU.", "AUs"],
    ["PLU : zone Ah", "Ah"],
    ["Terrain en zone N du PLU.", "N"],
  ])("keeps a short code: %s", (text, zone) => {
    expect(listingPluZone(text)).toBe(zone);
  });

  it("ignores texts that only mention the PLU", () => {
    expect(
      listingPluZone("Renseignements d’urbanisme : voir la zone du PLU en annexe."),
    ).toBeNull();
    expect(listingPluZone("Maison avec jardin, zone calme.")).toBeNull();
  });
});

describe("compareListingZone", () => {
  it("accepts a listing code that refines the official zone", () => {
    expect(compareListingZone("UP1*1L40", [{ label: "UP1" }])).toEqual({
      zone: "UP1*1L40",
      matches: true,
    });
  });

  it.each([
    ["A", "AU"],
    ["AU", "A"],
    ["N", "NA"],
    ["NA", "N"],
    ["U", "UA"],
    ["UA", "U"],
    ["UP1", "UP10"],
    ["UP10", "UP1"],
    ["UP1*1L40", "UP2"],
  ])("does not match the listing zone %s with the official zone %s", (quoted, official) => {
    expect(compareListingZone(quoted, [{ label: official }])?.matches).toBe(false);
  });

  it.each([
    ["UB", "UB"],
    ["ub", "UB"],
    ["Ah", "A"],
    ["A", "Ah"],
    ["UCa2*L12", "UCa2"],
    ["UC", "UCa2"],
    ["N", "Nh"],
    ["AUs", "AUs"],
    ["UP1*1L40", "UP1"],
  ])("matches the listing zone %s with the official zone %s", (quoted, official) => {
    expect(compareListingZone(quoted, [{ label: official }])?.matches).toBe(true);
  });

  it("flags a different zone and stays neutral without an official one", () => {
    expect(compareListingZone("UB", [{ label: "A" }])).toEqual({ zone: "UB", matches: false });
    expect(compareListingZone("UB", [])).toEqual({ zone: "UB", matches: null });
    expect(compareListingZone(null, [{ label: "A" }])).toBeNull();
  });
});

describe("parcelSurfaceGap", () => {
  it("flags parcels far smaller than the land announced", () => {
    expect(parcelSurfaceGap([{ surfaceM2: 640 }], 4348)).toContain("640 m²");
    expect(parcelSurfaceGap([{ surfaceM2: 640 }], 4348)).toContain("d’autres parcelles");
  });

  it("flags a parcel far larger than the land announced", () => {
    expect(parcelSurfaceGap([{ surfaceM2: 654 }], 120)).toContain("plus grande");
  });

  it("stays silent when the surfaces agree or are unknown", () => {
    expect(parcelSurfaceGap([{ surfaceM2: 112 }], 112)).toBeNull();
    expect(parcelSurfaceGap([{ surfaceM2: 19574 }], 19000)).toBeNull();
    expect(parcelSurfaceGap([{ surfaceM2: 100 }], 130)).toBeNull();
    expect(parcelSurfaceGap([{ surfaceM2: 640 }], null)).toBeNull();
    expect(parcelSurfaceGap([{ surfaceM2: null }], 4348)).toBeNull();
    expect(parcelSurfaceGap([], 4348)).toBeNull();
  });
});

describe("certitude sur la parcelle", () => {
  const parcel = (
    match: LandParcel["match"],
    { codeInsee = "31555", surfaceM2 = 500 }: { codeInsee?: string; surfaceM2?: number } = {},
  ) => ({ id: `${codeInsee}000AB0001`, codeInsee, match, surfaceM2 });
  const HOUSE = { propertyFamily: "house", landSurfaceM2: null } as const;
  const certaintyText = (level: "confirmed", match: LandParcel["match"]) =>
    parcelCertaintyText({ level, parcels: [parcel(match)], doubt: null });
  const planning = (...parcels: ReturnType<typeof parcel>[]) => ({
    parcels,
    codeInsee: "31555",
    references: { cited: 0 },
  });

  it.each([
    ["référence de l'annonce", planning(parcel("listing_reference")), "confirmed"],
    [
      "plusieurs parcelles toutes citées",
      planning(parcel("listing_reference"), parcel("stored_reference")),
      "confirmed",
    ],
    ["une parcelle à l'adresse", planning(parcel("address_point")), "probable"],
    [
      "une parcelle à l'adresse, trop petite",
      planning(parcel("address_point", { surfaceM2: 90 })),
      "doubtful",
    ],
    [
      "plusieurs parcelles à l'adresse",
      planning(parcel("address_point"), parcel("address_point")),
      "several",
    ],
    ["aucune parcelle", planning(), "unknown"],
    [
      "référence retrouvée dans une autre commune",
      planning(parcel("listing_reference", { codeInsee: "33063" })),
      "unknown",
    ],
  ])("%s : %s", (_, value, expected) => {
    expect(landParcelCertainty(value, { propertyFamily: "house", landSurfaceM2: 500 })).toBe(
      expected,
    );
  });

  it.each([
    ["pièce seule", ["document_reference"], undefined, null],
    ["contenance à 2 % près", ["document_reference"], 509, null],
    ["contenance différente", ["document_reference"], 600, "written_area"],
    [
      "l'annonce cite une autre parcelle",
      ["document_reference", "listing_reference"],
      1_000,
      "parcel",
    ],
    [
      "la vente en a enregistré une autre",
      ["document_reference", "stored_reference"],
      undefined,
      "parcel",
    ],
    ["annonce seule", ["listing_reference"], 600, null],
  ] as const)("référence lue dans une pièce : %s", (_name, matches, documentAreaM2, doubt) => {
    const value = {
      ...planning(...matches.map((match) => parcel(match))),
      references: { cited: matches.length, documentAreaM2 },
    };
    expect(documentDoubt(value, HOUSE)).toBe(doubt);
    expect(landParcelCertainty(value, { propertyFamily: "house", landSurfaceM2: null })).toBe(
      doubt ? "doubtful" : "confirmed",
    );
  });

  it("désaccord aussi quand le cadastre ne connaît pas la parcelle de l'annonce", () => {
    const notFound = [
      { section: "AB", number: "14", source: "listing" as const, outcome: "absent" as const },
    ];
    const value = { ...planning(parcel("document_reference")), references: { cited: 2, notFound } };
    expect(documentDoubt(value, HOUSE)).toBe("parcel");
  });

  it("référence citée introuvable : la parcelle de l'adresse n'est pas celle de la vente", () => {
    const value = { ...planning(parcel("address_point")), references: { cited: 1 } };
    expect(landParcelCertainty(value, { propertyFamily: "house", landSurfaceM2: null })).toBe(
      "unknown",
    );
  });

  it("la surface d'un lot ne contredit pas celle du terrain", () => {
    const value = planning(parcel("address_point", { surfaceM2: 90 }));
    for (const propertyFamily of ["apartment", "parking"] as const) {
      expect(landParcelCertainty(value, { propertyFamily, landSurfaceM2: 500 })).toBe("probable");
    }
  });

  it("reconnaît la parcelle d'un arrondissement sous le code de la ville", () => {
    const paris = {
      id: "75104000AE0003",
      codeInsee: "75056",
      match: "stored_reference" as const,
      surfaceM2: null,
    };
    expect(
      landParcelCertainty(
        { parcels: [paris], codeInsee: "75104", references: { cited: 1 } },
        { propertyFamily: "house", landSurfaceM2: null },
      ),
    ).toBe("confirmed");
  });

  it.each([
    [
      "pièce qui élargit le terrain annoncé",
      ["document_reference", "document_reference"],
      640,
      "house",
      "listed_area",
    ],
    ["pièce seule, trop petite", ["document_reference"], 3_000, "house", "listed_area"],
    ["terrain annoncé concordant", ["document_reference"], 520, "house", null],
    ["lot de copropriété", ["document_reference"], 3_000, "apartment", null],
    ["local, parcelle plus grande", ["document_reference"], 90, "commercial", null],
    ["autre bien, parcelle plus grande", ["document_reference"], 90, "other", null],
    ["type inconnu, parcelle plus grande", ["document_reference"], 90, "unknown", null],
    ["local, parcelle plus petite", ["document_reference"], 3_000, "commercial", "listed_area"],
  ] as const)(
    "sans contenance dans la pièce : %s",
    (_name, matches, landSurfaceM2, family, doubt) => {
      const parcels = matches.map((match) => parcel(match));
      const value = {
        ...planning(...parcels),
        references: { cited: parcels.length, notFound: [] },
      };
      const listing = { propertyFamily: family, landSurfaceM2 };
      expect(documentDoubt(value, listing)).toBe(doubt);
      expect(landParcelCertainty(value, listing)).toBe(doubt ? "doubtful" : "confirmed");
    },
  );

  it.each(["commercial", "other", "unknown"] as const)(
    "parcelle de l'adresse plus grande que le terrain annoncé (%s) : toujours à confirmer",
    (propertyFamily) => {
      const listing = { propertyFamily, landSurfaceM2: 90 };
      expect(landParcelCertainty(planning(parcel("address_point")), listing)).toBe("doubtful");
    },
  );

  it("doute sur une pièce : ne dit jamais que la parcelle vient de l'adresse", () => {
    const parcels = [parcel("document_reference")];
    expect(parcelCertaintyText({ level: "doubtful", parcels, doubt: "parcel" })).toMatch(
      /^Parcelle citée dans une pièce/,
    );
    expect(
      parcelCertaintyText({ level: "doubtful", parcels: [parcel("address_point")], doubt: null }),
    ).toMatch(/^Parcelle trouvée d’après l’adresse/);
  });

  it("dit d'où vient la parcelle", () => {
    expect(certaintyText("confirmed", "listing_reference")).toContain("l’annonce");
    expect(certaintyText("confirmed", "stored_reference")).toContain("du dossier");
  });

  it("ne parle d'un zonage absent que si une parcelle a été consultée", () => {
    expect(noZoneText({ parcels: [] })).toContain("non recherché");
    expect(noZoneText({ parcels: [{}] as never })).toContain("Aucun zonage");
  });
});

describe("communalRisksText", () => {
  it("dit quand les risques ne sont que ceux de la commune, et pourquoi", () => {
    const unknown = { parcels: [], coordinates: null, codeInsee: "33063" };
    expect(communalRisksText(unknown)).toMatch(/toute la commune.*adresse exacte/);
    expect(communalRisksText({ ...unknown, codeInsee: null })).toContain("non recherchés");
    expect(
      communalRisksText({ ...unknown, coordinates: { latitude: 44.8, longitude: -0.5 } }),
    ).toBeNull();
    expect(communalRisksText({ ...unknown, parcels: [{}] as never })).toBeNull();
  });
});

describe("rulesUnavailableReason", () => {
  it("names the reason in plain words", () => {
    expect(
      rulesUnavailableReason([{ message: "PDF refusé : taille supérieure à 32 Mo." }]),
    ).toContain("trop volumineux");
    expect(
      rulesUnavailableReason([{ message: "Le règlement publié ne contient pas de texte lisible" }]),
    ).toContain("numérisé");
    expect(rulesUnavailableReason([{ message: "Délai dépassé après 15000 ms." }])).toContain(
      "téléchargé",
    );
    expect(rulesUnavailableReason([])).toContain("Aucun article");
  });
});

describe("landZoneVerdict", () => {
  it.each([
    [[{ label: "UCa2", type: "U" }], "zone urbaine (U)"],
    [[{ label: "1AUh", type: "AUc" }], "zone à urbaniser (AU)"],
    [[{ label: "Ap", type: "A" }], "zone agricole (A)"],
    [[{ label: "Nh", type: "unknown" }], "zone naturelle (N)"],
  ])("names the family in plain words", (zones, expected) => {
    expect(landZoneVerdict(zones)).toContain(expected);
  });

  it("lists several families and stays silent without a zone", () => {
    expect(
      landZoneVerdict([
        { label: "UB", type: "U" },
        { label: "N", type: "N" },
      ]),
    ).toBe("Terrain à cheval sur plusieurs zones : zone urbaine (U) et zone naturelle (N).");
    expect(landZoneVerdict([])).toBeNull();
    expect(landZoneVerdict([{ label: "Zone GPU", type: "unknown" }])).toBeNull();
  });
});

describe("landConstraintsOverview", () => {
  const parcels = [{}] as never;
  const layer = (key: string, status: string) => ({ key, status }) as never;

  it("counts what was found", () => {
    expect(
      landConstraintsOverview({ parcels, constraints: [{}, {}] as never, checks: [] }),
    ).toEqual({ status: "found", count: 2 });
  });

  it("says « none » only when the layers were really read", () => {
    expect(
      landConstraintsOverview({
        parcels,
        constraints: [],
        checks: [layer("gpu.prescription-surf", "empty"), layer("gpu.assiette-sup-s", "available")],
      }),
    ).toEqual({ status: "none" });
  });

  it.each([
    ["no parcel", { parcels: [], checks: [layer("gpu.info-surf", "empty")] }],
    ["no layer read", { parcels, checks: [layer("planning", "unavailable")] }],
    ["a layer down", { parcels, checks: [layer("gpu.info-surf", "unavailable")] }],
    ["a layer partial", { parcels, checks: [layer("gpu.info-lin", "partial")] }],
  ])("is unverified with %s", (_name, planning) => {
    expect(landConstraintsOverview({ constraints: [], ...planning })).toMatchObject({
      status: "unverified",
      reason: expect.any(String),
    });
  });
});
