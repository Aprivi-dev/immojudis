import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LAND_BUILDINGS_VERSION } from "@/lib/land-planning/buildings";
import { LAND_REPORT_VERSION } from "@/lib/land-report";
import { compactLandReport } from "@/lib/land-report-compact";
import type { LandReportContext, LandReportSchedule } from "@/lib/land-report-store.server";
import { landCheck, landReport, PARCEL } from "@/test/land-report-fixtures";

const store = vi.hoisted(() => ({
  emptyLandReport: vi.fn(),
  postponeLandReport: vi.fn(),
  readStoredLandState: vi.fn(),
  readWithheldSaleIds: vi.fn(),
  markLandSaleRead: vi.fn(),
  readAwaitedSaleIds: vi.fn(),
  readLandReportContext: vi.fn(),
  readLandReportSchedules: vi.fn(),
  readSaleIdsWithoutBuildings: vi.fn(),
  readStoredLandReport: vi.fn(),
  readUpcomingLandSales: vi.fn(),
  updateLandSummary: vi.fn(),
  upsertLandReport: vi.fn(),
}));
const lease = vi.hoisted(() => ({ claimCronLease: vi.fn(), releaseCronLease: vi.fn() }));
const build = vi.hoisted(() => vi.fn());
const readBuildings = vi.hoisted(() => vi.fn());
vi.mock("@/lib/land-planning/buildings-source", () => ({ fetchLandBuildings: readBuildings }));
const visible = vi.hoisted(() => vi.fn());
vi.mock("@/lib/land-report-store.server", () => ({
  ...store,
  LandReportStoreError: class LandReportStoreError extends Error {
    code = "23514";
  },
}));
vi.mock("@/lib/cron-lease.server", () => lease);
vi.mock("@/lib/land-report", async (original) => ({
  ...(await original<typeof import("@/lib/land-report")>()),
  buildLandReport: build,
}));
vi.mock("@/lib/sale-publication-guard", () => ({
  assertSalePublicationVisible: visible,
  SalePublicationUnavailableError: class SalePublicationUnavailableError extends Error {},
}));
import { LandReportStoreError } from "@/lib/land-report-store.server";
import { SalePublicationUnavailableError } from "@/lib/sale-publication-guard";
import {
  DAILY_REPORTS,
  pickLandReportSales,
  runSaleLandReportBatch,
} from "./sale-land-report-batch";

const NOW = new Date("2027-01-10T03:00:00.000Z");
const MINUTE = 60_000;
const ADDRESS = "1 place de la Mairie";
const OUTAGE = { status: "unavailable", retriable: true } as const;
const OUTAGE_ANSWER = { buildings: null, isOutage: true };
const RISKS_OUT = { checks: [landCheck("risks", OUTAGE)] };

const context: LandReportContext = {
  withheld: false,
  saleUpdatedAt: "2027-01-01T00:00:00Z",
  input: { address: ADDRESS },
  inputKey: "a".repeat(32),
  summary: {
    propertyFamily: "house",
    landSurfaceM2: null,
    yearBuilt: null,
    listingZone: null,
    venue: "court",
    asbestosRaised: false,
    closed: false,
  },
  summaryKey: "b".repeat(32),
  document: null,
};
const sale = (
  id: string,
  saleDate = "2027-03-01T00:00:00Z",
  updatedAt = "2027-01-01T00:00:00Z",
) => ({
  id,
  saleDate,
  updatedAt,
});
const schedule = (extra: Partial<LandReportSchedule> = {}): LandReportSchedule => ({
  emptied: false,
  postponed: false,
  reportVersion: LAND_REPORT_VERSION,
  attemptedAt: "2027-01-02T00:00:00Z",
  saleReadAt: "2027-01-02T00:00:00Z",
  nextCheckAt: "2027-02-01T00:00:00Z",
  failureCount: 0,
  ...extra,
});
const stored = (extra = {}) => ({
  inputKey: context.inputKey,
  reportVersion: LAND_REPORT_VERSION,
  summaryKey: context.summaryKey,
  planningOk: true,
  computedAt: "2027-01-01T00:00:00.000Z",
  attemptedAt: "2027-01-02T00:00:00Z",
  failureCount: 0,
  lastFailure: null,
  report: compactLandReport(landReport()),
  ...extra,
});

