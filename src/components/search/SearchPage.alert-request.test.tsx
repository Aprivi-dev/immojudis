// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useSyncExternalStore } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuctionSale } from "@/lib/types";

vi.setConfig({ testTimeout: 15_000 });

/**
 * Alerte demandée sans compte, puis retour après la confirmation de l'email : dans le navigateur de la
 * demande (trace locale) ou dans un autre (adresse seule).
 */
const state = vi.hoisted(() => ({
  listeners: new Set<() => void>(),
  auth: { user: null as null | { id: string }, loading: false },
  push: vi.fn(),
  createAlert: vi.fn(),
  geocode: vi.fn(),
  updatePreferences: vi.fn(),
  track: vi.fn(),
}));

vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({ ...state.auth, session: null, authError: null }),
}));
vi.mock("@/lib/geocoding", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/geocoding")>()),
  geocodeAddress: state.geocode,
}));
vi.mock("./MapPanel", () => ({ MapPanel: () => <div /> }));
vi.mock("@/components/MonDemarrage", () => ({ MonDemarrage: () => null }));
vi.mock("@/lib/toast", () => ({
  toast: { message: vi.fn(), error: vi.fn(), success: vi.fn() },
}));
vi.mock("@/lib/product-events", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/product-events")>()),
  trackProductEvent: state.track,
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/sales",
  useRouter: () => ({ push: state.push, replace: vi.fn(), refresh: vi.fn(), back: vi.fn() }),
  // Comme Next : `history.pushState` et `replaceState` mettent `useSearchParams` à jour.
  useSearchParams: () =>
    new URLSearchParams(
      useSyncExternalStore(
        (listener) => {
          state.listeners.add(listener);
          return () => state.listeners.delete(listener);
        },
        () => window.location.search,
        () => "",
      ),
    ),
}));
vi.mock("@/lib/client-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/client-api")>()),
  fetchNotificationPreferences: vi.fn(async () => ({ preferences: { alertEmailEnabled: false } })),
  updateNotificationPreferences: state.updatePreferences,
  fetchAlertCommune: vi.fn(async ({ city }: { city: string }) => ({
    city,
    department: null,
    note: null,
  })),
  fetchSalesAiReviewProjections: vi.fn(async () => ({ projections: [] })),
}));
vi.mock("@/lib/client-billing", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/client-billing")>()),
  fetchAccessPlan: vi.fn(async () => ({
    plan: {
      plan: "decouverte",
      hasAnalysisAccess: false,
      features: {
        salesStatistics: "locked",
        dpeExplorer: "locked",
        salesCsvExport: "locked",
        watchedZones: "locked",
        smartAlerts: "limited",
      },
    },
  })),
}));
vi.mock("@/lib/alert-queries", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/alert-queries")>()),
  createAlert: state.createAlert,
  getAlerts: vi.fn(async () => []),
}));
vi.mock("@/lib/search/search-service", () => ({
  fetchSearchResults: vi.fn(async () => [
    {
      id: "00000000-0000-4000-8000-000000000001",
      starting_price_eur: 80_000,
      sale_venue_type: "tribunal",
      sale_verification_status: "verified",
      city: "Pau",
      department: "64",
      property_type: "apartment",
      sale_date: "2099-10-20T09:00:00Z",
      app_surface_m2: 50,
      media: [],
    } as unknown as AuctionSale,
  ]),
  fetchSearchCount: vi.fn(async () => 1),
  fetchSearchMapResults: vi.fn(async () => []),
  fetchSearchPhotoMirrors: vi.fn(async () => new Map()),
}));

import { SalesPage } from "@/app/sales/sales-page";
import { PendingAlertRunner } from "@/components/PendingAlertRunner";
import { alertRequestId } from "@/lib/alert-request-state";
import { postAuthDestination } from "@/lib/onboarding";

const REQUESTED = "/sales?city=Pau&maxPrice=200000&alerte=demandee";
const address = () => `${window.location.pathname}${window.location.search}`;
const invitation = () => screen.queryByRole("region", { name: "Votre alerte" });
const createButton = () =>
  within(invitation()!).getByRole("button", { name: "Créer l’alerte" }) as HTMLButtonElement;

function open(url: string) {
  window.history.replaceState(null, "", url);
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <PendingAlertRunner />
      <SalesPage />
    </QueryClientProvider>,
  );
}

