// @vitest-environment jsdom
import { Component, type ReactNode } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SaleDetailPage } from "./sale-detail-page";
import { EXAMPLE_SALE } from "@/lib/example-sale";
import { markSaleViewed } from "@/hooks/use-viewed-sales";
import * as queryKeys from "@/lib/query-keys";
import { rememberedSaleForSignup } from "@/lib/signup-return-sale";
import { salePublicPreview } from "@/lib/sale-procedure";

/** Aperçu que le serveur envoie : la vente et sa procédure, déjà lue par lui (`page.tsx`). */
function serverPreview(id: string) {
  return salePublicPreview({ ...EXAMPLE_SALE, id });
}

const mocks = vi.hoisted(() => ({
  scroll: vi.fn(),
  entitlements: vi.fn(),
  unlockStatus: vi.fn(),
  sheet: vi.fn(),
  unlock: vi.fn(),
  termsVersion: null as string | null,
  sale: vi.fn(),
  preview: vi.fn(),
  authenticated: true,
  authLoading: false,
  authError: null as string | null,
  authErrorKind: null as "expired" | "unavailable" | null,
  retry: vi.fn(),
  hint: false,
  lawyerSources: [] as Array<{ key: string; receivedOn: string; mode: string; sender: string }>,
  lawyerReads: [] as string[],
  documentSources: [] as Array<{ key: string; documentType: string | null; page: number }>,
  documentReads: [] as string[],
  lawyerPieces: { pieces: [] as unknown[], facts: [] as unknown[], accepted: {} },
  lawyerPieceReads: [] as string[],
  completion: vi.fn(),
  track: vi.fn(),
}));
vi.mock("@/lib/product-events", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/product-events")>()),
  trackProductEvent: mocks.track,
}));
vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({
    session: mocks.authenticated
      ? {
          user: {
            id: "test",
            user_metadata: mocks.termsVersion ? { terms_version: mocks.termsVersion } : {},
          },
        }
      : null,
    loading: mocks.authLoading,
    authError: mocks.authError,
    authErrorKind: mocks.authErrorKind,
    retry: mocks.retry,
  }),
}));
vi.mock("@/integrations/supabase/lazy", () => ({ hasSupabaseAuthHint: () => mocks.hint }));
vi.mock("@/hooks/use-viewed-sales", () => ({ markSaleViewed: vi.fn() }));
vi.mock("@/lib/client-api", () => ({
  fetchSaleUnlockStatus: mocks.unlockStatus,
  fetchSaleSheetContents: mocks.sheet,
  unlockSaleRequest: mocks.unlock,
}));
vi.mock("@/lib/client-billing", () => ({ fetchAccessPlan: mocks.entitlements }));
vi.mock("@/lib/queries", () => ({ getSaleById: mocks.sale, getSalePreviewById: mocks.preview }));
vi.mock("@/lib/sale-lawyer-fact-sources.client", () => ({
  getSaleLawyerFactSources: async (id: string) => {
    mocks.lawyerReads.push(id);
    return mocks.lawyerSources;
  },
}));
vi.mock("@/lib/sale-document-fact-sources.client", () => ({
  getSaleDocumentFactSources: async (id: string) => {
    mocks.documentReads.push(id);
    return mocks.documentSources;
  },
}));
vi.mock("@/lib/sale-lawyer-pieces.client", () => ({
  getSaleLawyerPieces: async (id: string) => {
    mocks.lawyerPieceReads.push(id);
    return mocks.lawyerPieces;
  },
}));
vi.mock("@/lib/sale-completion.client", () => ({ getSaleCompletion: mocks.completion }));
vi.mock("@/components/SimplifiedSaleDetailView", () => ({
  FreeSaleDetailView: ({
    unlockStatus,
    onSaleUnlocked,
    onUnlockStatusStale,
    purchaseReturn,
    partialRights,
    sheet,
  }: {
    unlockStatus?: { remaining: number | null } | null;
    onSaleUnlocked?: (result: unknown) => void;
    onUnlockStatusStale?: (status?: unknown) => void;
    purchaseReturn?: string | null;
    partialRights?: boolean | null;
    sheet?: unknown;
  }) => (
    <div>
      Offre Découverte
      <span data-testid="remaining">{String(unlockStatus?.remaining ?? "inconnu")}</span>
      <span data-testid="sheet">{typeof sheet === "string" ? sheet : JSON.stringify(sheet)}</span>
      <span data-testid="partial-rights">{String(partialRights)}</span>
      <span data-testid="purchase-return">{purchaseReturn ?? "aucun"}</span>
      <button type="button" onClick={() => onUnlockStatusStale?.()}>
        Relire l’état
      </button>
      <button
        type="button"
        onClick={() => onUnlockStatusStale?.({ ...unlockStatus, used: 1, remaining: 0 })}
      >
        Simuler le refus
      </button>
      <button
        type="button"
        onClick={() =>
          onSaleUnlocked?.({ unlocked: true, remaining: 2, alreadyUnlocked: false, consumed: true })
        }
      >
        Simuler le déblocage
      </button>
    </div>
  ),
  UnlockedSaleDetailView: ({ completion }: { completion?: string | null }) => (
    <div>
      Vente débloquée
      <span data-testid="completion">{String(completion)}</span>
    </div>
  ),
  SaleAutoUnlockNotice: () => (
    <div role="status">
      L’analyse complète de cette vente est ouverte : la première dont vous ouvrez la fiche. Il vous
      est rendu si la vente est retirée ou annulée
    </div>
  ),
  AnalysisSaleDetailView: ({
    sale,
  }: {
    sale: {
      lawyer_fact_sources?: unknown[];
      document_fact_sources?: unknown[];
      lawyer_pieces?: unknown[];
    };
  }) => (
    <div
      id="proofs"
      ref={(node) => {
        if (node) node.scrollIntoView = mocks.scroll;
      }}
    >
      Analyse premium
      <span data-testid="lawyer-sources">{sale.lawyer_fact_sources?.length ?? 0}</span>
      <span data-testid="document-sources">{sale.document_fact_sources?.length ?? 0}</span>
      <span data-testid="lawyer-pieces">{sale.lawyer_pieces?.length ?? 0}</span>
    </div>
  ),
}));
vi.mock("@/components/SalePublicPreview", () => ({
  SalePublicPreview: ({
    returnTo,
    verifyingAccount,
    procedure,
    partialRights,
  }: {
    returnTo: string;
    verifyingAccount?: boolean;
    procedure: unknown;
    partialRights?: boolean | null;
  }) => (
    <div>
      Aperçu public <span data-testid="return-to">{returnTo}</span>
      <span data-testid="preview-partial-rights">{String(partialRights)}</span>
      <span data-testid="preview-procedure">{JSON.stringify(procedure)}</span>
      {verifyingAccount ? (
        <span>Vérification de votre compte…</span>
      ) : (
        <span>Créer mon compte</span>
      )}
    </div>
  ),
}));
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/");
  vi.resetAllMocks();
  mocks.authenticated = true;
  mocks.authLoading = false;
  mocks.authError = null;
  mocks.authErrorKind = null;
  mocks.hint = false;
  mocks.termsVersion = null;
  mocks.lawyerSources = [];
  mocks.lawyerReads = [];
  mocks.documentSources = [];
  mocks.documentReads = [];
  mocks.lawyerPieces = { pieces: [], facts: [], accepted: {} };
  mocks.lawyerPieceReads = [];
});
describe("listing access resolution", () => {
  it("restores a deep-link anchor after asynchronous access and listing resolution", async () => {
    window.history.replaceState(null, "", "/sales/sale#proofs");
    mocks.entitlements.mockResolvedValue({ plan: { hasAnalysisAccess: true } });
    mocks.sale.mockResolvedValue({ ...EXAMPLE_SALE, id: "sale" });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <SaleDetailPage id="sale" />
      </QueryClientProvider>,
    );
    await waitFor(() =>
      expect(mocks.scroll).toHaveBeenCalledWith({ behavior: "instant", block: "start" }),
    );
    expect(screen.getByText("Analyse premium")).toBeTruthy();
  });

  it("reuses the server preview for visitors, then fetches authorized data after login", async () => {
    mocks.authenticated = false;
    const initialData = { sale: null, preview: serverPreview("sale") };
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const content = () => (
      <QueryClientProvider client={client}>
        <SaleDetailPage id="sale" initialData={initialData} />
      </QueryClientProvider>
    );
    const view = render(content());
    await screen.findByText("Aperçu public");
    expect(mocks.preview).not.toHaveBeenCalled();
    expect(mocks.sale).not.toHaveBeenCalled();
    mocks.authenticated = true;
    mocks.entitlements.mockResolvedValue({ plan: { hasAnalysisAccess: true } });
    mocks.sale.mockResolvedValue({ ...EXAMPLE_SALE, id: "sale" });
    view.rerender(content());
    await screen.findByText("Analyse premium");
    expect(mocks.sale).toHaveBeenCalledWith("sale", { discovery: false, unlocked: false });
  });

  it("joins the values sent by the prosecuting lawyer to the listing it reads", async () => {
    mocks.authenticated = true;
    mocks.entitlements.mockResolvedValue({ plan: { hasAnalysisAccess: true } });
    mocks.sale.mockResolvedValue({ ...EXAMPLE_SALE, id: "sale" });
    mocks.lawyerSources = [
      { key: "surface_m2", receivedOn: "2026-11-12", mode: "manual", sender: "lawyer" },
    ];
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <SaleDetailPage id="sale" />
      </QueryClientProvider>,
    );
    await screen.findByText("Analyse premium");
    await waitFor(() => expect(screen.getByTestId("lawyer-sources").textContent).toBe("1"));
    // Une seule lecture pour la vente, même si la fiche gratuite a été lue pendant la vérification des droits.
    expect(mocks.lawyerReads).toEqual(["sale"]);
  });

  it("joins the values read automatically in the pieces to the listing it reads", async () => {
    mocks.authenticated = true;
    mocks.entitlements.mockResolvedValue({ plan: { hasAnalysisAccess: true } });
    mocks.sale.mockResolvedValue({ ...EXAMPLE_SALE, id: "sale" });
    mocks.documentSources = [{ key: "rooms_count", documentType: "bail", page: 2 }];
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <SaleDetailPage id="sale" />
      </QueryClientProvider>,
    );
    await screen.findByText("Analyse premium");
    await waitFor(() => expect(screen.getByTestId("document-sources").textContent).toBe("1"));
    expect(mocks.documentReads).toEqual(["sale"]);
  });

  it("joins the pieces sent by the prosecuting lawyer, and the pages of their values, for an Analyse account", async () => {
    mocks.authenticated = true;
    mocks.entitlements.mockResolvedValue({ plan: { hasAnalysisAccess: true } });
    mocks.sale.mockResolvedValue({ ...EXAMPLE_SALE, id: "sale" });
    mocks.documentSources = [{ key: "rooms_count", documentType: "bail", page: 2 }];
    mocks.lawyerPieces = {
      accepted: {},
      pieces: [
        { documentType: "cahier_conditions_vente", receivedOn: "2026-11-13", pageCount: 48 },
      ],
      facts: [{ key: "app_surface_m2", documentType: "cahier_conditions_vente", page: 12 }],
    };
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <SaleDetailPage id="sale" />
      </QueryClientProvider>,
    );
    await screen.findByText("Analyse premium");
    await waitFor(() => expect(screen.getByTestId("lawyer-pieces").textContent).toBe("1"));
    // Les pages des valeurs de l'avocat rejoignent les mentions « relevée dans » de la lecture des pièces.
    await waitFor(() => expect(screen.getByTestId("document-sources").textContent).toBe("2"));
    expect(mocks.lawyerPieceReads).toEqual(["sale"]);
  });

  it("does not read the lawyer pieces of a visitor, of a sale it did not find, nor of the server page", async () => {
    mocks.authenticated = false;
    mocks.preview.mockResolvedValue({ ...EXAMPLE_SALE, id: "sale" });
    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <SaleDetailPage id="sale" />
      </QueryClientProvider>,
    );
    await screen.findByText("Aperçu public");
    expect(mocks.lawyerPieceReads).toEqual([]);
  });

  it("does not read the lawyer values of a sale it did not find, nor those the server already sent", async () => {
    mocks.authenticated = false;
    mocks.preview.mockResolvedValue(null);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const missing = render(
      <QueryClientProvider client={client}>
        <SaleDetailPage id="sale" />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(mocks.preview).toHaveBeenCalledWith("sale"));
    await screen.findByText(/Connectez-vous pour vérifier/);
    expect(mocks.lawyerReads).toEqual([]);
    expect(mocks.documentReads).toEqual([]);
    missing.unmount();

    render(
      <QueryClientProvider client={new QueryClient()}>
        <SaleDetailPage id="sale" initialData={{ sale: null, preview: serverPreview("sale") }} />
      </QueryClientProvider>,
    );
    await screen.findByText("Aperçu public");
    expect(mocks.lawyerReads).toEqual([]);
    expect(mocks.documentReads).toEqual([]);
  });

  it("shows the procedure the server read with its preview, without reading it again", async () => {
    mocks.authenticated = false;
    const preview = serverPreview("sale");
    render(
      <QueryClientProvider client={new QueryClient()}>
        <SaleDetailPage
          id="sale"
          initialData={{
            sale: null,
            preview: {
              ...preview,
              procedure: { ...preview.procedure, verificationStatus: "conflict" },
            },
          }}
        />
      </QueryClientProvider>,
    );
    expect(JSON.parse((await screen.findByTestId("preview-procedure")).textContent!)).toEqual({
      ...preview.procedure,
      verificationStatus: "conflict",
    });
    expect(mocks.preview).not.toHaveBeenCalled();
  });

  it("reads the procedure of a preview the browser fetched itself", async () => {
    mocks.authenticated = false;
    const sale = {
      ...EXAMPLE_SALE,
      id: "sale",
      sale_venue_type: "notary" as const,
      sale_procedure: null,
      source_blocks: null,
    };
    mocks.preview.mockResolvedValue(sale);
    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <SaleDetailPage id="sale" />
      </QueryClientProvider>,
    );
    const procedure = JSON.parse((await screen.findByTestId("preview-procedure")).textContent!);
    expect(procedure.venueType).toBe("notary");
    expect(procedure).toEqual(salePublicPreview(sale).procedure);
  });

  it("does not reuse a preview belonging to another listing", async () => {
    mocks.authenticated = false;
    mocks.preview.mockResolvedValue({ ...EXAMPLE_SALE, id: "sale" });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <SaleDetailPage id="sale" initialData={{ sale: null, preview: serverPreview("other") }} />
      </QueryClientProvider>,
    );
    await screen.findByText("Aperçu public");
    expect(mocks.preview).toHaveBeenCalledWith("sale");
  });

  it("offers reconnection to the current listing after session rejection", async () => {
    window.history.replaceState(null, "", "/sales/sale#proofs");
    mocks.authenticated = false;
    mocks.authError = "Session non vérifiée";
    mocks.preview.mockResolvedValue(null);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <SaleDetailPage id="sale" />
      </QueryClientProvider>,
    );
    expect(screen.getByRole("heading", { name: "Connexion à vérifier" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Se reconnecter" }).getAttribute("href")).toBe(
      "/login?redirect=%2Fsales%2Fsale%23proofs&reason=fiche",
    );
    expect(mocks.sale).not.toHaveBeenCalled();
  });

  it("offers « Réessayer » when the session could not be verified because of the network", () => {
    mocks.authenticated = false;
    mocks.authError = "Votre session n’a pas pu être vérifiée.";
    mocks.authErrorKind = "unavailable";
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <SaleDetailPage id="sale" />
      </QueryClientProvider>,
    );
    expect(screen.getByText("Nous n’avons pas pu vérifier votre connexion.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Réessayer" }));
    expect(mocks.retry).toHaveBeenCalledTimes(1);
  });

  it("only proposes to sign in again when the server rejected the session", () => {
    mocks.authenticated = false;
    mocks.authError = "Votre session n’a pas pu être vérifiée.";
    mocks.authErrorKind = "expired";
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <SaleDetailPage id="sale" />
      </QueryClientProvider>,
    );
    expect(screen.getByText(/Votre session a expiré/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Réessayer" })).toBeNull();
    expect(screen.getByRole("link", { name: "Se reconnecter" })).toBeTruthy();
  });

  it("keeps the listing on screen, under a banner, when a verified account cannot be re-verified", async () => {
    mocks.authError = "Votre session n’a pas pu être vérifiée.";
    mocks.authErrorKind = "unavailable";
    mocks.entitlements.mockResolvedValue({ plan: { hasAnalysisAccess: true } });
    mocks.sale.mockResolvedValue({ ...EXAMPLE_SALE, id: "sale" });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <SaleDetailPage id="sale" />
      </QueryClientProvider>,
    );
    expect(await screen.findByText("Analyse premium")).toBeTruthy();
    expect(screen.getByTestId("auth-connection-banner")).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Connexion à vérifier" })).toBeNull();
  });

  it("keeps the public preview, saying that the account is verified, instead of a full-screen skeleton", async () => {
    let release!: (value: unknown) => void;
    mocks.entitlements.mockReturnValue(
      new Promise((resolve) => {
        release = resolve;
      }),
    );
    mocks.sale.mockResolvedValue({ ...EXAMPLE_SALE, id: "sale" });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <SaleDetailPage id="sale" initialData={{ sale: null, preview: serverPreview("sale") }} />
      </QueryClientProvider>,
    );
    expect(screen.getByText(/Aperçu public/)).toBeTruthy();
    expect(screen.getByText("Vérification de votre compte…")).toBeTruthy();
    expect(screen.queryByRole("status", { name: "Chargement de la fiche" })).toBeNull();
    release({ plan: { hasAnalysisAccess: true } });
    expect(await screen.findByText("Analyse premium")).toBeTruthy();
    expect(screen.queryByText(/Aperçu public/)).toBeNull();
  });

  it("says nothing about an account while the session is restored for a visitor without stored session", () => {
    mocks.authenticated = false;
    mocks.authLoading = true;
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <SaleDetailPage id="sale" initialData={{ sale: null, preview: serverPreview("sale") }} />
      </QueryClientProvider>,
    );
    expect(screen.getByText("Créer mon compte")).toBeTruthy();
    cleanup();
    mocks.hint = true;
    render(
      <QueryClientProvider client={client}>
        <SaleDetailPage id="sale" initialData={{ sale: null, preview: serverPreview("sale") }} />
      </QueryClientProvider>,
    );
    expect(screen.getByText("Vérification de votre compte…")).toBeTruthy();
  });

  it("transmet la mention d'un droit partiel à chacun des trois rendus de la fiche publique", async () => {
    mocks.preview.mockResolvedValue({ id: "sale", starting_price_eur: 30000 });
    mocks.entitlements.mockReturnValue(new Promise(() => {}));
    const server = { sale: null, preview: serverPreview("sale") };
    for (const [authenticated, authLoading, initialData] of [
      [false, true, server], // session en cours de lecture
      [true, false, server], // droits du compte en cours de lecture
      [false, false, undefined], // aperçu lu par le navigateur
    ] as const) {
      mocks.authenticated = authenticated;
      mocks.authLoading = authLoading;
      render(
        <QueryClientProvider
          client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
        >
          <SaleDetailPage id="sale" partialRights={false} initialData={initialData} />
        </QueryClientProvider>,
      );
      expect((await screen.findByTestId("preview-partial-rights")).textContent).toBe("false");
      cleanup();
    }
  });

  it("only requests the public preview without a verified session", async () => {
    mocks.authenticated = false;
    mocks.preview.mockResolvedValue({ id: "sale", starting_price_eur: 30000 });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <SaleDetailPage id="sale" />
      </QueryClientProvider>,
    );
    await screen.findByText("Aperçu public");
    expect(mocks.sale).not.toHaveBeenCalled();
    expect(mocks.entitlements).not.toHaveBeenCalled();
  });

  it("leaves the tab title to the server metadata", async () => {
    document.title = "Appartement à Bayonne - Immojudis";
    mocks.entitlements.mockResolvedValue({ plan: { hasAnalysisAccess: true } });
    mocks.sale.mockResolvedValue({
      id: "sale",
      property_type: "apartment",
      city: "Bayonne",
      starting_price_eur: 30000,
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <SaleDetailPage id="sale" />
      </QueryClientProvider>,
    );
    await screen.findByText("Analyse premium");
    expect(document.title).toBe("Appartement à Bayonne - Immojudis");
  });

  it("shows the public page rendered by the server while the session is restored", () => {
    mocks.authenticated = false;
    mocks.authLoading = true;
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <SaleDetailPage id="sale" initialData={{ sale: null, preview: serverPreview("sale") }} />
      </QueryClientProvider>,
    );
    // Synchronously available: this is what the server-rendered HTML contains.
    expect(screen.getByText(/Aperçu public/)).toBeTruthy();
    expect(screen.queryByText("Chargement")).toBeNull();
    expect(mocks.preview).not.toHaveBeenCalled();
    expect(mocks.sale).not.toHaveBeenCalled();
  });

  it("still waits for the session when the server rendered nothing for this sale", () => {
    mocks.authenticated = false;
    mocks.authLoading = true;
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <SaleDetailPage id="sale" initialData={{ sale: null, preview: serverPreview("other") }} />
      </QueryClientProvider>,
    );
    expect(screen.queryByText(/Aperçu public/)).toBeNull();
  });

  it("reads the return link from the browser address, not during rendering", async () => {
    window.history.replaceState(null, "", "/sales/sale?from=%2Fsales%3Fcity%3DPau");
    mocks.authenticated = false;
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <SaleDetailPage id="sale" initialData={{ sale: null, preview: serverPreview("sale") }} />
      </QueryClientProvider>,
    );
    await waitFor(() =>
      expect(screen.getByTestId("return-to").textContent).toBe("/sales?city=Pau"),
    );
  });

  it("note son adresse seule pour l'onglet : « S'inscrire » de l'en-tête ne perd pas la vente", async () => {
    const id = "0f8c3b9e-6a1d-4c2e-9b7a-2d5e8f1a3c4b";
    window.sessionStorage.clear();
    window.history.replaceState(null, "", `/sales/${id}?from=%2Ffavoris#calculation`);
    mocks.authenticated = false;
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <SaleDetailPage id={id} initialData={{ sale: null, preview: serverPreview(id) }} />
      </QueryClientProvider>,
    );
    // L'adresse de la fiche seule : ni l'origine (`?from=`), ni l'ancre (minimisation, lien de confirmation).
    await waitFor(() => expect(rememberedSaleForSignup()).toBe(`/sales/${id}`));
  });

  it("does not silently downgrade premium on an entitlement failure and retries", async () => {
    mocks.entitlements
      .mockRejectedValueOnce(new Error("service indisponible"))
      .mockResolvedValue({ plan: { hasAnalysisAccess: true } });
    mocks.sale.mockResolvedValue({ id: "sale" });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <SaleDetailPage id="sale" />
      </QueryClientProvider>,
    );
    expect((await screen.findByRole("alert")).textContent).toContain("droits d’accès");
    expect(screen.queryByText("Offre Découverte")).toBeNull();
    // The free listing read ahead (while the rights were being checked) is not displayed, and the
    // full listing is never read before the rights are known.
    expect(mocks.sale).not.toHaveBeenCalledWith("sale", { discovery: false, unlocked: false });
    fireEvent.click(screen.getByRole("button", { name: "Réessayer" }));
    await waitFor(() => expect(screen.getByText("Analyse premium")).toBeTruthy());
    expect(mocks.sale).toHaveBeenCalledWith("sale", { discovery: false, unlocked: false });
    expect(screen.queryByText("Offre Découverte")).toBeNull();
  });
});

