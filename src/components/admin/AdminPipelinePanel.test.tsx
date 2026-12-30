// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PipelineSourceState, PipelineStatus } from "@/lib/pipeline-status";

const mocks = vi.hoisted(() => ({ fetchStatus: vi.fn(), setEnabled: vi.fn() }));

vi.mock("@/lib/client-api", () => ({
  fetchPipelineStatus: mocks.fetchStatus,
  setPipelineSourceEnabled: mocks.setEnabled,
}));
vi.mock("@/lib/toast", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { AdminPipelinePanel } from "./AdminPipelinePanel";

function source(overrides: Partial<PipelineSourceState>): PipelineSourceState {
  return {
    source_name: "encheres_immobilieres",
    enabled: true,
    availability: "available",
    last_inventory_complete_at: null,
    last_publication_complete_at: "2026-10-08T05:30:00Z",
    next_inventory_at: "2026-10-23T12:00:00Z",
    suspended_until: null,
    suspension_reason: null,
    last_error: null,
    ...overrides,
  };
}

function status(sources: PipelineSourceState[]): PipelineStatus {
  return {
    usage: {
      ai_requests: 0,
      ai_estimated_usd: 0,
      ai_unpriced_requests: 0,
      daily_ai_budget_usd: 5,
      runner_seconds: 0,
    },
    sources,
    control: {
      enabled: true,
      source_details_enabled: true,
      max_ai_predictions_per_run: 10,
      daily_ai_budget_usd: 5,
      observation_started_at: null,
      updated_at: "2026-10-23T00:00:00Z",
    },
    observations: [],
    alerts: [],
  };
}

// Noms d'alerte rangés dans des constantes : un champ `alert_key: "…"` littéral ressemble à un
// secret pour le contrôle anti-secrets.
const SOURCE_STALE = "pipeline.source.encheres_immobilieres.stale_listings";
const ENRICHMENT_STALLED = "pipeline.enrichment.stalled";

function renderPanel(onShowAlerts?: () => void) {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })}
    >
      <AdminPipelinePanel onShowAlerts={onShowAlerts} />
    </QueryClientProvider>,
  );
}

describe("AdminPipelinePanel", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("names what blocks the complete publication of a source", async () => {
    mocks.fetchStatus.mockResolvedValue(
      status([
        source({
          coverage: {
            publication_published: 190,
            publication_pending: 3,
            publication_blockers: ["inventory_incomplete", "run_not_succeeded"],
          },
        }),
      ]),
    );

    renderPanel();

    expect(
      await screen.findByText("Bloquée par : inventory_incomplete, run_not_succeeded."),
    ).toBeTruthy();
  });

  it("shows nothing when no blocker is recorded", async () => {
    mocks.fetchStatus.mockResolvedValue(
      status([
        source({
          source_name: "agrasc",
          coverage: { publication_published: 12, publication_pending: 0, publication_blockers: [] },
        }),
      ]),
    );

    renderPanel();

    await screen.findByText("AGRASC");
    expect(screen.getByRole("button", { name: /^(Suspendre|Activer) AGRASC$/ })).toBeTruthy();
    expect(screen.queryByText(/Bloquée par/)).toBeNull();
  });

  it("counts the open collection alerts and points to the Alertes tab, without a second list", async () => {
    mocks.fetchStatus.mockResolvedValue({
      ...status([source({})]),
      alerts: [
        {
          alert_key: SOURCE_STALE,
          status: "open",
          notification_status: "pending",
          notification_event: "opened",
        },
        {
          alert_key: ENRICHMENT_STALLED,
          status: "resolved",
          notification_status: "delivered",
          notification_event: "resolved",
        },
      ],
    });

    const showAlerts = vi.fn();
    renderPanel(showAlerts);

    expect(await screen.findByText(/^1 alerte de collecte ouverte\./)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Voir les alertes" }));
    expect(showAlerts).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/pipeline\./)).toBeNull();
  });

  it("suspends a source only after a confirmation, and activates it at once", async () => {
    mocks.fetchStatus.mockResolvedValue(
      status([source({ source_name: "agrasc" }), source({ source_name: "vench", enabled: false })]),
    );
    mocks.setEnabled.mockResolvedValue(undefined);
    renderPanel();

    fireEvent.click(await screen.findByRole("button", { name: "Suspendre AGRASC" }));
    const dialog = await screen.findByRole("dialog", {
      name: "Suspendre la collecte de AGRASC ?",
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Annuler" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(mocks.setEnabled).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Suspendre AGRASC" }));
    fireEvent.click(await screen.findByRole("button", { name: "Suspendre la collecte" }));
    await waitFor(() => expect(mocks.setEnabled).toHaveBeenCalledWith("agrasc", false));

    fireEvent.click(screen.getByRole("button", { name: "Activer Vench" }));
    await waitFor(() => expect(mocks.setEnabled).toHaveBeenCalledWith("vench", true));
  });
});
