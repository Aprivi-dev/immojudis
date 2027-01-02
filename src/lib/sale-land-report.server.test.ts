import { beforeEach, describe, expect, it, vi } from "vitest";
import { NotFoundError, RateLimitError } from "@/lib/api-errors";
import { LAND_BUILDINGS_VERSION } from "@/lib/land-planning/buildings";
import { LAND_REPORT_VERSION } from "@/lib/land-report";
import { compactLandReport } from "@/lib/land-report-compact";
import type { LandReportContext } from "@/lib/land-report-store.server";
import { buildLandSummary } from "@/lib/land-report-summary";
import { landCheck, landReport, PARCEL } from "@/test/land-report-fixtures";

const store = vi.hoisted(() => ({
  emptyLandReport: vi.fn(),
  readLandReportContext: vi.fn(),
  readStoredLandReport: vi.fn(),
  readStoredLandSummary: vi.fn(),
  updateLandSummary: vi.fn(),
  upsertLandReport: vi.fn(),
}));
const build = vi.hoisted(() => vi.fn());
const readBuildings = vi.hoisted(() => vi.fn());
vi.mock("@/lib/land-planning/buildings-source", () => ({ fetchLandBuildings: readBuildings }));
vi.mock("@/lib/land-report-store.server", () => ({
  ...store,
  LandReportStoreError: class LandReportStoreError extends Error {},
}));
vi.mock("@/lib/land-report", async (original) => ({
  ...(await original<typeof import("@/lib/land-report")>()),
  buildLandReportOnce: build,
}));
import { LandReportStoreError } from "@/lib/land-report-store.server";
import { landReportToKeep, openLandReport, readLandSummary } from "./sale-land-report.server";

const NOW = new Date("2027-01-10T12:00:00.000Z");
const SALE = "11111111-1111-4111-8111-111111111111";
const OUTAGE = { status: "unavailable", retriable: true } as const;

const context: LandReportContext = {
  withheld: false,
  saleUpdatedAt: "2027-01-09T08:00:00Z",
  input: { address: "1 place de la Mairie" },
  inputKey: "a".repeat(32),
  summary: {
    propertyFamily: "house",
    landSurfaceM2: 640,
    yearBuilt: null,
    listingZone: null,
    venue: "court",
    asbestosRaised: false,
    closed: false,
  },
  summaryKey: "b".repeat(32),
  document: null,
};
const closed = { ...context, summary: { ...context.summary, closed: true } };
const report = landReport();
const summary = buildLandSummary(report, context.summary);
const stored = {
  inputKey: context.inputKey,
  reportVersion: LAND_REPORT_VERSION as string,
  summaryKey: context.summaryKey as string | null,
  planningOk: true,
  computedAt: "2027-01-01T00:00:00.000Z",
  attemptedAt: "2027-01-01T00:00:00.000Z",
  failureCount: 0,
  lastFailure: null,
};
const kept = { ...stored, report: compactLandReport(report) };
const spendQuota = vi.fn();
const open = (refresh = false) => openLandReport(SALE, { refresh, spendQuota });

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers({ now: NOW });
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  store.readLandReportContext.mockResolvedValue(context);
  store.readStoredLandReport.mockResolvedValue(kept);
  store.readStoredLandSummary.mockResolvedValue({ ...stored, summary });
  build.mockResolvedValue(report);
  readBuildings.mockResolvedValue({ buildings: null, isOutage: true });
});

