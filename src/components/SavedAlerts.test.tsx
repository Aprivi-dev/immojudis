// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SavedAlerts } from "./SavedAlerts";
const state = vi.hoisted(() => ({
  userId: "first",
  list: vi.fn(),
  update: vi.fn(),
  remove: vi.fn(),
  create: vi.fn(),
  evaluate: vi.fn(),
  plan: { hasAnalysisAccess: false },
  planRead: vi.fn(),
  toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }),
}));
vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({ user: { id: state.userId }, loading: false }),
}));
vi.mock("@/lib/alert-queries", () => ({
  getAlerts: state.list,
  updateAlert: state.update,
  deleteAlert: state.remove,
  createAlert: state.create,
}));
vi.mock("@/lib/client-api", () => ({
  fetchWatchedZones: async () => ({ zones: [] }),
  deleteWatchedZone: vi.fn(),
  createWatchedZone: vi.fn(),
  evaluateAlertMatches: state.evaluate,
}));
vi.mock("@/lib/client-billing", () => ({ fetchAccessPlan: state.planRead }));
vi.mock("@/lib/toast", () => ({ toast: state.toast }));
const openNotifications = vi.hoisted(() => vi.fn());
vi.mock("@/lib/notification-center-events", () => ({
  requestOpenNotifications: openNotifications,
}));
afterEach(cleanup);
beforeEach(() => {
  state.userId = "first";
  vi.clearAllMocks();
  state.list.mockImplementation(async (id: string) => [
    {
      id: `alert-${id}`,
      name: `Alerte ${id}`,
      is_active: true,
      alert_frequency: "daily",
      city: "Bordeaux",
      department: "33",
      max_price_eur: 150000,
      dpe_classes: [],
      advanced_criteria: {},
    },
  ]);
  state.update.mockResolvedValue(undefined);
  state.remove.mockResolvedValue(undefined);
  state.create.mockResolvedValue(undefined);
  state.plan = { hasAnalysisAccess: false };
  state.planRead.mockImplementation(async () => ({ plan: state.plan }));
});
function setup() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const view = () => (
    <QueryClientProvider client={client}>
      <SavedAlerts />
    </QueryClientProvider>
  );
  return { ...render(view()), view };
}
describe("saved alert management", () => {
  it("isolates accounts and pauses only the current user's alert", async () => {
    const ui = setup();
    await screen.findByText("Alerte first");
    state.userId = "second";
    ui.rerender(ui.view());
    expect(screen.queryByText("Alerte first")).toBeNull();
    await screen.findByText("Alerte second");
    fireEvent.click(screen.getByRole("button", { name: "Mettre en pause" }));
    await waitFor(() =>
      expect(state.update).toHaveBeenCalledWith("second", "alert-second", { is_active: false }),
    );
  });
  it("does not present a failed fetch as an empty alert list", async () => {
    state.list.mockRejectedValue(new Error("unavailable"));
    setup();
    await screen.findByRole("alert");
    expect(screen.queryByText("Aucune alerte enregistrée.")).toBeNull();
  });

  it("affiche les critères de l'alerte et jamais « Immédiate »", async () => {
    state.list.mockResolvedValue([
      {
        id: "alert-1",
        name: "Bordeaux",
        is_active: true,
        alert_frequency: "instant",
        city: "Bordeaux",
        department: "33",
        max_price_eur: 150000,
        min_surface_m2: 40,
        dpe_classes: [],
        advanced_criteria: {},
      },
    ]);
    setup();
    await screen.findByText("Lieu : Bordeaux, 33");
    expect(screen.getByText("Surface minimale : 40 m²")).toBeTruthy();
    expect(screen.queryByText(/Immédiate/i)).toBeNull();
    expect(screen.getAllByText("Quotidienne").length).toBeGreaterThan(0);
    expect(screen.getByText(/un email récapitulatif par semaine/)).toBeTruthy();
    expect(screen.getByText(/n’est envoyé que si vous l’avez activé/)).toBeTruthy();
  });

  it("dit qu'une surface présumée compte pour les critères de surface minimale et de rendement", async () => {
    const note =
      "Un studio ou un appartement d'une pièce sans surface publiée compte pour une surface provisoire de 20 m².";
    const alertWith = (id: string, criteria: Record<string, unknown>) => ({
      id,
      name: `Alerte ${id}`,
      is_active: true,
      alert_frequency: "daily",
      city: "Bordeaux",
      department: "33",
      dpe_classes: [],
      advanced_criteria: {},
      ...criteria,
    });
    state.list.mockResolvedValue([
      alertWith("surface", { min_surface_m2: 15 }),
      alertWith("rendement", { min_yield_pct: 6 }),
      alertWith("prix", { max_price_eur: 150000 }),
    ]);
    setup();
    await screen.findByText("Alerte prix");
    expect(screen.getAllByText(note)).toHaveLength(2);
    for (const name of ["Alerte surface", "Alerte rendement"]) {
      expect(screen.getByRole("article", { name }).textContent).toContain(note);
    }
    expect(screen.getByRole("article", { name: "Alerte prix" }).textContent).not.toContain(
      "surface provisoire",
    );
  });

  it("signale une alerte « Occupé » avec un rendement minimal, qui ne peut rien trouver", async () => {
    const alertWith = (id: string, occupancy_status: string) => ({
      id,
      name: `Alerte ${id}`,
      is_active: true,
      alert_frequency: "daily",
      min_yield_pct: 6,
      occupancy_status,
      dpe_classes: [],
      advanced_criteria: {},
    });
    state.list.mockResolvedValue([alertWith("occupe", "occupied"), alertWith("loue", "rented")]);
    setup();
    const conflict = "le rendement d’un bien occupé n’est pas estimé";
    const article = async (name: string) =>
      (await screen.findByRole("article", { name })).textContent;
    expect(await article("Alerte occupe")).toContain(conflict);
    expect(await article("Alerte loue")).not.toContain(conflict);
  });

  it("change la fréquence et réserve le quotidien à l'offre Analyse", async () => {
    const weeklyAlert = async (id: string) => [
      {
        id: `alert-${id}`,
        name: `Alerte ${id}`,
        is_active: true,
        alert_frequency: "weekly",
        city: "Bordeaux",
        department: "33",
        dpe_classes: [],
        advanced_criteria: {},
      },
    ];
    state.list.mockImplementation(weeklyAlert);
    setup();
    const select = (await screen.findByLabelText(
      /Fréquence de l’alerte Alerte first/,
    )) as HTMLSelectElement;
    const daily = Array.from(select.options).find((option) => option.value === "daily")!;
    expect(daily.disabled).toBe(true);
    cleanup();

    state.plan = { hasAnalysisAccess: true };
    setup();
    const enabled = (await screen.findByLabelText(
      /Fréquence de l’alerte Alerte first/,
    )) as HTMLSelectElement;
    await waitFor(() =>
      expect(Array.from(enabled.options).find((o) => o.value === "daily")!.disabled).toBe(false),
    );
    fireEvent.change(enabled, { target: { value: "daily" } });
    await waitFor(() =>
      expect(state.update).toHaveBeenCalledWith("first", "alert-first", {
        alert_frequency: "daily",
      }),
    );
  });

  it.each([
    ["Recherche Bordeaux · Dép. 33 · ≤ 150 k€", {}, "Recherche Bordeaux · Dép. 33 · ≤ 200 k€"],
    // Un montant resté d'une modification passée est rattrapé.
    ["Recherche Bordeaux · Dép. 33 · ≤ 90 k€", {}, "Recherche Bordeaux · Dép. 33 · ≤ 200 k€"],
    [
      "Recherche Bordeaux · Dép. 33 · Appartement · ≤ 150 k€ · DPE A/B",
      { property_type: "apartment", dpe_classes: ["A", "B"] },
      "Recherche Bordeaux · Dép. 33 · Appartement · ≤ 200 k€ · DPE A/B",
    ],
    [
      "Recherche 33000 · ≤ 150 k€",
      { city: null, department: null, advanced_criteria: { postal_code: "33000" } },
      "Recherche 33000 · ≤ 200 k€",
    ],
    ["Recherche ≤ 150 k€", { city: null, department: null }, "Recherche ≤ 200 k€"],
    [
      "Recherche Bordeaux · Dép. 33",
      { max_price_eur: null },
      "Recherche Bordeaux · Dép. 33 · ≤ 200 k€",
    ],
    // Choisis par la personne, qui a pu seulement effacer le montant.
    ["Recherche Bordeaux · Dép. 33", {}, "Recherche Bordeaux · Dép. 33"],
    ["Pour Léa ≤ 150 k€", {}, "Pour Léa ≤ 150 k€"],
    // Le montant déplacé.
    ["Recherche ≤ 150 k€ · Bordeaux · Dép. 33", {}, "Recherche ≤ 150 k€ · Bordeaux · Dép. 33"],
    [
      "Recherche Bordeaux · Dép. 33 · ≤ 150 k€ · Léa",
      {},
      "Recherche Bordeaux · Dép. 33 · ≤ 150 k€ · Léa",
    ],
  ])("le nom « %s » suit le budget s'il vient du site", async (name, criteria, expected) => {
    const [alert] = await state.list("first");
    state.list.mockResolvedValue([{ ...alert, name, ...criteria }]);
    setup();
    fireEvent.click(await screen.findByRole("button", { name: /^Modifier/ }));
    fireEvent.change(screen.getByLabelText(/Mise à prix maximale/), {
      target: { value: "200000" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Enregistrer" }));
    await waitFor(() => expect(state.update).toHaveBeenCalled());
    expect(state.update.mock.calls[0][2]).toMatchObject({ name: expected, max_price_eur: 200000 });
  });

  it("retire le montant du nom avec le budget, et n'y touche pas quand seul le reste change", async () => {
    const name = "Recherche Bordeaux · Dép. 33 · ≤ 150 k€";
    const [alert] = await state.list("first");
    state.list.mockResolvedValue([{ ...alert, name }]);
    setup();
    fireEvent.click(await screen.findByRole("button", { name: /^Modifier/ }));
    fireEvent.change(screen.getByLabelText("Surface minimale (m²)"), { target: { value: "40" } });
    fireEvent.click(screen.getByRole("button", { name: "Enregistrer" }));
    await waitFor(() => expect(state.update).toHaveBeenCalledTimes(1));
    expect(state.update.mock.calls[0][2]).toMatchObject({ name });
    fireEvent.click(await screen.findByRole("button", { name: /^Modifier/ }));
    fireEvent.change(screen.getByLabelText(/Mise à prix maximale/), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Enregistrer" }));
    await waitFor(() => expect(state.update).toHaveBeenCalledTimes(2));
    expect(state.update.mock.calls[1][2]).toMatchObject({ name: "Recherche Bordeaux · Dép. 33" });
  });

  describe("texte libre que l'alerte ne sait pas lire", () => {
    const NOTE = /n’est pas lu comme un lieu/;
    const showAlert = async (criteria: object, hasAnalysisAccess = true) => {
      state.plan = { hasAnalysisAccess };
      const [alert] = await state.list("first");
      state.list.mockResolvedValue([
        {
          ...alert,
          city: null,
          department: null,
          advanced_criteria: { query: " maison Lyon " },
          ...criteria,
        },
      ]);
      setup();
      await screen.findByText("Alerte first");
      // L'offre du compte est lue : la fréquence quotidienne n'est plus réservée.
      if (hasAnalysisAccess) await screen.findByRole("option", { name: "Quotidienne" });
    };

    it("dit que l'alerte suit toute la France, et comment la refaire", async () => {
      await showAlert({ alert_frequency: "weekly" });
      expect(screen.getByText("Texte : maison Lyon")).toBeTruthy();
      expect((await screen.findByText(NOTE)).textContent).toBe(
        "Cette alerte suit toute la France : le texte « maison Lyon » n’est pas lu comme un lieu. Supprimez-la et recréez-la avec une ville, un code postal ou un département.",
      );
    });

    it.each([
      ["en pause", { is_active: false }],
      ["avec une ville", { city: "Lyon" }],
      ["avec une zone", { watched_zone_id: "zone-1" }],
      ["avec un texte lu comme un lieu", { advanced_criteria: { query: "Bretagne" } }],
    ])("ne dit rien pour une alerte %s", async (_case, criteria) => {
      await showAlert({ alert_frequency: "weekly", ...criteria });
      expect(screen.queryByText(NOTE)).toBeNull();
    });

    it("dit à un compte gratuit que l'alerte ne cherche rien", async () => {
      await showAlert({ alert_frequency: "weekly" }, false);
      expect((await screen.findByText(NOTE)).textContent).toBe(
        "Cette alerte ne cherche aucune vente : le texte « maison Lyon » n’est pas lu comme un lieu. Supprimez-la et recréez-la avec une ville, un code postal ou un département.",
      );
    });

    it("ne dit rien tant que l'offre du compte n'est pas lue", async () => {
      state.planRead.mockReturnValue(new Promise(() => {}));
      await showAlert({ alert_frequency: "weekly" }, false);
      expect(screen.queryByText(NOTE)).toBeNull();
    });
  });

  it("modifie une alerte", async () => {
    setup();
    await screen.findByText("Alerte first");
    fireEvent.click(screen.getByRole("button", { name: "Modifier" }));
    fireEvent.change(screen.getByLabelText("Nom de l’alerte"), {
      target: { value: "Ma recherche" },
    });
    fireEvent.change(screen.getByLabelText(/Mise à prix maximale/), {
      target: { value: "200000" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Enregistrer" }));
    await waitFor(() =>
      expect(state.update).toHaveBeenCalledWith("first", "alert-first", {
        name: "Ma recherche",
        alert_frequency: "daily",
        max_price_eur: 200000,
        min_surface_m2: null,
      }),
    );
  });

  it("annonce « Alerte supprimée » avec un bouton Annuler de 5 secondes qui rétablit l'alerte", async () => {
    setup();
    await screen.findByText("Alerte first");
    fireEvent.click(screen.getByRole("button", { name: "Supprimer l’alerte" }));
    await waitFor(() => expect(state.remove).toHaveBeenCalledWith("first", "alert-first"));
    await waitFor(() => expect(state.toast).toHaveBeenCalled());
    const [message, options] = state.toast.mock.calls[0];
    expect(message).toBe("Alerte supprimée");
    expect(options.duration).toBe(5000);
    expect(options.action.label).toBe("Annuler");
    options.action.onClick();
    await waitFor(() =>
      expect(state.create).toHaveBeenCalledWith(
        "first",
        expect.objectContaining({ name: "Alerte first", city: "Bordeaux", max_price_eur: 150000 }),
      ),
    );
  });

  it("propose « Voir les ventes de cette alerte » vers /sales avec les critères de l'alerte", async () => {
    state.list.mockResolvedValue([
      {
        id: "alert-1",
        name: "Bordeaux",
        is_active: true,
        alert_frequency: "weekly",
        city: "Bordeaux",
        department: "33",
        property_type: "apartment",
        max_price_eur: 150000,
        min_surface_m2: 40,
        dpe_classes: [],
        advanced_criteria: { sale_type: "tribunal" },
      },
    ]);
    setup();
    const link = await screen.findByRole("link", { name: /Voir les ventes de cette alerte/ });
    const url = new URL(link.getAttribute("href")!, "https://immojudis.test");
    expect(url.pathname).toBe("/sales");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      city: "Bordeaux",
      department: "33",
      homeTypes: "apartment",
      maxPrice: "150000",
      minSqft: "40",
      saleType: "tribunal",
    });
  });

  it("ajoute au message de « Chercher les ventes maintenant » une action « Voir » qui ouvre les notifications", async () => {
    state.evaluate.mockResolvedValue({ matchCount: 2 });
    setup();
    await screen.findByText("Alerte first");
    fireEvent.click(screen.getByRole("button", { name: "Chercher les ventes maintenant" }));
    await waitFor(() => expect(state.toast.success).toHaveBeenCalled());
    const [message, options] = state.toast.success.mock.calls[0];
    expect(message).toContain("2 ventes correspondent à vos alertes");
    expect(options.action.label).toBe("Voir");
    options.action.onClick();
    expect(openNotifications).toHaveBeenCalledTimes(1);
  });
});

describe("montants d'une alerte modifiée", () => {
  const open = async () => {
    setup();
    fireEvent.click(await screen.findByRole("button", { name: /^Modifier/ }));
    return screen.getByLabelText<HTMLInputElement>("Mise à prix maximale (€)");
  };
  const save = () => fireEvent.click(screen.getByRole("button", { name: "Enregistrer" }));

  it("lit « 180.000 » comme 180 000", async () => {
    fireEvent.change(await open(), { target: { value: "180.000" } });
    save();
    await waitFor(() =>
      expect(state.update).toHaveBeenCalledWith(
        "first",
        "alert-first",
        expect.objectContaining({ max_price_eur: 180_000 }),
      ),
    );
  });

  it("n'enregistre pas « sans limite » pour une saisie illisible, et le dit", async () => {
    fireEvent.change(await open(), { target: { value: "cent mille" } });
    fireEvent.change(screen.getByLabelText("Surface minimale (m²)"), {
      target: { value: "1.500" },
    });
    save();
    expect(screen.getAllByRole("alert").map((alert) => alert.textContent)).toEqual([
      expect.stringMatching(/^Montant illisible/),
      expect.stringMatching(/^Surface illisible/),
    ]);
    expect(state.update).not.toHaveBeenCalled();
  });

  it("refuse un montant démesuré, et le dit", async () => {
    fireEvent.change(await open(), { target: { value: "99 999 999 999" } });
    save();
    expect(screen.getByRole("alert").textContent).toMatch(/^1\s000\s000\s000\s€ au maximum\.$/);
    expect(state.update).not.toHaveBeenCalled();
  });

  // « 1e+21 » : un nombre si grand que son texte ne se relit pas.
  it.each([
    [99_999_999_999, "99999999999"],
    [1e21, "1e+21"],
  ])("garde le plafond enregistré de %d quand on ne change que le nom", async (price, text) => {
    const [alert] = await state.list("first");
    state.list.mockResolvedValue([{ ...alert, max_price_eur: price }]);
    expect((await open()).value).toBe(text);
    fireEvent.change(screen.getByLabelText("Nom de l’alerte"), { target: { value: "Lyon" } });
    save();
    await waitFor(() =>
      expect(state.update).toHaveBeenCalledWith(
        "first",
        "alert-first",
        expect.objectContaining({ name: "Lyon", max_price_eur: price }),
      ),
    );
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
