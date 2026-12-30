// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import * as queryKeys from "@/lib/query-keys";
import type { SalesSearchParams } from "@/lib/search/search-url-state";

const mocks = vi.hoisted(() => ({
  auth: { user: { id: "user-1" } as { id: string } | null, loading: false },
  push: vi.fn(),
  plan: vi.fn(),
  preferences: vi.fn(),
  updatePreferences: vi.fn(),
  createZone: vi.fn(),
  commune: vi.fn(),
  geocode: vi.fn(),
  createAlert: vi.fn(),
  releaseZone: vi.fn(),
  track: vi.fn(),
  offerOpen: vi.fn(),
  toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn(), message: vi.fn() }),
}));

vi.mock("@/hooks/use-auth", () => ({ useAuth: () => mocks.auth }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mocks.push, replace: vi.fn(), refresh: vi.fn(), back: vi.fn() }),
}));
vi.mock("@/lib/client-billing", () => ({ fetchAccessPlan: mocks.plan }));
vi.mock("@/lib/client-api", () => ({
  fetchNotificationPreferences: mocks.preferences,
  updateNotificationPreferences: mocks.updatePreferences,
  createWatchedZone: mocks.createZone,
  fetchAlertCommune: mocks.commune,
}));
vi.mock("@/lib/alert-queries", () => ({
  createAlert: mocks.createAlert,
  releaseUnusedZone: mocks.releaseZone,
}));
vi.mock("@/lib/product-events", () => ({ trackProductEvent: mocks.track }));
vi.mock("@/hooks/use-billing-offer", () => ({ isAnalysisOfferOpen: mocks.offerOpen }));
vi.mock("@/lib/geocoding", async (original) => ({
  ...(await original<typeof import("@/lib/geocoding")>()),
  geocodeAddress: mocks.geocode,
}));
vi.mock("@/lib/toast", () => ({ toast: mocks.toast }));

import { peekPendingAlert } from "@/lib/pending-alert";
import { alertSurfaceFromPath, useCreateAlert } from "./use-create-alert";
import { SECTOR_ALERT_EMAIL_CONSENT_TEXTS } from "@/lib/alert-email-consent-texts/sector-alert";

const TEXT_VERSION = SECTOR_ALERT_EMAIL_CONSENT_TEXTS.weekly.version;

function freePlan() {
  return {
    plan: {
      hasAnalysisAccess: false,
      features: { smartAlerts: "limited", watchedZones: "limited" },
    },
  };
}

function setup(returnTo = "/sales?department=33") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return renderHook(() => useCreateAlert({ returnTo }), { wrapper });
}

/** Attend que le droit d'alerte soit lu, puis lance la création. */
async function create(
  hook: ReturnType<typeof setup>,
  search: SalesSearchParams,
  options?: Parameters<ReturnType<typeof setup>["result"]["current"]["createAlertFromSearch"]>[1],
) {
  await waitFor(() => expect(mocks.plan).toHaveBeenCalled());
  await waitFor(() => expect(mocks.preferences).toHaveBeenCalled());
  let outcome: Awaited<
    ReturnType<ReturnType<typeof setup>["result"]["current"]["createAlertFromSearch"]>
  >;
  // Laisse les droits arriver dans le hook avant l'appel.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  await act(async () => {
    outcome = await hook.result.current.createAlertFromSearch(search, options);
  });
  return outcome!;
}

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  mocks.auth = { user: { id: "user-1" }, loading: false };
  mocks.plan.mockResolvedValue(freePlan());
  mocks.preferences.mockResolvedValue({ preferences: { alertEmailEnabled: false } });
  mocks.updatePreferences.mockResolvedValue({ preferences: { alertEmailEnabled: true } });
  mocks.createZone.mockResolvedValue({ zone: { id: "zone-1" } });
  mocks.commune.mockImplementation(async ({ city }) => ({ city, department: null, note: null }));
  mocks.createAlert.mockResolvedValue(undefined);
  mocks.releaseZone.mockResolvedValue(undefined);
  mocks.offerOpen.mockResolvedValue(true);
});

