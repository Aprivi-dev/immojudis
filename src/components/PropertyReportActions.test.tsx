// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PropertyReportActions } from "./PropertyReportActions";
import { ForbiddenError } from "@/lib/api-errors";

const mocks = vi.hoisted(() => ({
  user: { id: "investor" } as { id: string } | null,
  loading: false,
  navigate: vi.fn(),
  fetchReports: vi.fn(),
  save: vi.fn(),
  exportPdf: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
  createUrl: vi.fn(),
  revokeUrl: vi.fn(),
  share: vi.fn(),
  unshare: vi.fn(),
  copy: vi.fn(),
}));
vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({ user: mocks.user, loading: mocks.loading }),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mocks.navigate, replace: vi.fn(), refresh: vi.fn(), back: vi.fn() }),
}));
vi.mock("@/lib/toast", () => ({ toast: { success: mocks.success, error: mocks.error } }));
vi.mock("@/lib/client-api", () => ({
  fetchPropertyReports: mocks.fetchReports,
  savePropertyReport: mocks.save,
  exportPropertyReportPdf: mocks.exportPdf,
  updatePropertyReport: vi.fn(),
  enablePropertyReportShare: mocks.share,
  disablePropertyReportShare: mocks.unshare,
}));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.user = { id: "investor" };
  mocks.loading = false;
  mocks.fetchReports.mockResolvedValue({ reports: [], plan: null });
  mocks.save.mockResolvedValue({ report: { id: "report-new" }, plan: null });
  mocks.exportPdf.mockResolvedValue({ blob: new Blob(["%PDF-1.4"]), filename: "analyse.pdf" });
  mocks.createUrl.mockReturnValue("blob:test-report");
  // Seuls les liens `blob:` sont simulés : `new URL` reste celui du navigateur (adresse de retour).
  vi.stubGlobal(
    "URL",
    Object.assign(class extends URL {}, {
      createObjectURL: mocks.createUrl,
      revokeObjectURL: mocks.revokeUrl,
    }),
  );
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** État d'un lien désactivé, tel que la route DELETE le renvoie. */
const closedShare = {
  enabled: false,
  token: null,
  url: null,
  sharedAt: "2026-11-15T08:00:00Z",
  expiresAt: null,
  viewCount: 2,
};

function renderActions(props: Partial<React.ComponentProps<typeof PropertyReportActions>> = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = () => (
    <QueryClientProvider client={client}>
      <PropertyReportActions saleId="sale-1" compact {...props} />
    </QueryClientProvider>
  );
  const rendered = render(view());
  return { ...rendered, update: () => rendered.rerender(view()) };
}