let clock: number;
const network = vi.fn();
const run = () =>
  runSaleLandReportBatch({
    now: () => new Date(clock),
    fetcher: network as unknown as typeof fetch,
    pace: async () => undefined,
  });
/** Réponse de Géorisques au point de contrôle. */
const control = (scenario: string | null) =>
  Response.json({
    results: 1,
    page: 1,
    total_pages: 1,
    data: scenario ? [{ scenario: { code: scenario, libelle: "" } }] : [],
  });

beforeEach(() => {
  vi.resetAllMocks();
  clock = NOW.getTime();
  lease.claimCronLease.mockResolvedValue({ kind: "held", token: "jeton" });
  store.readAwaitedSaleIds.mockResolvedValue(new Set());
  store.readLandReportSchedules.mockResolvedValue(new Map());
  store.readLandReportContext.mockResolvedValue(context);
  store.readStoredLandReport.mockResolvedValue(null);
  store.readSaleIdsWithoutBuildings.mockResolvedValue(new Set());
  readBuildings.mockResolvedValue(OUTAGE_ANSWER);
  store.readStoredLandState.mockImplementation((id: string) => store.readStoredLandReport(id));
  store.readUpcomingLandSales.mockResolvedValue([sale("1")]);
  store.readWithheldSaleIds.mockResolvedValue(new Set());
  build.mockResolvedValue(landReport());
  network.mockImplementation(async () => control("01For"));
});
afterEach(() => vi.unstubAllEnvs());

describe("ordre des ventes", () => {
  it("attendues, puis nouvelles ou modifiées, puis pannes, puis anciennes ; les autres attendent", () => {
    const due = "2027-01-09T00:00:00Z";
    const picked = pickLandReportSales(
      [
        sale("prete"),
        sale("ancienne"),
        sale("panne"),
        sale("nouvelle-tard", "2027-06-01T00:00:00Z"),
        sale("nouvelle-tot", "2027-01-20T00:00:00Z"),
        sale("modifiee", "2027-02-01T00:00:00Z", "2027-01-09T00:00:00Z"),
        sale("version", "2027-02-02T00:00:00Z"),
        sale("attendue-ancienne"),
      ],
      new Map([
        ["prete", schedule()],
        ["ancienne", schedule({ nextCheckAt: due })],
        ["panne", schedule({ nextCheckAt: due, failureCount: 2 })],
        ["modifiee", schedule()],
        ["version", schedule({ reportVersion: "land-report-v0" })],
        ["attendue-ancienne", schedule({ nextCheckAt: due })],
      ]),
      new Set(["attendue-ancienne", "prete"]),
      NOW,
    );
    expect(picked.map(({ id }) => id)).toEqual([
      "attendue-ancienne",
      "nouvelle-tot",
      "modifiee",
      "version",
      "nouvelle-tard",
      "panne",
      "ancienne",
    ]);
  });
});

