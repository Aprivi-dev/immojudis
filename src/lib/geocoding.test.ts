import { afterEach, describe, expect, it, vi } from "vitest";
import { geocodeAddress, geocodeAdministrativeArea } from "./geocoding";

vi.mock("@/lib/mapbox", () => ({ getMapboxAccessToken: () => "public-test-token" }));
afterEach(() => vi.unstubAllGlobals());
it("geocodes administrative areas without confusing them with streets", async () => {
  const fetchMock = vi.fn().mockResolvedValue({
    ok: true,
    json: async () => ({
      features: [{ geometry: { coordinates: [-0.6, 44.8] }, properties: { name: "Gironde" } }],
    }),
  });
  vi.stubGlobal("fetch", fetchMock);
  expect(await geocodeAdministrativeArea("Gironde")).toMatchObject({ lat: 44.8, lng: -0.6 });
  const url = new URL(fetchMock.mock.calls[0][0]);
  expect(url.searchParams.get("types")).toBe("region,district");
  expect(url.searchParams.get("q")).toBe("Gironde");
});

describe("geocodeAddress", () => {
  const answer = (features: unknown[]) => ({ ok: true, json: async () => ({ features }) });
  const place = (coordinates: number[], properties: object) => ({
    geometry: { coordinates },
    properties,
  });

  it("trouve un lieu d'outre-mer", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(answer([place([-61.07, 14.6], { name: "Fort-de-France" })]));
    vi.stubGlobal("fetch", fetchMock);
    expect(await geocodeAddress("Fort-de-France")).toMatchObject({ lat: 14.6, lng: -61.07 });
    const params = new URL(fetchMock.mock.calls[0][0]).searchParams;
    expect(params.get("country")?.split(",")).toEqual(
      expect.arrayContaining(["fr", "gp", "mq", "gf", "re", "yt"]),
    );
    expect(params.has("bbox")).toBe(false);
  });

  it("écarte un point hors de France et une réponse trop incertaine du géocodeur de repli", async () => {
    const fallback = (score?: number) =>
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string) =>
          url.includes("mapbox")
            ? answer([place([-73.5, 45.5], { name: "Montréal" })])
            : answer([place([-0.58, 44.84], { label: "Bordeaux", score })]),
        ),
      );
    fallback(0.95);
    expect(await geocodeAddress("Bordeaux")).toEqual({ lat: 44.84, lng: -0.58, label: "Bordeaux" });
    for (const score of [0.3, undefined]) {
      fallback(score);
      expect(await geocodeAddress("zzzz")).toBeNull();
    }
  });
});
