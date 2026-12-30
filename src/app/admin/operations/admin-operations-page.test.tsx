// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AdminDashboardCountsData, AdminDashboardRunsData } from "@/lib/admin.server";
import { operationalAlertLabels } from "@/lib/operational-alert-labels";
import { AdminOperationsPage } from "./admin-operations-page";

const mocks = vi.hoisted(() => ({
  fetchRuns: vi.fn(),
  fetchCounts: vi.fn(),
  startScroll: vi.fn(),
  fetchReadiness: vi.fn(),
  toast: { error: vi.fn(), info: vi.fn(), success: vi.fn() },
}));

vi.mock("@/components/admin/AdminPipelinePanel", () => ({
  AdminPipelinePanel: () => <div data-testid="pipeline-panel" />,
}));

vi.mock("@/components/admin/AdminWithheldSalesPanel", () => ({
  WITHHELD_SALES_QUERY_KEY: "admin-withheld-sales",
  AdminWithheldSalesPanel: () => <div data-testid="withheld-sales-panel" />,
}));

vi.mock("@/components/admin/AdminShell", () => ({
  AdminPanel: ({ children }: { children: ReactNode }) => <section>{children}</section>,
  AdminPrimaryButton: ({
    children,
    ...props
  }: { children: ReactNode } & Record<string, unknown>) => (
    <button type="button" {...props}>
      {children}
    </button>
  ),
  AdminSectionHeading: ({ title, action }: { title: string; action?: ReactNode }) => (
    <div>
      <h2>{title}</h2>
      {action}
    </div>
  ),
  AdminShell: ({
    children,
    onRefresh,
    isRefreshing,
  }: {
    children: ReactNode;
    onRefresh?: () => void;
    isRefreshing?: boolean;
  }) => (
    <main>
      <button type="button" onClick={onRefresh} disabled={isRefreshing}>
        {isRefreshing ? "Actualisation…" : "Actualiser"}
      </button>
      {children}
    </main>
  ),
}));

vi.mock("@/lib/client-api", () => ({
  fetchAdminDashboardRuns: mocks.fetchRuns,
  fetchAdminDashboardCounts: mocks.fetchCounts,
  startAdminScrollRequest: mocks.startScroll,
  fetchAdminReadiness: mocks.fetchReadiness,
}));

vi.mock("@/lib/toast", () => ({ toast: mocks.toast }));

// L'onglet est écrit dans l'adresse : chaque test repart de l'onglet par défaut.
beforeEach(() => window.history.replaceState(null, "", "/admin/operations"));

const RUNS: AdminDashboardRunsData = {
  checkedAt: "2026-09-19T08:00:00.000Z",
  adminEmail: "admin@example.test",
  runner: { instantDispatchConfigured: true, mode: "queue_worker" },
  stats: { queuedRuns: 0, runningRuns: 0, failedRuns: 0 },
  runs: [
    {
      id: "run-1",
      status: "succeeded",
      source: "all",
      useLlm: true,
      startedAt: "2026-09-19T07:00:00.000Z",
      finishedAt: "2026-09-19T07:05:00.000Z",
      createdAt: "2026-09-19T07:00:00.000Z",
      updatedAt: "2026-09-19T07:05:00.000Z",
      summary: { collected: 2, deduplicated: 1, upserted: 1 },
      errors: {},
    },
  ],
  secondFactorExposures: [],
};

// Nom d'alerte rangé dans une constante : un champ `key: "…"` littéral ressemble à un secret
// pour le contrôle anti-secrets.
const NOTAIRES_STALE = "pipeline.source.notaires.stale_listings";

const COUNTS: AdminDashboardCountsData = {
  checkedAt: "2026-09-19T08:00:00.000Z",
  counts: {
    sales: 12,
    documents: 8,
    extractions: 5,
    riskOccurrences: 1,
    scoreFactors: 4,
    runs: 1,
  },
};