describe("ouverture du dossier", () => {
  it("rend le dossier gardé sans lire les sources ni compter dans le quota", async () => {
    const opened = await open();
    expect(opened.report.planning.parcels).toEqual(report.planning.parcels);
    expect(opened.report.projects.length).toBeGreaterThan(0);
    expect(opened.summary).toEqual(summary);
    expect(build).not.toHaveBeenCalled();
    expect(spendQuota).not.toHaveBeenCalled();
    expect(store.upsertLandReport).not.toHaveBeenCalled();
  });

  it.each([
    ["rien n'est gardé", null],
    ["l'adresse a changé", { ...kept, inputKey: "c".repeat(32) }],
    ["le dossier est d'une autre version", { ...kept, reportVersion: "land-report-v0" }],
    ["l'urbanisme manquait il y a plus d'une heure", { ...kept, planningOk: false }],
  ])("lit les sources quand %s, puis garde le dossier", async (_why, row) => {
    store.readStoredLandReport.mockResolvedValue(row);
    await open();
    expect(spendQuota).toHaveBeenCalledOnce();
    expect(spendQuota.mock.invocationCallOrder[0]).toBeLessThan(build.mock.invocationCallOrder[0]);
    expect(store.upsertLandReport).toHaveBeenCalledWith(
      expect.objectContaining({
        sale_id: SALE,
        input_key: context.inputKey,
        planning_ok: true,
        risks_ok: true,
        failure_count: 0,
        next_check_at: "2027-01-31T00:00:00.000Z",
      }),
    );
  });

  it("ne relit pas l'urbanisme en panne moins d'une heure après, ni pour une vente passée", async () => {
    const incomplete = { ...kept, planningOk: false };
    store.readStoredLandReport.mockResolvedValue({
      ...incomplete,
      attemptedAt: "2027-01-10T11:30:00.000Z",
    });
    await open();
    store.readStoredLandReport.mockResolvedValue(incomplete);
    store.readLandReportContext.mockResolvedValue(closed);
    await open();
    expect(build).not.toHaveBeenCalled();
  });

  it("« Actualiser » relit toujours les sources et compte dans le quota", async () => {
    await open(true);
    expect(spendQuota).toHaveBeenCalledOnce();
    expect(build).toHaveBeenCalledWith(context.input);
  });

  it("ne lit aucune source quand le quota est épuisé", async () => {
    spendQuota.mockRejectedValue(new RateLimitError());
    await expect(open(true)).rejects.toThrow(RateLimitError);
    expect(build).not.toHaveBeenCalled();
  });

  it("rend le dossier calculé même si la table ne répond pas", async () => {
    store.readStoredLandReport.mockRejectedValue(new LandReportStoreError("read", null));
    expect((await open()).summary).toEqual(summary);
    // Écrire sans avoir relu la ligne pourrait effacer un dossier meilleur.
    expect(store.upsertLandReport).not.toHaveBeenCalled();
  });

  it("fusionne avec la ligne relue après le calcul", async () => {
    store.readStoredLandReport.mockResolvedValueOnce(null).mockResolvedValueOnce(kept);
    build.mockResolvedValue(landReport({ risks: { checks: [landCheck("risks", OUTAGE)] } }));
    expect((await open()).report.risks).toEqual(report.risks);
    expect(store.upsertLandReport.mock.calls[0][0]).toMatchObject({ risks_ok: true });
  });

  it("vente introuvable", async () => {
    store.readLandReportContext.mockResolvedValue(null);
    await expect(open()).rejects.toThrow(NotFoundError);
  });
});

describe("résumé", () => {
  it("rend celui qui est gardé, sans charger le dossier", async () => {
    expect(await readLandSummary(SALE)).toEqual({ status: "ready", summary });
    expect(store.readStoredLandReport).not.toHaveBeenCalled();
  });

  it("le refait depuis le dossier gardé quand l'annonce a changé", async () => {
    const changed = { ...context, summaryKey: "d".repeat(32) };
    store.readLandReportContext.mockResolvedValue(changed);
    expect(await readLandSummary(SALE)).toEqual({ status: "ready", summary });
    expect(store.updateLandSummary).toHaveBeenCalledWith(
      SALE,
      changed,
      summary,
      expect.objectContaining({ attemptedAt: expect.any(String) }),
    );
    expect(build).not.toHaveBeenCalled();
  });

  it("dit ce qui manque sans jamais lire les sources : à calculer, ou absent pour une vente passée", async () => {
    store.readStoredLandSummary.mockResolvedValue(null);
    expect(await readLandSummary(SALE)).toEqual({ status: "pending" });
    store.readLandReportContext.mockResolvedValue(closed);
    expect(await readLandSummary(SALE)).toEqual({ status: "absent", reason: "closed" });
    expect(build).not.toHaveBeenCalled();
  });
});

describe("vente exclue", () => {
  const withheld = { ...context, withheld: true };

  it("dossier refusé avant tout appel et tout quota, et vidé", async () => {
    store.readLandReportContext.mockResolvedValue(withheld);
    const failure = await open(true).catch((error: Error) => error);
    expect(failure).toBeInstanceOf(NotFoundError);
    expect((failure as Error).message).toBe(
      "Le dossier du terrain n’est pas affiché pour cette vente.",
    );
    expect(store.emptyLandReport).toHaveBeenCalledWith(SALE, NOW);
    expect(spendQuota).not.toHaveBeenCalled();
    expect(build).not.toHaveBeenCalled();
    expect(store.upsertLandReport).not.toHaveBeenCalled();
  });

  it("résumé absent, même prêt, avec son motif", async () => {
    store.readLandReportContext.mockResolvedValue(withheld);
    expect(await readLandSummary(SALE)).toEqual({ status: "absent", reason: "withheld" });
    expect(store.emptyLandReport).toHaveBeenCalledWith(SALE, NOW);
  });

  it("exclusions illisibles : rien n'est montré ni écrit", async () => {
    store.readLandReportContext.mockRejectedValue(
      new LandReportStoreError("exclusions read", null),
    );
    await expect(open()).rejects.toThrow(LandReportStoreError);
    await expect(readLandSummary(SALE)).rejects.toThrow(LandReportStoreError);
    expect(store.emptyLandReport).not.toHaveBeenCalled();
    expect(store.upsertLandReport).not.toHaveBeenCalled();
  });
});

