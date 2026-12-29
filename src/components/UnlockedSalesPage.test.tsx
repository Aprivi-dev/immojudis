// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SaleUnlocksOverview } from "@/lib/sale-unlocks";

const mocks = vi.hoisted(() => ({ overview: vi.fn(), review: vi.fn() }));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: { id: "u1" } }) }));
vi.mock("@/lib/client-api", () => ({
  fetchSaleUnlocksOverview: mocks.overview,
  fetchSalesAiReviewProjections: mocks.review,
}));

import { UnlockedSalesPage } from "./UnlockedSalesPage";

const overview = (sales: SaleUnlocksOverview["sales"]): SaleUnlocksOverview => ({
  status: {
    saleId: null,
    unlocked: false,
    unlockable: true,
    analysisAccess: false,
    limit: 1,
    used: 1,
    remaining: 0,
  },
  sales,
});

function renderPage() {
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <UnlockedSalesPage />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  mocks.overview.mockReset();
  mocks.review.mockReset();
  mocks.review.mockResolvedValue({ projections: [] });
});
afterEach(cleanup);

describe("UnlockedSalesPage", () => {
  it("names how each sale was unlocked when it is known, and the credits left", async () => {
    const sale = {
      city: null,
      department: null,
      propertyType: null,
      startingPriceEur: null,
      saleDate: null,
      status: null,
      verificationStatus: null,
      venueType: null,
    };
    const data = overview([
      { ...sale, id: "11111111-1111-4111-8111-111111111111", source: "free" },
      { ...sale, id: "22222222-2222-4222-8222-222222222222", source: "purchase" },
      { ...sale, id: "33333333-3333-4333-8333-333333333333", source: "credit" },
      { ...sale, id: "44444444-4444-4444-8444-444444444444" },
    ]);
    mocks.overview.mockResolvedValue({ ...data, status: { ...data.status, credits: 1 } });
    renderPage();

    const items = (await screen.findByRole("list", { name: "Ventes débloquées" })).querySelectorAll(
      "li",
    );
    expect(items[0].textContent).toContain("Débloquée avec le compte gratuit");
    expect(items[1].textContent).toContain("Achetée");
    expect(items[2].textContent).toContain("Débloquée avec un crédit");
    expect(items[3].textContent).not.toMatch(/Débloquée avec|Achetée/);
    expect(screen.getByTestId("unlock-credits").textContent).toBe(
      "1 crédit de déblocage disponible",
    );
  });

  it("says nothing about credits when there are none", async () => {
    mocks.overview.mockResolvedValue(overview([]));
    renderPage();
    await screen.findByText("Déblocage du compte gratuit : utilisé");
    expect(screen.queryByTestId("unlock-credits")).toBeNull();
  });

  it("lists the unlocked sales, each linking to its sheet, with the state of the free unlock", async () => {
    mocks.overview.mockResolvedValue(
      overview([
        {
          id: "11111111-1111-4111-8111-111111111111",
          city: "Lyon",
          department: "69",
          propertyType: "apartment",
          startingPriceEur: 90000,
          saleDate: "2026-11-20T09:00:00.000Z",
          status: "upcoming",
          verificationStatus: "verified",
          venueType: "tribunal",
        },
        {
          id: "22222222-2222-4222-8222-222222222222",
          city: null,
          department: null,
          propertyType: null,
          startingPriceEur: null,
          saleDate: null,
          status: null,
          verificationStatus: null,
          venueType: null,
        },
      ]),
    );
    renderPage();

    const list = await screen.findByRole("list", { name: "Ventes débloquées" });
    expect(list.querySelectorAll("li")).toHaveLength(2);
    // L'origine suit le lien : la fiche propose « Retour à mes ventes débloquées ».
    expect(screen.getByRole("link", { name: "Appartement à Lyon" }).getAttribute("href")).toBe(
      "/sales/11111111-1111-4111-8111-111111111111?from=%2Fcompte%2Fventes-debloquees",
    );
    expect(list.textContent).toContain("Mise à prix à confirmer");
    expect(screen.getByRole("link", { name: "Bien immobilier" })).toBeTruthy();
    expect(screen.getByText("Déblocage du compte gratuit : utilisé")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Retour à Mon compte" }).getAttribute("href")).toBe(
      "/compte",
    );
  });

  it("dit qu'une vente est reportée à la place de sa date", async () => {
    const postponed = { ...lyon, status: "postponed", saleDate: null };
    const newDay = "Vente reportée au 12 mars 2099";
    const toConfirm = "Vente reportée · nouvelle date à confirmer";
    mocks.review.mockResolvedValue({
      projections: [
        {
          auction_sale_id: "33333333-3333-4333-8333-333333333333",
          field_key: "sale.sale_date",
          review_state: "unresolved",
          citation_status: "not_required",
          is_publishable: false,
        },
      ],
    });
    mocks.overview.mockResolvedValue(
      overview([
        { ...postponed, overStatus: toConfirm },
        {
          ...postponed,
          id: "22222222-2222-4222-8222-222222222222",
          saleDate: "2099-03-12T09:00:00Z",
          overStatus: newDay,
        },
        // Date retenue par la relecture : le report se dit, pas la nouvelle date.
        {
          ...postponed,
          id: "33333333-3333-4333-8333-333333333333",
          saleDate: "2099-03-12T09:00:00Z",
          overStatus: newDay,
        },
      ]),
    );
    renderPage();
    const items = (await screen.findByRole("list", { name: "Ventes débloquées" })).children;
    await waitFor(() => expect(items[2].textContent).not.toContain("2099"));
    expect(items[0].textContent).toContain(`${toConfirm} · Mise à prix`);
    expect(items[1].textContent).toContain(`${newDay} · Mise à prix`);
    expect(items[1].textContent).not.toContain("Vente le");
    expect(items[2].textContent).toContain(`${toConfirm} · Mise à prix`);
  });

  it.each([
    ["cancelled", "Vente annulée", true],
    ["upcoming", "Date de vente passée · résultat à confirmer", false],
  ])(
    "date retenue, vente %s : seul un libellé tiré du statut reste",
    async (status, label, kept) => {
      mocks.review.mockResolvedValue({
        projections: [
          {
            auction_sale_id: lyon.id,
            field_key: "sale.sale_date",
            review_state: "unresolved",
            citation_status: "not_required",
            is_publishable: false,
          },
        ],
      });
      mocks.overview.mockResolvedValue(overview([{ ...lyon, status, overStatus: label }]));
      renderPage();
      const list = await screen.findByRole("list", { name: "Ventes débloquées" });
      await waitFor(() => expect(mocks.review).toHaveBeenCalled());
      await waitFor(() => expect(list.textContent?.includes(label)).toBe(kept));
    },
  );

  const lyon = {
    id: "11111111-1111-4111-8111-111111111111",
    city: "Lyon",
    department: "69",
    propertyType: "apartment",
    startingPriceEur: 90000,
    saleDate: "2026-11-20T09:00:00.000Z",
    status: "upcoming",
    verificationStatus: "verified",
    venueType: "tribunal",
  };

  it.each([
    ["property.property_type", /Appartement/, "Type de bien à confirmer à Lyon"],
    ["property.city", /Lyon|69/, "Appartement"],
    ["sale.starting_price_eur", /90\s?000/, "Appartement à Lyon"],
    ["sale.sale_date", /novembre/, "Appartement à Lyon"],
  ] as const)("ne montre jamais un champ retenu (%s)", async (field, value, title) => {
    mocks.overview.mockResolvedValue(overview([lyon]));
    mocks.review.mockResolvedValue({
      projections: [
        {
          auction_sale_id: lyon.id,
          field_key: field,
          review_state: "unresolved",
          citation_status: "not_required",
          is_publishable: false,
          source_name: "AGRASC",
          source_url: "https://example.test/source/1",
        },
      ],
    });
    renderPage();

    // Le titre attendu n'apparaît qu'une fois la relecture lue ; le reste de la ligne aussi.
    await waitFor(() => {
      const item = screen.getByRole("link", { name: title }).closest("li")!;
      expect(item.textContent?.replace(title, "")).not.toMatch(value);
    });
    expect(mocks.review).toHaveBeenCalledWith([lyon.id]);
  });

  it("écrit sous le titre la commune mise en forme et le département, sans redire le type", async () => {
    mocks.overview.mockResolvedValue(
      overview([{ ...lyon, city: "Aix-En-Provence", department: "13" }]),
    );
    renderPage();

    const link = await screen.findByRole("link", { name: "Appartement à Aix-en-Provence" });
    expect(link.nextElementSibling?.textContent).toBe("Aix-en-Provence (13)");
    expect(link.closest("li")!.textContent).not.toContain("Aix-En-Provence");
  });

  it.each([
    ["sans commune", { city: null }, "69"],
    ["commune vide", { city: " - " }, "69"],
    ["sans département", { department: null }, "Lyon"],
  ] as const)("écrit le lieu %s sans parenthèses orphelines", async (_, fields, expected) => {
    mocks.overview.mockResolvedValue(overview([{ ...lyon, ...fields }]));
    renderPage();

    const link = await screen.findByRole("link", { name: /^Appartement/ });
    expect(link.nextElementSibling?.textContent).toBe(expected);
  });

  // Règle commune de l'interface : tant que la relecture n'a rien dit (en attente ou en échec), rien
  // n'est masqué ; la vente retenue est mise en quarantaine côté serveur.
  it.each([
    ["en attente", () => new Promise<never>(() => undefined)],
    ["en échec", () => Promise.reject(new Error("indisponible"))],
  ] as const)("montre la vente telle quelle quand la relecture est %s", async (_, review) => {
    mocks.overview.mockResolvedValue(overview([lyon]));
    mocks.review.mockImplementation(review);
    renderPage();

    const link = await screen.findByRole("link", { name: "Appartement à Lyon" });
    await waitFor(() => expect(mocks.review).toHaveBeenCalledWith([lyon.id]));
    await new Promise((resolve) => setTimeout(resolve, 0));
    const item = link.closest("li")!;
    expect(link.nextElementSibling?.textContent).toBe("Lyon (69)");
    expect(item.textContent).toMatch(/Vente le .*novembre 2026/);
    expect(item.textContent).toMatch(/Mise à prix 90\s000/);
  });

  it("dit la clôture d'une vente ouverte aux offres plusieurs jours", async () => {
    mocks.overview.mockResolvedValue(overview([{ ...lyon, closesAt: "2026-11-27T17:00:00.000Z" }]));
    renderPage();
    const link = await screen.findByRole("link", { name: "Appartement à Lyon" });
    expect(link.closest("li")!.textContent).toContain("Clôture le 27 novembre 2026");
  });

  it("explains how to unlock when nothing is unlocked yet", async () => {
    mocks.overview.mockResolvedValue(overview([]));
    renderPage();

    expect(await screen.findByText(/aucune vente en ligne/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Explorer les ventes" }).getAttribute("href")).toBe(
      "/sales",
    );
  });

  it("reports a failed read with a retry that reads again", async () => {
    mocks.overview.mockRejectedValueOnce(new Error("indisponible"));
    mocks.overview.mockResolvedValue(overview([]));
    renderPage();

    expect((await screen.findByRole("alert")).textContent).toContain(
      "Vos ventes débloquées n’ont pas pu être chargées.",
    );
    fireEvent.click(screen.getByRole("button", { name: "Réessayer" }));
    expect(await screen.findByText(/aucune vente en ligne/)).toBeTruthy();
    expect(mocks.overview).toHaveBeenCalledTimes(2);
  });

  it("suit la mise en page des pages de compte et les couleurs de la charte (repasse design n° 12 et 15)", async () => {
    mocks.overview.mockRejectedValueOnce(new Error("indisponible"));
    mocks.overview.mockResolvedValue(overview([]));
    const { container } = renderPage();

    const alert = await screen.findByRole("alert");
    expect(alert.className).toContain("bg-danger-tint");
    expect(screen.getByRole("button", { name: "Réessayer" }).className).toContain("text-danger");
    const title = screen.getByRole("heading", { level: 1, name: "Mes ventes débloquées" });
    expect(title.previousElementSibling?.textContent).toBe("Mon espace");
    expect(title.closest("main")!.className).not.toMatch(/pt-28/);
    expect(container.innerHTML).not.toMatch(/\b(?:text|bg|border)-(?:red|amber|emerald)-\d/);
  });
});