/** Demande faite sans compte ; rend l'adresse où mène l'email de confirmation. */
async function requestAsVisitor(url: string): Promise<string> {
  state.auth = { user: null, loading: false };
  open(url);
  fireEvent.click(
    await screen.findByRole("button", { name: "Créer une alerte sur cette recherche" }),
  );
  await waitFor(() => expect(state.push).toHaveBeenCalledTimes(1));
  const login = new URL(state.push.mock.calls[0][0], "https://immojudis.test");
  expect(login.pathname).toBe("/login");
  cleanup();
  return postAuthDestination({
    mode: "investor",
    professional: false,
    redirect: login.searchParams.get("redirect") ?? undefined,
  });
}

const signIn = () => {
  state.auth = { user: { id: "user-1" }, loading: false };
};
/** Laisse le temps à une création non voulue, ou à une invitation, d'arriver. */
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 150)));

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  window.localStorage.clear();
  window.sessionStorage.clear();
  state.auth = { user: null, loading: false };
  state.push.mockReset();
  state.createAlert.mockReset().mockResolvedValue(undefined);
  state.geocode.mockReset().mockResolvedValue(null);
  state.updatePreferences.mockReset().mockResolvedValue({});
  state.track.mockReset();
  for (const method of ["pushState", "replaceState"] as const) {
    const original = window.history[method].bind(window.history);
    vi.spyOn(window.history, method).mockImplementation((...args) => {
      original(...args);
      state.listeners.forEach((listener) => listener());
    });
  }
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => false,
  })) as typeof window.matchMedia;
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("alerte demandée sans compte, retour après confirmation", () => {
  it("dans un autre navigateur : la recherche et l'invitation ; un clic crée l'alerte, sans email", async () => {
    const back = await requestAsVisitor("/sales?city=Pau&maxPrice=200000");
    expect(back).toBe(REQUESTED);
    window.localStorage.clear();
    signIn();
    open(back);

    await waitFor(() => expect(invitation()).toBeTruthy());
    await settle();
    expect(state.createAlert).not.toHaveBeenCalled();

    fireEvent.click(createButton());
    await waitFor(() => expect(invitation()).toBeNull());
    expect(state.createAlert).toHaveBeenCalledTimes(1);
    expect(state.createAlert).toHaveBeenCalledWith(
      "user-1",
      expect.objectContaining({ city: "Pau", max_price_eur: 200_000, alert_frequency: "weekly" }),
    );
    expect(state.updatePreferences).not.toHaveBeenCalled();
    expect(address()).toBe("/sales?city=Pau&maxPrice=200000");
    expect(document.activeElement?.id).toBe("sales-results");
    expect(JSON.stringify(state.track.mock.calls)).not.toContain("demandee");
  });

  it("dans le même navigateur : créée une seule fois sans clic, aucune invitation, adresse nettoyée", async () => {
    const back = await requestAsVisitor("/sales?city=Pau");
    signIn();
    open(back);
    await waitFor(() => expect(state.createAlert).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(address()).toBe("/sales?city=Pau"));
    await settle();
    expect(invitation()).toBeNull();

    // Un autre onglet du même navigateur arrive après la création.
    cleanup();
    open(back);
    await waitFor(() => expect(address()).toBe("/sales?city=Pau"));
    await settle();
    expect(invitation()).toBeNull();
    expect(state.createAlert).toHaveBeenCalledTimes(1);
  });

  it("création automatique en échec : l'invitation s'ouvre, la marque reste jusqu'à l'issue", async () => {
    const back = await requestAsVisitor("/sales?city=Pau");
    let fail!: (error: Error) => void;
    state.createAlert.mockReturnValueOnce(new Promise((_, reject) => (fail = reject)));
    signIn();
    open(back);
    await waitFor(() => expect(state.createAlert).toHaveBeenCalledTimes(1));
    await settle();
    expect(address()).toBe(back);
    expect(invitation()).toBeNull();

    await act(async () => fail(new Error("hors ligne")));
    await waitFor(() => expect(invitation()).toBeTruthy());
    // Le lien rouvert propose encore l'alerte, sans la recréer de lui-même.
    cleanup();
    open(back);
    await waitFor(() => expect(invitation()).toBeTruthy());
    await settle();
    expect(state.createAlert).toHaveBeenCalledTimes(1);
    fireEvent.click(createButton());
    await waitFor(() => expect(address()).toBe("/sales?city=Pau"));
    expect(state.createAlert).toHaveBeenCalledTimes(2);
  });

  it("adresse non située au retour : l'invitation revient, et un clic crée l'alerte ensuite", async () => {
    const back = await requestAsVisitor("/sales?aroundAddress=Bellecour&maxPrice=200000");
    signIn();
    open(back);
    await waitFor(() => expect(invitation()).toBeTruthy());
    expect(state.createAlert).not.toHaveBeenCalled();

    state.geocode.mockResolvedValue({ lat: 45.76, lng: 4.83 });
    fireEvent.click(createButton());
    await waitFor(() => expect(state.createAlert).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(invitation()).toBeNull());
  });

  it("création automatique refusée par l'offre : aucune invitation, comme avant", async () => {
    const back = await requestAsVisitor("/sales?city=Pau&minScore=60");
    signIn();
    open(back);
    await waitFor(() => expect(address()).toBe("/sales?city=Pau&minScore=60"));
    await settle();
    expect(invitation()).toBeNull();
    expect(state.createAlert).not.toHaveBeenCalled();
  });

  it("une demande pour une autre recherche, créée ou fermée ici, ne fait pas taire celle-ci", async () => {
    const pau = await requestAsVisitor("/sales?city=Pau");
    signIn();
    open(pau);
    await waitFor(() => expect(address()).toBe("/sales?city=Pau"));
    expect(Object.values({ ...window.localStorage }).join()).not.toContain("Pau");
    cleanup();

    open("/sales?city=Bordeaux&alerte=demandee");
    await waitFor(() => expect(invitation()).toBeTruthy());
    fireEvent.click(within(invitation()!).getByRole("button", { name: "Fermer" }));
    await waitFor(() => expect(invitation()).toBeNull());
    cleanup();

    // Fermer Bordeaux n'a pas fait oublier Pau.
    open(pau);
    await waitFor(() => expect(address()).toBe("/sales?city=Pau"));
    await settle();
    expect(invitation()).toBeNull();
    expect(state.createAlert).toHaveBeenCalledTimes(1);
  });

  it("sans critère d'alerte, l'inscription mène toujours à la première recherche", async () => {
    expect(await requestAsVisitor("/sales")).toBe("/bienvenue");
  });
});

