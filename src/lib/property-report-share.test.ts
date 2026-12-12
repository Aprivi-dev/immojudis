import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  from: vi.fn(),
  rpc: vi.fn(),
  getSale: vi.fn(),
  getReport: vi.fn(),
}));

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: { from: mocks.from, rpc: mocks.rpc },
}));
vi.mock("./property-report/repository", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./property-report/repository")>()),
  getSale: mocks.getSale,
  getReport: mocks.getReport,
}));
vi.mock("./property-report/source-integrity", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./property-report/source-integrity")>()),
  assertReportSourceCurrent: vi.fn(),
}));

import {
  buildPropertyReportShare,
  disablePropertyReportShare,
  enablePropertyReportShare,
  getSharedPropertyReport,
  shareOwnerKeepsSavedReports,
} from "./property-reports";
import { hashShareToken } from "@/lib/share-token";
import { SharedReportUnavailableError } from "./property-report/share-unavailable";
import { NotFoundError } from "@/lib/api-errors";
import { SalePublicationUnavailableError } from "@/lib/sale-publication-guard";

const TOKEN = "abcDEF123_-abcDEF123_-abcDEF123";
const OWNER = "owner-1";

function table(result: { data: unknown; error?: unknown }) {
  const query: Record<string, ReturnType<typeof vi.fn>> = {};
  for (const method of ["select", "eq", "update", "insert"]) {
    query[method] = vi.fn().mockReturnValue(query);
  }
  query.maybeSingle = vi.fn().mockResolvedValue({ error: null, ...result });
  query.single = vi.fn().mockResolvedValue({ error: null, ...result });
  return query;
}

function sharedRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "report-1",
    user_id: OWNER,
    sale_id: "sale-1",
    title: "Rapport",
    report_kind: "opportunity",
    report_snapshot: { plan: "analyse", sale: {}, analysis: {} },
    market_snapshot: {},
    environmental_snapshot: null,
    ceiling_snapshot: {},
    share_enabled: true,
    shared_at: "2026-10-01T10:00:00.000Z",
    share_expires_at: null,
    share_view_count: 0,
    updated_at: "2026-10-01T10:00:00.000Z",
    ...overrides,
  };
}

function installTables(tables: Record<string, ReturnType<typeof table>>) {
  mocks.from.mockImplementation((name: string) => tables[name]);
}

type Row = Record<string, unknown>;

/**
 * Base en mémoire : `eq` filtre les lignes, `update` modifie celles retenues, `select` ne renvoie
 * que ses colonnes. Les lectures successives voient donc les écritures précédentes.
 */
function installMemoryTables(tables: Record<string, Row[]>) {
  mocks.from.mockImplementation((name: string) => {
    const filters: [string, unknown][] = [];
    let patch: Row | null = null;
    let columns = "*";
    const run = () => {
      const rows = (tables[name] ?? []).filter((row) =>
        filters.every(([column, value]) => row[column] === value),
      );
      if (patch) for (const row of rows) Object.assign(row, patch);
      return rows.map((row) =>
        columns === "*"
          ? { ...row }
          : Object.fromEntries(columns.split(",").map((column) => [column, row[column]])),
      );
    };
    const query = {
      select: (selected = "*") => {
        columns = selected;
        return query;
      },
      update: (values: Row) => {
        patch = values;
        return query;
      },
      eq: (column: string, value: unknown) => {
        filters.push([column, value]);
        return query;
      },
      maybeSingle: async () => ({ data: run()[0] ?? null, error: null }),
      single: async () => {
        const [row] = run();
        return row ? { data: row, error: null } : { data: null, error: { message: "no row" } };
      },
    };
    return query;
  });
}

const ACTIVE_SUBSCRIPTION = {
  plan_code: "analyse",
  status: "active",
  current_period_end: "2099-01-01T00:00:00.000Z",
};