describe("passe de préparation", () => {
  it("coupée : rien n'est lu, pas même le bail", async () => {
    vi.stubEnv("SALE_LAND_REPORTS_ENABLED", "false");
    expect(await run()).toMatchObject({ skipped: "off" });
    expect(lease.claimCronLease).not.toHaveBeenCalled();
  });

  it("une autre passe court : rien n'est lu", async () => {
    lease.claimCronLease.mockResolvedValue({ kind: "busy" });
    expect(await run()).toMatchObject({ skipped: "busy" });
    expect(store.readUpcomingLandSales).not.toHaveBeenCalled();
  });

  it("garde le dossier d'une vente et ne dit rien d'elle", async () => {
    const result = await run();
    expect(result).toMatchObject({ prepared: 1, complete: 1, stoppedBy: null, calls: 1 });
    expect(store.upsertLandReport).toHaveBeenCalledWith(
      expect.objectContaining({ sale_id: "1", planning_ok: true, risks_ok: true }),
    );
    expect(JSON.stringify(result)).not.toMatch(/Mairie|AB|http/);
    expect(lease.releaseCronLease).toHaveBeenCalledWith("sale-land-reports", "jeton");
  });

  it("vente modifiée dont l'entrée est la même : aucun appel, résumé refait s'il le faut", async () => {
    store.readUpcomingLandSales.mockResolvedValue([sale("1", undefined, "2027-01-09T00:00:00Z")]);
    store.readLandReportSchedules.mockResolvedValue(new Map([["1", schedule()]]));
    store.readStoredLandReport.mockResolvedValue(stored({ summaryKey: "d".repeat(32) }));
    expect(await run()).toMatchObject({ unchanged: 1, prepared: 0, calls: 0 });
    expect(store.updateLandSummary).toHaveBeenCalledWith(
      "1",
      context,
      expect.anything(),
      expect.objectContaining({ attemptedAt: expect.any(String) }),
    );
    expect(store.markLandSaleRead).toHaveBeenCalledWith("1", context);
  });

  it("s'arrête au plafond des 24 heures, dossiers ouverts par les comptes compris", async () => {
    const recent = Array.from(
      { length: DAILY_REPORTS - 1 },
      (_, index): [string, LandReportSchedule] => [
        `lue-${index}`,
        schedule({ attemptedAt: "2027-01-09T12:00:00Z" }),
      ],
    );
    store.readLandReportSchedules.mockResolvedValue(new Map(recent));
    store.readUpcomingLandSales.mockResolvedValue([sale("1"), sale("2")]);
    expect(await run()).toMatchObject({ prepared: 1, stoppedBy: "daily_limit" });
  });

  it("ne commence aucun dossier après 25 minutes", async () => {
    store.readUpcomingLandSales.mockResolvedValue([sale("1"), sale("2")]);
    build.mockImplementation(async () => {
      clock += 26 * MINUTE;
      return landReport();
    });
    expect(await run()).toMatchObject({ prepared: 1, stoppedBy: "deadline" });
  });

  /** Un dossier qui fait un appel, et rend une panne si cet appel est refusé. */
  const buildWithCall = async (_input: unknown, { fetcher }: { fetcher: typeof fetch }) => {
    await fetcher("https://apicarto.ign.fr/").catch(() => undefined);
    return landReport();
  };

  it("s'arrête au premier 429, sans garder le dossier en cours", async () => {
    store.readUpcomingLandSales.mockResolvedValue([sale("1"), sale("2"), sale("3")]);
    build.mockImplementation(buildWithCall);
    network
      .mockResolvedValueOnce(control("01For"))
      .mockResolvedValueOnce(new Response("{}"))
      .mockResolvedValueOnce(new Response("{}", { status: 429 }));
    expect(await run()).toMatchObject({ prepared: 1, stoppedBy: "rate_limited", calls: 3 });
    expect(store.upsertLandReport).toHaveBeenCalledTimes(1);
  });

  it("échoue si un 429 arrête la passe avant tout dossier, sans citer la vente", async () => {
    network.mockResolvedValue(new Response("{}", { status: 429 }));
    const failure = (await run().catch((error: Error) => error)) as Error;
    expect(failure.message).toBe(
      "Land reports stopped: rate limited before any report (prepared 0, calls 1)",
    );
    expect(lease.releaseCronLease).toHaveBeenCalled();
  });

  it("n'appelle plus rien après 28 minutes", async () => {
    build.mockImplementation(async (input, api) => {
      clock += 28 * MINUTE;
      return buildWithCall(input, api);
    });
    expect(await run()).toMatchObject({ prepared: 0, stoppedBy: "deadline", calls: 1 });
  });
});

describe("Géorisques en panne", () => {
  beforeEach(() => network.mockImplementation(async () => new Response("{}", { status: 503 })));

  it("prépare l'urbanisme seul, sans appeler les risques, et réussit", async () => {
    build.mockImplementation(async (_input, _api, { risks }) => {
      await expect(risks()).rejects.toThrow();
      return landReport({ risks: RISKS_OUT });
    });
    expect(await run()).toMatchObject({
      prepared: 1,
      complete: 0,
      risksSkipped: true,
      failures: { risks_unavailable: 1 },
    });
    expect(store.upsertLandReport.mock.calls[0][0]).toMatchObject({
      planning_ok: true,
      risks_ok: false,
      next_check_at: "2027-01-11T03:00:00.000Z",
    });
  });

  it("laisse intacte une vente à qui ne manquent que les risques", async () => {
    store.readLandReportSchedules.mockResolvedValue(
      new Map([["1", schedule({ nextCheckAt: "2027-01-09T00:00:00Z", failureCount: 1 })]]),
    );
    store.readStoredLandReport.mockResolvedValue(stored({ lastFailure: "risks_unavailable" }));
    expect(await run()).toMatchObject({ left: 1, prepared: 0 });
    expect(build).not.toHaveBeenCalled();
  });

  it("le point de contrôle répond, mais trois dossiers de suite n'ont aucun risque : coupé", async () => {
    network.mockImplementation(async () => control("01For"));
    store.readUpcomingLandSales.mockResolvedValue(["1", "2", "3", "4"].map((id) => sale(id)));
    build.mockResolvedValue(landReport({ risks: RISKS_OUT }));
    expect(await run()).toMatchObject({ prepared: 4, risksSkipped: true });
    expect(build.mock.calls.map(([, , replaced]) => "risks" in replaced)).toEqual([
      false,
      false,
      false,
      true,
    ]);
  });
});