describe("adresse fabriquée", () => {
  it("n'a d'effet ni sans clic, ni sur le nom, la fréquence ou le consentement", async () => {
    signIn();
    open(
      `${REQUESTED}&name=Piege&frequency=daily&emailRecap=2026-12-15.1&alertEmailEnabled=true&consent=1`,
    );
    await waitFor(() => expect(invitation()).toBeTruthy());
    await settle();
    expect(state.createAlert).not.toHaveBeenCalled();
    expect(state.updatePreferences).not.toHaveBeenCalled();

    fireEvent.click(createButton());
    await waitFor(() => expect(state.createAlert).toHaveBeenCalledTimes(1));
    const [, alert] = state.createAlert.mock.calls[0];
    expect(alert.name).not.toContain("Piege");
    expect(alert.alert_frequency).toBe("weekly");
    await settle();
    expect(state.updatePreferences).not.toHaveBeenCalled();
  });

  it.each(["/sales?maxPrice=abc&alerte=demandee", "/sales?alerte=demandee"])(
    "critères illisibles ou absents (%s) : rien n'est proposé, la marque est retirée",
    async (url) => {
      signIn();
      open(url);
      await waitFor(() => expect(address()).toBe("/sales"));
      await settle();
      expect(invitation()).toBeNull();
      expect(state.createAlert).not.toHaveBeenCalled();
    },
  );

  it("ne montre rien à un visiteur sans compte ni pour une valeur inconnue", async () => {
    open(REQUESTED);
    await settle();
    expect(invitation()).toBeNull();
    cleanup();
    signIn();
    open("/sales?city=Pau&alerte=oui");
    await settle();
    expect(invitation()).toBeNull();
    expect(state.createAlert).not.toHaveBeenCalled();
  });
});