describe("ce qui est gardé après une lecture", () => {
  const keep = (built: typeof report, row: Parameters<typeof landReportToKeep>[0]["stored"]) =>
    landReportToKeep({ context, stored: row, built, now: NOW });

  it("risques en panne : l'urbanisme est gardé et la reprise s'espace", () => {
    const built = landReport({ risks: { checks: [landCheck("risks", OUTAGE)] } });
    expect(keep(built, null).row).toMatchObject({
      planning_ok: true,
      risks_ok: false,
      failure_count: 1,
      last_failure: "risks_unavailable",
      next_check_at: "2027-01-11T12:00:00.000Z",
    });
    expect(keep(built, { ...kept, failureCount: 1 }).row).toMatchObject({
      // Les risques d'avant, lus au même endroit, restent.
      risks_ok: true,
      failure_count: 2,
      next_check_at: "2027-01-12T12:00:00.000Z",
    });
  });

  it("la date de la vente est celle lue avec elle, pas l'heure de l'écriture", () => {
    expect(keep(report, null).row.sale_read_at).toBe(context.saleUpdatedAt);
  });

  it("erreur définitive : l'urbanisme compte comme lu, et la relecture attend trente jours", () => {
    const built = landReport({
      generatedAt: NOW.toISOString(),
      planning: {
        checks: [landCheck("gpu.assiette-sup-s", { status: "unavailable", httpStatus: 404 })],
      },
    });
    // Même quand l'ancien dossier, plus vieux, a fourni cette couche.
    const before = landReport({ planning: { checks: [landCheck("gpu.assiette-sup-s")] } });
    for (const row of [null, { ...kept, report: compactLandReport(before) }]) {
      expect(keep(built, row).row).toMatchObject({
        planning_ok: true,
        last_failure: null,
        next_check_at: "2027-02-09T12:00:00.000Z",
      });
    }
  });

  it("repart de zéro quand l'adresse a changé : rien de l'ancien dossier n'est repris", () => {
    const built = landReport({
      planning: { parcels: [], checks: [landCheck("cadastre.parcels", OUTAGE)] },
    });
    const elsewhere = keep(built, { ...kept, inputKey: "c".repeat(32), failureCount: 3 });
    expect(elsewhere.report.planning.parcels).toEqual([]);
    expect(elsewhere.row).toMatchObject({ failure_count: 1, last_failure: "planning_unavailable" });
  });

  it("dossier trop lourd : montré, pas gardé, et l'ancien de la même adresse reste", () => {
    const ring = Array.from({ length: 80_000 }, (_, index) => [3 + index / 1e7, 49 + index / 1e7]);
    const heavy = landReport({
      planning: {
        parcels: [{ ...PARCEL, geometry: { type: "Polygon", coordinates: [[...ring, ring[0]]] } }],
      },
    });
    expect(keep(heavy, null).report).toBe(heavy);
    expect(keep(heavy, null).row).toMatchObject({ report: null, last_failure: "too_large" });
    expect(keep(heavy, kept).row).not.toHaveProperty("report");
  });
});

describe("bâtiments d'un dossier calculé", () => {
  it("lus pour une parcelle retenue, et gardés avec le dossier", async () => {
    const buildings = {
      version: LAND_BUILDINGS_VERSION,
      parcelIds: [PARCEL.id],
      total: 0,
      items: [],
    };
    readBuildings.mockResolvedValue({ buildings, isOutage: false });
    expect((await open(true)).report.buildings).toEqual(buildings);
    expect(store.upsertLandReport.mock.calls[0][0].report.buildings).toEqual(buildings);
  });

  it.each([
    ["parcelle non retenue", landReport({ planning: { parcels: [] } }), context],
    ["vente passée", report, closed],
  ])("pas lus : %s", async (_name, built, value) => {
    store.readLandReportContext.mockResolvedValue(value);
    build.mockResolvedValue(built);
    await open(true);
    expect(readBuildings).not.toHaveBeenCalled();
  });
});
