import { beforeEach, expect, it, vi } from "vitest";
import {
  fetchSaleLandDossier,
  fetchSaleLandPhoto,
  fetchSaleLandReport,
} from "./land-report-client";

const mocks = vi.hoisted(() => ({ request: vi.fn(), fetch: vi.fn() }));
vi.mock("./client-api-core", async (original) => ({
  ...(await original<typeof import("./client-api-core")>()),
  apiRequest: mocks.request,
  apiFetch: mocks.fetch,
}));

beforeEach(() => vi.resetAllMocks());

it("bloc et dossier ouverts ensemble : une seule lecture, et une nouvelle après sa fin", async () => {
  mocks.request.mockImplementation(async () => ({ report: "dossier", summary: "résumé" }));
  const [dossier, report] = await Promise.all([
    fetchSaleLandDossier("vente"),
    fetchSaleLandReport("vente"),
  ]);
  expect(dossier.summary).toBe("résumé");
  expect(report).toBe("dossier");
  expect(mocks.request).toHaveBeenCalledTimes(1);
  await fetchSaleLandReport("vente");
  expect(mocks.request).toHaveBeenCalledTimes(2);
});

it("une actualisation ne se confond pas avec une lecture, et un échec n'est pas gardé", async () => {
  mocks.request.mockRejectedValue(new Error("panne"));
  await Promise.allSettled([fetchSaleLandDossier("vente"), fetchSaleLandDossier("vente", true)]);
  expect(mocks.request).toHaveBeenCalledTimes(2);
  await expect(fetchSaleLandDossier("vente")).rejects.toThrow("panne");
  expect(mocks.request).toHaveBeenCalledTimes(3);
});

it("photo absente à cette date : rien, sans erreur ; une panne reste une erreur", async () => {
  const headers = { "x-photo-year": "1953", "x-photo-frame": "1.5,2,3,4" };
  mocks.fetch.mockResolvedValueOnce(new Response("image", { headers }));
  const photo = await fetchSaleLandPhoto("vente", "1950");
  expect(photo).toMatchObject({ year: 1953, bbox: [1.5, 2, 3, 4] });
  expect(await photo!.blob.text()).toBe("image");
  expect(mocks.fetch).toHaveBeenCalledWith("/api/v1/sales/vente/land-photo?period=1950");
  mocks.fetch.mockResolvedValueOnce(Response.json({ error: "Aucune photo." }, { status: 404 }));
  expect(await fetchSaleLandPhoto("vente", "1950")).toBeNull();
  mocks.fetch.mockResolvedValueOnce(Response.json({ error: "Panne." }, { status: 503 }));
  await expect(fetchSaleLandPhoto("vente", "1950")).rejects.toThrow("Panne.");
});

it.each([undefined, "", "0", "inconnue", "1953-07"])(
  "année illisible (%s) : aucune",
  async (year) => {
    const headers: HeadersInit = year === undefined ? {} : { "x-photo-year": year };
    mocks.fetch.mockResolvedValueOnce(new Response("image", { headers }));
    expect((await fetchSaleLandPhoto("vente", "1950"))!.year).toBeNull();
  },
);
