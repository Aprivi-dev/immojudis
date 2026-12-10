import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  HOUSING_MAX_SURFACE_PER_ROOM_M2,
  HOUSING_MIN_SURFACE_PER_ROOM_M2,
  TITLE_SURFACE_MAX_RATIO,
  salePlausibilityFindings,
  type SalePlausibilityInput,
} from "@/lib/sale-plausibility";
import { MIN_DWELLING_SURFACE_M2 } from "@/lib/surface";

const sale = (values: Partial<SalePlausibilityInput> = {}): SalePlausibilityInput => ({
  title: null,
  property_type: null,
  rooms_count: null,
  app_surface_m2: null,
  habitable_surface_m2: null,
  carrez_surface_m2: null,
  land_surface_m2: null,
  app_surface_kind: null,
  surface_scope: null,
  ...values,
});

const kinds = (input: SalePlausibilityInput) => salePlausibilityFindings(input).map((f) => f.kind);

describe("salePlausibilityFindings : surface du titre", () => {
  it("signale une surface du titre que la surface retenue ne retrouve pas", () => {
    expect(
      salePlausibilityFindings(sale({ title: "Appartement de 85 m²", app_surface_m2: 40 })),
    ).toEqual([{ kind: "title_surface_mismatch", titleSurfaceM2: 85, recordedSurfaceM2: 40 }]);
  });

  it("tolère l'arrondi du titre et l'écart entre surfaces habitable et Carrez", () => {
    expect(kinds(sale({ title: "Appartement 85 m2", carrez_surface_m2: 78.4 }))).toEqual([]);
    // Juste sous le rapport admis.
    const recorded = 100 / TITLE_SURFACE_MAX_RATIO + 0.1;
    expect(kinds(sale({ title: "Maison 100 m²", app_surface_m2: recorded }))).toEqual([]);
  });

  it("lit les milliers séparés par une espace et les décimales", () => {
    expect(kinds(sale({ title: "Immeuble de 1 250 m²", app_surface_m2: 1_250 }))).toEqual([]);
    expect(kinds(sale({ title: "Studio de 18,5 m²", app_surface_m2: 18.5 }))).toEqual([]);
  });

  it("ne prend pas le chiffre d'un « T4 » pour celui des milliers", () => {
    expect(kinds(sale({ title: "Appartement T4 120 m²", app_surface_m2: 120 }))).toEqual([]);
  });

  it("ignore les surfaces d'annexe et se tait quand le titre en donne plusieurs", () => {
    expect(
      kinds(
        sale({ title: "Maison avec jardin de 800 m²", property_type: "house", app_surface_m2: 95 }),
      ),
    ).toEqual([]);
    expect(kinds(sale({ title: "Lot de 45 m² et 30 m²", app_surface_m2: 200 }))).toEqual([]);
  });

  it("ne lit pas un nombre ambigu (« 1.250 m² »)", () => {
    expect(kinds(sale({ title: "Local de 1.250 m²", app_surface_m2: 900 }))).toEqual([]);
  });

  it("ne dit rien sans titre, sans surface dans le titre ou sans surface retenue", () => {
    expect(kinds(sale({ app_surface_m2: 40 }))).toEqual([]);
    expect(kinds(sale({ title: "Appartement 3 pièces", app_surface_m2: 40 }))).toEqual([]);
    expect(kinds(sale({ title: "Appartement de 85 m²" }))).toEqual([]);
  });
});

