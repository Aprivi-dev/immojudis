// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SelectedSale } from "@/lib/search/sale-comparison";

/**
 * Tout ce qui sort du navigateur passe par `apiRequest` (nos routes) ou par le client Supabase : les deux
 * sont remplacés ici, et rien d'autre.
 */
const network = vi.hoisted(() => ({ api: vi.fn(), rpc: vi.fn(), view: vi.fn() }));
vi.mock("@/lib/client-api-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/client-api-core")>()),
  apiRequest: network.api,
}));
vi.mock("@/integrations/supabase/lazy", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/integrations/supabase/lazy")>()),
  getSupabase: async () => ({
    rpc: network.rpc,
    from: (name: string) => {
      const query = {
        select: () => query,
        eq: () => query,
        maybeSingle: async () => ({ data: network.view(name), error: null }),
      };
      return query;
    },
  }),
}));
vi.mock("@/lib/search/pepite-filter", () => ({ fetchPepiteSaleIds: async () => new Set() }));
const shared = vi.hoisted(() => ({ row: null as unknown }));
vi.mock("@/integrations/supabase/client.server", () => {
  const query = {
    select: () => query,
    eq: () => query,
    maybeSingle: async () => ({ data: shared.row, error: null }),
  };
  return { supabaseAdmin: { from: () => query } };
});
vi.mock("server-only", () => ({}));
vi.mock("@/lib/entitlements.server", () => ({ resolvePlanEntitlements: vi.fn() }));
vi.mock("@/lib/sale-publication-guard", () => ({
  getPublicationVisibleSaleIds: async (ids: string[]) => new Set(ids),
  isWithdrawnStatus: () => false,
  publicationVisibleRows: (rows: unknown[]) => rows,
}));
vi.mock("@/lib/withdrawn-sales.server", () => ({
  readAnswerableSaleIds: async (ids: string[]) => new Set(ids),
  readWithdrawnSalesOrNone: async () => new Map(),
}));

import SharedSaleComparisonPage from "@/app/comparaisons/[token]/page";
import { useComparisonAccount } from "@/hooks/use-comparison-account";
import SaleComparisonDialog from "./SaleComparisonDialog";

const VISIT = "12 rue Privée, 2 janvier 2027";
const SALES = ["a", "b"].map(
  (letter): SelectedSale => ({
    id: `7d335032-e935-4550-9347-ed22b0f6344${letter}`,
    city: "Lyon",
    department: "69",
    propertyType: "apartment",
    venueType: "tribunal",
    saleDate: "2027-01-06T13:00:00.000Z",
    startingPriceEur: 90_000,
    surfaceM2: 48,
    surfaceKind: "habitable",
    occupancy: "vacant",
    rooms: 2,
    bedrooms: 1,
    bathrooms: 1,
    pointsToVerify: [],
  }),
);

/** La fenêtre du compte, composée comme dans `SaleComparisonBar`. */
function AccountDialog({ userId = "user-1" }: { userId?: string | null }) {
  return (
    <SaleComparisonDialog
      open
      items={SALES}
      returnTo="/sales"
      userId={userId}
      {...useComparisonAccount(SALES, userId)}
      onOpenChange={vi.fn()}
      onRemove={vi.fn()}
      onRestore={vi.fn()}
      onRestoreFocus={vi.fn()}
    />
  );
}

function show(children: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{children}</QueryClientProvider>);
}

beforeEach(() => {
  vi.clearAllMocks();
  network.api.mockImplementation(async (path: string, options?: { method?: string }) => {
    if (path.startsWith("/api/feature-entitlements")) return { plan: { hasAnalysisAccess: false } };
    if (path.startsWith("/api/favorites/dossier")) return { dossier: { bidCeilingEur: 125_000 } };
    if (path === "/api/sale-analysis-sets" && options?.method !== "POST")
      return { sets: [], limit: 1, itemLimit: 3 };
    throw new Error("non simulé");
  });
  network.rpc.mockImplementation(async (name: string) =>
    name === "get_public_sale_details"
      ? { data: [{ has_visit_dates: true, document_count: 2 }], error: null }
      : { data: "under", error: null },
  );
  network.view.mockReturnValue({ id: "a", visit_dates: [VISIT] });
});
afterEach(cleanup);

