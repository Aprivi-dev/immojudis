import { describe, expect, it } from "vitest";
import {
  HOUSING_MAX_SURFACE_PER_ROOM_M2,
  HOUSING_MIN_SURFACE_M2,
  HOUSING_MIN_SURFACE_PER_ROOM_M2,
  TITLE_SURFACE_MAX_RATIO,
  salePlausibilityFindings,
  type SalePlausibilityInput,
} from "@/lib/sale-plausibility";

const sale = (values: Partial<SalePlausibilityInput> = {}): SalePlausibilityInput => ({
  title: null,
  property_type: null,
  rooms_count: null,
  app_surface_m2: null,
  habitable_surface_m2: null,
  carrez_surface_m2: null,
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
      kinds(sale({ property_type: "apartment", app_surface_m2: HOUSING_MIN_SURFACE_M2 })),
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

  it("lit l'écriture scientifique du titre (140 m²) et la confronte à 1,4 m²", () => {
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
      { kind: "title_surface_mismatch", titleSurfaceM2: 140, recordedSurfaceM2: 1.4 },
      { kind: "surface_impossible_for_type", surfaceM2: 1.4, family: "apartment", rooms: 4 },
    ]);
  });
});