describe("invitation", () => {
  beforeEach(signIn);

  it("fermée, elle ne revient pas avec la même adresse (retour, rechargement)", async () => {
    open(REQUESTED);
    await waitFor(() => expect(invitation()).toBeTruthy());
    // Une seule invitation à la fois : celle des recherches à peu de résultats prend le relais.
    const fewResults = { name: "Être prévenu des nouvelles ventes" };
    await waitFor(() => expect(screen.getAllByRole("article")).toHaveLength(1));
    expect(screen.queryByRole("region", fewResults)).toBeNull();
    fireEvent.click(within(invitation()!).getByRole("button", { name: "Fermer" }));
    await waitFor(() => expect(invitation()).toBeNull());
    expect(screen.getByRole("region", fewResults)).toBeTruthy();
    expect(address()).toBe("/sales?city=Pau&maxPrice=200000");
    expect(document.activeElement?.id).toBe("sales-results");

    act(() => window.history.pushState(null, "", REQUESTED));
    await waitFor(() => expect(address()).toBe("/sales?city=Pau&maxPrice=200000"));
    await settle();
    expect(invitation()).toBeNull();
    expect(state.createAlert).not.toHaveBeenCalled();
  });

  it("reste après un changement d'affichage, et la fiche ouverte ne reprend pas la marque", async () => {
    open(REQUESTED);
    await waitFor(() => expect(invitation()).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: /Liste|Tableau/ }));
    await waitFor(() => expect(address()).toContain("view=list"));
    expect(invitation()).toBeTruthy();
    expect(document.body.innerHTML).not.toContain("demandee");
  });

  /** Ce qu'écrit un autre onglet : le stockage change sans que celui-ci en soit averti. */
  const handledElsewhere = () =>
    window.localStorage.setItem(
      "immojudis:alertes-demandees",
      JSON.stringify([
        {
          id: alertRequestId({ city: "Pau", maxPrice: 200_000 }),
          at: Date.now(),
          state: "handled",
        },
      ]),
    );

  it("traitée dans un autre onglet : elle se ferme, et un clic ne crée pas de doublon", async () => {
    open(REQUESTED);
    await waitFor(() => expect(invitation()).toBeTruthy());
    handledElsewhere();
    fireEvent.click(createButton());
    await waitFor(() => expect(invitation()).toBeNull());
    expect(address()).toBe("/sales?city=Pau&maxPrice=200000");
    cleanup();

    window.localStorage.clear();
    open(REQUESTED);
    await waitFor(() => expect(invitation()).toBeTruthy());
    handledElsewhere();
    act(() => void window.dispatchEvent(new Event("storage")));
    await waitFor(() => expect(invitation()).toBeNull());
    await settle();
    expect(state.createAlert).not.toHaveBeenCalled();
  });

  it("est annoncée, et garde le focus pendant une création qui échoue", async () => {
    let fail!: (error: Error) => void;
    state.createAlert.mockReturnValueOnce(new Promise((_, reject) => (fail = reject)));
    open(REQUESTED);
    const announced = () =>
      screen
        .getAllByRole("status")
        .filter((status) => status.textContent === "Votre alerte n’est pas encore créée.");
    expect(announced()).toHaveLength(0);
    await waitFor(() => expect(announced()).toHaveLength(1));

    const button = createButton();
    button.focus();
    fireEvent.click(button);
    await waitFor(() => expect(button.getAttribute("aria-disabled")).toBe("true"));
    // `disabled` ferait perdre le focus dans un navigateur.
    expect(button.disabled).toBe(false);
    fireEvent.click(button);
    await waitFor(() => expect(state.createAlert).toHaveBeenCalledTimes(1));
    await act(async () => fail(new Error("hors ligne")));
    await waitFor(() => expect(button.getAttribute("aria-disabled")).toBeNull());
    expect(document.activeElement).toBe(button);
    expect(state.createAlert).toHaveBeenCalledTimes(1);
  });

  it("reste ouverte quand la création échoue", async () => {
    state.createAlert.mockRejectedValue(new Error("hors ligne"));
    open(REQUESTED);
    await waitFor(() => expect(invitation()).toBeTruthy());
    fireEvent.click(createButton());
    await waitFor(() => expect(state.createAlert).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(createButton().getAttribute("aria-disabled")).toBeNull());
    expect(address()).toBe(REQUESTED);
  });
});