describe("shared property report tokens", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.getSale.mockResolvedValue({});
  });

  it("hashes tokens with SHA-256 like the analysis sets", () => {
    expect(hashShareToken(TOKEN)).toBe(createHash("sha256").update(TOKEN).digest("hex"));
  });

  it("stores only the digest when a share is enabled and returns the clear URL once", async () => {
    const reports = table({
      data: sharedRow({ share_token: null, share_token_hash: "x".repeat(64) }),
    });
    installTables({ saved_property_reports: reports });
    const auth = { userId: OWNER, accountTier: "premium", isAdmin: false, supabase: {} };
    mocks.getReport.mockResolvedValue({ id: "report-1", sale_id: "sale-1", report_snapshot: {} });

    const result = await enablePropertyReportShare({
      auth: auth as never,
      reportId: "report-1",
      origin: "https://immojudis.test",
    });

    const update = reports.update.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(update.share_token).toBeNull();
    expect(update.share_token_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(result.share.enabled).toBe(true);
    expect(result.share.url).toMatch(/^https:\/\/immojudis\.test\/reports\/shared\/[\w-]{24,}$/);
    expect(hashShareToken(result.share.token ?? "")).toBe(update.share_token_hash);
  });

  it("issues a new token, hence a new digest, each time a link is created", async () => {
    const reports = table({ data: sharedRow({ share_token_hash: "x".repeat(64) }) });
    installTables({ saved_property_reports: reports });
    const auth = { userId: OWNER, accountTier: "premium", isAdmin: false, supabase: {} };
    mocks.getReport.mockResolvedValue({ id: "report-1", sale_id: "sale-1", report_snapshot: {} });

    const first = await enablePropertyReportShare({ auth: auth as never, reportId: "report-1" });
    const second = await enablePropertyReportShare({ auth: auth as never, reportId: "report-1" });

    const [firstUpdate, secondUpdate] = reports.update.mock.calls.map(
      ([patch]) => patch as Record<string, unknown>,
    );
    expect(first.share.token).not.toBe(second.share.token);
    expect(firstUpdate?.share_token_hash).not.toBe(secondUpdate?.share_token_hash);
    expect(secondUpdate?.share_token_hash).toBe(hashShareToken(second.share.token ?? ""));
  });

  describe("revocation", () => {
    const revokedRow = () =>
      sharedRow({
        share_enabled: false,
        share_token: null,
        share_token_hash: null,
        share_expires_at: null,
        share_view_count: 2,
      });

    it("clears the digest, the token and the expiry of the owner's report", async () => {
      const reports = table({ data: revokedRow() });
      installTables({ saved_property_reports: reports });
      const auth = { userId: OWNER, accountTier: "premium", isAdmin: false, supabase: {} };

      const result = await disablePropertyReportShare({
        auth: auth as never,
        reportId: "report-1",
        origin: "https://immojudis.test",
      });

      expect(reports.update).toHaveBeenCalledOnce();
      expect(reports.update).toHaveBeenCalledWith({
        share_enabled: false,
        share_token: null,
        share_token_hash: null,
        share_expires_at: null,
      });
      expect(reports.eq).toHaveBeenCalledWith("id", "report-1");
      expect(reports.eq).toHaveBeenCalledWith("user_id", OWNER);
      expect(result.share).toMatchObject({ enabled: false, token: null, url: null });
    });

    it("lets a former subscriber close the link, even for a sale no longer published", async () => {
      const reports = table({
        data: {
          ...revokedRow(),
          report_snapshot: { marker: "RAPPORT-PRIVE-1101" },
          ceiling_snapshot: { marker: "PLAFOND-PRIVE-2202" },
          market_snapshot: { marker: "MARCHE-PRIVE-3303" },
          user_notes: "NOTES-PRIVEES-4404",
        },
      });
      installTables({ saved_property_reports: reports });
      const canceled = table({
        data: { ...ACTIVE_SUBSCRIPTION, status: "canceled", current_period_end: "2020-01-01" },
      });
      // Compte sans profil : la lecture de l'essai gratuit n'a pas lieu.
      const auth = {
        userId: OWNER,
        accountTier: "free",
        isAdmin: false,
        hasProfile: false,
        supabase: { from: () => canceled },
      };
      mocks.getReport.mockRejectedValue(new SalePublicationUnavailableError());
      mocks.getSale.mockRejectedValue(new SalePublicationUnavailableError());

      const result = await disablePropertyReportShare({
        auth: auth as never,
        reportId: "report-1",
      });

      expect(result.reportId).toBe("report-1");
      expect(result.share.enabled).toBe(false);
      expect(reports.update).toHaveBeenCalledWith(
        expect.objectContaining({ share_enabled: false, share_token_hash: null }),
      );
      expect(reports.eq).toHaveBeenCalledWith("user_id", OWNER);
      // La réponse ne porte que l'état du lien, lu dans les seules colonnes du lien.
      const response = JSON.stringify(result);
      for (const marker of [
        "RAPPORT-PRIVE-1101",
        "PLAFOND-PRIVE-2202",
        "MARCHE-PRIVE-3303",
        "NOTES-PRIVEES-4404",
      ]) {
        expect(response, marker).not.toContain(marker);
      }
      expect(reports.select).toHaveBeenCalledOnce();
      const columns = String(reports.select.mock.calls[0]?.[0]).split(",");
      expect(columns).not.toContain("*");
      for (const column of columns) {
        expect([
          "id",
          "share_enabled",
          "shared_at",
          "share_expires_at",
          "share_view_count",
        ]).toContain(column);
      }
    });

    it("answers NotFoundError when the filter on the session's account keeps no row", async () => {
      const reports = table({ data: null });
      installTables({ saved_property_reports: reports });
      const auth = { userId: "intruder", accountTier: "premium", isAdmin: false, supabase: {} };

      await expect(
        disablePropertyReportShare({ auth: auth as never, reportId: "report-1" }),
      ).rejects.toBeInstanceOf(NotFoundError);
      expect(reports.eq).toHaveBeenCalledWith("user_id", "intruder");
    });
  });

  describe("a token once its link is closed or replaced", () => {
    const auth = { userId: OWNER, accountTier: "premium", isAdmin: false, supabase: {} };
    const open = (token: string | null) =>
      getSharedPropertyReport({ token: token ?? "", countView: false });

    beforeEach(() => {
      installMemoryTables({
        saved_property_reports: [
          sharedRow({ share_enabled: false, share_token: null, share_token_hash: null }),
        ],
        user_profiles: [{ user_id: OWNER, account_tier: "premium", user_role: "user" }],
      });
      mocks.getReport.mockResolvedValue({ id: "report-1", sale_id: "sale-1", report_snapshot: {} });
    });

    it("no longer opens once the link is disabled: unknown link, not a closed one", async () => {
      const { share } = await enablePropertyReportShare({
        auth: auth as never,
        reportId: "report-1",
      });
      await expect(open(share.token)).resolves.toMatchObject({ id: "report-1" });

      await disablePropertyReportShare({ auth: auth as never, reportId: "report-1" });

      const error = await open(share.token).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(NotFoundError);
      expect(error).not.toBeInstanceOf(SharedReportUnavailableError);
    });

    it("no longer opens once a new link replaces it, while the new one opens", async () => {
      const first = await enablePropertyReportShare({ auth: auth as never, reportId: "report-1" });
      const second = await enablePropertyReportShare({ auth: auth as never, reportId: "report-1" });

      const error = await open(first.share.token).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(NotFoundError);
      expect(error).not.toBeInstanceOf(SharedReportUnavailableError);
      await expect(open(second.share.token)).resolves.toMatchObject({ id: "report-1" });
    });
  });

  it("keeps an existing digest-only share enabled but cannot re-display its URL", () => {
    const share = buildPropertyReportShare(
      {
        share_enabled: true,
        share_token: null,
        share_token_hash: hashShareToken(TOKEN),
        shared_at: "2026-10-01T10:00:00.000Z",
        share_expires_at: null,
        share_view_count: 3,
      },
      "https://immojudis.test",
    );
    expect(share).toMatchObject({ enabled: true, token: null, url: null, viewCount: 3 });
  });

  it("looks the report up by digest, never by the clear token", async () => {
    const reports = table({ data: sharedRow() });
    installTables({
      saved_property_reports: reports,
      user_profiles: table({ data: { account_tier: "free", user_role: "user" } }),
      user_subscriptions: table({ data: ACTIVE_SUBSCRIPTION }),
    });

    await getSharedPropertyReport({ token: TOKEN, countView: false });

    expect(reports.eq).toHaveBeenCalledWith("share_token_hash", hashShareToken(TOKEN));
    expect(reports.eq).not.toHaveBeenCalledWith("share_token", expect.anything());
  });

  describe("view counter", () => {
    function installOpenShare(reports = table({ data: sharedRow({ share_view_count: 4 }) })) {
      installTables({
        saved_property_reports: reports,
        user_profiles: table({ data: { account_tier: "free", user_role: "user" } }),
        user_subscriptions: table({ data: ACTIVE_SUBSCRIPTION }),
      });
      return reports;
    }

    it("increments through the atomic function and returns the value it gives back", async () => {
      const reports = installOpenShare();
      mocks.rpc.mockResolvedValue({ data: 5, error: null });

      const report = await getSharedPropertyReport({ token: TOKEN });

      expect(mocks.rpc).toHaveBeenCalledWith("increment_property_report_share_view", {
        p_report_id: "report-1",
      });
      expect(reports.update).not.toHaveBeenCalled();
      expect(report.viewCount).toBe(5);
    });

    it("still serves the report when the counter fails", async () => {
      installOpenShare();
      mocks.rpc.mockResolvedValue({ data: null, error: { message: "function does not exist" } });
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

      const report = await getSharedPropertyReport({ token: TOKEN });

      expect(report.viewCount).toBe(4);
      expect(warn).toHaveBeenCalledOnce();
    });

    it("does not count when the caller only checks the link", async () => {
      installOpenShare();

      await getSharedPropertyReport({ token: TOKEN, countView: false });

      expect(mocks.rpc).not.toHaveBeenCalled();
    });
  });

  it("cuts the link when the owner's subscription is no longer active", async () => {
    installTables({
      saved_property_reports: table({ data: sharedRow() }),
      user_profiles: table({ data: { account_tier: "free", user_role: "user" } }),
      user_subscriptions: table({
        data: {
          ...ACTIVE_SUBSCRIPTION,
          status: "canceled",
          current_period_end: "2020-01-01T00:00:00.000Z",
        },
      }),
    });

    await expect(getSharedPropertyReport({ token: TOKEN, countView: false })).rejects.toThrow(
      "introuvable ou expiré",
    );
    // Lien connu mais fermé : la page l'explique au destinataire au lieu d'un 404.
    await expect(
      getSharedPropertyReport({ token: TOKEN, countView: false }),
    ).rejects.toBeInstanceOf(SharedReportUnavailableError);
  });

  it("tells an expired link from an unknown one", async () => {
    installTables({
      saved_property_reports: table({
        data: sharedRow({ share_expires_at: "2020-01-01T00:00:00.000Z" }),
      }),
    });
    await expect(
      getSharedPropertyReport({ token: TOKEN, countView: false }),
    ).rejects.toBeInstanceOf(SharedReportUnavailableError);

    installTables({ saved_property_reports: table({ data: null }) });
    const unknown = await getSharedPropertyReport({ token: TOKEN, countView: false }).catch(
      (error: unknown) => error,
    );
    expect(unknown).toBeInstanceOf(Error);
    expect(unknown).not.toBeInstanceOf(SharedReportUnavailableError);
  });

  it("keeps the link while the owner has an active plan, a premium tier or the admin role", async () => {
    installTables({
      user_profiles: table({ data: { account_tier: "free", user_role: "user" } }),
      user_subscriptions: table({ data: ACTIVE_SUBSCRIPTION }),
    });
    await expect(shareOwnerKeepsSavedReports(OWNER)).resolves.toBe(true);

    installTables({
      user_profiles: table({ data: { account_tier: "premium", user_role: "user" } }),
      user_subscriptions: table({ data: null }),
    });
    await expect(shareOwnerKeepsSavedReports(OWNER)).resolves.toBe(true);

    installTables({
      user_profiles: table({ data: { account_tier: "free", user_role: "user" } }),
      user_subscriptions: table({ data: null }),
    });
    await expect(shareOwnerKeepsSavedReports(OWNER)).resolves.toBe(false);
  });
});