it("risques revenus : eux seuls sont relus, et l'urbanisme garde sa date", async () => {
  const old = compactLandReport(landReport({ risks: RISKS_OUT }))!;
  store.readLandReportSchedules.mockResolvedValue(
    new Map([["1", schedule({ nextCheckAt: "2027-01-09T00:00:00Z", failureCount: 1 })]]),
  );
  store.readStoredLandReport.mockResolvedValue(
    stored({ lastFailure: "risks_unavailable", report: old }),
  );
  build.mockImplementation(async (_input, _api, { planning, rules }) =>
    landReport({
      generatedAt: NOW.toISOString(),
      planning: await planning(),
      rules: await rules(),
    }),
  );
  expect(await run()).toMatchObject({ prepared: 1, complete: 1 });
  expect(store.upsertLandReport.mock.calls[0][0]).toMatchObject({
    computed_at: old.generatedAt,
    next_check_at: "2027-01-31T00:00:00.000Z",
    risks_ok: true,
    failure_count: 0,
  });
});

describe("autres pannes", () => {
  const sales = ["1", "2", "3", "4"].map((id) => sale(id));
  beforeEach(() => store.readUpcomingLandSales.mockResolvedValue(sales));

  it("échoue après trois dossiers de suite sans urbanisme lisible", async () => {
    build.mockResolvedValue(
      landReport({ planning: { parcels: [], checks: [landCheck("cadastre.parcels", OUTAGE)] } }),
    );
    await expect(run()).rejects.toThrow("planning sources unavailable");
    expect(build).toHaveBeenCalledTimes(3);
  });

  it("une écriture refusée n'arrête pas la passe ; trois de suite, si", async () => {
    store.upsertLandReport.mockRejectedValueOnce(new LandReportStoreError("write", null));
    expect(await run()).toMatchObject({ prepared: 3, errors: { "23514": 1 } });
    store.upsertLandReport.mockRejectedValue(new LandReportStoreError("write", null));
    await expect(run()).rejects.toThrow("errors in a row (23514)");
  });

  it("une erreur imprévue sur la première vente : comptée sans détail, reportée, et la passe continue", async () => {
    build.mockRejectedValueOnce(new TypeError("1 place de la Mairie"));
    const result = await run();
    expect(result).toMatchObject({ prepared: 3, errors: { TypeError: 1 } });
    expect(JSON.stringify(result)).not.toContain("Mairie");
    expect(store.postponeLandReport).toHaveBeenCalledExactlyOnceWith("1", {
      now: NOW,
      nextCheckAt: new Date("2027-01-11T03:00:00.000Z"),
      failureCount: 1,
    });
    // La passe suivante commence par une autre vente.
    const schedules = new Map([
      ["1", schedule({ postponed: true, nextCheckAt: "2027-01-11T03:00:00Z", failureCount: 1 })],
    ]);
    const modified = sale("1", undefined, "2027-01-10T03:30:00Z");
    expect(pickLandReportSales([modified, sale("2")], schedules, new Set(["1"]), NOW)).toEqual([
      sale("2"),
    ]);
  });

  it("trois erreurs imprévues de suite arrêtent la passe, sans leur message", async () => {
    build.mockRejectedValue(new TypeError("1 place de la Mairie"));
    store.postponeLandReport.mockRejectedValue(new LandReportStoreError("write", null));
    await expect(run()).rejects.toThrow(
      "Land reports stopped: errors in a row (TypeError) (prepared 0, calls 1)",
    );
    expect(build).toHaveBeenCalledTimes(3);
  });

  it("visibilité illisible : une erreur comptée, dont le message n'atteint pas le journal", async () => {
    visible.mockRejectedValueOnce({ message: "base", details: "1 place de la Mairie" });
    const result = await run();
    expect(result).toMatchObject({ prepared: 3, errors: { "23514": 1 } });
    expect(JSON.stringify(result)).not.toContain("Mairie");
  });

  it("un dossier refusé par la base compte dans le plafond quotidien", async () => {
    store.readLandReportSchedules.mockResolvedValue(
      new Map(
        Array.from({ length: DAILY_REPORTS - 1 }, (_, index): [string, LandReportSchedule] => [
          `lue-${index}`,
          schedule({ attemptedAt: "2027-01-09T12:00:00Z" }),
        ]),
      ),
    );
    store.upsertLandReport.mockRejectedValue(new LandReportStoreError("write", null));
    expect(await run()).toMatchObject({ prepared: 0, stoppedBy: "daily_limit" });
    expect(build).toHaveBeenCalledOnce();
  });

  it("fiche d'un document en 404 : ni échec ni arrêt, l'urbanisme est lu", async () => {
    const checks = [landCheck("gpu.document-details", { status: "unavailable", httpStatus: 404 })];
    build.mockResolvedValue(landReport({ planning: { checks } }));
    expect(await run()).toMatchObject({ prepared: 4, complete: 4 });
  });

  it("ne lit aucune source pour une vente retirée", async () => {
    visible.mockRejectedValueOnce(new SalePublicationUnavailableError());
    expect(await run()).toMatchObject({ left: 1, prepared: 3 });
    expect(build).toHaveBeenCalledTimes(3);
  });
});