describe("salePlausibilityFindings : surface et nombre de pièces", () => {
  it("signale une surface trop petite pour le nombre de pièces", () => {
    expect(
      salePlausibilityFindings(
        sale({ property_type: "apartment", rooms_count: 4, app_surface_m2: 20 }),
      ),
    ).toEqual([
      {
        kind: "surface_per_room",
        direction: "too_small",
        surfaceM2: 20,
        family: "apartment",
        rooms: 4,
      },
    ]);
  });

  it("signale une surface trop grande pour le nombre de pièces", () => {
    expect(
      salePlausibilityFindings(
        sale({ property_type: "Maison", rooms_count: 2, habitable_surface_m2: 900 }),
      ),
    ).toEqual([
      {
        kind: "surface_per_room",
        direction: "too_large",
        surfaceM2: 900,
        family: "house",
        rooms: 2,
      },
    ]);
  });

  it("laisse passer les surfaces par pièce dans les bornes", () => {
    for (const perRoom of [HOUSING_MIN_SURFACE_PER_ROOM_M2, HOUSING_MAX_SURFACE_PER_ROOM_M2]) {
      expect(
        kinds(sale({ property_type: "apartment", rooms_count: 3, app_surface_m2: perRoom * 3 })),
      ).toEqual([]);
    }
  });

  it("ne dit rien sans nombre de pièces, pour un autre type que le logement ou sans type", () => {
    expect(kinds(sale({ property_type: "apartment", app_surface_m2: 20 }))).toEqual([]);
    expect(kinds(sale({ property_type: "apartment", rooms_count: 0, app_surface_m2: 20 }))).toEqual(
      [],
    );
    expect(
      kinds(sale({ property_type: "commercial", rooms_count: 4, app_surface_m2: 20 })),
    ).toEqual([]);
    expect(kinds(sale({ rooms_count: 4, app_surface_m2: 20 }))).toEqual([]);
  });
});

describe("salePlausibilityFindings : surface impossible pour un logement", () => {
  it("signale une surface impossible, avec le nombre de pièces s'il est publié", () => {
    expect(salePlausibilityFindings(sale({ property_type: "house", app_surface_m2: 3 }))).toEqual([
      { kind: "surface_impossible_for_type", surfaceM2: 3, family: "house", rooms: null },
    ]);
  });

  it("ne la signale pas à partir du seuil, ni pour un parking", () => {
    expect(
      kinds(sale({ property_type: "apartment", app_surface_m2: MIN_DWELLING_SURFACE_M2 })),
    ).toEqual([]);
    expect(kinds(sale({ property_type: "parking", app_surface_m2: 3 }))).toEqual([]);
  });

  it("ne déduit aucune surface absente ou nulle", () => {
    expect(kinds(sale({ property_type: "apartment", rooms_count: 4 }))).toEqual([]);
    expect(kinds(sale({ property_type: "apartment", rooms_count: 4, app_surface_m2: 0 }))).toEqual(
      [],
    );
  });
});

describe("salePlausibilityFindings : cas réel du duplex « 1,4E+2 » lu 1,4 m²", () => {
  it("signale la surface impossible pour un appartement de 4 pièces, une seule fois", () => {
    expect(
      salePlausibilityFindings(
        sale({
          title: "Duplex 4 pièces",
          property_type: "apartment",
          rooms_count: 4,
          app_surface_m2: 1.4,
        }),
      ),
    ).toEqual([
      { kind: "surface_impossible_for_type", surfaceM2: 1.4, family: "apartment", rooms: 4 },
    ]);
  });

  it("ne lit aucune surface dans l'écriture scientifique du titre « 1,4E+2 m² »", () => {
    expect(
      salePlausibilityFindings(
        sale({
          title: "Duplex 1,4E+2 m²",
          property_type: "apartment",
          rooms_count: 4,
          app_surface_m2: 1.4,
        }),
      ),
    ).toEqual([
      { kind: "surface_impossible_for_type", surfaceM2: 1.4, family: "apartment", rooms: 4 },
    ]);
  });
});

const titleSurface = (title: string, values: Partial<SalePlausibilityInput> = {}) =>
  salePlausibilityFindings(sale({ title, app_surface_m2: 40, ...values })).find(
    (finding) => finding.kind === "title_surface_mismatch",
  )?.titleSurfaceM2 ?? null;