beforeEach(() => {
  mocks.fetchRuns.mockResolvedValue(RUNS);
  mocks.fetchCounts.mockResolvedValue(COUNTS);
  mocks.startScroll.mockResolvedValue({ message: "Traitement demandé", run: RUNS.runs[0] });
  mocks.fetchReadiness.mockResolvedValue({
    operations: {
      openAlertCount: 1,
      alerts: [
        {
          key: NOTAIRES_STALE,
          category: "import",
          severity: "warning",
          status: "open",
          deliveryStatus: "delivered",
          lastSeenAt: "2026-09-19T07:30:00.000Z",
          ...operationalAlertLabels({
            key: NOTAIRES_STALE,
            severity: "warning",
            status: "open",
            deliveryStatus: "delivered",
          }),
        },
      ],
    },
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function renderOperations() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <AdminOperationsPage />
    </QueryClientProvider>,
  );
}

describe("AdminOperationsPage", () => {
  it("loads runs, but not the table counts until the Documents tab", async () => {
    renderOperations();
    await screen.findByRole("heading", { name: "Lancer une collecte" });
    await waitFor(() => expect(mocks.fetchRuns).toHaveBeenCalledTimes(1));
    expect(mocks.fetchCounts).not.toHaveBeenCalled();
    expect(screen.getByTestId("withheld-sales-panel")).toBeTruthy();

    fireEvent.click(screen.getByRole("tab", { name: "Documents" }));
    expect(screen.queryByTestId("withheld-sales-panel")).toBeNull();
    expect(await screen.findByText("Documents indexés")).toBeTruthy();
    await waitFor(() => expect(mocks.fetchCounts).toHaveBeenCalledTimes(1));
    expect(await screen.findByText("8")).toBeTruthy();
  });

  it("shows neither the AI summary coverage nor its backfill, both removed from the pipeline", async () => {
    renderOperations();

    expect(await screen.findByRole("button", { name: "Relancer" })).toBeTruthy();
    expect(screen.queryByText(/couverture IA/i)).toBeNull();
    expect(screen.queryByLabelText(/des synthèses prêtes/)).toBeNull();
    expect(screen.queryByText(/annonces? à traiter/)).toBeNull();
    expect(screen.queryByText(/Synthèse IA/i)).toBeNull();
    expect(screen.queryByRole("button", { name: "Lancer le backfill" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Enrichissement IA" })).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: "Alertes" }));
    expect(await screen.findByRole("heading", { name: "Alertes ouvertes" })).toBeTruthy();
    expect(screen.queryByText("Synthèses IA à traiter")).toBeNull();
  });

  it("exposes its sections as tabs and loads the open alerts only on the Alertes tab", async () => {
    renderOperations();
    const collections = await screen.findByRole("tab", { name: "Collectes" });
    expect(collections.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("tablist", { name: "Rubriques des opérations" })).toBeTruthy();
    expect(screen.getByRole("tabpanel").getAttribute("aria-labelledby")).toBe(collections.id);
    // Seul l'onglet actif pointe vers un panneau : les autres panneaux n'existent pas.
    expect(collections.getAttribute("aria-controls")).toBe(screen.getByRole("tabpanel").id);
    expect(screen.getByRole("tab", { name: "Documents" }).getAttribute("aria-controls")).toBeNull();
    expect(mocks.fetchReadiness).not.toHaveBeenCalled();

    fireEvent.keyDown(collections, { key: "End" });
    expect(screen.getByRole("tab", { name: "Alertes" }).getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(screen.getByRole("tab", { name: "Alertes" }), { key: "Home" });
    expect(collections.getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(collections, { key: "ArrowLeft" });
    const alerts = screen.getByRole("tab", { name: "Alertes" });
    expect(alerts.getAttribute("aria-selected")).toBe("true");
    expect(collections.getAttribute("aria-selected")).toBe("false");

    expect(
      await screen.findByText("Source Immobilier.notaires : fiches non revérifiées à temps"),
    ).toBeTruthy();
    expect(mocks.fetchReadiness).toHaveBeenCalledTimes(1);
    // Les trois compteurs d'exécutions, répétés de l'accueil, ont laissé place aux alertes.
    expect(screen.queryByText("Runs en file")).toBeNull();
    expect(screen.queryByText("Runs échoués récents")).toBeNull();
  });

  it("keeps the open tab in the address", async () => {
    window.history.replaceState(null, "", "/admin/operations?onglet=alertes");
    renderOperations();
    const alerts = await screen.findByRole("tab", { name: "Alertes" });
    expect(alerts.getAttribute("aria-selected")).toBe("true");
    fireEvent.click(screen.getByRole("tab", { name: "Documents" }));
    expect(window.location.search).toBe("?onglet=documents");
  });

  it("never says there is no collection when the list could not be read", async () => {
    mocks.fetchRuns.mockRejectedValue(new Error("lecture impossible"));
    renderOperations();
    expect(
      await screen.findByText("Collectes indisponibles.", {}, { timeout: 5_000 }),
    ).toBeTruthy();
    expect(screen.queryByText("Aucune collecte trouvée.")).toBeNull();
  });

  it("refreshes the active dashboard queries from the section toolbar", async () => {
    renderOperations();
    await screen.findByRole("heading", { name: "Lancer une collecte" });

    fireEvent.click(screen.getByRole("button", { name: "Actualiser" }));

    await waitFor(() => expect(mocks.fetchRuns).toHaveBeenCalledTimes(2));
  });

  it("refreshes the run history after a rejected dispatch", async () => {
    mocks.startScroll.mockRejectedValue(new Error("GitHub Actions a répondu HTTP 403"));
    renderOperations();
    await screen.findByRole("button", { name: "Relancer" });
    fireEvent.click(screen.getByRole("button", { name: "Lancer" }));
    fireEvent.click(await screen.findByRole("button", { name: "Lancer la collecte" }));
    await waitFor(() => expect(mocks.fetchRuns).toHaveBeenCalledTimes(2));
  });

  it("asks for confirmation before launching, and sends nothing when cancelled", async () => {
    renderOperations();
    await screen.findByRole("button", { name: "Relancer" });

    fireEvent.click(screen.getByRole("button", { name: "Lancer" }));
    const dialog = await screen.findByRole("dialog", { name: "Lancer une collecte ?" });
    expect(dialog.textContent).toContain("Toutes les sources");
    expect(mocks.startScroll).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Annuler" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(mocks.startScroll).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Lancer" }));
    fireEvent.click(await screen.findByRole("button", { name: "Lancer la collecte" }));
    await waitFor(() =>
      expect(mocks.startScroll).toHaveBeenCalledWith({
        data: { source: "all", mode: "collect", confirm: true },
      }),
    );
    expect(mocks.startScroll).toHaveBeenCalledTimes(1);
  });

  it("asks for the same confirmation before a restart", async () => {
    renderOperations();
    fireEvent.click(await screen.findByRole("button", { name: "Relancer" }));
    expect(mocks.startScroll).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole("button", { name: "Lancer la collecte" }));
    await waitFor(() =>
      expect(mocks.startScroll).toHaveBeenCalledWith({
        data: { source: "all", mode: "collect", confirm: true },
      }),
    );
  });

  it("shows the refusal of a second collection as the server words it", async () => {
    const refusal =
      "Une collecte de cette source est déjà en file ou en cours. Suivez-la dans l'historique des runs et attendez sa fin avant d'en lancer une autre.";
    mocks.startScroll.mockRejectedValue(Object.assign(new Error(refusal), { status: 409 }));
    renderOperations();
    await screen.findByRole("button", { name: "Relancer" });
    fireEvent.click(screen.getByRole("button", { name: "Lancer" }));
    fireEvent.click(await screen.findByRole("button", { name: "Lancer la collecte" }));
    await waitFor(() => expect(mocks.toast.error).toHaveBeenCalledWith(refusal));
  });

  it("nomme en français la source d'une collecte", async () => {
    mocks.fetchRuns.mockResolvedValue({
      ...RUNS,
      runs: [{ ...RUNS.runs[0], source: "encheres_publiques" }],
    });
    renderOperations();
    await screen.findByRole("button", { name: "Relancer" });
    // Le tableau des collectes et le détail de la collecte choisie.
    expect(screen.getAllByText("Enchères Publiques", { selector: "span, dd" })).toHaveLength(2);
    expect(screen.queryByText("encheres_publiques")).toBeNull();
  });

  it.each([
    ["running", "avoventes"],
    ["queued", "all"],
    ["failed", "source-detail-worker"],
    ["failed", "llm-description-backfill"],
    ["failed", null],
  ])("does not restart %s / %s as a full collection", async (status, source) => {
    mocks.fetchRuns.mockResolvedValue({
      ...RUNS,
      runs: [{ ...RUNS.runs[0], status, source }],
    });
    renderOperations();
    const restart = await screen.findByRole("button", { name: "Relancer" });
    expect((restart as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(restart);
    expect(mocks.startScroll).not.toHaveBeenCalled();
  });

  it.each(["llm_backfill", "llm_description_backfill"])(
    "never restarts a former AI description backfill (%s)",
    async (mode) => {
      mocks.fetchRuns.mockResolvedValue({
        ...RUNS,
        runs: [
          {
            ...RUNS.runs[0],
            source: "llm-description-backfill",
            status: "failed",
            summary: { mode, limit: 7 },
          },
        ],
      });
      renderOperations();
      const restart = await screen.findByRole("button", { name: "Relancer" });
      expect((restart as HTMLButtonElement).disabled).toBe(true);
      fireEvent.click(restart);
      expect(mocks.startScroll).not.toHaveBeenCalled();
    },
  );
});