describe("dossier gardé pendant le calcul", () => {
  it("fusionne avec la ligne relue juste avant l'écriture", async () => {
    store.readStoredLandState.mockResolvedValue(null);
    store.readStoredLandReport.mockResolvedValue(stored());
    build.mockResolvedValue(landReport({ risks: RISKS_OUT }));
    await run();
    expect(store.readStoredLandReport.mock.invocationCallOrder[0]).toBeGreaterThan(
      build.mock.invocationCallOrder[0],
    );
    expect(store.upsertLandReport.mock.calls[0][0]).toMatchObject({ risks_ok: true });
  });

  it("n'écrit rien si cette lecture échoue", async () => {
    store.readStoredLandState.mockResolvedValue(null);
    store.readStoredLandReport.mockRejectedValue(new LandReportStoreError("read", null));
    expect(await run()).toMatchObject({ prepared: 0, errors: { "23514": 1 } });
    expect(store.upsertLandReport).not.toHaveBeenCalled();
  });

  it("une vente inchangée ne fait pas charger son dossier", async () => {
    store.readUpcomingLandSales.mockResolvedValue([sale("1", undefined, "2027-01-09T00:00:00Z")]);
    store.readLandReportSchedules.mockResolvedValue(new Map([["1", schedule()]]));
    store.readStoredLandState.mockResolvedValue(stored());
    expect(await run()).toMatchObject({ unchanged: 1 });
    expect(store.readStoredLandReport).not.toHaveBeenCalled();
  });
});

describe("ventes exclues", () => {
  it("vide le dossier déjà gardé, même prêt, puis saute la vente sans rien lire", async () => {
    store.readLandReportSchedules.mockResolvedValue(
      new Map([
        ["1", schedule()],
        ["passee", schedule()],
        ["videe", schedule({ emptied: true })],
      ]),
    );
    store.readWithheldSaleIds.mockResolvedValue(new Set(["passee"]));
    store.readUpcomingLandSales.mockResolvedValue([sale("videe")]);
    store.readLandReportContext.mockResolvedValue({ ...context, withheld: true });
    expect(await run()).toMatchObject({ emptied: 1, withheld: 1, prepared: 0, calls: 0 });
    expect(store.readWithheldSaleIds).toHaveBeenCalledWith(["1", "passee"]);
    expect(store.emptyLandReport).toHaveBeenCalledExactlyOnceWith("passee", NOW);
    expect(build).not.toHaveBeenCalled();
  });

  it("exclusions illisibles : rien n'est lu ni écrit", async () => {
    store.readWithheldSaleIds.mockRejectedValue(new LandReportStoreError("exclusions read", null));
    await expect(run()).rejects.toThrow(LandReportStoreError);
    expect(build).not.toHaveBeenCalled();
    expect(store.upsertLandReport).not.toHaveBeenCalled();
  });

  it("exclusion levée : le dossier se refait au passage suivant", async () => {
    store.readLandReportSchedules.mockResolvedValue(
      new Map([["1", schedule({ emptied: true, nextCheckAt: "2027-02-01T00:00:00Z" })]]),
    );
    store.readStoredLandReport.mockResolvedValue(
      stored({ inputKey: "0".repeat(32), summaryKey: null, computedAt: null, report: null }),
    );
    expect(await run()).toMatchObject({ prepared: 1, complete: 1 });
  });
});