describe("salePlausibilityFindings : lecture de la surface du titre", () => {
  it("lit « 85m2 » collé, « 85.5 », « 85,5 », « M2 », les milliers et un « T4 »", () => {
    expect(titleSurface("Appartement 85m2")).toBe(85);
    expect(titleSurface("Appartement 85.5 m²")).toBe(85.5);
    expect(titleSurface("Appartement 85,5 m²")).toBe(85.5);
    expect(titleSurface("APPARTEMENT 85 M2")).toBe(85);
    expect(titleSurface("Immeuble de 1 250 m²", { app_surface_m2: 500 })).toBe(1_250);
    expect(titleSurface("Studio de 18,5 m²")).toBe(18.5);
    expect(titleSurface("Appartement T4 120 m²")).toBe(120);
  });

  it("ne lit pas l'écriture scientifique : ni « 3e 45 m² », ni « 5e 18 m² », ni « 1e+99 »", () => {
    expect(kinds(sale({ title: "Appartement 3e 45 m²", app_surface_m2: 20 }))).toEqual([]);
    expect(kinds(sale({ title: "Studio 5e 18 m²", app_surface_m2: 50 }))).toEqual([]);
    expect(kinds(sale({ title: "Appartement 1e+99 m²", app_surface_m2: 50 }))).toEqual([]);
    expect(kinds(sale({ title: "Appartement 1,4E+2 m²", app_surface_m2: 40 }))).toEqual([]);
  });

  it("borne la surface lue à 1 000 000 m²", () => {
    expect(titleSurface("Immeuble 1 000 000 m²")).toBe(1_000_000);
    expect(titleSurface("Immeuble 2 000 000 m²")).toBeNull();
  });

  it("ne fusionne jamais un numéro de lot avec la surface", () => {
    for (const title of [
      "Lot 7 120 m²",
      "Local commercial lots 1 et 2 120 m²",
      "Local n° 5 120 m²",
    ]) {
      expect(kinds(sale({ title, app_surface_m2: 120 }))).toEqual([]);
      expect([null, 120]).toContain(titleSurface(title));
    }
  });

  it("se tait quand la surface du titre peut désigner autre chose que le logement", () => {
    const titles: Array<[string, number]> = [
      ["Maison avec piscine 300 m²", 120],
      ["Maison avec sous-sol de 60 m²", 120],
      ["Maison avec grange de 200 m²", 90],
      ["Ferme avec hangar 400 m²", 150],
      ["Appartement 3 pièces de 12 m²", 60],
      ["Appartement avec chambre de 12 m²", 60],
      ["Appartement T3 dont séjour de 30 m²", 60],
    ];
    for (const [title, recorded] of titles) {
      expect(kinds(sale({ title, app_surface_m2: recorded })), title).toEqual([]);
    }
  });

  it("lit la surface après chaque libellé de titre fabriqué par le pipeline, sauf « Terrain »", () => {
    const pipeline = readFileSync(
      join(process.cwd(), "services/data-pipeline/src/asset_normalization.py"),
      "utf8",
    );
    const labelsBlock = pipeline.match(/^_PROPERTY_TYPE_LABELS = \{([^}]*)\}/m)?.[1] ?? "";
    const labels = [
      ...Array.from(labelsBlock.matchAll(/"\w+": "([^"]+)"/g), (match) => match[1]),
      ...Array.from(pipeline.matchAll(/^\s+label = "([^"]+)"/gm), (match) => match[1]),
      pipeline.match(/_PROPERTY_TYPE_LABELS\.get\(sale\.property_type or "", "([^"]+)"\)/)?.[1],
    ].filter((label): label is string => Boolean(label) && label !== "Terrain");
    expect(labels).toEqual(expect.arrayContaining(["Appartement", "Bien immobilier", "Annexe"]));
    for (const label of labels) expect(titleSurface(`${label} 85 m²`), label).toBe(85);
  });
});

describe("salePlausibilityFindings : titre fabriqué par le pipeline", () => {
  it("n'oppose pas au titre l'arrondi à l'entier de la même surface", () => {
    expect(kinds(sale({ title: "Bien immobilier 1 m²", app_surface_m2: 1.4 }))).toEqual([]);
    expect(kinds(sale({ title: "Bien immobilier 1 m²", habitable_surface_m2: 0.6 }))).toEqual([]);
    // Arrondi au pair de Python (`round(2.5) == 2`).
    expect(kinds(sale({ title: "Bien immobilier 2 m²", app_surface_m2: 2.5 }))).toEqual([]);
    // Au-delà d'un demi-mètre carré, ce n'est plus l'arrondi.
    expect(kinds(sale({ title: "Bien immobilier 1 m²", app_surface_m2: 1.6 }))).toEqual([
      "title_surface_mismatch",
    ]);
  });

  it("garde le rapport exactement égal à 1,25 dans la tolérance", () => {
    expect(TITLE_SURFACE_MAX_RATIO).toBe(1.25);
    expect(kinds(sale({ title: "Maison 100 m²", app_surface_m2: 80 }))).toEqual([]);
    expect(kinds(sale({ title: "Maison 125 m²", app_surface_m2: 100 }))).toEqual([]);
    expect(kinds(sale({ title: "Maison 100 m²", app_surface_m2: 79.9 }))).toEqual([
      "title_surface_mismatch",
    ]);
  });
});

