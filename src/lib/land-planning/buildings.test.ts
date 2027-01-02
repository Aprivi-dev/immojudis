import { describe, expect, it } from "vitest";
import { PARCEL, rectangle } from "@/test/land-report-fixtures";
import { buildingsOnParcels, currentBuildings, LAND_BUILDINGS_VERSION } from "./buildings";
import { fetchLandBuildings } from "./buildings-source";

const NOW = new Date("2027-01-02T00:00:00.000Z");
/** Sur la parcelle d'essai (3 à 3,001 ; 49 à 49,001), environ 7 m sur 11. */
const ON = rectangle(3.0001, 49.0001, 3.0002, 49.0002);
const building = (properties = {}, geometry = ON) => ({
  type: "Feature",
  geometry,
  properties: {
    usage_1: "Résidentiel",
    construction_legere: false,
    etat_de_l_objet: "En service",
    date_d_apparition: "1972-01-01Z",
    nombre_de_logements: 1,
    nombre_d_etages: 2,
    materiaux_des_murs: "50",
    materiaux_de_la_toiture: "10",
    hauteur: 6.2,
    appariement_fichiers_fonciers: "A 1.0",
    ...properties,
  },
});
const read = (...features: ReturnType<typeof building>[]) =>
  buildingsOnParcels(features as never, [PARCEL], NOW);

describe("bâtiments de la parcelle", () => {
  it("décrit un bâtiment et la lecture", () => {
    expect(read(building())).toEqual({
      version: LAND_BUILDINGS_VERSION,
      readAt: NOW.toISOString(),
      parcelIds: [PARCEL.id],
      total: 1,
      items: [
        {
          usage: "Résidentiel",
          footprintM2: 81,
          heightM: 6.2,
          levels: 2,
          dwellings: 1,
          yearBuilt: 1972,
          yearIsRounded: false,
          walls: ["aggloméré"],
          roof: ["tuiles"],
        },
      ],
    });
  });

  it.each(["A 0.6", "C 1.0", "", null])(
    "rapprochement « %s » : rien du fisc, mais l'emprise et la hauteur",
    (appariement_fichiers_fonciers) => {
      expect(read(building({ appariement_fichiers_fonciers })).items[0]).toMatchObject({
        footprintM2: 81,
        heightM: 6.2,
        levels: null,
        dwellings: null,
        yearBuilt: null,
        walls: [],
        roof: [],
      });
    },
  );

  it("garde les valeurs du fisc à partir de 0,7, lettre A ou B", () => {
    expect(read(building({ appariement_fichiers_fonciers: "B 0.7" })).items[0]!.levels).toBe(2);
  });

  it.each([
    ["1900-01-01Z", 1900, true],
    ["1948-01-01Z", 1948, false],
    ["1960-01-01Z", 1960, false],
    ["0012-01-01Z", null, false],
    ["2031-01-01Z", null, false],
    [null, null, false],
  ])("année %s", (date_d_apparition, yearBuilt, yearIsRounded) => {
    expect(read(building({ date_d_apparition })).items[0]).toMatchObject({
      yearBuilt,
      yearIsRounded,
    });
  });

  it.each([
    ["11", ["pierre"]],
    ["14", ["pierre", "briques"]],
    ["00", []],
    ["69", ["bois"]],
    ["TL", ["tôle"]],
  ])("murs « %s »", (materiaux_des_murs, walls) => {
    expect(read(building({ materiaux_des_murs })).items[0]!.walls).toEqual(walls);
  });

  it("écarte construction légère, annexe, ruine et bâtiment du voisin", () => {
    const result = read(
      building({ construction_legere: true }),
      building({ usage_1: "Annexe" }),
      building({ etat_de_l_objet: "En ruine" }),
      building({}, rectangle(2.9998, 49.0001, 3.0001, 49.0002)),
    );
    expect(result).toMatchObject({ total: 0, items: [] });
  });

  it("compte tous les bâtiments et décrit les trois plus grands", () => {
    const sized = (size: number) =>
      building({ hauteur: size }, rectangle(3.0001, 49.0001, 3.0001 + size * 1e-4, 49.0002));
    const { total, items } = read(sized(1), sized(4), sized(2), sized(3));
    expect(total).toBe(4);
    expect(items.map(({ heightM }) => heightM)).toEqual([4, 3, 2]);
  });

  it("une lecture ne vaut que pour ses parcelles et sa version", () => {
    const buildings = read(building());
    expect(currentBuildings(buildings, { parcels: [PARCEL] })).toBe(buildings);
    expect(currentBuildings(buildings, { parcels: [{ ...PARCEL, id: "autre" }] })).toBeUndefined();
    expect(
      currentBuildings({ ...buildings, version: "ancienne" }, { parcels: [PARCEL] }),
    ).toBeUndefined();
  });
});

describe("lecture dans la BD TOPO", () => {
  const answering = (response: () => Response) => {
    const urls: URL[] = [];
    const fetcher = (async (url: string) => {
      urls.push(new URL(url));
      return response();
    }) as unknown as typeof fetch;
    return { urls, read: () => fetchLandBuildings([PARCEL, PARCEL], { fetcher, now: () => NOW }) };
  };

  it("un seul appel, autour de chaque parcelle", async () => {
    const source = answering(() => Response.json({ features: [building()] }));
    expect((await source.read()).buildings?.total).toBe(1);
    expect(source.urls).toHaveLength(1);
    const box = "BBOX(geometrie,3,49,3.001,49.001,'EPSG:4326')";
    expect(source.urls[0]!.searchParams.get("CQL_FILTER")).toBe(`${box} OR ${box}`);
  });

  it.each([
    ["panne", () => new Response("", { status: 503 }), true],
    ["refus", () => new Response("", { status: 400 }), false],
    ["réponse illisible", () => new Response("<xml/>"), false],
    ["réponse coupée", () => Response.json({ features: Array(1_000).fill(building()) }), false],
  ])("%s : aucune lecture, pas « aucun bâtiment »", async (_name, response, isOutage) => {
    expect(await answering(response).read()).toEqual({ buildings: null, isOutage });
  });
});
