// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SaleDetailPage } from "./sale-detail-page";
import { EXAMPLE_SALE } from "@/lib/example-sale";
import { salePublicPreview } from "@/lib/sale-procedure";

// La vraie fiche publique (`SalePublicPreview`), rendue par chacun des trois chemins de la page : la page
// doit lui transmettre les frais à la mise à prix calculés par le serveur.
const mocks = vi.hoisted(() => ({
  authenticated: false,
  authLoading: false,
  entitlements: vi.fn(),
  preview: vi.fn(),
}));
vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({
    session: mocks.authenticated ? { user: { id: "test", user_metadata: {} } } : null,
    loading: mocks.authLoading,
    authError: null,
    authErrorKind: null,
    retry: vi.fn(),
  }),
}));
vi.mock("@/integrations/supabase/lazy", () => ({ hasSupabaseAuthHint: () => false }));
vi.mock("@/hooks/use-viewed-sales", () => ({ markSaleViewed: vi.fn() }));
vi.mock("@/lib/client-api", () => ({
  fetchSaleUnlockStatus: vi.fn(),
  unlockSaleRequest: vi.fn(),
}));
vi.mock("@/lib/client-billing", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/client-billing")>()),
  fetchAccessPlan: mocks.entitlements,
}));
vi.mock("@/lib/queries", () => ({ getSaleById: vi.fn(), getSalePreviewById: mocks.preview }));
vi.mock("@/lib/sale-lawyer-fact-sources.client", () => ({
  getSaleLawyerFactSources: async () => [],
}));
vi.mock("@/lib/sale-document-fact-sources.client", () => ({
  getSaleDocumentFactSources: async () => [],
}));
vi.mock("@/lib/sale-lawyer-pieces.client", () => ({
  getSaleLawyerPieces: async () => ({ pieces: [], facts: [] }),
}));
// Les blocs chargés à part (vues des comptes, sections du bas de la fiche) ne servent pas ici.
vi.mock("next/dynamic", () => ({ default: () => () => null }));
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  useSearchParams: () => new URLSearchParams(window.location.search),
}));

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  mocks.authenticated = false;
  mocks.authLoading = false;
});

const SALE = { ...EXAMPLE_SALE, id: "sale" };
const FEES = {
  stepLabel: "Frais de la vente",
  amount: 12_345,
  preliminaryFees: 5_000,
  lawyerFees: 1_500,
};

function renderPage(initialData?: { sale: null; preview: ReturnType<typeof salePublicPreview> }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <SaleDetailPage id="sale" initialData={initialData} startingPriceFees={FEES} />
    </QueryClientProvider>,
  );
}

const feesLine = () => screen.getByText("Frais de la vente estimés à la mise à prix");

describe("frais à la mise à prix transmis à la fiche publique", () => {
  it("pendant que la session se restaure, sur l'aperçu rendu par le serveur", () => {
    mocks.authLoading = true;
    renderPage({ sale: null, preview: salePublicPreview(SALE) });
    expect(feesLine()).toBeTruthy();
  });

  it("pendant que les droits d'un compte connecté sont lus", () => {
    mocks.authenticated = true;
    mocks.entitlements.mockReturnValue(new Promise(() => undefined));
    renderPage({ sale: null, preview: salePublicPreview(SALE) });
    expect(screen.getByText("Vérification de votre compte…")).toBeTruthy();
    expect(feesLine()).toBeTruthy();
  });

  it("pour un visiteur dont le navigateur lit lui-même l'aperçu", async () => {
    mocks.preview.mockResolvedValue(SALE);
    renderPage();
    expect(await screen.findByText("Frais de la vente estimés à la mise à prix")).toBeTruthy();
    expect(screen.queryByText("Vérification de votre compte…")).toBeNull();
  });
});