describe("ce que le comparateur envoie et partage", () => {
  it("affiche le plafond et les visites au compte, sans les envoyer ni débloquer de vente", async () => {
    show(<AccountDialog />);
    expect(await screen.findAllByText(/125\s000\s€/)).toHaveLength(2);
    expect(await screen.findAllByText(VISIT)).toHaveLength(2);

    fireEvent.click(screen.getByRole("button", { name: "Enregistrer, partager et mentions" }));
    const save = screen.getByRole("button", { name: "Enregistrer" });
    await waitFor(() => expect((save as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(save);
    const sent = () => network.api.mock.calls.filter(([, options]) => options?.body);
    await waitFor(() => expect(sent()).toHaveLength(1));

    const [[path, { body }]] = sent();
    expect(path).toBe("/api/sale-analysis-sets");
    expect(body.summarySnapshot.items).toHaveLength(2);
    expect(JSON.stringify(body)).not.toMatch(
      /125|plafond|ceiling|bid|visit|Privée|pointsToVerify/i,
    );

    expect(network.api.mock.calls.map(([called]) => called).join(" ")).not.toMatch(/unlock/);
    expect(new Set(network.rpc.mock.calls.map(([name]) => name))).toEqual(
      new Set(["get_public_sale_details", "get_public_sale_market_gap_band"]),
    );
    expect(new Set(network.view.mock.calls.map(([name]) => name))).toEqual(
      new Set(["v_auction_sales_discovery"]),
    );
  });

  it("n'affiche jamais à un compte le plafond du précédent, même sans remonter la fenêtre", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const dialog = (userId: string | null) => (
      <QueryClientProvider client={client}>
        <AccountDialog userId={userId} />
      </QueryClientProvider>
    );
    const { rerender } = render(dialog("user-1"));
    expect(await screen.findAllByText(/125\s000\s€/)).toHaveLength(2);

    // Compte suivant : ses lectures n'ont pas encore répondu.
    const answers: ((value: unknown) => void)[] = [];
    const answer = network.api.getMockImplementation()!;
    network.api.mockImplementation((path: string, options?: { method?: string }) =>
      path.startsWith("/api/favorites/dossier")
        ? new Promise((resolve) => answers.push(resolve))
        : answer(path, options),
    );
    rerender(dialog("user-2"));
    expect(screen.queryByText(/125\s000\s€/)).toBeNull();
    await waitFor(() => expect(answers).toHaveLength(2));
    for (const resolve of answers) resolve({ dossier: { bidCeilingEur: 70_000 } });
    expect(await screen.findAllByText(/70\s000\s€/)).toHaveLength(2);

    rerender(dialog(null));
    expect(screen.queryByText(/70\s000\s€|125\s000\s€/)).toBeNull();
    expect(screen.queryByRole("rowheader", { name: "Mon enchère plafond" })).toBeNull();
  });

  it("ne lit ni plafond ni visite sur la page partagée, même présents dans une vieille sauvegarde", async () => {
    shared.row = {
      name: "Ma sélection",
      shared_snapshot: {
        version: 1,
        items: SALES.map((sale) => ({ ...sale, bidCeilingEur: 125_000, visits: [VISIT] })),
      },
      shared_at: "2026-12-01T10:00:00.000Z",
      share_expires_at: "2099-01-01T00:00:00.000Z",
      updated_at: "2026-12-01T10:00:00.000Z",
    };
    const params = Promise.resolve({ token: "AbCdEfGhIjKlMnOpQrStUvWxYz012_-9" });
    show(await SharedSaleComparisonPage({ params }));

    expect(await screen.findAllByText("Annoncée : dates avec un compte gratuit")).toHaveLength(2);
    expect(screen.getAllByText("Libre")).toHaveLength(2);
    expect(
      screen.getByText(/viennent de l’instantané ; .* sont lus à l’ouverture\.$/),
    ).toBeTruthy();
    expect(document.body.innerHTML).not.toMatch(/125|plafond|Privée/i);
    expect(network.api).not.toHaveBeenCalled();
    expect(network.view).not.toHaveBeenCalled();
  });
});