describe("bâtiments", () => {
  const buildings = (total = 1) => ({
    version: LAND_BUILDINGS_VERSION,
    readAt: NOW.toISOString(),
    parcelIds: [PARCEL.id],
    total,
    items: [],
  });
  const answer = (total = 1) => ({ buildings: buildings(total), isOutage: false });
  const ready = (...ids: string[]) => {
    store.readUpcomingLandSales.mockResolvedValue(ids.map((id) => sale(id)));
    store.readLandReportSchedules.mockResolvedValue(new Map(ids.map((id) => [id, schedule()])));
    store.readSaleIdsWithoutBuildings.mockResolvedValue(new Set(ids));
    store.readStoredLandReport.mockResolvedValue(stored());
  };

  it("sont lus avec un nouveau dossier, et gardés avec lui", async () => {
    readBuildings.mockResolvedValue(answer());
    await run();
    expect(store.upsertLandReport.mock.calls[0][0].report.buildings).toEqual(buildings());
  });

  it("429 de ce seul service : le dossier neuf est gardé, et la passe s'arrête sans échouer", async () => {
    store.readUpcomingLandSales.mockResolvedValue([sale("1"), sale("2")]);
    readBuildings.mockImplementation(async (_parcels, { fetcher }) => {
      network.mockResolvedValueOnce(new Response("", { status: 429 }));
      await fetcher("https://service.test");
      return OUTAGE_ANSWER;
    });
    expect(await run()).toMatchObject({ prepared: 1, complete: 1, stoppedBy: "rate_limited" });
    expect(store.upsertLandReport).toHaveBeenCalledOnce();
  });

  it("vente refusée par le service ou par la base : comptée, et les suivantes sont lues", async () => {
    ready("1", "2", "3", "4", "5");
    readBuildings.mockResolvedValue({ buildings: null, isOutage: false });
    readBuildings.mockResolvedValueOnce(answer());
    store.updateLandSummary.mockRejectedValueOnce(new LandReportStoreError("write", null));
    expect(await run()).toMatchObject({
      buildings: { failed: 5, left: 0 },
      errors: { "23514": 1 },
    });
  });

  const many = Array.from({ length: 25 }, (_, index) => `vente-${index}`);
  it("s'arrêtent après vingt refus sans aucune lecture, et la passe le dit", async () => {
    ready(...many);
    readBuildings.mockResolvedValue({ buildings: null, isOutage: false });
    expect((await run()).buildings).toEqual({
      read: 0,
      empty: 0,
      failed: 20,
      left: 5,
      stoppedBy: "refusals",
    });
  });

  it("une seule lecture réussie : les refus n'arrêtent plus rien", async () => {
    ready(...many);
    readBuildings.mockResolvedValue({ buildings: null, isOutage: false });
    readBuildings.mockResolvedValueOnce(answer());
    expect((await run()).buildings).toMatchObject({
      read: 1,
      failed: 24,
      left: 0,
      stoppedBy: null,
    });
  });

  it("en panne : le dossier est gardé quand même", async () => {
    expect(await run()).toMatchObject({ prepared: 1, complete: 1, failures: {} });
  });

  it("complètent un dossier gardé, sans refaire le reste ni changer ses dates", async () => {
    ready("1", "2");
    readBuildings.mockResolvedValueOnce(answer()).mockResolvedValueOnce(answer(0));
    const result = await run();
    expect(result).toMatchObject({
      prepared: 0,
      buildings: { read: 1, empty: 1, failed: 0, left: 0 },
    });
    expect(JSON.stringify(result)).not.toContain(PARCEL.id);
    expect(build).not.toHaveBeenCalled();
    expect(store.upsertLandReport).not.toHaveBeenCalled();
    expect(store.updateLandSummary).toHaveBeenCalledWith(
      "1",
      context,
      expect.anything(),
      expect.objectContaining({ attemptedAt: "2027-01-02T00:00:00Z" }),
      expect.objectContaining({ buildings: buildings() }),
    );
  });

  it("se lisent aussi après le plafond quotidien, par la cadence de la passe", async () => {
    ready("1", "2");
    const recent = Array.from({ length: DAILY_REPORTS }, (_, index) => [
      `lue-${index}`,
      schedule({ attemptedAt: "2027-01-10T00:00:00Z" }),
    ]);
    store.readLandReportSchedules.mockResolvedValue(new Map(recent as never));
    readBuildings.mockImplementation(async (_parcels, { fetcher }) => {
      await fetcher("https://service.test");
      return answer();
    });
    expect(await run()).toMatchObject({
      stoppedBy: "daily_limit",
      prepared: 0,
      calls: 2,
      buildings: { read: 2 },
    });
  });

  it("s'arrêtent au premier 429 : la vente reste à lire, et la passe réussit", async () => {
    ready("1", "2");
    network.mockImplementation(async () => new Response("", { status: 429 }));
    readBuildings.mockImplementation(async (_parcels, { fetcher }) => {
      await fetcher("https://service.test");
      return OUTAGE_ANSWER;
    });
    expect(await run()).toMatchObject({
      stoppedBy: "rate_limited",
      calls: 1,
      buildings: { failed: 0, left: 2 },
    });
  });

  it("s'arrêtent après trois pannes de suite, sans rien effacer", async () => {
    ready("1", "2", "3", "4");
    expect(await run()).toMatchObject({
      buildings: { failed: 3, left: 1, stoppedBy: "outages" },
    });
    expect(store.updateLandSummary).not.toHaveBeenCalled();
  });

  it.each([
    ["exclue", { ...context, withheld: true }],
    ["passée", { ...context, summary: { ...context.summary, closed: true } }],
    ["dont l'entrée a changé", { ...context, inputKey: "c".repeat(32) }],
  ])("rien n'est lu pour une vente %s", async (_name, changed) => {
    ready("1");
    store.readLandReportContext.mockResolvedValue(changed);
    await run();
    expect(readBuildings).not.toHaveBeenCalled();
  });

  it("une reprise des seuls risques garde ceux déjà lus", async () => {
    store.readLandReportSchedules.mockResolvedValue(
      new Map([["1", schedule({ nextCheckAt: "2027-01-09T00:00:00Z", failureCount: 1 })]]),
    );
    const report = { ...compactLandReport(landReport())!, buildings: buildings() };
    store.readStoredLandReport.mockResolvedValue(
      stored({ lastFailure: "risks_unavailable", report }),
    );
    await run();
    expect(store.upsertLandReport.mock.calls[0][0].report.buildings).toEqual(buildings());
    expect(readBuildings).not.toHaveBeenCalled();
  });
});