describe("report export from the listing", () => {
  it("shares the current simulation from the compact listing and revokes the link", async () => {
    const simulation = {
      version: 2 as const,
      choices: { works: { key: "devis" as const, amount: 31000 }, fpt: 5000 },
      expectedMaxBid: 90000,
    };
    mocks.share.mockResolvedValue({
      report: { id: "report-new", share_enabled: true },
      plan: null,
      share: { url: "https://example.test/reports/shared/test" },
    });
    mocks.unshare.mockResolvedValue({ reportId: "report-new", share: closedShare });
    vi.stubGlobal("navigator", { clipboard: { writeText: mocks.copy } });
    renderActions({ simulation, requireSimulation: true });
    fireEvent.click(screen.getByRole("button", { name: "Partager le rapport" }));
    await waitFor(() => expect(mocks.share).toHaveBeenCalledWith({ reportId: "report-new" }));
    expect(mocks.save).toHaveBeenCalledWith({ data: expect.objectContaining({ simulation }) });
    await waitFor(() =>
      expect(mocks.copy).toHaveBeenCalledWith("https://example.test/reports/shared/test"),
    );
    fireEvent.click(await screen.findByRole("button", { name: "Désactiver le lien du rapport" }));
    await waitFor(() => expect(mocks.unshare).toHaveBeenCalledWith({ reportId: "report-new" }));
    await screen.findByRole("button", { name: "Partager le rapport" });
  });

  it("keeps the saved report after disabling its link, with the link state returned", async () => {
    mocks.fetchReports.mockResolvedValue({
      reports: [
        {
          id: "report-open",
          title: "Mon titre",
          share_enabled: true,
          share_expires_at: "2999-01-01T00:00:00Z",
        },
      ],
      plan: null,
    });
    mocks.unshare.mockResolvedValue({ reportId: "report-open", share: closedShare });
    renderActions();

    fireEvent.click(await screen.findByRole("button", { name: "Désactiver le lien du rapport" }));

    await screen.findByRole("button", { name: "Partager le rapport" });
    expect(screen.getByRole("button", { name: "Rapport sauvegardé" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Désactiver le lien du rapport" })).toBeNull();
    expect(mocks.fetchReports).toHaveBeenCalledOnce();
    // Le rapport en cache reste celui du compte : l'export repart de lui, sans nouvelle sauvegarde.
    fireEvent.click(screen.getByRole("button", { name: "Export PDF" }));
    await waitFor(() => expect(mocks.exportPdf).toHaveBeenCalledWith({ reportId: "report-open" }));
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it("asks before replacing an active link, since the link already sent stops working", async () => {
    mocks.fetchReports.mockResolvedValue({
      reports: [{ id: "report-existing", share_enabled: true }],
      plan: null,
    });
    mocks.share.mockResolvedValue({
      report: { id: "report-existing", share_enabled: true },
      plan: null,
      share: { url: "https://example.test/reports/shared/new" },
    });
    vi.stubGlobal("navigator", { clipboard: { writeText: mocks.copy } });
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    renderActions();
    const regenerate = await screen.findByRole("button", { name: "Générer un nouveau lien" });
    expect(screen.queryByRole("button", { name: /Copier le lien/ })).toBeNull();

    fireEvent.click(regenerate);
    expect(confirm).toHaveBeenCalledWith(
      "Générer un nouveau lien ? L’ancien lien de ce rapport cessera de fonctionner.",
    );
    expect(mocks.share).not.toHaveBeenCalled();

    confirm.mockReturnValue(true);
    fireEvent.click(regenerate);
    await waitFor(() => expect(mocks.share).toHaveBeenCalledWith({ reportId: "report-existing" }));
    await waitFor(() =>
      expect(mocks.copy).toHaveBeenCalledWith("https://example.test/reports/shared/new"),
    );
  });

  it("does not ask before replacing an expired link, which already stopped working", async () => {
    mocks.fetchReports.mockResolvedValue({
      reports: [
        { id: "report-expired", share_enabled: true, share_expires_at: "2020-01-01T00:00:00Z" },
      ],
      plan: null,
    });
    mocks.share.mockResolvedValue({
      report: { id: "report-expired", share_enabled: true },
      plan: null,
      share: { url: "https://example.test/reports/shared/fresh" },
    });
    vi.stubGlobal("navigator", { clipboard: { writeText: mocks.copy } });
    const confirm = vi.spyOn(window, "confirm");
    renderActions({ compact: false });
    // Le rapport est chargé (son état de partage s'affiche) : le lien échu n'est pas « nouveau ».
    await screen.findByText("Actif");
    expect(screen.queryByRole("button", { name: "Générer un nouveau lien" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Partager" }));
    await waitFor(() => expect(mocks.share).toHaveBeenCalledWith({ reportId: "report-expired" }));
    expect(confirm).not.toHaveBeenCalled();
  });

  it("offers to disable a link that still opens, not an expired one", async () => {
    mocks.fetchReports.mockResolvedValue({
      reports: [
        { id: "report-expired", share_enabled: true, share_expires_at: "2020-01-01T00:00:00Z" },
      ],
      plan: null,
    });
    const expired = renderActions();
    // Le rapport est chargé : le lien échu n'est plus « actif ».
    await screen.findByRole("button", { name: "Rapport sauvegardé" });
    expect(screen.getByRole("button", { name: "Partager le rapport" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Désactiver le lien du rapport" })).toBeNull();
    expired.unmount();

    mocks.fetchReports.mockResolvedValue({
      reports: [
        { id: "report-open", share_enabled: true, share_expires_at: "2999-01-01T00:00:00Z" },
      ],
      plan: null,
    });
    renderActions();
    await screen.findByRole("button", { name: "Générer un nouveau lien" });
    expect(screen.getByRole("button", { name: "Désactiver le lien du rapport" })).toBeTruthy();
  });

  it("writes the new link in the message when the clipboard refuses it", async () => {
    mocks.share.mockResolvedValue({
      report: { id: "report-new", share_enabled: true },
      plan: null,
      share: { url: "https://example.test/reports/shared/manual", expiresAt: null },
    });
    mocks.copy.mockRejectedValue(new Error("denied"));
    vi.stubGlobal("navigator", { clipboard: { writeText: mocks.copy } });
    renderActions();
    fireEvent.click(await screen.findByRole("button", { name: "Partager le rapport" }));
    await waitFor(() => expect(mocks.success).toHaveBeenCalled());
    const [message, options] = mocks.success.mock.calls.at(-1)!;
    expect(message).not.toContain("depuis le rapport");
    expect(options.description).toContain("https://example.test/reports/shared/manual");
    expect(options).toMatchObject({ duration: Infinity, closeButton: true });
  });

  it("creates the first link without asking", async () => {
    mocks.share.mockResolvedValue({
      report: { id: "report-new", share_enabled: true },
      plan: null,
      share: { url: "https://example.test/reports/shared/test" },
    });
    vi.stubGlobal("navigator", { clipboard: { writeText: mocks.copy } });
    const confirm = vi.spyOn(window, "confirm");
    renderActions({ compact: false });
    fireEvent.click(await screen.findByRole("button", { name: "Partager" }));
    await waitFor(() => expect(mocks.share).toHaveBeenCalledWith({ reportId: "report-new" }));
    expect(confirm).not.toHaveBeenCalled();
  });

  it("keeps actions disabled until session verification finishes", async () => {
    mocks.loading = true;
    const view = renderActions();
    expect(
      (screen.getByRole("button", { name: "Sauvegarder le rapport" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect((screen.getByRole("button", { name: "Export PDF" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    mocks.loading = false;
    view.update();
    fireEvent.click(screen.getByRole("button", { name: "Sauvegarder le rapport" }));
    await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(1));
  });
  it("saves the current simulation before exporting even when a report already exists", async () => {
    const simulation = {
      version: 2 as const,
      choices: { works: { key: "devis" as const, amount: 20000 }, fpt: 5000 },
      expectedMaxBid: 90000,
    };
    mocks.fetchReports.mockResolvedValue({ reports: [{ id: "report-existing" }], plan: null });
    renderActions({ simulation, requireSimulation: true });
    await screen.findByRole("button", { name: "Rapport sauvegardé" });
    fireEvent.click(screen.getByRole("button", { name: "Export PDF" }));
    await waitFor(() => expect(mocks.exportPdf).toHaveBeenCalledWith({ reportId: "report-new" }));
    expect(mocks.save).toHaveBeenCalledWith({ data: expect.objectContaining({ simulation }) });
  });

  it("cannot silently export defaults while the current simulation is unavailable", () => {
    renderActions({ requireSimulation: true });
    fireEvent.click(screen.getByRole("button", { name: "Export PDF" }));
    expect(mocks.save).not.toHaveBeenCalled();
    expect(mocks.exportPdf).not.toHaveBeenCalled();
  });

  it("does not reuse another account's cached report on the same property", async () => {
    mocks.fetchReports.mockResolvedValue({ reports: [{ id: "report-account-a" }], plan: null });
    const view = renderActions();
    await screen.findByRole("button", { name: "Rapport sauvegardé" });
    mocks.user = { id: "account-b" };
    mocks.fetchReports.mockResolvedValue({ reports: [], plan: null });
    view.update();
    expect(screen.queryByRole("button", { name: "Rapport sauvegardé" })).toBeNull();
    await waitFor(() => expect(mocks.fetchReports).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByRole("button", { name: "Export PDF" }));
    await waitFor(() => expect(mocks.exportPdf).toHaveBeenCalledWith({ reportId: "report-new" }));
    expect(mocks.exportPdf).not.toHaveBeenCalledWith({ reportId: "report-account-a" });
  });
  it("saves a report, exports that report and starts the download", async () => {
    renderActions();
    fireEvent.click(screen.getByRole("button", { name: "Export PDF" }));
    await waitFor(() => expect(mocks.success).toHaveBeenCalledWith("PDF exporté."));
    expect(mocks.save).toHaveBeenCalledWith({
      data: { saleId: "sale-1", reportKind: "opportunity", title: undefined, userNotes: undefined },
    });
    expect(mocks.exportPdf).toHaveBeenCalledWith({ reportId: "report-new" });
    expect(mocks.createUrl).toHaveBeenCalledOnce();
    expect(HTMLAnchorElement.prototype.click).toHaveBeenCalledOnce();
    expect(mocks.revokeUrl).toHaveBeenCalledWith("blob:test-report");
  });
  it("reuses an existing report", async () => {
    mocks.fetchReports.mockResolvedValue({ reports: [{ id: "report-existing" }], plan: null });
    renderActions();
    await screen.findByRole("button", { name: "Rapport sauvegardé" });
    fireEvent.click(screen.getByRole("button", { name: "Export PDF" }));
    await waitFor(() =>
      expect(mocks.exportPdf).toHaveBeenCalledWith({ reportId: "report-existing" }),
    );
    expect(mocks.save).not.toHaveBeenCalled();
  });
  it("does not download or announce success after a denied export", async () => {
    mocks.exportPdf.mockRejectedValue(new ForbiddenError("Export PDF réservé à l’offre Analyse."));
    renderActions();
    fireEvent.click(screen.getByRole("button", { name: "Export PDF" }));
    await waitFor(() =>
      expect(mocks.error).toHaveBeenCalledWith("Export PDF réservé à l’offre Analyse."),
    );
    expect(mocks.createUrl).not.toHaveBeenCalled();
    expect(mocks.success).not.toHaveBeenCalledWith("PDF exporté.");
  });
  it("requires authentication before any report write or export", () => {
    mocks.user = null;
    renderActions();
    fireEvent.click(screen.getByRole("button", { name: "Export PDF" }));
    expect(mocks.navigate).toHaveBeenCalledWith("/login?redirect=%2F&mode=investor&reason=offre");
    expect(mocks.fetchReports).not.toHaveBeenCalled();
    expect(mocks.save).not.toHaveBeenCalled();
    expect(mocks.exportPdf).not.toHaveBeenCalled();
  });
});

describe("report of a sale unlocked by the free account", () => {
  const freePlan = {
    label: "Découverte",
    limits: { pdfExportsPerMonth: 0, reportEditing: "none" },
  };
  const sharedReport = {
    id: "report-1",
    title: "Rapport",
    user_notes: null,
    updated_at: "2026-11-15T08:00:00Z",
    share_enabled: true,
    export_count: 0,
    last_exported_at: null,
  };

  it("saves and exports the report, without the monthly quota of the offer nor any sharing", async () => {
    mocks.fetchReports.mockResolvedValue({ reports: [sharedReport], plan: freePlan });
    renderActions({ compact: false, unlockedSale: true });

    expect(await screen.findByRole("button", { name: "Export PDF" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Export PDF \(/ })).toBeNull();
    expect(
      screen.queryByRole("button", { name: /Partager|Copier le lien|nouveau lien/ }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Désactiver" })).toBeNull();
    expect(document.body.textContent).not.toContain("Partage");
  });

  it("offers no sharing in the compact actions of the sale page either", async () => {
    mocks.fetchReports.mockResolvedValue({ reports: [sharedReport], plan: freePlan });
    renderActions({ unlockedSale: true });

    await waitFor(() => expect(mocks.fetchReports).toHaveBeenCalled());
    expect(screen.getByRole("button", { name: "Export PDF" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Sauvegarder|Rapport sauvegardé/ })).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: /Partager le rapport|Copier le lien|nouveau lien/ }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Désactiver le lien du rapport" })).toBeNull();
  });

  it("keeps the quota of the offer on the label for a subscriber", async () => {
    mocks.fetchReports.mockResolvedValue({
      reports: [],
      plan: { label: "Analyse", limits: { pdfExportsPerMonth: 30, reportEditing: "full" } },
    });
    renderActions({ compact: false });
    expect(await screen.findByRole("button", { name: "Export PDF (30/mois)" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Partager" })).toBeTruthy();
  });
});
