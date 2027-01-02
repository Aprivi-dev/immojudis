import { describe, expect, it, vi } from "vitest";
import type { LandParcelReference, LandReferenceNotFound } from "./land-report-types";
import { cadastreCommune } from "./land-planning/parcels";
import { fetchLandPlanning, geocodeQuery } from "./land-planning-provider";

const NOW = () => new Date("2026-10-02T10:00:00.000Z");

function collection(features: unknown[], metadata: Record<string, unknown> = {}) {
  return { type: "FeatureCollection", features, ...metadata };
}

function response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function fetcherFor(handler: (url: URL, calls: string[]) => Response | Promise<Response>) {
  const calls: string[] = [];
  const fetcher = vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    calls.push(url.toString());
    return handler(url, calls);
  }) as unknown as typeof fetch;
  return { fetcher, calls };
}

const parcel = (
  id: string,
  number: string,
  coordinates: number[][][][] = [
    [
      [
        [3.28, 49.84],
        [3.29, 49.84],
        [3.29, 49.85],
        [3.28, 49.84],
      ],
    ],
  ],
) => ({
  type: "Feature",
  id,
  geometry: { type: "MultiPolygon", coordinates },
  properties: {
    idu: id,
    code_insee: "02691",
    section: "CT",
    numero: number,
    nom_com: "Saint-Quentin",
    contenance: 698,
  },
});

function completeOfficialFixture(url: URL): Response {
  if (url.hostname === "apicarto.ign.fr" && url.pathname === "/api/cadastre/parcelle") {
    return response(collection([parcel("02691000CT0190", "0190")]));
  }
  if (url.hostname === "apicarto.ign.fr" && url.pathname === "/api/gpu/document") {
    return response(
      collection([
        {
          type: "Feature",
          id: "doc-1",
          properties: {
            gpu_doc_id: "doc-1",
            name: "200071892_PLUi_20260520",
            grid_title: "PLUI DU SAINT-QUENTINOIS",
            du_type: "PLUi",
            gpu_status: "production",
          },
        },
      ]),
    );
  }
  if (url.hostname === "apicarto.ign.fr" && url.pathname === "/api/gpu/zone-urba") {
    return response(
      collection([
        {
          type: "Feature",
          id: "zone-1",
          geometry: {
            type: "MultiPolygon",
            coordinates: [
              [
                [
                  [3.28, 49.84],
                  [3.29, 49.84],
                  [3.29, 49.85],
                  [3.28, 49.84],
                ],
              ],
            ],
          },
          properties: {
            gpu_doc_id: "doc-1",
            libelle: "UCa2",
            libelong: "Zone urbaine de grands ensembles",
            typezone: "U",
            nomfic: "reglement.pdf#page=73",
          },
        },
      ]),
    );
  }
  if (url.hostname === "apicarto.ign.fr" && url.pathname === "/api/gpu/prescription-lin") {
    return response(
      collection([
        {
          type: "Feature",
          id: "prescription-1",
          geometry: {
            type: "LineString",
            coordinates: [
              [3.28, 49.84],
              [3.29, 49.85],
            ],
          },
          properties: {
            gpu_doc_id: "doc-1",
            libelle: "Alignement à vérifier",
            typepsc: "16",
            stypepsc: "01",
            fichier: "reglement.pdf",
          },
        },
      ]),
    );
  }
  if (url.hostname === "apicarto.ign.fr" && url.pathname.startsWith("/api/gpu/")) {
    return response(collection([]));
  }
  if (
    url.hostname === "www.geoportail-urbanisme.gouv.fr" &&
    url.pathname === "/api/document/doc-1/details"
  ) {
    return response({
      id: "doc-1",
      type: "PLUi",
      legalStatus: "APPROVED",
      effectiveStatus: "EN_VIGUEUR",
      publicationDate: "2026-05-20",
      updateDate: "2026-05-20",
      files: ["reglement.pdf", "procedure_20260520.pdf", "oap_20260520.pdf"],
      writingMaterials: {
        // An untrusted URL must be replaced by the official GPU file route.
        "reglement.pdf": "https://evil.example.invalid/reglement.pdf",
      },
    });
  }
  throw new Error(`Unexpected fixture URL: ${url.toString()}`);
}