describe("useCreateAlert", () => {
  it("envoie un visiteur vers la connexion avec le motif « alerte » et son choix à retrouver", async () => {
    mocks.auth = { user: null, loading: false };
    const hook = setup("/sales?department=33&maxPrice=150000");
    let outcome;
    await act(async () => {
      outcome = await hook.result.current.createAlertFromSearch({ department: "33" });
    });
    expect(outcome).toEqual({ status: "login" });
    expect(mocks.push).toHaveBeenCalledWith(
      "/login?redirect=%2Fsales%3Fdepartment%3D33%26maxPrice%3D150000&mode=investor&reason=alerte",
    );
    expect(mocks.createAlert).not.toHaveBeenCalled();
  });

  it("garde la demande d'un visiteur pour la créer après sa connexion", async () => {
    mocks.auth = { user: null, loading: false };
    const hook = setup("/sales?department=33&maxPrice=150000");
    await act(async () => {
      await hook.result.current.createAlertFromSearch(
        { department: "33", maxPrice: 150000 },
        { emailRecap: TEXT_VERSION, frequency: "weekly" },
      );
    });
    expect(peekPendingAlert()).toEqual({
      search: expect.objectContaining({ department: "33", maxPrice: 150000 }),
      options: { emailRecap: TEXT_VERSION, frequency: "weekly" },
    });
  });

  it("ne garde rien depuis la page de confirmation d'alerte, où la personne confirme elle-même", async () => {
    mocks.auth = { user: null, loading: false };
    const hook = setup("/alertes/creer?department=33");
    await act(async () => {
      await hook.result.current.createAlertFromSearch({ department: "33" });
    });
    expect(peekPendingAlert()).toBeNull();
  });

  it("ne garde rien pour une recherche sans critère d'alerte", async () => {
    mocks.auth = { user: null, loading: false };
    const hook = setup("/sales?belowRange=true");
    await act(async () => {
      await hook.result.current.createAlertFromSearch({ belowRange: true });
    });
    expect(peekPendingAlert()).toBeNull();
  });

  it("n'envoie pas vers la connexion pendant que le compte se vérifie", async () => {
    mocks.auth = { user: null, loading: true };
    const hook = setup();
    let outcome;
    await act(async () => {
      outcome = await hook.result.current.createAlertFromSearch({ department: "33" });
    });
    expect(outcome).toEqual({ status: "blocked" });
    expect(mocks.push).not.toHaveBeenCalled();
    expect(mocks.toast.message).toHaveBeenCalledWith(
      "Vérification de votre compte en cours. Réessayez dans un instant.",
    );
  });

  it("crée l'alerte hebdomadaire d'un compte gratuit, sans email récapitulatif", async () => {
    const hook = setup();
    const outcome = await create(hook, {
      department: "33",
      homeTypes: ["house"],
      maxPrice: 150_000,
      minSqft: 40,
    });
    expect(outcome).toEqual({ status: "created", emailConsent: false });
    expect(mocks.createZone).toHaveBeenCalledTimes(1);
    expect(mocks.createAlert).toHaveBeenCalledWith(
      "user-1",
      expect.objectContaining({
        name: "Recherche Dép. 33 · Maison · ≤ 150 k€",
        department: "33",
        property_type: "house",
        max_price_eur: 150_000,
        min_surface_m2: 40,
        alert_frequency: "weekly",
        watched_zone_id: "zone-1",
      }),
    );
    // Le consentement à l'email n'est jamais donné sans demande explicite.
    expect(mocks.updatePreferences).not.toHaveBeenCalled();
    expect(mocks.toast.success).toHaveBeenCalledWith("Zone surveillée et alerte créées", {
      action: { label: "Voir mes alertes", onClick: expect.any(Function) },
    });
    expect(mocks.track).toHaveBeenCalledWith("alert_created", {
      email_consent: false,
      pepite_only: false,
      surface: "search",
    });
  });

  it("annonce « Alerte créée » avec l'action « Voir mes alertes », qui ouvre la page des alertes", async () => {
    mocks.plan.mockResolvedValue({
      plan: {
        hasAnalysisAccess: false,
        features: { smartAlerts: "limited", watchedZones: "locked" },
      },
    });
    const hook = setup();
    await create(hook, { department: "33" });
    expect(mocks.createZone).not.toHaveBeenCalled();
    expect(mocks.toast.success).toHaveBeenCalledWith("Alerte créée", {
      action: { label: "Voir mes alertes", onClick: expect.any(Function) },
    });
    expect(mocks.toast.success).not.toHaveBeenCalledWith("Recherche enregistrée");
    const [, options] = mocks.toast.success.mock.calls[0];
    options.action.onClick();
    expect(mocks.push).toHaveBeenCalledWith("/alertes");
  });

  it("n'active l'email récapitulatif que si la case a été cochée", async () => {
    const hook = setup();
    const outcome = await create(hook, { department: "33" }, { emailRecap: TEXT_VERSION });
    expect(outcome).toEqual({ status: "created", emailConsent: true });
    // La version du texte de la case cochée part avec le consentement.
    expect(mocks.updatePreferences).toHaveBeenCalledWith({
      alertEmailEnabled: true,
      alertEmailConsentTextVersion: TEXT_VERSION,
      consentSource: "alert_creation",
    });
    // Les préférences sont relues : la case des réglages montre le consentement donné.
    await waitFor(() => expect(mocks.preferences).toHaveBeenCalledTimes(2));
    expect(mocks.toast.success).toHaveBeenCalledWith(
      "Zone surveillée et alerte créées. Email récapitulatif activé.",
      { action: { label: "Voir mes alertes", onClick: expect.any(Function) } },
    );
    expect(mocks.track).toHaveBeenCalledWith("alert_created", {
      email_consent: true,
      pepite_only: false,
      surface: "search",
    });
  });

  it("garde l'alerte et le dit quand l'email récapitulatif n'a pas pu être activé", async () => {
    mocks.updatePreferences.mockRejectedValue(new Error("hors ligne"));
    // L'invalidation est appelée avant que la création ne rende la main : l'espion le voit sans
    // attendre de relecture asynchrone.
    const invalidate = vi.spyOn(QueryClient.prototype, "invalidateQueries");
    onTestFinished(() => invalidate.mockRestore());
    const hook = setup();
    const outcome = await create(hook, { department: "33" }, { emailRecap: TEXT_VERSION });
    expect(outcome).toEqual({ status: "created", emailConsent: false });
    expect(mocks.toast.error).toHaveBeenCalledWith(
      expect.stringContaining("l'email récapitulatif n'a pas pu être activé"),
    );
    expect(invalidate).not.toHaveBeenCalledWith({
      queryKey: queryKeys.notificationPreferences("user-1"),
    });
  });

  describe("recherche autour d'une adresse", () => {
    const place = { lat: 45.76, lng: 4.83, label: "Place Bellecour, Lyon" };
    const NOT_FOUND =
      "Nous n’avons pas pu situer cette adresse : aucune alerte n’a été créée. Précisez-la ou réessayez.";

    it.each([
      ["sans autre lieu", {}],
      ["avec un département, que l'alerte suivrait à la place du rayon", { department: "69" }],
    ])("ne crée rien quand l'adresse n'est pas située, %s", async (_, search) => {
      mocks.geocode.mockResolvedValue(null);
      const hook = setup();
      const outcome = await create(hook, { aroundAddress: "zzz", maxPrice: 150000, ...search });
      expect(outcome).toEqual({ status: "failed" });
      expect(mocks.createZone).not.toHaveBeenCalled();
      expect(mocks.createAlert).not.toHaveBeenCalled();
      expect(mocks.toast.error).toHaveBeenCalledWith(NOT_FOUND);
    });

    it("suit le rayon d'une adresse trouvée", async () => {
      mocks.geocode.mockResolvedValue(place);
      const hook = setup();
      const outcome = await create(hook, { aroundAddress: "Bellecour", aroundRadius: 5 });
      expect(outcome.status).toBe("created");
      expect(mocks.createZone).toHaveBeenCalledWith({
        data: expect.objectContaining({ zoneKind: "radius", centerLat: 45.76, radiusKm: 5 }),
      });
    });

    it("crée toujours l'alerte d'une recherche volontairement sans lieu", async () => {
      const hook = setup();
      const outcome = await create(hook, { maxPrice: 150000 });
      expect(outcome.status).toBe("created");
      expect(mocks.geocode).not.toHaveBeenCalled();
      expect(mocks.createZone).not.toHaveBeenCalled();
    });
  });

  it("demande un filtre avant d'enregistrer une recherche vide", async () => {
    const hook = setup();
    const outcome = await create(hook, {});
    expect(outcome).toEqual({ status: "blocked" });
    expect(mocks.toast.error).toHaveBeenCalledWith(
      "Ajoutez au moins un filtre avant d'enregistrer",
    );
    expect(mocks.createAlert).not.toHaveBeenCalled();
  });

  it("ne crée pas d'alerte sans critère quand la recherche n'a que « sous la fourchette » ou « sans point à vérifier »", async () => {
    for (const search of [
      { belowRange: true },
      { noPointsToVerify: true },
      { belowRange: true, noPointsToVerify: true },
    ]) {
      mocks.toast.error.mockClear();
      const hook = setup();
      const outcome = await create(hook, search);
      expect(outcome).toEqual({ status: "blocked" });
      expect(mocks.toast.error).toHaveBeenCalledWith(
        expect.stringMatching(
          /^Non suivi par l’alerte : .+\. Ajoutez un autre filtre avant d'enregistrer\.$/,
        ),
      );
    }
    expect(mocks.createAlert).not.toHaveBeenCalled();
  });

  it("enregistre les autres critères et dit que ces deux filtres n'y sont pas", async () => {
    const hook = setup();
    const outcome = await create(hook, { department: "33", belowRange: true });
    expect(outcome.status).toBe("created");
    expect(mocks.createAlert).toHaveBeenCalledTimes(1);
    expect(mocks.toast.message).toHaveBeenCalledWith(
      "Non suivi par l’alerte : mise à prix sous la fourchette.",
    );
  });

  it("explique à un compte gratuit, sans erreur, que ces critères font partie de l’offre Analyse", async () => {
    const hook = setup();
    // Un critère par champ que la condition refuse : chacun est nommé par le message.
    const reserved: SalesSearchParams[] = [
      { department: "33", occupancy: "free" },
      { department: "33", minScore: 60 },
      { department: "33", minYield: 6 },
      { department: "33", minMarketDiscount: 20 },
      { department: "33", dpeClasses: ["A"] },
      { department: "33", houseWithLand: true },
    ];
    for (const search of reserved) {
      mocks.toast.message.mockClear();
      const outcome = await create(hook, search);
      expect(outcome).toEqual({ status: "blocked" });
      expect(mocks.toast.message).toHaveBeenCalledWith(
        "Les critères avancés (écart avec le marché, rendement, occupation, DPE…) font partie des alertes de l’offre Analyse. Avec le compte gratuit : zone, type de vente, type de bien, budget, surface…",
        expect.objectContaining({
          action: expect.objectContaining({ label: "Voir les offres" }),
        }),
      );
    }
    expect(mocks.toast.error).not.toHaveBeenCalled();
    expect(mocks.createAlert).not.toHaveBeenCalled();

    // L'action mène aux offres, sans y envoyer d'office.
    expect(mocks.push).not.toHaveBeenCalled();
    const [, options] = mocks.toast.message.mock.calls[0] as [
      string,
      { action: { onClick: () => void } },
    ];
    options.action.onClick();
    expect(mocks.push).toHaveBeenCalledWith("/offres");
  });

  it("accepte à un compte gratuit un code de département tapé dans la recherche (critère public)", async () => {
    const hook = setup();
    for (const query of ["26", "2A"]) {
      mocks.createAlert.mockClear();
      mocks.toast.error.mockClear();
      const outcome = await create(hook, { query });
      expect(outcome.status).toBe("created");
      expect(mocks.toast.error).not.toHaveBeenCalled();
      expect(mocks.createAlert).toHaveBeenCalledWith(
        "user-1",
        expect.objectContaining({
          department: query,
          alert_frequency: "weekly",
          advanced_criteria: expect.objectContaining({ query: null }),
        }),
      );
    }
  });

  it("enregistre le tribunal d'une page tribunal dans les critères avancés (critère public)", async () => {
    const hook = setup();
    const outcome = await create(hook, { tribunal: "TJ Bobigny" });
    expect(outcome.status).toBe("created");
    expect(mocks.createAlert).toHaveBeenCalledWith(
      "user-1",
      expect.objectContaining({
        department: null,
        advanced_criteria: expect.objectContaining({ tribunal: "TJ Bobigny" }),
      }),
    );
  });

  it("refuse toujours à un compte gratuit un texte libre, même avec un département explicite", async () => {
    const hook = setup();
    const outcome = await create(hook, { query: "26", department: "33" });
    expect(outcome).toEqual({ status: "blocked" });
    expect(mocks.createAlert).not.toHaveBeenCalled();
  });

  it("recrée l'alerte en attente d'un visiteur qui avait tapé un département, une fois inscrit", async () => {
    mocks.auth = { user: null, loading: false };
    const visitor = setup("/sales?q=26");
    await act(async () => {
      await visitor.result.current.createAlertFromSearch({ query: "26" });
    });
    const pending = peekPendingAlert();
    expect(pending?.search).toEqual(expect.objectContaining({ query: "26" }));

    mocks.auth = { user: { id: "user-1" }, loading: false };
    const member = setup("/sales?q=26");
    expect(pending?.options).toEqual({});
    const outcome = await create(member, pending!.search);
    expect(outcome.status).toBe("created");
    expect(mocks.createAlert).toHaveBeenCalledWith(
      "user-1",
      expect.objectContaining({ department: "26" }),
    );
  });

  it("dit qu'une décote minimale ne vaut que pour les biens déclarés libres", async () => {
    mocks.plan.mockResolvedValue({
      plan: {
        hasAnalysisAccess: true,
        features: { smartAlerts: "included", watchedZones: "included" },
      },
    });
    const hook = setup();
    const outcome = await create(hook, { department: "33", minMarketDiscount: 20 });
    expect(outcome.status).toBe("created");
    expect(mocks.toast.message).toHaveBeenCalledWith(
      expect.stringContaining("biens déclarés libres"),
    );
  });

  it("dit qu'une alerte « Occupé » avec un rendement minimal ne trouvera rien", async () => {
    mocks.plan.mockResolvedValue({
      plan: {
        hasAnalysisAccess: true,
        features: { smartAlerts: "included", watchedZones: "included" },
      },
    });
    const hook = setup();
    const conflict = expect.stringContaining("le rendement d’un bien occupé n’est pas estimé");
    await create(hook, { department: "33", minYield: 6, occupancy: "rented" });
    expect(mocks.toast.message).not.toHaveBeenCalledWith(conflict);
    await create(hook, { department: "33", minYield: 6, occupancy: "occupied" });
    expect(mocks.toast.message).toHaveBeenCalledWith(conflict);
  });

  it("accepte ces critères pour un compte Analyse, en alerte quotidienne", async () => {
    mocks.plan.mockResolvedValue({
      plan: {
        hasAnalysisAccess: true,
        features: { smartAlerts: "included", watchedZones: "included" },
      },
    });
    const hook = setup();
    const outcome = await create(hook, { query: "Bordeaux" }, { name: "Recherche Bordeaux" });
    expect(outcome.status).toBe("created");
    expect(mocks.createAlert).toHaveBeenCalledWith(
      "user-1",
      expect.objectContaining({
        name: "Recherche Bordeaux",
        alert_frequency: "daily",
        city: "Bordeaux",
        advanced_criteria: expect.objectContaining({ query: null }),
      }),
    );
  });

  it("suit la ville tapée dans la recherche, avec sa zone, y compris pour un compte gratuit", async () => {
    const hook = setup();
    expect((await create(hook, { query: "Bordeaux" })).status).toBe("created");
    expect(mocks.createZone).toHaveBeenCalledWith({
      data: expect.objectContaining({ zoneKind: "city", city: "Bordeaux" }),
    });
    expect(mocks.createAlert).toHaveBeenCalledWith(
      "user-1",
      expect.objectContaining({
        name: "Recherche Bordeaux",
        city: "Bordeaux",
        department: null,
        watched_zone_id: "zone-1",
        advanced_criteria: expect.objectContaining({ query: null }),
      }),
    );
  });

  it("enregistre la commune reconnue par le serveur, pas le texte tapé", async () => {
    mocks.commune.mockResolvedValue({
      city: "Saint-Denis",
      department: "974",
      note: null,
    });
    const hook = setup();
    await create(hook, { query: "97400 St Denis" });
    expect(mocks.commune).toHaveBeenCalledWith({ city: "97400 St Denis" });
    expect(mocks.createZone).toHaveBeenCalledWith({
      data: expect.objectContaining({ city: "Saint-Denis", department: "974" }),
    });
    expect(mocks.createAlert).toHaveBeenCalledWith(
      "user-1",
      expect.objectContaining({
        name: "Recherche Saint-Denis · Dép. 974",
        city: "Saint-Denis",
        department: "974",
      }),
    );
  });

  it("crée l'alerte d'une ville cherchée avec son département entre parenthèses", async () => {
    mocks.commune.mockResolvedValue({ city: "Saint-Denis", department: "93", note: null });
    const hook = setup();
    expect((await create(hook, { city: "Saint-Denis (93)" })).status).toBe("created");
    expect(mocks.commune).toHaveBeenCalledWith({ city: "Saint-Denis (93)" });
    expect(mocks.createAlert).toHaveBeenCalledWith(
      "user-1",
      expect.objectContaining({ city: "Saint-Denis", department: "93" }),
    );
  });

  it.each([
    [
      "refuse un texte qui n'est pas une commune",
      Object.assign(new Error("nous ne reconnaissons pas cette commune."), { code: "NOT_FOUND" }),
      "blocked",
      "« maison Lyon » : nous ne reconnaissons pas cette commune.",
    ],
    [
      "demande de réessayer quand la ville n'a pas pu être vérifiée",
      Object.assign(new Error("Indisponible"), { code: "CONFIGURATION_ERROR", status: 503 }),
      "failed",
      "Nous n’avons pas pu vérifier la ville. Aucune alerte n’a été créée : réessayez dans quelques instants.",
    ],
  ])("%s, sans rien créer", async (_name, error, status, message) => {
    mocks.commune.mockRejectedValue(error);
    // Texte de la recherche ou champ de la ville : la même vérification.
    for (const search of [{ query: "maison Lyon" }, { city: "maison Lyon" }]) {
      mocks.toast.error.mockClear();
      const hook = setup();
      expect(await create(hook, search)).toEqual({ status });
      expect(mocks.toast.error).toHaveBeenCalledExactlyOnceWith(message);
      expect(hook.result.current.saving).toBe(false);
    }
    expect(mocks.createZone).not.toHaveBeenCalled();
    expect(mocks.createAlert).not.toHaveBeenCalled();
  });

  it("dit que l'alerte suit plusieurs communes du même nom", async () => {
    mocks.commune.mockResolvedValue({ city: "Saint-Denis", department: null, note: "Homonymes." });
    const hook = setup();
    expect((await create(hook, { query: "Saint-Denis" })).status).toBe("created");
    expect(mocks.toast.message).toHaveBeenCalledWith("Homonymes.");
  });

  it("ne vérifie aucune commune pour un département ou un code postal", async () => {
    const hook = setup();
    await create(hook, { query: "Gironde" });
    await create(hook, { query: "33000" });
    expect(mocks.commune).not.toHaveBeenCalled();
  });

  it("suit un code postal exact, pas son département, y compris pour un compte gratuit", async () => {
    const hook = setup();
    expect((await create(hook, { query: "33000" })).status).toBe("created");
    expect(mocks.createZone).toHaveBeenCalledWith({
      data: expect.objectContaining({ zoneKind: "postal_code", postalCodePrefix: "33000" }),
    });
    expect(mocks.createAlert).toHaveBeenCalledWith(
      "user-1",
      expect.objectContaining({
        name: "Recherche 33000",
        department: null,
        advanced_criteria: expect.objectContaining({ query: null, postal_code: "33000" }),
      }),
    );
  });

  it("refuse une région ou plusieurs départements à un compte gratuit en disant pourquoi", async () => {
    const hook = setup();
    for (const query of ["Nouvelle-Aquitaine", "66, 65, 05"]) {
      mocks.toast.message.mockClear();
      expect(await create(hook, { query })).toEqual({ status: "blocked" });
      expect(mocks.toast.message).toHaveBeenCalledWith(
        "L’alerte gratuite suit un seul lieu : une ville, un code postal ou un département. Une région ou plusieurs départements font partie des alertes de l’offre Analyse.",
        expect.objectContaining({ action: expect.objectContaining({ label: "Voir les offres" }) }),
      );
    }
    expect(mocks.createAlert).not.toHaveBeenCalled();
  });

  it("dit à un visiteur, avant sa connexion, ce que l'alerte ne suivra pas", async () => {
    mocks.auth = { user: null, loading: false };
    const hook = setup();
    await act(async () => {
      await hook.result.current.createAlertFromSearch({ department: "33", minBeds: 2 });
    });
    expect(mocks.toast.message).toHaveBeenCalledWith("Non suivi par l’alerte : chambres.");
  });

  it.each([
    [
      "la zone",
      () =>
        mocks.createZone.mockRejectedValue(
          Object.assign(new Error("Votre offre permet une seule zone surveillée active."), {
            code: "FORBIDDEN",
          }),
        ),
      "Votre offre permet une seule zone surveillée active.",
      0,
    ],
    [
      "l'alerte",
      () => mocks.createAlert.mockRejectedValue({ code: "P0001", message: "Quota atteint." }),
      "Vous avez atteint le nombre d’alertes actives de votre offre. Pour en créer une autre, supprimez-en une depuis « Mes alertes ».",
      1,
    ],
  ])(
    "limite de l'offre atteinte pour %s : le dit, mène à /alertes et ne laisse pas de zone seule",
    async (_name, refuse, message, releases) => {
      refuse();
      const hook = setup();
      expect(await create(hook, { department: "33" })).toEqual({ status: "failed" });
      const [text, options] = mocks.toast.error.mock.calls[0] as [
        string,
        { action: { label: string; onClick: () => void } },
      ];
      expect(text).toBe(message);
      expect(options.action.label).toBe("Voir mes alertes");
      options.action.onClick();
      expect(mocks.push).toHaveBeenCalledWith("/alertes");
      expect(mocks.releaseZone).toHaveBeenCalledTimes(releases);
    },
  );

  it("enregistre un code de département tapé dans la recherche comme filtre département", async () => {
    mocks.plan.mockResolvedValue({
      plan: {
        hasAnalysisAccess: true,
        features: { smartAlerts: "included", watchedZones: "included" },
      },
    });
    const hook = setup();
    for (const [query, department] of [
      ["26", "26"],
      ["07", "07"],
      ["2A", "2A"],
    ]) {
      mocks.createAlert.mockClear();
      const outcome = await create(hook, { query });
      expect(outcome.status).toBe("created");
      expect(mocks.createAlert).toHaveBeenCalledWith(
        "user-1",
        expect.objectContaining({
          department,
          advanced_criteria: expect.objectContaining({ query: null }),
        }),
      );
    }
  });

  it("garde le texte libre et le département explicite tels quels", async () => {
    mocks.plan.mockResolvedValue({
      plan: {
        hasAnalysisAccess: true,
        features: { smartAlerts: "included", watchedZones: "included" },
      },
    });
    const hook = setup();
    await create(hook, { query: "26", department: "33" });
    expect(mocks.createAlert).toHaveBeenCalledWith(
      "user-1",
      expect.objectContaining({
        department: "33",
        advanced_criteria: expect.objectContaining({ query: "26" }),
      }),
    );
  });

  it("explique que les alertes sont réservées quand l'offre ne les ouvre pas", async () => {
    mocks.plan.mockResolvedValue({
      plan: {
        hasAnalysisAccess: false,
        features: { smartAlerts: "locked", watchedZones: "locked" },
      },
    });
    mocks.offerOpen.mockResolvedValue(false);
    const hook = setup();
    const outcome = await create(hook, { department: "33" });
    expect(outcome).toEqual({ status: "blocked" });
    expect(mocks.toast.message).toHaveBeenCalledWith(
      "Les alertes de cette recherche sont réservées à l'offre Analyse. L'abonnement Analyse n'est pas encore ouvert.",
    );
    expect(mocks.push).not.toHaveBeenCalled();
  });

  it("annonce l'échec de la création sans masquer l'erreur", async () => {
    mocks.createAlert.mockRejectedValue(new Error("Limite d'alertes atteinte pour votre offre."));
    const hook = setup();
    const outcome = await create(hook, { department: "33" });
    expect(outcome).toEqual({ status: "failed" });
    expect(mocks.toast.error).toHaveBeenCalled();
    expect(hook.result.current.saving).toBe(false);
    expect(mocks.track).not.toHaveBeenCalled();
  });
});

