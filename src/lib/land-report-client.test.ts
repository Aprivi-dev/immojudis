import { beforeEach, expect, it, vi } from "vitest";
import { fetchSaleLandDossier, fetchSaleLandReport } from "./land-report-client";

const mocks = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("./client-api-core", () => ({ apiRequest: mocks.request, apiDownload: vi.fn() }));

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