describe("official land planning provider", () => {
  it("matches an explicit parcel without geocoding and exposes GPU evidence", async () => {
    const { fetcher, calls } = fetcherFor((url) => completeOfficialFixture(url));

    const result = await fetchLandPlanning(
      {
        references: [{ codeInsee: "02691", section: "CT", number: "190", source: "document" }],
      },
      { fetcher, now: NOW },
    );

    expect(result.locationStatus).toBe("references_matched");
    expect(result.completeCoverage).toBe(true);
    expect(result.parcels[0]).toMatchObject({
      id: "02691000CT0190",
      codeInsee: "02691",
      section: "CT",
      number: "0190",
      match: "document_reference",
    });
    expect(result.zones[0]).toMatchObject({
      label: "UCa2",
      documentId: "doc-1",
      startPage: 73,
    });
    expect(result.constraints[0]).toMatchObject({
      kind: "prescription",
      layer: "prescription-lin",
      typeCode: "16-01",
      documentUrl:
        "https://www.geoportail-urbanisme.gouv.fr/api/document/doc-1/files/reglement.pdf",
    });
    expect(result.constraints[0]?.geometry).toBeUndefined();
    expect(result.documents[0]).toMatchObject({
      id: "doc-1",
      legalStatus: "APPROVED",
      effectiveStatus: "EN_VIGUEUR",
      downloadable: true,
    });
    expect(
      result.documents[0]?.files.every((file) => new URL(file.url).hostname.endsWith("gouv.fr")),
    ).toBe(true);
    expect(result.checks.find((check) => check.key === "geocode.address")).toMatchObject({
      status: "not_checked",
    });
    expect(calls.some((url) => url.includes("/geocodage/search"))).toBe(false);
    expect(result.checks.find((check) => check.key === "gpu.procedure")?.sourceUrl).toBe(
      "https://www.geoportail-urbanisme.gouv.fr/api/document",
    );
  });

  it("validates the address commune while querying the whole explicit parcel", async () => {
    const { fetcher, calls } = fetcherFor((url) => {
      if (url.hostname === "data.geopf.fr" && url.pathname === "/geocodage/search") {
        return response(
          collection([
            {
              type: "Feature",
              geometry: { type: "Point", coordinates: [3.287, 49.85] },
              properties: {
                label: "10 rue Exemple, 02100 Saint-Quentin",
                score: 0.95,
                type: "housenumber",
                housenumber: "10",
                street: "Rue Exemple",
                city: "Saint-Quentin",
                postcode: "02100",
                citycode: "02691",
              },
            },
          ]),
        );
      }
      return completeOfficialFixture(url);
    });

    const result = await fetchLandPlanning(
      {
        address: "10 rue Exemple",
        postalCode: "02100",
        city: "Saint-Quentin",
        codeInsee: "02691",
        references: [{ codeInsee: "02691", section: "CT", number: "190", source: "listing" }],
      },
      { fetcher, now: NOW },
    );

    const cadastreCalls = calls.filter((url) => url.includes("/api/cadastre/parcelle"));
    expect(result.locationStatus).toBe("references_matched");
    expect(result.coordinates).toEqual({ longitude: 3.287, latitude: 49.85 });
    expect(result.codeInsee).toBe("02691");
    expect(result.checks.find((check) => check.key === "geocode.address")).toMatchObject({
      status: "available",
    });
    expect(cadastreCalls).toHaveLength(1);
    expect(cadastreCalls[0]).toContain("section=CT");
    expect(cadastreCalls[0]).toContain("numero=0190");
    expect(cadastreCalls[0]).not.toContain("geom=");
    const zoneCall = calls.find((url) => url.includes("/api/gpu/zone-urba"));
    expect(zoneCall).toBeDefined();
    expect(JSON.parse(new URL(zoneCall!).searchParams.get("geom") ?? "{}").type).toBe(
      "MultiPolygon",
    );
    expect(result.zones[0]?.geometry?.type).toBe("MultiPolygon");
    expect(result.zones[0]?.parcelIds).toEqual(["02691000CT0190"]);
    expect(
      result.checks.filter(
        (check) =>
          check.key.startsWith("gpu.") &&
          !["gpu.document-details", "gpu.procedure", "gpu.oap"].includes(check.key),
      ),
    ).toHaveLength(11);
    expect(result.checks.every((check) => new URL(check.sourceUrl).protocol === "https:")).toBe(
      true,
    );
    expect(result.completeCoverage).toBe(true);
    const urls = [
      ...result.documents.flatMap((document) => [
        document.sourceUrl,
        ...document.files.map((file) => file.url),
      ]),
      ...result.zones.flatMap((zone) => (zone.regulationUrl ? [zone.regulationUrl] : [])),
      ...result.constraints.flatMap((constraint) =>
        constraint.documentUrl ? [constraint.documentUrl] : [],
      ),
    ];
    expect(urls.every((url) => new URL(url).hostname.endsWith("gouv.fr"))).toBe(true);
  });

  it("rejects a low-score address and does not turn it into a cadastral point", async () => {
    const { fetcher, calls } = fetcherFor((url) => {
      if (url.hostname === "data.geopf.fr" && url.pathname === "/geocodage/search") {
        return response(
          collection([
            {
              type: "Feature",
              geometry: { type: "Point", coordinates: [3.287, 49.85] },
              properties: {
                label: "10 rue Exemple, 02100 Saint-Quentin",
                score: 0.42,
                city: "Saint-Quentin",
                postcode: "02100",
                citycode: "02691",
              },
            },
          ]),
        );
      }
      throw new Error(`Unexpected fixture URL: ${url.toString()}`);
    });

    const result = await fetchLandPlanning(
      {
        address: "10 rue Exemple",
        postalCode: "02100",
        city: "Saint-Quentin",
        codeInsee: "99999",
      },
      { fetcher, now: NOW },
    );

    expect(result.locationStatus).toBe("unresolved");
    expect(result.parcels).toHaveLength(0);
    expect(result.codeInsee).toBeNull();
    expect(result.checks.find((check) => check.key === "geocode.address")).toMatchObject({
      status: "empty",
      message: expect.stringContaining("score"),
    });
    expect(calls.some((url) => url.includes("/api/cadastre/parcelle"))).toBe(false);
  });

  it("does not infer a parcel from a city-only input", async () => {
    const { fetcher, calls } = fetcherFor((url) => {
      throw new Error(`Unexpected network request: ${url.toString()}`);
    });

    const result = await fetchLandPlanning(
      { city: "Saint-Quentin", postalCode: "02100" },
      { fetcher, now: NOW },
    );

    expect(result.locationStatus).toBe("unresolved");
    expect(result.checks).toHaveLength(2);
    expect(result.checks.find((check) => check.key === "geocode.address")).toMatchObject({
      status: "not_checked",
    });
    expect(result.warnings.join(" ")).toContain("ville seule");
    expect(calls).toHaveLength(0);
  });

  it("keeps an empty cadastral response distinct from an unavailable API", async () => {
    const { fetcher } = fetcherFor((url) => {
      if (url.hostname === "apicarto.ign.fr" && url.pathname === "/api/cadastre/parcelle") {
        return response(collection([]));
      }
      throw new Error(`Unexpected fixture URL: ${url.toString()}`);
    });

    const result = await fetchLandPlanning(
      {
        references: [{ codeInsee: "02691", section: "CT", number: "9999", source: "listing" }],
      },
      { fetcher, now: NOW },
    );

    expect(result.parcels).toHaveLength(0);
    expect(result.checks.find((check) => check.key === "cadastre.parcels")).toMatchObject({
      status: "empty",
    });
  });

  it("rejects non-finite or non-closed cadastral geometry", async () => {
    const { fetcher } = fetcherFor((url) => {
      if (url.hostname === "apicarto.ign.fr" && url.pathname === "/api/cadastre/parcelle") {
        return response(
          collection([
            {
              type: "Feature",
              geometry: {
                type: "Polygon",
                coordinates: [
                  [
                    [3.28, 49.84],
                    [3.29, 49.84],
                    [3.29, 49.85],
                  ],
                ],
              },
              properties: {
                idu: "02691000CT0190",
                code_insee: "02691",
                section: "CT",
                numero: "0190",
              },
            },
          ]),
        );
      }
      throw new Error(`Unexpected fixture URL: ${url.toString()}`);
    });

    const result = await fetchLandPlanning(
      {
        references: [{ codeInsee: "02691", section: "CT", number: "0190", source: "document" }],
      },
      { fetcher, now: NOW },
    );

    expect(result.parcels).toHaveLength(0);
    expect(result.checks.find((check) => check.key === "cadastre.parcels")).toMatchObject({
      status: "empty",
    });
  });

  it("rejects an oversized official response before parsing it", async () => {
    const { fetcher } = fetcherFor((url) => {
      if (url.hostname === "data.geopf.fr" && url.pathname === "/geocodage/search") {
        return new Response("{" + "x".repeat(2_000), {
          status: 200,
          headers: {
            "content-type": "application/json",
            "content-length": "2001",
          },
        });
      }
      throw new Error(`Unexpected fixture URL: ${url.toString()}`);
    });

    const result = await fetchLandPlanning(
      { address: "10 rue Exemple", city: "Saint-Quentin" },
      { fetcher, now: NOW, maxResponseBytes: 1_024 },
    );

    expect(result.checks.find((check) => check.key === "geocode.address")).toMatchObject({
      status: "unavailable",
      message: expect.stringContaining("trop volumineuse"),
    });
  });

  it("records a geocoding timeout instead of falling back to a stored commune", async () => {
    const calls: string[] = [];
    const fetcher = vi.fn((input: RequestInfo | URL) => {
      calls.push(String(input));
      return new Promise<Response>(() => undefined);
    }) as unknown as typeof fetch;

    const result = await fetchLandPlanning(
      {
        address: "10 rue Exemple",
        city: "Saint-Quentin",
        codeInsee: "99999",
      },
      { fetcher, now: NOW, timeoutMs: 250 },
    );

    expect(result.locationStatus).toBe("unresolved");
    expect(result.codeInsee).toBeNull();
    expect(result.checks.find((check) => check.key === "geocode.address")).toMatchObject({
      status: "unavailable",
      message: expect.stringContaining("Délai dépassé"),
    });
    expect(calls).toHaveLength(1);
  });

  it("drops a contradictory stored code and keeps point results explicitly ambiguous", async () => {
    const { fetcher, calls } = fetcherFor((url) => {
      if (url.hostname === "data.geopf.fr" && url.pathname === "/geocodage/search") {
        return response(
          collection([
            {
              type: "Feature",
              geometry: { type: "Point", coordinates: [3.287, 49.85] },
              properties: {
                label: "10 rue Exemple, 02100 Saint-Quentin",
                score: 0.95,
                type: "housenumber",
                housenumber: "10",
                street: "Rue Exemple",
                city: "Saint-Quentin",
                postcode: "02100",
                citycode: "02691",
              },
            },
          ]),
        );
      }
      if (url.hostname === "apicarto.ign.fr" && url.pathname === "/api/cadastre/parcelle") {
        expect(url.searchParams.get("code_insee")).toBeNull();
        return response(
          collection([
            parcel("02691000CT0190", "0190"),
            parcel("02691000CT0191", "0191", [
              [
                [
                  [3.287, 49.849],
                  [3.288, 49.849],
                  [3.288, 49.85],
                  [3.287, 49.849],
                ],
              ],
            ]),
          ]),
        );
      }
      if (url.hostname === "apicarto.ign.fr" && url.pathname.startsWith("/api/gpu/")) {
        return response(collection([]));
      }
      throw new Error(`Unexpected fixture URL: ${url.toString()}`);
    });

    const result = await fetchLandPlanning(
      {
        address: "10 rue Exemple",
        postalCode: "02100",
        city: "Saint-Quentin",
        codeInsee: "99999",
        references: [{ codeInsee: "99999", section: "CT", number: "190", source: "stored" }],
      },
      { fetcher, now: NOW },
    );

    expect(result.locationStatus).toBe("ambiguous");
    expect(result.codeInsee).toBe("02691");
    expect(result.parcels).toHaveLength(2);
    expect(result.parcels.every((candidate) => candidate.match === "address_point")).toBe(true);
    expect(result.warnings.join(" ")).toContain("contredisait");
    expect(result.warnings.join(" ")).toContain("ne prouve pas");
    expect(
      calls
        .filter((url) => url.includes("/api/cadastre/parcelle"))
        .every((url) => !url.includes("99999")),
    ).toBe(true);
    expect(result.completeCoverage).toBe(false);
  });

  it("finds the listing's parcel through the commune of a commune-only address", async () => {
    const { fetcher, calls } = fetcherFor((url) => {
      if (url.hostname === "data.geopf.fr" && url.pathname === "/geocodage/search") {
        const municipality = {
          type: "Feature",
          geometry: { type: "Point", coordinates: [4.676462, 47.281127] },
          properties: {
            label: "Échannay",
            score: 0.93,
            type: "municipality",
            city: "Échannay",
            postcode: "21540",
            citycode: "21238",
          },
        };
        return response(collection([municipality]));
      }
      if (url.hostname === "apicarto.ign.fr" && url.pathname === "/api/cadastre/parcelle") {
        expect(url.searchParams.get("geom")).toBeNull();
        return response(
          collection([
            {
              ...parcel("21238000ZA0092", "0092"),
              properties: {
                idu: "21238000ZA0092",
                code_insee: "21238",
                section: "ZA",
                numero: "0092",
                nom_com: "Échannay",
                contenance: 19574,
              },
            },
          ]),
        );
      }
      return response(collection([]));
    });

    const result = await fetchLandPlanning(
      {
        address: "21540 Échannay, France",
        postalCode: "21540",
        city: "Échannay",
        coordinates: { latitude: 47.281127, longitude: 4.676462 },
        references: [{ codeInsee: null, section: "ZA", number: "92", source: "listing" }],
      },
      { fetcher, now: NOW },
    );

    expect(result.codeInsee).toBe("21238");
    expect(result.coordinates).toBeNull();
    expect(result.parcels.map((item) => [item.id, item.surfaceM2, item.match])).toEqual([
      ["21238000ZA0092", 19574, "listing_reference"],
    ]);
    expect(result.warnings.join(" ")).toContain("ne désigne que la commune");
    expect(calls.some((url) => url.includes("geom=%7B%22type%22%3A%22Point"))).toBe(false);
  });

  it("does not read a parcel or a zone at the centre of a commune-only address", async () => {
    const { fetcher, calls } = fetcherFor((url) => {
      if (url.hostname === "data.geopf.fr") return response(collection([]));
      throw new Error(`Unexpected network request: ${url.toString()}`);
    });

    const result = await fetchLandPlanning(
      {
        address: "21540 Échannay, France",
        postalCode: "21540",
        city: "Échannay",
        coordinates: { latitude: 47.281127, longitude: 4.676462 },
      },
      { fetcher, now: NOW },
    );

    expect(result.locationStatus).toBe("unresolved");
    expect(result.zones).toEqual([]);
    expect(calls.every((url) => url.includes("data.geopf.fr"))).toBe(true);
  });
});

