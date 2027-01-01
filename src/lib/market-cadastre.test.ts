import { afterEach, describe, expect, it, vi } from "vitest";
import { cadastreSurfaceFromPayload, isOnlyParcelOfCommune } from "@/lib/market-cadastre";

describe("market cadastre fallback", () => {
  it("extracts the smallest intersecting official parcel surface", () => {
    expect(
      cadastreSurfaceFromPayload({
        features: [
          { properties: { idu: "large", contenance: 2035 } },
          { properties: { idu: "small", contenance: "480" } },
        ],
      }),
    ).toMatchObject({ surfaceM2: 480, parcelId: "small" });
  });

  it("rejects malformed or empty parcel responses", () => {
    expect(cadastreSurfaceFromPayload({ features: [] })).toBeNull();
    expect(
      cadastreSurfaceFromPayload({ features: [{ properties: { contenance: 0 } }] }),
    ).toBeNull();
  });

  it("caps oversized upstream feature collections before normalization", () => {
    const features = Array.from({ length: 20 }, (_, index) => ({
      properties: { idu: `parcel-${index}`, contenance: 1_000 + index },
    }));
    features.push({ properties: { idu: "out-of-budget", contenance: 1 } });

    expect(cadastreSurfaceFromPayload({ features })).toMatchObject({
      parcelId: "parcel-0",
      surfaceM2: 1_000,
    });
  });
});

describe("isOnlyParcelOfCommune", () => {
  afterEach(() => vi.unstubAllGlobals());
  const stub = (respond: () => Response) => {
    const fetcher = vi.fn(async (_url: URL) => respond());
    vi.stubGlobal("fetch", fetcher);
    return fetcher;
  };
  const features = (...ids: string[]) =>
    Response.json({ features: ids.map((idu) => ({ properties: { idu } })) });

  it("vrai si le cadastre ne rend que cette parcelle, demandée sans préfixe", async () => {
    const fetcher = stub(() => features("75104000AE0003"));
    expect(await isOnlyParcelOfCommune("75104000AE0003")).toBe(true);
    expect(Object.fromEntries(fetcher.mock.calls[0]![0].searchParams)).toEqual({
      code_insee: "75056",
      code_arr: "104",
      section: "AE",
      numero: "0003",
      source_ign: "PCI",
      _limit: "2",
    });
  });

  it.each([
    ["deux parcelles", "31555829AN0112", () => features("31555829AN0112", "31555844AN0112")],
    ["une autre parcelle", "31555829AN0113", () => features("31555844AN0113")],
    ["aucune parcelle", "31555829AN0114", () => features()],
    ["service en panne", "31555829AN0115", () => new Response(null, { status: 503 })],
    ["réponse illisible", "31555829AN0116", () => Response.json({})],
  ])("faux : %s", async (_, id, respond) => {
    stub(respond);
    expect(await isOnlyParcelOfCommune(id)).toBe(false);
  });
});
