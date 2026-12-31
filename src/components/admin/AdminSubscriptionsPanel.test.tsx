// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { adminPageMeta } from "@/lib/admin-pagination";
import type {
  AdminSubscriptionListResponse,
  AdminSubscriptionSummary,
} from "@/lib/admin-subscriptions";

const mocks = vi.hoisted(() => ({ list: vi.fn(), grant: vi.fn() }));

vi.mock("@/lib/client-api", () => ({
  fetchAdminSubscriptions: mocks.list,
  grantAdminSubscription: mocks.grant,
}));
vi.mock("@/lib/toast", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { AdminSubscriptionsPanel } from "./AdminSubscriptionsPanel";

const TOTAL = 51;

function subscription(index: number): AdminSubscriptionSummary {
  return {
    userId: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
    email: `client${index}@exemple.fr`,
    planCode: "analyse",
    status: "active",
    currentPeriodEnd: "2099-12-31T23:59:59.000Z",
    stripeCustomerId: null,
    stripeSubscriptionId: null,
    metadata: {},
    createdAt: "2026-11-01T09:00:00.000Z",
    updatedAt: "2026-11-01T09:00:00.000Z",
  };
}

function page({ offset = 0, limit = 50 }: { offset?: number; limit?: number }) {
  const count = Math.max(0, Math.min(limit, TOTAL - offset));
  return {
    subscriptions: Array.from({ length: count }, (_, index) => subscription(offset + index)),
    activeCount: TOTAL,
    truncated: true,
    ...adminPageMeta({ offset, limit, total: TOTAL }),
  } satisfies AdminSubscriptionListResponse;
}

function renderPanel() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <AdminSubscriptionsPanel />
    </QueryClientProvider>,
  );
}

describe("AdminSubscriptionsPanel", () => {
  beforeEach(() => {
    mocks.list.mockImplementation(async (input: { offset?: number }) => page(input));
  });
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("reaches the second page when there are 51 subscriptions", async () => {
    renderPanel();

    expect(await screen.findByText("1–50 sur 51 · page 1 sur 2")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Précédent — accès payants" })).toHaveProperty(
      "disabled",
      true,
    );

    fireEvent.click(screen.getByRole("button", { name: "Suivant — accès payants" }));

    expect(await screen.findByText("51–51 sur 51 · page 2 sur 2")).toBeTruthy();
    expect(mocks.list).toHaveBeenLastCalledWith({ offset: 50 });
    expect(screen.getByText("client50@exemple.fr")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Suivant — accès payants" })).toHaveProperty(
      "disabled",
      true,
    );

    fireEvent.click(screen.getByRole("button", { name: "Précédent — accès payants" }));
    expect(await screen.findByText("1–50 sur 51 · page 1 sur 2")).toBeTruthy();
  });

  it("n'affiche que l'erreur quand la liste échoue, pas l'état vide en plus", async () => {
    mocks.list.mockRejectedValue(new Error("Liste des abonnements indisponible"));
    renderPanel();

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Liste des abonnements indisponible");
    expect(screen.queryByText("Aucun accès payant attribué pour le moment")).toBeNull();
  });

  it("affiche le statut d'un accès en français", async () => {
    renderPanel();
    await screen.findByText("client0@exemple.fr");
    expect(screen.getAllByText("Actif").length).toBeGreaterThan(50);
    expect(screen.queryByText("active")).toBeNull();
  });

  it.each([
    {
      cas: "essai en cours",
      row: { status: "trialing", currentPeriodEnd: "2099-12-31T23:59:59.000Z" },
      attendu: "AnalyseEssai",
    },
    {
      cas: "essai fini",
      row: { status: "trialing", currentPeriodEnd: "2026-11-15T11:03:16.000Z" },
      attendu: "DécouverteEssai terminé",
    },
    {
      cas: "accès attribué fini",
      row: { status: "active", currentPeriodEnd: "2026-11-15T11:03:16.000Z" },
      attendu: "DécouverteAccès terminé",
    },
    {
      cas: "accès sans date de fin, qui n'ouvre rien",
      row: { status: "active", currentPeriodEnd: null },
      attendu: "DécouverteAccès terminé",
    },
    {
      cas: "paiement en retard, abonnement encore vivant",
      row: { status: "past_due", currentPeriodEnd: "2026-11-15T11:03:16.000Z" },
      attendu: "AnalysePaiement en retard",
    },
    {
      cas: "compte replacé en Découverte",
      row: { planCode: "decouverte", status: "active", currentPeriodEnd: null },
      attendu: "DécouverteActif",
    },
  ] satisfies { cas: string; row: Partial<AdminSubscriptionSummary>; attendu: string }[])(
    "affiche l'offre que le compte a aujourd'hui : $cas",
    async ({ row, attendu }) => {
      mocks.list.mockResolvedValue({
        ...page({}),
        subscriptions: [{ ...subscription(0), ...row }],
      });
      renderPanel();

      const email = await screen.findByText("client0@exemple.fr");
      expect(email.closest(".grid")?.textContent).toContain(`client0@exemple.fr${attendu}`);
    },
  );

  it("n'attribue un plan qu'après confirmation, avec le compte et le plan", async () => {
    mocks.grant.mockResolvedValue({
      subscription: subscription(0),
      resolvedUser: { id: "u", email: "client0@exemple.fr" },
    });
    renderPanel();
    fireEvent.change(await screen.findByLabelText("Email ou identifiant du compte"), {
      target: { value: "client0@exemple.fr" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Attribuer le plan" }));
    const dialog = await screen.findByRole("dialog", { name: "Attribuer le plan Analyse ?" });
    expect(dialog.textContent).toContain("client0@exemple.fr");
    expect(dialog.textContent).toContain("Actif, jusqu’au");
    expect(mocks.grant).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Attribuer" }));
    await waitFor(() => expect(mocks.grant).toHaveBeenCalledTimes(1));
    expect(mocks.grant.mock.calls[0][0].data.target).toBe("client0@exemple.fr");
  });

  it("laisse l'actualisation au bouton de l'en-tête de la vue", async () => {
    renderPanel();

    await screen.findByText("1–50 sur 51 · page 1 sur 2");
    expect(screen.queryByRole("button", { name: /actualiser/i })).toBeNull();
  });
});