describe("point d'où une parcelle peut être déduite", () => {
  const SALE_POINT = { latitude: 49.845, longitude: 3.285 };
  const ADDRESS = { postalCode: "02100", city: "Saint-Quentin" };
  const banResult = (properties: Record<string, unknown>) =>
    collection([
      {
        type: "Feature",
        geometry: { type: "Point", coordinates: [3.287, 49.85] },
        properties: {
          score: 0.95,
          city: "Saint-Quentin",
          postcode: "02100",
          citycode: "02691",
          ...properties,
        },
      },
    ]);
  const street = { type: "street", label: "Rue Exemple", street: "Rue Exemple" };
  const houseNumber = (housenumber: string) => ({ ...street, type: "housenumber", housenumber });

  async function plan(
    input: Parameters<typeof fetchLandPlanning>[0],
    geocoded: Record<string, unknown> | "down",
    cadastre: unknown[] = [parcel("02691000CT0190", "0190")],
  ) {
    const { fetcher, calls } = fetcherFor((url) => {
      if (url.hostname === "data.geopf.fr") {
        return geocoded === "down" ? response({}, 503) : response(banResult(geocoded));
      }
      if (url.pathname === "/api/cadastre/parcelle") return response(collection(cadastre));
      return completeOfficialFixture(url);
    });
    const result = await fetchLandPlanning({ ...ADDRESS, ...input }, { fetcher, now: NOW });
    const points = calls
      .map((url) => new URL(url).searchParams.get("geom"))
      .filter((geom) => geom?.includes('"Point"'))
      .map((geom) => JSON.parse(geom!).coordinates);
    return { result, points };
  }

  it.each([
    ["une rue", "rue Exemple", street],
    ["un lieu-dit", "Lieu-dit Exemple", { ...street, type: "locality" }],
    ["un autre numéro", "10 bis rue Exemple", houseNumber("10")],
  ])("%s : ni parcelle, ni zone, ni position", async (_, address, geocoded) => {
    const { result, points } = await plan(
      { address, coordinates: SALE_POINT, locationPrecision: "street" },
      geocoded,
    );
    expect(result).toMatchObject({
      locationStatus: "unresolved",
      coordinates: null,
      codeInsee: "02691",
      parcels: [],
      zones: [],
      constraints: [],
      references: { cited: 0, found: 0 },
    });
    expect(result.warnings.join(" ")).toContain("milieu d’une rue");
    expect(points).toEqual([]);
  });

  it("le numéro demandé : la parcelle du point, zone lue sur son contour", async () => {
    const { result, points } = await plan(
      { address: "10 bis rue Exemple", coordinates: null },
      houseNumber("10B"),
    );
    expect(result.locationStatus).toBe("point_candidate");
    expect(result.parcels.map((item) => item.match)).toEqual(["address_point"]);
    expect(result.zones).toHaveLength(1);
    expect(points).toEqual([[3.287, 49.85]]);
  });

  it.each(["address", "parcel"])(
    "rue seule ou géocodage en panne : la position enregistrée « %s » sert",
    async (locationPrecision) => {
      const input = { address: "rue Exemple", coordinates: SALE_POINT, locationPrecision };
      for (const geocoded of [street, "down"] as const) {
        const { result, points } = await plan(input, geocoded);
        expect(result.locationStatus).toBe("point_candidate");
        expect(points).toEqual([[3.285, 49.845]]);
      }
    },
  );

  it.each([null, "street", "municipality"])(
    "géocodage en panne, position enregistrée « %s » : aucune parcelle",
    async (locationPrecision) => {
      const { result, points } = await plan(
        { address: "10 rue Exemple", coordinates: SALE_POINT, locationPrecision },
        "down",
      );
      expect(result.locationStatus).toBe("unresolved");
      expect(result.coordinates).toBeNull();
      expect(points).toEqual([]);
    },
  );

  it("un point d'adresse sur la voie publique ne donne ni parcelle ni zone", async () => {
    const { result } = await plan({ address: "10 rue Exemple" }, houseNumber("10"), []);
    expect(result).toMatchObject({ locationStatus: "unresolved", parcels: [], zones: [] });
    expect(result.coordinates).toEqual({ longitude: 3.287, latitude: 49.85 });
    expect(result.warnings.join(" ")).toContain("aucune parcelle voisine");
  });

  it("écarte la parcelle d'une autre commune que celle de l'adresse", async () => {
    const { result } = await plan(
      { address: "rue Exemple", coordinates: SALE_POINT, locationPrecision: "address" },
      { ...street, citycode: "02999" },
    );
    expect(result.parcels).toEqual([]);
    expect(result.warnings.join(" ")).toContain("autre commune");
  });
});