it("offers access to the selected listing when its public preview is absent", async () => {
  mocks.authenticated = false;
  mocks.preview.mockResolvedValue(null);
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <SaleDetailPage id="sale" />
    </QueryClientProvider>,
  );
  const link = await screen.findByRole("link", { name: "Se connecter ou créer un compte" });
  expect(link.getAttribute("href")).toBe(
    "/login?redirect=%2Fsales%2Fsale&mode=investor&reason=fiche",
  );
  expect(screen.queryByText("Introuvable")).toBeNull();
});

describe("the free unlock on the sale page", () => {
  const status = (unlocked: boolean) => ({
    saleId: "sale",
    unlocked,
    unlockable: true,
    analysisAccess: false,
    limit: 1,
    used: unlocked ? 1 : 0,
    remaining: unlocked ? 0 : 1,
  });
  const renderPage = (
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } }),
  ) =>
    render(
      <QueryClientProvider client={client}>
        <SaleDetailPage id="sale" partialRights />
      </QueryClientProvider>,
    );

  it("serves the free view, with the counter, for a sale that is not unlocked", async () => {
    mocks.entitlements.mockResolvedValue({ plan: { hasAnalysisAccess: false } });
    mocks.unlockStatus.mockResolvedValue(status(false));
    mocks.sale.mockResolvedValue({ ...EXAMPLE_SALE, id: "sale" });

    renderPage();

    await screen.findByText("Offre Découverte");
    expect(screen.getByTestId("remaining").textContent).toBe("1");
    // La mention d'un droit partiel lue par le serveur arrive à la fiche du compte.
    expect(screen.getByTestId("partial-rights").textContent).toBe("true");
    expect(mocks.sale).toHaveBeenCalledWith("sale", { discovery: true, unlocked: false });
    expect(mocks.sale).not.toHaveBeenCalledWith("sale", { discovery: false, unlocked: false });
    // Les pièces de l'avocat ne sont lues que pour un compte qui reçoit les pièces de la vente.
    expect(mocks.lawyerPieceReads).toEqual([]);
  });

  it("shows the sheet and its actions without waiting for what the sheet contains", async () => {
    mocks.entitlements.mockResolvedValue({ plan: { hasAnalysisAccess: false } });
    mocks.unlockStatus.mockResolvedValue(status(false));
    mocks.sale.mockResolvedValue({ ...EXAMPLE_SALE, id: "sale" });
    let answer: (value: unknown) => void = () => undefined;
    mocks.sheet.mockReturnValue(new Promise((done) => (answer = done)));

    renderPage();

    // La lecture ne répond pas : la fiche et le compteur sont là.
    await screen.findByText("Offre Découverte");
    expect(screen.getByTestId("remaining").textContent).toBe("1");
    await waitFor(() => expect(screen.getByTestId("sheet").textContent).toBe("loading"));
    answer({ pieceCount: 2 });
    await waitFor(() => expect(screen.getByTestId("sheet").textContent).toBe('{"pieceCount":2}'));

    // Ouvrir pendant la lecture reste possible.
    fireEvent.click(screen.getByRole("button", { name: "Simuler le déblocage" }));
    await screen.findByText("Vente débloquée");
    expect(mocks.sheet).toHaveBeenCalledTimes(1);
  });

  it("keeps the sheet when what it contains cannot be read, without retrying", async () => {
    mocks.entitlements.mockResolvedValue({ plan: { hasAnalysisAccess: false } });
    mocks.unlockStatus.mockResolvedValue(status(false));
    mocks.sale.mockResolvedValue({ ...EXAMPLE_SALE, id: "sale" });
    mocks.sheet.mockRejectedValue(new Error("Délai dépassé"));

    renderPage();

    await screen.findByText("Offre Découverte");
    await waitFor(() => expect(mocks.sheet).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByTestId("sheet").textContent).toBe("null"));
  });

  it("serves the full rows, and the unlocked view, for a sale the account unlocked", async () => {
    mocks.entitlements.mockResolvedValue({ plan: { hasAnalysisAccess: false } });
    mocks.unlockStatus.mockResolvedValue(status(true));
    mocks.sale.mockResolvedValue({ ...EXAMPLE_SALE, id: "sale" });

    renderPage();

    await screen.findByText("Vente débloquée");
    expect(mocks.sale).toHaveBeenCalledWith("sale", { discovery: false, unlocked: true });
    // The full catalogue view stays closed to an unlock: the sale comes from its own view.
    expect(mocks.sale).not.toHaveBeenCalledWith("sale", { discovery: false, unlocked: false });
    expect(screen.queryByText("Offre Découverte")).toBeNull();
    expect(mocks.sheet).not.toHaveBeenCalled();
    // Une vente débloquée reçoit ses pièces : les pièces de l'avocat sont lues.
    await waitFor(() => expect(mocks.lawyerPieceReads).toEqual(["sale"]));
  });

  it("affiche la fiche débloquée sans attendre « Complété le… », et sans elle si sa lecture échoue", async () => {
    mocks.entitlements.mockResolvedValue({ plan: { hasAnalysisAccess: false } });
    mocks.unlockStatus.mockResolvedValue(status(true));
    mocks.sale.mockResolvedValue({ ...EXAMPLE_SALE, id: "sale" });
    let answer: (text: string) => void = () => {};
    mocks.completion.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    renderPage();
    expect((await screen.findByTestId("completion")).textContent).toBe("undefined");
    await waitFor(() => expect(mocks.completion).toHaveBeenCalledWith("sale"));
    answer("Complété le 3 janvier 2027 : surface");
    await screen.findByText("Complété le 3 janvier 2027 : surface");

    cleanup();
    mocks.completion.mockRejectedValue(new Error("injoignable"));
    renderPage();
    expect((await screen.findByTestId("completion")).textContent).toBe("undefined");
    mocks.completion.mockReset();
  });

  it("ne lit pas « Complété le… » pour un compte qui n'a pas débloqué la vente", async () => {
    mocks.completion.mockClear();
    mocks.entitlements.mockResolvedValue({ plan: { hasAnalysisAccess: false } });
    mocks.unlockStatus.mockResolvedValue(status(false));
    mocks.sale.mockResolvedValue({ ...EXAMPLE_SALE, id: "sale" });
    renderPage();
    await screen.findByText("Offre Découverte");
    expect(mocks.completion).not.toHaveBeenCalled();
  });

  it("falls back to the free view when the sale leaves the catalogue after the check", async () => {
    mocks.entitlements.mockResolvedValue({ plan: { hasAnalysisAccess: false } });
    mocks.unlockStatus.mockResolvedValue(status(true));
    mocks.sale.mockImplementation(async (_id: string, options: { discovery: boolean }) =>
      options.discovery ? { ...EXAMPLE_SALE, id: "sale" } : null,
    );

    renderPage();

    await screen.findByText("Vente débloquée");
    expect(mocks.sale).toHaveBeenCalledWith("sale", { discovery: true });
  });

  it("retries once, then keeps the free view with a notice and a retry button", async () => {
    mocks.entitlements.mockResolvedValue({ plan: { hasAnalysisAccess: false } });
    mocks.unlockStatus.mockRejectedValue(new Error("indisponible"));
    mocks.sale.mockResolvedValue({ ...EXAMPLE_SALE, id: "sale" });

    renderPage();

    const alert = await screen.findByRole("alert", {}, { timeout: 5000 });
    expect(alert.textContent).toContain("État de votre déblocage indisponible");
    expect(mocks.unlockStatus).toHaveBeenCalledTimes(2);
    expect(screen.getByText("Offre Découverte")).toBeTruthy();
    expect(screen.getByTestId("remaining").textContent).toBe("inconnu");
  });

  it("shows the unlocked sale once the retry button reads the status", async () => {
    mocks.entitlements.mockResolvedValue({ plan: { hasAnalysisAccess: false } });
    mocks.unlockStatus.mockRejectedValueOnce(new Error("indisponible"));
    mocks.unlockStatus.mockRejectedValueOnce(new Error("indisponible"));
    mocks.unlockStatus.mockResolvedValue(status(true));
    mocks.sale.mockResolvedValue({ ...EXAMPLE_SALE, id: "sale" });

    renderPage();
    const alert = await screen.findByRole("alert", {}, { timeout: 5000 });
    // Bandeau `Notice` aux jetons de la charte (repasse n° 11), plus d'ambre brut.
    expect(alert.className).toContain("bg-warning-tint");
    expect(alert.outerHTML).not.toMatch(/amber-/);
    fireEvent.click(screen.getByRole("button", { name: "Réessayer" }));

    await screen.findByText("Vente débloquée");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("never asks for an unlock status from an Analyse account whose rights are already known", async () => {
    mocks.sale.mockResolvedValue({ ...EXAMPLE_SALE, id: "sale" });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(queryKeys.featureEntitlementsPlan("test"), {
      plan: { hasAnalysisAccess: true },
    });

    render(
      <QueryClientProvider client={client}>
        <SaleDetailPage id="sale" />
      </QueryClientProvider>,
    );

    await screen.findByText("Analyse premium");
    expect(mocks.unlockStatus).not.toHaveBeenCalled();
    expect(mocks.entitlements).not.toHaveBeenCalled();
    // Only the listing of the Analyse view is read: no read-ahead of the free one.
    expect(mocks.sale).toHaveBeenCalledTimes(1);
    expect(mocks.sale).toHaveBeenCalledWith("sale", { discovery: false, unlocked: false });
  });

  it("never asks for an unlock status from an Analyse account, even while its rights are read", async () => {
    mocks.entitlements.mockImplementation(
      () =>
        new Promise((resolve) =>
          setTimeout(() => resolve({ plan: { hasAnalysisAccess: true } }), 30),
        ),
    );
    mocks.unlockStatus.mockResolvedValue(status(true));
    mocks.sale.mockResolvedValue({ ...EXAMPLE_SALE, id: "sale" });

    renderPage();
    // The free listing is read ahead, but it is never displayed to this account.
    await waitFor(() => expect(mocks.sale).toHaveBeenCalledWith("sale", expect.anything()));
    expect(mocks.unlockStatus).not.toHaveBeenCalled();
    expect(screen.queryByText("Offre Découverte")).toBeNull();

    await screen.findByText("Analyse premium");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(mocks.unlockStatus).not.toHaveBeenCalled();
    expect(screen.queryByText("Offre Découverte")).toBeNull();
    expect(screen.queryByText("Vente débloquée")).toBeNull();
  });

  it("reads the free listing while the rights are read, and the unlock status only after them", async () => {
    let grantRights: (plan: unknown) => void = () => undefined;
    mocks.entitlements.mockImplementation(() => new Promise((resolve) => (grantRights = resolve)));
    mocks.unlockStatus.mockResolvedValue(status(false));
    mocks.sale.mockResolvedValue({ ...EXAMPLE_SALE, id: "sale" });

    renderPage();

    // The free listing starts before the rights answer…
    await waitFor(() => expect(mocks.sale).toHaveBeenCalledTimes(1));
    expect(mocks.sale).toHaveBeenCalledWith("sale", { discovery: true, unlocked: false });
    // …the unlock status does not, and nothing is displayed until the rights answer.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(mocks.unlockStatus).not.toHaveBeenCalled();
    expect(screen.queryByText("Offre Découverte")).toBeNull();

    grantRights({ plan: { hasAnalysisAccess: false } });

    await screen.findByText("Offre Découverte");
    // The listing read ahead is reused, not read a second time.
    expect(mocks.sale).toHaveBeenCalledTimes(1);
    expect(mocks.unlockStatus).toHaveBeenCalledTimes(1);
  });

  it("does not mark a listing as viewed before the access is known", async () => {
    mocks.entitlements.mockImplementation(() => new Promise(() => undefined));
    mocks.unlockStatus.mockResolvedValue(status(false));
    mocks.sale.mockResolvedValue({ ...EXAMPLE_SALE, id: "sale" });

    renderPage();
    await waitFor(() => expect(mocks.sale).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(markSaleViewed).not.toHaveBeenCalled();
  });

  it("switches to the unlocked view as soon as the unlock is confirmed", async () => {
    mocks.entitlements.mockResolvedValue({ plan: { hasAnalysisAccess: false } });
    mocks.unlockStatus.mockResolvedValue(status(false));
    mocks.sale.mockResolvedValue({ ...EXAMPLE_SALE, id: "sale" });

    // Lue par la recherche avant d'ouvrir la fiche : elle promettrait encore un déblocage au retour.
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const overviewKey = queryKeys.saleUnlocksOverview("test");
    client.setQueryData(overviewKey, { status: status(false), sales: [] });
    renderPage(client);
    await screen.findByText("Offre Découverte");
    expect(client.getQueryData(overviewKey)).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Simuler le déblocage" }));

    await screen.findByText("Vente débloquée");
    expect(mocks.sale).toHaveBeenCalledWith("sale", { discovery: false, unlocked: true });
    expect(client.getQueryData(overviewKey)).toBeUndefined();
  });

  describe("retour du paiement d'une vente à l'unité", () => {
    it("paiement abouti : la fiche attend la confirmation du serveur, puis ouvre la vente", async () => {
      window.history.replaceState(null, "", "/sales/sale?unlock_checkout=success&session_id=cs_1");
      mocks.entitlements.mockResolvedValue({ plan: { hasAnalysisAccess: false } });
      mocks.unlockStatus.mockResolvedValueOnce(status(false));
      mocks.unlockStatus.mockResolvedValue(status(true));
      mocks.sale.mockResolvedValue({ ...EXAMPLE_SALE, id: "sale" });

      renderPage();
      await screen.findByText("Offre Découverte");
      expect(screen.getByTestId("purchase-return").textContent).toBe("pending");
      expect(window.location.search).toBe("");

      // First re-read after 2 s: the server now says the sale is unlocked.
      await screen.findByText("Vente débloquée", {}, { timeout: 4000 });
      expect(mocks.unlockStatus).toHaveBeenCalledTimes(2);
      expect(mocks.sale).toHaveBeenCalledWith("sale", { discovery: false, unlocked: true });
    });

    it("annulation : l'état d'achat, sans message ni relecture", async () => {
      window.history.replaceState(null, "", "/sales/sale?unlock_checkout=cancelled");
      mocks.entitlements.mockResolvedValue({ plan: { hasAnalysisAccess: false } });
      mocks.unlockStatus.mockResolvedValue(status(false));
      mocks.sale.mockResolvedValue({ ...EXAMPLE_SALE, id: "sale" });

      renderPage();
      await screen.findByText("Offre Découverte");
      expect(screen.getByTestId("purchase-return").textContent).toBe("aucun");
      expect(window.location.search).toBe("");
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(mocks.unlockStatus).toHaveBeenCalledTimes(1);
    });

    it("un achat refusé relit l'état du compte ; une vente déjà débloquée s'ouvre", async () => {
      mocks.entitlements.mockResolvedValue({ plan: { hasAnalysisAccess: false } });
      mocks.unlockStatus.mockResolvedValueOnce(status(false));
      mocks.unlockStatus.mockResolvedValue(status(true));
      mocks.sale.mockResolvedValue({ ...EXAMPLE_SALE, id: "sale" });

      renderPage();
      await screen.findByText("Offre Découverte");
      fireEvent.click(screen.getByRole("button", { name: "Relire l’état" }));

      await screen.findByText("Vente débloquée");
      expect(mocks.unlockStatus).toHaveBeenCalledTimes(2);
      expect(mocks.entitlements.mock.calls.length).toBeGreaterThanOrEqual(2);
    });
  });

  describe("right after « Confirmer le déblocage »", () => {
    const free = { ...EXAMPLE_SALE, id: "sale" };
    const setup = (unlockedRead: () => Promise<unknown>) => {
      mocks.entitlements.mockResolvedValue({ plan: { hasAnalysisAccess: false } });
      mocks.unlockStatus.mockResolvedValue(status(false));
      mocks.sale.mockImplementation(async (_id: string, options: { unlocked?: boolean }) =>
        options.unlocked ? unlockedRead() : free,
      );
    };

    it("keeps the free view on screen with a status banner while the detail loads", async () => {
      setup(() => new Promise(() => undefined));
      renderPage();
      await screen.findByText("Offre Découverte");
      fireEvent.click(screen.getByRole("button", { name: "Simuler le déblocage" }));

      const banner = await screen.findByRole("status");
      expect(banner.textContent).toBe("Vente débloquée. Chargement du détail…");
      // No blank skeleton: the view that was on screen is still there.
      expect(screen.getByText("Offre Découverte")).toBeTruthy();
      expect(screen.queryByRole("status", { name: "Chargement de la fiche" })).toBeNull();
    });

    it("replaces the banner with the unlocked view once it is read", async () => {
      let finish: (sale: unknown) => void = () => undefined;
      setup(() => new Promise((resolve) => (finish = resolve)));
      renderPage();
      await screen.findByText("Offre Découverte");
      fireEvent.click(screen.getByRole("button", { name: "Simuler le déblocage" }));
      await screen.findByRole("status");

      finish(free);

      await screen.findByText("Vente débloquée");
      expect(screen.queryByText("Offre Découverte")).toBeNull();
      expect(screen.queryByRole("status")).toBeNull();
    });

    it("says the unlock is kept when the detail cannot be read, with a retry and no error page", async () => {
      let attempt = 0;
      setup(async () => {
        attempt += 1;
        if (attempt === 1) throw new Error("boom");
        return free;
      });
      renderPage();
      await screen.findByText("Offre Découverte");
      fireEvent.click(screen.getByRole("button", { name: "Simuler le déblocage" }));

      const alert = await screen.findByRole("alert");
      expect(alert.textContent).toContain(
        "Vente débloquée, mais le détail n’a pas pu être chargé. Votre déblocage est conservé.",
      );
      // Nothing was thrown to the error page: the free view is still rendered.
      expect(screen.getByText("Offre Découverte")).toBeTruthy();

      fireEvent.click(screen.getByRole("button", { name: "Réessayer" }));

      await screen.findByText("Vente débloquée");
      expect(screen.queryByRole("alert")).toBeNull();
    });

    it("still ends on the error page when the first read of the sale fails", async () => {
      mocks.entitlements.mockResolvedValue({ plan: { hasAnalysisAccess: false } });
      mocks.unlockStatus.mockResolvedValue(status(false));
      mocks.sale.mockRejectedValue(new Error("boom"));
      vi.spyOn(console, "error").mockImplementation(() => undefined);
      const Boundary = class extends Component<{ children: ReactNode }, { failed: boolean }> {
        state = { failed: false };
        static getDerivedStateFromError() {
          return { failed: true };
        }
        render() {
          return this.state.failed ? <p>Erreur affichée</p> : this.props.children;
        }
      };
      render(
        <QueryClientProvider
          client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
        >
          <Boundary>
            <SaleDetailPage id="sale" />
          </Boundary>
        </QueryClientProvider>,
      );
      await screen.findByText("Erreur affichée");
    });
  });
});

describe("la réponse gardée par la liste de ventes, quand la fiche sait que le déblocage a servi", () => {
  const available = {
    saleId: "sale",
    unlocked: false,
    unlockable: true,
    analysisAccess: false,
    limit: 1,
    used: 0,
    remaining: 1,
  };
  const spent = { ...available, used: 1, remaining: 0 };
  const overviewKey = queryKeys.saleUnlocksOverview("test");
  const renderAfterList = (overviewStatus: object) => {
    mocks.entitlements.mockResolvedValue({ plan: { hasAnalysisAccess: false } });
    mocks.sale.mockResolvedValue({ ...EXAMPLE_SALE, id: "sale" });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(overviewKey, { status: overviewStatus, sales: [] });
    render(
      <QueryClientProvider client={client}>
        <SaleDetailPage id="sale" />
      </QueryClientProvider>,
    );
    return client;
  };

  it("est oubliée quand le déblocage a servi dans un autre onglet", async () => {
    mocks.unlockStatus.mockResolvedValue(spent);
    const client = renderAfterList(available);
    await screen.findByText("Offre Découverte");
    expect(client.getQueryData(overviewKey)).toBeUndefined();
    expect(mocks.unlockStatus).toHaveBeenCalledTimes(1);
  });

  it("est oubliée quand le déblocage automatique a servi mais que sa réponse s'est perdue", async () => {
    mocks.termsVersion = "2026-12-04.1";
    mocks.unlock.mockRejectedValue(new Error("réseau"));
    mocks.unlockStatus
      .mockResolvedValueOnce(available)
      .mockResolvedValue({ ...spent, unlocked: true });
    const client = renderAfterList(available);
    await screen.findByText("Vente débloquée");
    expect(client.getQueryData(overviewKey)).toBeUndefined();
    expect(mocks.unlockStatus).toHaveBeenCalledTimes(2);
  });

  it("est oubliée après un refus du déblocage (409), sans relire l'état que le refus donne", async () => {
    mocks.unlockStatus.mockResolvedValue(available);
    const client = renderAfterList(available);
    await screen.findByText("Offre Découverte");
    expect(client.getQueryData(overviewKey)).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Simuler le refus" }));
    await waitFor(() => expect(client.getQueryData(overviewKey)).toBeUndefined());
    expect(screen.getByTestId("remaining").textContent).toBe("0");
    expect(mocks.unlockStatus).toHaveBeenCalledTimes(1);
  });

  it("est oubliée quand le serveur confirme un déblocage fait ailleurs", async () => {
    mocks.unlockStatus
      .mockResolvedValueOnce(available)
      .mockResolvedValue({ ...spent, unlocked: true });
    const client = renderAfterList(available);
    await screen.findByText("Offre Découverte");
    fireEvent.click(screen.getByRole("button", { name: "Relire l’état" }));
    await screen.findByText("Vente débloquée");
    expect(client.getQueryData(overviewKey)).toBeUndefined();
  });

  it("est oubliée quand la vente a été achetée ailleurs, même si elle dit déjà que le déblocage a servi", async () => {
    mocks.unlockStatus.mockResolvedValueOnce(spent).mockResolvedValue({ ...spent, unlocked: true });
    const client = renderAfterList(spent);
    const readList = vi.fn().mockResolvedValue({ status: spent, sales: [] });
    client.setQueryDefaults(overviewKey, { queryFn: readList });
    await screen.findByText("Offre Découverte");
    expect(client.getQueryData(overviewKey)).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Relire l’état" }));
    await screen.findByText("Vente débloquée");
    expect(client.getQueryData(overviewKey)).toBeUndefined();
    // Liste non affichée : elle est oubliée, pas relue.
    expect(readList).not.toHaveBeenCalled();
  });

  it("est gardée quand elle dit déjà que le déblocage a servi", async () => {
    mocks.unlockStatus.mockResolvedValue(spent);
    const client = renderAfterList(spent);
    await screen.findByText("Offre Découverte");
    expect(client.getQueryData(overviewKey)).toBeDefined();
  });
});

describe("déblocage automatique de la première vente ouverte", () => {
  const available = {
    saleId: "sale",
    unlocked: false,
    unlockable: true,
    analysisAccess: false,
    limit: 1,
    used: 0,
    remaining: 1,
  };
  const unlockedResult = {
    ...available,
    unlocked: true,
    used: 1,
    remaining: 0,
    alreadyUnlocked: false,
    consumed: true,
  };
  const renderPage = () =>
    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <SaleDetailPage id="sale" />
      </QueryClientProvider>,
    );
  const setup = () => {
    mocks.entitlements.mockResolvedValue({ plan: { hasAnalysisAccess: false } });
    mocks.unlockStatus.mockResolvedValue(available);
    mocks.sale.mockResolvedValue({ ...EXAMPLE_SALE, id: "sale" });
  };

  it("débloque sans clic la fiche ouverte par un compte inscrit sous les nouvelles conditions, et le dit", async () => {
    setup();
    mocks.termsVersion = "2026-12-04.1";
    mocks.unlock.mockResolvedValue(unlockedResult);

    renderPage();

    await screen.findByText("Vente débloquée");
    expect(mocks.unlock).toHaveBeenCalledTimes(1);
    expect(mocks.unlock).toHaveBeenCalledWith("sale");
    // Compté à part du déblocage choisi (`sale_unlock_confirmed`), une seule fois.
    await waitFor(() => expect(mocks.track.mock.calls).toEqual([["sale_auto_unlocked"]]));
    expect(mocks.sale).toHaveBeenCalledWith("sale", { discovery: false, unlocked: true });
    // Le bandeau est chargé à la demande.
    const notice = await screen.findByRole("status");
    expect(notice.textContent).toContain("L’analyse complète de cette vente est ouverte");
    expect(notice.textContent).toContain("la première dont vous ouvrez la fiche");
    expect(notice.textContent).toContain("Il vous est rendu si la vente est retirée ou annulée");
  });

  it("n'affiche jamais le bouton de déblocage pendant que le déblocage automatique est en cours", async () => {
    setup();
    mocks.termsVersion = "2026-12-04.1";
    let resolve: (value: unknown) => void = () => undefined;
    mocks.unlock.mockReturnValue(new Promise((done) => (resolve = done)));

    renderPage();

    await waitFor(() => expect(mocks.unlock).toHaveBeenCalledTimes(1));
    expect(screen.queryByText("Offre Découverte")).toBeNull();
    resolve(unlockedResult);
    await screen.findByText("Vente débloquée");
    expect(mocks.sheet).not.toHaveBeenCalled();
  });

  it("laisse le choix et la confirmation à un compte créé avant", async () => {
    setup();
    mocks.termsVersion = "2026-11-15.3";

    renderPage();

    await screen.findByText("Offre Découverte");
    expect(screen.getByTestId("remaining").textContent).toBe("1");
    expect(mocks.unlock).not.toHaveBeenCalled();
    expect(screen.queryByText("L’analyse complète de cette vente est ouverte")).toBeNull();
    expect(mocks.track).not.toHaveBeenCalledWith("sale_auto_unlocked");
  });

  it("ne débloque rien quand le déblocage du compte a déjà servi ailleurs", async () => {
    setup();
    mocks.termsVersion = "2026-12-04.1";
    mocks.unlockStatus.mockResolvedValue({ ...available, used: 1, remaining: 0 });

    renderPage();

    await screen.findByText("Offre Découverte");
    expect(mocks.unlock).not.toHaveBeenCalled();
  });

  it("revient à la fiche gratuite, état relu, si le déblocage automatique échoue, sans réessayer en boucle", async () => {
    setup();
    mocks.termsVersion = "2026-12-04.1";
    mocks.unlock.mockRejectedValue(new Error("indisponible"));

    renderPage();

    await screen.findByText("Offre Découverte");
    expect(screen.getByTestId("remaining").textContent).toBe("1");
    await waitFor(() => expect(mocks.unlockStatus).toHaveBeenCalledTimes(2));
    expect(mocks.unlock).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("L’analyse complète de cette vente est ouverte")).toBeNull();
    expect(mocks.track).not.toHaveBeenCalledWith("sale_auto_unlocked");
  });

  it("ne dit pas qu'un déblocage vient d'être utilisé quand la vente était déjà débloquée", async () => {
    setup();
    mocks.termsVersion = "2026-12-04.1";
    mocks.unlock.mockResolvedValue({ ...unlockedResult, alreadyUnlocked: true, consumed: false });

    renderPage();

    await screen.findByText("Vente débloquée");
    expect(screen.queryByText("L’analyse complète de cette vente est ouverte")).toBeNull();
    expect(mocks.track).not.toHaveBeenCalledWith("sale_auto_unlocked");
  });
});
