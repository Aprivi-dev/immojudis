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

it("photo : l'image et son année, `null` sans photo, sinon l'erreur", async () => {
  mocks.fetch.mockResolvedValueOnce(new Response("x", { headers: { "x-photo-year": "1953" } }));
  expect(await fetchSaleLandPhoto("vente", "1950")).toMatchObject({ year: 1953 });
  expect(mocks.fetch).toHaveBeenCalledWith("/api/v1/sales/vente/land-photo?period=1950");
  mocks.fetch.mockResolvedValueOnce(new Response("x"));
  expect(await fetchSaleLandPhoto("vente", "1950")).toMatchObject({ year: null });
  mocks.fetch.mockResolvedValueOnce(new Response("", { status: 404 }));
  expect(await fetchSaleLandPhoto("vente", "1950")).toBeNull();
  mocks.fetch.mockResolvedValueOnce(Response.json({ error: "panne" }, { status: 503 }));
  await expect(fetchSaleLandPhoto("vente", "1950")).rejects.toThrow("panne");
});