it("lit le code d'une contrainte dans les champs du Géoportail de l'urbanisme", async () => {
  const geometry = { type: "Point", coordinates: [3.287, 49.847] };
  const layers: Record<string, Record<string, unknown>> = {
    "/api/gpu/info-surf": { libelle: "Assainissement collectif", typeinf: "19", stypeinf: "01" },
    "/api/gpu/assiette-sup-s": { suptype: "ac1", typeass: "Périmètre des abords" },
  };
  const { fetcher } = fetcherFor((url) =>
    layers[url.pathname]
      ? response(
          collection([
            { type: "Feature", id: url.pathname, geometry, properties: layers[url.pathname] },
          ]),
        )
      : completeOfficialFixture(url),
  );
  const result = await fetchLandPlanning(
    { references: [{ codeInsee: "02691", section: "CT", number: "190", source: "document" }] },
    { fetcher, now: NOW },
  );
  expect(result.constraints.map(({ label, typeCode }) => [label, typeCode])).toEqual(
    expect.arrayContaining([
      ["Alignement à vérifier", "16-01"],
      ["Assainissement collectif", "19-01"],
      ["Périmètre des abords", "AC1"],
    ]),
  );
});

describe("références cadastrales citées", () => {
  const cited = (
    section: string,
    number: string,
    prefix: string | null = null,
  ): LandParcelReference => ({
    codeInsee: "31555",
    section,
    number,
    prefix,
    source: "listing" as const,
  });
  const cadastre = (prefix: string, section: string, number: string) => ({
    ...parcel(`31555${prefix}${section}${number}`, number),
    properties: {
      idu: `31555${prefix}${section}${number}`,
      code_insee: "31555",
      com_abs: prefix,
      section,
      numero: number,
    },
  });
  async function plan(references: ReturnType<typeof cited>[], rows: ReturnType<typeof cadastre>[]) {
    const { fetcher, calls } = fetcherFor((url) => {
      if (url.pathname !== "/api/cadastre/parcelle") return completeOfficialFixture(url);
      const asked = url.searchParams;
      return response(
        collection(
          rows.filter(
            ({ properties }) =>
              properties.section === asked.get("section") &&
              properties.numero === asked.get("numero") &&
              (!asked.has("com_abs") || properties.com_abs === asked.get("com_abs")),
          ),
        ),
      );
    });
    const result = await fetchLandPlanning({ references }, { fetcher, now: NOW });
    return { result, calls: calls.filter((url) => url.includes("/cadastre/parcelle")) };
  }

  it("cherche une section d'une lettre sur deux caractères", async () => {
    const { result } = await plan([cited("A", "12")], [cadastre("000", "0A", "0012")]);
    expect(result.parcels.map((item) => item.id)).toEqual(["315550000A0012"]);
  });

  it("le préfixe choisit la parcelle ; sans lui, aucune de plusieurs n'est retenue", async () => {
    const rows = [cadastre("829", "AN", "0112"), cadastre("844", "AN", "0112")];
    const prefixed = await plan([cited("AN", "112", "844")], rows);
    expect(prefixed.result.parcels.map((item) => item.id)).toEqual(["31555844AN0112"]);

    const bare = await plan([cited("AN", "112")], rows);
    expect(bare.result).toMatchObject({
      locationStatus: "unresolved",
      parcels: [],
      references: { cited: 1, found: 0, notFound: [{ outcome: "several" }] },
    });
    expect(bare.result.warnings.join(" ")).toContain("sans son préfixe");
  });

  describe("référence lue dans une pièce, absente du cadastre", () => {
    const fromDocument = { ...cited("AB", "14"), source: "document" as const };

    it("ne met pas en doute celle de l'annonce, retrouvée : écartée, et seulement comptée", async () => {
      const { result } = await plan(
        [fromDocument, cited("AB", "12")],
        [cadastre("000", "AB", "0012")],
      );
      expect(result.parcels).toHaveLength(1);
      expect(result.references).toEqual({
        cited: 1,
        found: 1,
        dismissed: [{ section: "AB", number: "0014", source: "document", outcome: "absent" }],
      });
      expect(result.warnings.join(" ")).not.toContain("pas été retrouvées");
    });

    it("plusieurs parcelles possibles : elle reste à vérifier, à côté de celle de l'annonce", async () => {
      const rows = [
        cadastre("000", "AB", "0012"),
        cadastre("829", "AB", "0014"),
        cadastre("844", "AB", "0014"),
      ];
      const { result } = await plan([fromDocument, cited("AB", "12")], rows);
      expect(result.parcels).toHaveLength(1);
      expect(result.references).toEqual({
        cited: 2,
        found: 1,
        notFound: [{ section: "AB", number: "0014", source: "document", outcome: "several" }],
      });
    });

    it("cadastre en panne pour elle : rien n'est écarté", async () => {
      const { fetcher } = fetcherFor((url) => {
        if (url.pathname !== "/api/cadastre/parcelle") return completeOfficialFixture(url);
        return url.searchParams.get("numero") === "0014"
          ? response({}, 503)
          : response(collection([cadastre("000", "AB", "0012")]));
      });
      const references = [fromDocument, cited("AB", "12")];
      const result = await fetchLandPlanning({ references }, { fetcher, now: NOW });
      expect(result.parcels).toHaveLength(1);
      expect(result.references).toEqual({
        cited: 2,
        found: 1,
        notFound: [{ section: "AB", number: "0014", source: "document", outcome: "unavailable" }],
      });
      expect(result.warnings.join(" ")).toContain("n’ont pas pu être vérifiées");
      expect(result.warnings.join(" ")).not.toContain("pas été retrouvées");
    });

    it("seule : aucune parcelle", async () => {
      const { result } = await plan([fromDocument], [cadastre("000", "AB", "0012")]);
      expect(result.parcels).toEqual([]);
      expect(result.references).toMatchObject({ cited: 1, found: 0 });
      expect(result.references.notFound).toHaveLength(1);
    });
  });

  it("dit combien de références sont citées et retrouvées, même au-delà du plafond", async () => {
    const references = ["1", "2", "3", "4", "5", "6"].map((number) => cited("AB", number));
    const rows = ["0001", "0002", "0005"].map((number) => cadastre("000", "AB", number));
    const { result, calls } = await plan(references, rows);
    expect(result.references).toMatchObject({ cited: 6, found: 2 });
    expect(result.references.notFound?.map(({ number, outcome }) => [number, outcome])).toEqual([
      ["0003", "absent"],
      ["0004", "absent"],
      ["0005", "over_limit"],
      ["0006", "over_limit"],
    ]);
    expect(calls).toHaveLength(4);
    expect(result.warnings.join(" ")).toContain("Seules les 4 premières");
  });
});