it("compte ce que le cadastre répond aux références des pièces, sans les citer", async () => {
  const parcels = [
    { section: "AB", number: "12", prefix: null },
    { section: "AB", number: "99", prefix: null },
  ];
  const first = { ...context, document: { parcels: [parcels[0]!], areaM2: 640 } };
  const second = { ...context, document: { parcels: [parcels[0]!], areaM2: 900 } };
  const third = { ...context, document: { parcels, areaM2: 900 } };
  for (const value of [first, second, third]) {
    store.readLandReportContext.mockResolvedValueOnce(value);
  }
  store.readUpcomingLandSales.mockResolvedValue([sale("1"), sale("2"), sale("3")]);
  const missed = { section: "AB", number: "0099", source: "document", outcome: "absent" } as const;
  build
    .mockResolvedValueOnce(landReport())
    .mockResolvedValueOnce(landReport())
    .mockResolvedValueOnce(
      landReport({ planning: { references: { cited: 2, found: 1, notFound: [missed] } } }),
    );
  expect((await run()).documentParcels).toEqual({
    found: 3,
    absent: 1,
    areaMatches: 1,
    areaDiffers: 1,
  });
});

it("compte les dossiers à confirmer à cause du terrain annoncé, sans citer la vente", async () => {
  const fromDocument = landReport({
    planning: { parcels: [{ ...PARCEL, match: "document_reference", surfaceM2: 640 }] },
  });
  build.mockResolvedValue(fromDocument);
  store.readUpcomingLandSales.mockResolvedValue([sale("1"), sale("2")]);
  store.readLandReportContext.mockResolvedValueOnce({
    ...context,
    summary: { ...context.summary, landSurfaceM2: 3_000 },
  });
  expect(await run()).toMatchObject({ prepared: 2, listedAreaDoubts: 1 });
});