describe("salePlausibilityFindings : la surface affichée par la fiche", () => {
  it("ne contrôle pas une surface de terrain seule", () => {
    expect(
      kinds(
        sale({
          title: "Maison 800 m²",
          property_type: "house",
          rooms_count: 3,
          app_surface_m2: 800,
          app_surface_kind: "land",
        }),
      ),
    ).toEqual([]);
    expect(
      kinds(
        sale({
          property_type: "house",
          rooms_count: 3,
          app_surface_m2: 800,
          surface_scope: "land",
        }),
      ),
    ).toEqual([]);
  });

  it("ne contrôle pas une surface partielle, d'annexe ou de portée inconnue (mêmes portées que le pipeline)", () => {
    const pipeline = readFileSync(
      join(process.cwd(), "services/data-pipeline/src/asset_normalization.py"),
      "utf8",
    );
    const scopes = pipeline
      .match(/elif sale\.surface_scope in \{([^}]*)\}:/)?.[1]
      ?.split(",")
      .map((scope) => scope.trim().replace(/"/g, ""));
    expect(scopes).toEqual(["partial", "room_or_annex", "unknown"]);
    for (const scope of scopes ?? []) {
      expect(
        kinds(
          sale({
            title: "Appartement 85 m²",
            property_type: "apartment",
            rooms_count: 4,
            app_surface_m2: 3,
            surface_scope: scope,
          }),
        ),
        scope,
      ).toEqual([]);
    }
  });

  it("ignore une surface non numérique et retient la suivante, comme la fiche", () => {
    expect(
      kinds(sale({ property_type: "apartment", rooms_count: 3, app_surface_m2: Number.NaN })),
    ).toEqual([]);
    expect(
      salePlausibilityFindings(
        sale({
          property_type: "apartment",
          rooms_count: 3,
          app_surface_m2: Number.NaN,
          habitable_surface_m2: 2,
        }),
      ),
    ).toEqual([
      { kind: "surface_impossible_for_type", surfaceM2: 2, family: "apartment", rooms: 3 },
    ]);
  });
});

describe("salePlausibilityFindings : une pièce, pièces invalides, seuil du logement", () => {
  it("ne contrôle pas la surface par pièce d'un logement d'une pièce", () => {
    expect(
      kinds(sale({ property_type: "apartment", rooms_count: 1, app_surface_m2: 120 })),
    ).toEqual([]);
    expect(kinds(sale({ property_type: "apartment", rooms_count: 1, app_surface_m2: 9 }))).toEqual(
      [],
    );
    expect(
      kinds(sale({ property_type: "apartment", rooms_count: 1.5, app_surface_m2: 10 })),
    ).toEqual([]);
  });

  it("dit impossible un appartement d'une pièce sous le seuil du logement (entre 5 et 9 m²)", () => {
    expect(MIN_DWELLING_SURFACE_M2).toBe(9);
    expect(
      salePlausibilityFindings(
        sale({ property_type: "apartment", rooms_count: 1, app_surface_m2: 6 }),
      ),
    ).toEqual([
      { kind: "surface_impossible_for_type", surfaceM2: 6, family: "apartment", rooms: 1 },
    ]);
  });

  it("ne publie pas un nombre de pièces négatif ou non numérique", () => {
    for (const rooms of [-2, Number.NaN]) {
      expect(
        salePlausibilityFindings(
          sale({ property_type: "apartment", rooms_count: rooms, app_surface_m2: 3 }),
        ),
      ).toEqual([
        { kind: "surface_impossible_for_type", surfaceM2: 3, family: "apartment", rooms: null },
      ]);
      expect(
        kinds(sale({ property_type: "apartment", rooms_count: rooms, app_surface_m2: 20 })),
      ).toEqual([]);
    }
  });
});
