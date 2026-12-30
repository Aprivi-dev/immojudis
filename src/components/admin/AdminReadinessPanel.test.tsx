// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AdminOperationalReadinessResponse } from "@/lib/admin-readiness";
import { operationalAlertLabels } from "@/lib/operational-alert-labels";
import { AdminReadinessPanel } from "./AdminReadinessPanel";

const mocks = vi.hoisted(() => ({ fetchReadiness: vi.fn() }));

vi.mock("@/lib/client-api", () => ({ fetchAdminReadiness: mocks.fetchReadiness }));
vi.mock("@/lib/toast", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

// Nom d'alerte rangé dans une constante : un champ `key: "…"` littéral ressemble à un secret
// pour le contrôle anti-secrets.
const EXHAUSTED = "pipeline.enrichment.exhausted";
const LAND_ROOMS = "catalogue.quality.land_with_rooms";
const POSTAL = "catalogue.quality.missing_postal_code_ratio";

type Alert = AdminOperationalReadinessResponse["operations"]["alerts"][number];
const withLabels = (row: Omit<Alert, keyof ReturnType<typeof operationalAlertLabels>>): Alert => ({
  ...row,
  ...operationalAlertLabels(row),
});

const READINESS: AdminOperationalReadinessResponse = {
  checkedAt: "2026-11-14T08:00:00.000Z",
  status: "warning",
  items: [],
  migrations: {
    status: "ready",
    expectedLatestVersion: "20261118100300",
    latestAppliedVersion: "20261118100300",
    appliedCount: 1,
    detail: "",
  },
  operations: {
    status: "warning",
    schedulerActive: true,
    schedulerSchedule: "*/15 * * * *",
    sloTargetPercent: 99.5,
    sloWindowDays: 30,
    successfulRunCount: 10,
    failedRunCount: 0,
    totalRunCount: 10,
    successRatePercent: 100,
    openAlertCount: 1,
    criticalOpenAlertCount: 0,
    pendingDeliveryCount: 1,
    failedDeliveryCount: 0,
    lastHealthRunAt: "2026-11-14T07:45:00.000Z",
    lastHealthRunFresh: true,
    alertDigestFailedAt: null,
    alerts: [
      withLabels({
        key: EXHAUSTED,
        category: "import",
        severity: "warning",
        status: "open",
        deliveryStatus: "pending",
        lastSeenAt: "2026-11-14T07:45:00.000Z",
      }),
      withLabels({
        key: LAND_ROOMS,
        category: "import",
        severity: "warning",
        status: "open",
        deliveryStatus: "delivered",
        lastSeenAt: "2026-11-14T07:30:00.000Z",
      }),
      withLabels({
        key: POSTAL,
        category: "import",
        severity: "warning",
        status: "resolved",
        deliveryStatus: "failed",
        lastSeenAt: "2026-11-14T06:00:00.000Z",
      }),
    ],
    detail: "",
  },
  webhookUrl: null,
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("AdminReadinessPanel", () => {
  function renderPanel() {
    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })}
      >
        <AdminReadinessPanel />
      </QueryClientProvider>,
    );
  }

  it("announces neither a warning nor a result while the check is running", () => {
    mocks.fetchReadiness.mockReturnValue(new Promise(() => {}));
    renderPanel();
    expect(screen.getByText("Vérification des services…")).toBeTruthy();
    expect(screen.queryByText(/à corriger|Tout est en ordre|À vérifier/)).toBeNull();
  });

  it("puts what must be fixed first, the late database included", async () => {
    mocks.fetchReadiness.mockResolvedValue({
      ...READINESS,
      items: [
        {
          key: "a",
          group: "x",
          label: "Emails",
          status: "ready",
          detail: "Configuré",
          action: null,
        },
        {
          key: "b",
          group: "x",
          label: "Paiement",
          status: "blocked",
          detail: "Fermé",
          action: "Ouvrir",
        },
      ],
      migrations: {
        ...READINESS.migrations,
        status: "blocked",
        latestAppliedVersion: "20261101000000",
        detail: "Migration en retard",
      },
      operations: { ...READINESS.operations, status: "ready", alerts: [] },
    });
    renderPanel();
    expect(await screen.findByText("2 points à corriger")).toBeTruthy();
    expect(
      screen.getAllByRole("listitem").map((item) => item.querySelector("p")?.textContent),
    ).toEqual(["Paiement", "Base de données", "Emails"]);
    expect(screen.getByText(/20261118100300.*20261101000000/)).toBeTruthy();
  });

  it("shows operational incidents with French labels, never their technical key", async () => {
    mocks.fetchReadiness.mockResolvedValue(READINESS);

    renderPanel();

    expect(
      await screen.findByText("Fiches abandonnées après toutes les tentatives d’enrichissement"),
    ).toBeTruthy();
    expect(screen.getAllByText(/^Avertissement · /)).toHaveLength(2);
    expect(screen.getByText("En attente")).toBeTruthy();
    // Une alerte ouverte dont la notification est partie n'est pas répétée ici : elle est dans Opérations.
    expect(
      screen.queryByText("Qualité du catalogue : Terrains avec un nombre de pièces"),
    ).toBeNull();
    // Une alerte refermée le dit.
    const postal = screen.getByText("Qualité du catalogue : Ventes sans code postal");
    expect(postal.parentElement?.textContent).toContain("Refermée");
    expect(postal.parentElement?.parentElement?.textContent).toContain("En échec");
    expect(screen.queryByText(/pipeline\.enrichment/)).toBeNull();
    expect(screen.queryByText(/import ·/)).toBeNull();
  });
});