describe("référence citée, non retrouvée : la parcelle de l'adresse ne la remplace pas", () => {
  const ADDRESS = { address: "10 rue Exemple", postalCode: "02100", city: "Saint-Quentin" };
  const POINT = {
    coordinates: { longitude: 3.285, latitude: 49.845 },
    locationPrecision: "parcel",
  };
  const geocoded = collection([
    {
      type: "Feature",
      geometry: { type: "Point", coordinates: [3.287, 49.85] },
      properties: {
        label: "10 rue Exemple, 02100 Saint-Quentin",
        score: 0.95,
        type: "housenumber",
        housenumber: "10",
        street: "Rue Exemple",
        city: "Saint-Quentin",
        postcode: "02100",
        citycode: "02691",
      },
    },
  ]);
  async function plan(
    codeInsee: string | null,
    { geocoder, cadastre }: { geocoder: () => Response; cadastre: () => Response },
    outcome: LandReferenceNotFound["outcome"],
  ) {
    const { fetcher, calls } = fetcherFor((url) =>
      url.hostname === "data.geopf.fr"
        ? geocoder()
        : url.searchParams.has("geom")
          ? response(collection([parcel("02691000CT0190", "0190")]))
          : cadastre(),
    );
    const result = await fetchLandPlanning(
      {
        ...ADDRESS,
        ...POINT,
        codeInsee,
        references: [{ codeInsee, section: "ab", number: "12", source: "listing" }],
      },
      { fetcher, now: NOW },
    );
    expect(result.parcels).toEqual([]);
    expect(result.references).toEqual({
      cited: 1,
      found: 0,
      notFound: [{ section: "AB", number: "0012", source: "listing", outcome }],
    });
    expect(calls.some((url) => url.includes("geom="))).toBe(false);
    return Object.fromEntries(result.checks.map((check) => [check.key, check]));
  }
  const empty = () => response(collection([]));
  const down = () => response({}, 503);

  it("absente du cadastre", async () => {
    const checks = await plan(
      null,
      { geocoder: () => response(geocoded), cadastre: empty },
      "absent",
    );
    expect(checks["cadastre.parcels"]).toMatchObject({ status: "empty" });
    expect(checks["cadastre.parcels"].retriable).toBeUndefined();
  });

  it("cadastre en panne : à refaire", async () => {
    const checks = await plan(
      null,
      { geocoder: () => response(geocoded), cadastre: down },
      "unavailable",
    );
    expect(checks["cadastre.parcels"]).toMatchObject({ status: "unavailable", retriable: true });
  });

  it("commune inconnue : non cherchée, et à refaire si le géocodage est en panne", async () => {
    const unknown = await plan(null, { geocoder: empty, cadastre: empty }, "not_searched");
    expect(unknown["cadastre.parcels"].status).toBe("not_checked");
    expect(unknown["geocode.address"].status).toBe("empty");
    const outage = await plan(null, { geocoder: down, cadastre: empty }, "address_unavailable");
    expect(outage["geocode.address"]).toMatchObject({ status: "unavailable", retriable: true });
    const refused = await plan(
      null,
      { geocoder: () => response({}, 400), cadastre: empty },
      "not_searched",
    );
    expect(refused["geocode.address"].status).toBe("unavailable");
    expect(refused["geocode.address"].retriable).toBeUndefined();
  });

  it("commune enregistrée contredite par l'adresse : non cherchée", async () => {
    const checks = await plan(
      "99999",
      { geocoder: () => response(geocoded), cadastre: empty },
      "not_searched",
    );
    expect(checks["cadastre.parcels"].status).toBe("not_checked");
  });

  it("référence enregistrée d'une autre commune : non cherchée, même si l'adresse donne une parcelle", async () => {
    const { fetcher, calls } = fetcherFor((url) => {
      if (url.hostname === "data.geopf.fr") return response(geocoded);
      if (url.pathname !== "/api/cadastre/parcelle") return response(collection([]));
      return response(collection([parcel("02691000AB0012", "0012")]));
    });
    const result = await fetchLandPlanning(
      {
        ...ADDRESS,
        references: [{ codeInsee: "99999", section: "ZA", number: "92", source: "stored" }],
      },
      { fetcher, now: NOW },
    );
    expect(calls.filter((url) => url.includes("/cadastre/parcelle"))).toHaveLength(1);
    expect(result.locationStatus).toBe("point_candidate");
    expect(result.references).toEqual({
      cited: 1,
      found: 0,
      notFound: [{ section: "ZA", number: "0092", source: "stored", outcome: "not_searched" }],
    });
  });
});

