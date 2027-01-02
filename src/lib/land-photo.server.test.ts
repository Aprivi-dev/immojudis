import sharp, { type Color } from "sharp";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { rectangle } from "@/test/land-report-fixtures";
import { landPhotoFrame } from "./land-photo";
import { fetchLandPhoto } from "./land-photo.server";

const PARCELS = [rectangle(3, 49, 3.001, 49.001)];
const SIZE = { width: 720, height: 540 };
const plain = (background: Color, channels: 3 | 4 = 3) =>
  sharp({ create: { ...SIZE, channels, background } })
    .png()
    .toBuffer();
const photo = () =>
  sharp({
    create: {
      ...SIZE,
      channels: 3,
      background: "gray",
      noise: { type: "gaussian", mean: 128, sigma: 30 },
    },
  })
    .png()
    .toBuffer();
const image = (bytes: Uint8Array) =>
  new Response(new Uint8Array(bytes), { headers: { "content-type": "image/png" } });
const dates = (...years: unknown[]) =>
  Response.json({ features: years.map((pva) => ({ properties: { pva } })) });

const wms = vi.fn<() => Promise<Response>>();
const wfs = vi.fn<() => Promise<Response>>();
const urls: URL[] = [];
const fetcher = (async (url: string | URL) => {
  urls.push(new URL(url));
  return String(url).includes("/wms-r/") ? wms() : wfs();
}) as unknown as typeof fetch;
const read = (period: "1950" | "2000" | "recent" = "recent") =>
  fetchLandPhoto(PARCELS, period, fetcher);

beforeEach(async () => {
  urls.length = 0;
  const bytes = await photo();
  wms.mockImplementation(async () => image(bytes));
  wfs.mockImplementation(async () => dates(2024));
});

describe("photo aérienne", () => {
  it("rend une image WebP à la taille du cadre, et son année", async () => {
    const result = await read();
    expect(await sharp(result!.image).metadata()).toMatchObject({ format: "webp", ...SIZE });
    expect(result!.year).toBe(2024);
    expect(result!.bbox).toEqual(landPhotoFrame(PARCELS)!.bbox);
  });

  it("demande le PNG pour 1950, et un style vide", async () => {
    wfs.mockImplementation(async () =>
      Response.json({ features: [{ properties: { begin_date: "1953-08-31Z" } }] }),
    );
    expect((await read("1950"))!.year).toBe(1953);
    const { searchParams } = urls.find(({ pathname }) => pathname.includes("wms"))!;
    expect(searchParams.get("FORMAT")).toBe("image/png");
    expect(searchParams.get("STYLES")).toBe("");
  });

  it("image transparente ou d'une seule couleur : pas de photo", async () => {
    for (const bytes of [await plain({ r: 9, g: 9, b: 9, alpha: 0 }, 4), await plain("white")]) {
      wms.mockImplementation(async () => image(bytes));
      expect(await read()).toBeNull();
    }
  });

  it("sans parcelle : aucun appel", async () => {
    expect(await fetchLandPhoto([], "recent", fetcher)).toBeNull();
    expect(urls).toEqual([]);
  });

  it.each([
    ["panne", async () => new Response("", { status: 500 })],
    [
      "erreur rendue en XML",
      async () => new Response("<e/>", { headers: { "content-type": "text/xml" } }),
    ],
    ["image illisible", async () => image(new Uint8Array([1, 2, 3]))],
    [
      "SVG annoncé PNG",
      async () =>
        image(
          Buffer.from(
            '<svg xmlns="http://www.w3.org/2000/svg" width="720" height="540"><rect width="360" height="540"/></svg>',
          ),
        ),
    ],
    ["trop lourde", async () => image(new Uint8Array(5 * 1024 * 1024))],
    ["réseau coupé", async () => Promise.reject(new Error("https://data.geopf.fr/?BBOX=1"))],
  ])("%s : 503, sans rien du cadre", async (_name, respond) => {
    wms.mockImplementation(respond);
    const error = await read().catch((cause: unknown) => cause);
    expect(error).toMatchObject({ status: 503 });
    expect(`${error} ${(error as Error).cause}`).not.toMatch(/BBOX|http/);
  });

  it.each([
    ["service des dates en panne", async () => new Response("", { status: 500 })],
    ["deux clichés d'années différentes", async () => dates(2003, 2005)],
    ["année illisible", async () => dates("inconnue")],
    ["aucune date", async () => dates()],
  ])("%s : la photo, sans année", async (_name, respond) => {
    wfs.mockImplementation(respond);
    expect(await read()).toMatchObject({ year: null, image: expect.any(Uint8Array) });
  });
});