describe("useCreateAlert : « Seulement les pépites »", () => {
  it("enregistre le critère dans les critères avancés, y compris pour un compte gratuit (critère public)", async () => {
    const hook = setup();
    const outcome = await create(hook, { department: "33", pepite: true });
    expect(outcome.status).toBe("created");
    expect(mocks.createAlert).toHaveBeenCalledWith(
      "user-1",
      expect.objectContaining({
        advanced_criteria: expect.objectContaining({ source: "sales_search", pepite_only: true }),
      }),
    );
    // Ce n'est pas un des filtres que les alertes ignorent.
    expect(mocks.toast.message).not.toHaveBeenCalledWith(
      expect.stringContaining("Non suivi par l’alerte"),
    );
  });

  it("suffit à créer une alerte (la zone préremplie de l'état vide + le critère)", async () => {
    const hook = setup();
    const outcome = await create(hook, { pepite: true });
    expect(outcome.status).toBe("created");
    expect(mocks.toast.error).not.toHaveBeenCalled();
  });

  it("n'écrit aucune clé quand le filtre n'est pas actif", async () => {
    const hook = setup();
    await create(hook, { department: "33" });
    const payload = mocks.createAlert.mock.calls[0][1] as {
      advanced_criteria: Record<string, unknown>;
    };
    expect(payload.advanced_criteria).not.toHaveProperty("pepite_only");
  });

  it("garde la demande d'un visiteur qui n'a que ce critère, pour la créer après sa connexion", async () => {
    mocks.auth = { user: null, loading: false };
    const hook = setup();
    await act(async () => {
      await hook.result.current.createAlertFromSearch({ pepite: true });
    });
    expect(peekPendingAlert()?.search).toMatchObject({ pepite: true });
    expect(mocks.push).toHaveBeenCalledWith(expect.stringContaining("/login"));
  });
});

describe("alertSurfaceFromPath", () => {
  it("ramène l'adresse de la page à une origine de la liste fermée", () => {
    expect(alertSurfaceFromPath("/ventes-encheres-immobilieres/gironde")).toBe("department");
    expect(alertSurfaceFromPath("/tribunaux/bordeaux")).toBe("tribunal");
    expect(alertSurfaceFromPath("/audiences-a-venir")).toBe("hearings");
    expect(alertSurfaceFromPath("/sales/0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d")).toBe("sale");
    expect(alertSurfaceFromPath("/sales")).toBe("search");
    expect(alertSurfaceFromPath("/alertes/creer")).toBe("search");
    expect(alertSurfaceFromPath("/")).toBe("search");
  });
});