it("commune sans document d'urbanisme : une absence, pas une panne", async () => {
  const input = {
    references: [{ codeInsee: "02691", section: "CT", number: "190", source: "listing" as const }],
  };
  const statuses = async (documents: () => Response) => {
    const { fetcher } = fetcherFor((url) =>
      url.pathname === "/api/cadastre/parcelle"
        ? completeOfficialFixture(url)
        : url.pathname === "/api/gpu/document"
          ? documents()
          : response(collection([])),
    );
    const { checks } = await fetchLandPlanning(input, { fetcher, now: NOW });
    return checks
      .filter(({ key }) => key === "gpu.procedure" || key === "gpu.oap")
      .map(({ status }) => status);
  };
  expect(await statuses(() => response(collection([])))).toEqual(["empty", "empty"]);
  expect(await statuses(() => response({}, 503))).toEqual(["unavailable", "unavailable"]);
});

it("attend la cadence avant chaque appel, sans user de son délai, et ne suit aucune redirection", async () => {
  const inits: Array<RequestInit | undefined> = [];
  let paced = 0;
  const { checks } = await fetchLandPlanning(
    { references: [{ codeInsee: "02691", section: "CT", number: "190", source: "listing" }] },
    {
      fetcher: async (input, init) => {
        inits.push(init);
        return completeOfficialFixture(new URL(String(input)));
      },
      timeoutMs: 250,
      pace: async () => {
        paced += 1;
        if (paced === 1) await new Promise((resolve) => setTimeout(resolve, 300));
      },
      now: NOW,
    },
  );
  expect(checks.every((check) => check.status !== "unavailable")).toBe(true);
  expect(paced).toBe(inits.length);
  expect(inits.every((init) => init?.redirect === "error")).toBe(true);
});

describe("land planning query helpers", () => {
  it("does not repeat the postcode and the city already in the address", () => {
    expect(
      geocodeQuery({
        address: "La Grenière, 33570 Lussac, France",
        postalCode: "33570",
        city: "Lussac",
      }),
    ).toBe("La Grenière, 33570 Lussac");
    expect(
      geocodeQuery({ address: "10 rue Exemple", postalCode: "02100", city: "Saint-Quentin" }),
    ).toBe("10 rue Exemple, 02100, Saint-Quentin");
  });

  it("files Paris, Lyon and Marseille parcels under the city and its arrondissement", () => {
    expect(cadastreCommune("75118")).toEqual({ code_insee: "75056", code_arr: "118" });
    expect(cadastreCommune("69383")).toEqual({ code_insee: "69123", code_arr: "383" });
    expect(cadastreCommune("13208")).toEqual({ code_insee: "13055", code_arr: "208" });
    expect(cadastreCommune("21238")).toEqual({ code_insee: "21238" });
  });
});

describe("collecte officielle coupée", () => {
  it.each([
    [1, "Limite de 1 page atteinte."],
    [2, "Limite de 2 pages atteinte."],
  ])("%i page : %s", async (maxPages, message) => {
    const { fetcher } = fetcherFor(async (url) => {
      const answer = completeOfficialFixture(url);
      if (!url.pathname.endsWith("/zone-urba")) return answer;
      return response({ ...((await answer.json()) as object), numberMatched: 50 });
    });
    const result = await fetchLandPlanning(
      { references: [{ codeInsee: "02691", section: "CT", number: "190", source: "document" }] },
      { fetcher, now: NOW, maxPages },
    );
    expect(result.checks.map((check) => check.message)).toContain(message);
  });
});
