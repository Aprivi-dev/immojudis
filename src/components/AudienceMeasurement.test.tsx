// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  analytics: vi.fn(),
  speedInsights: vi.fn(),
  idle: [] as Array<() => void>,
  googleTagModuleLoaded: false,
  beforeSendModuleLoaded: false,
}));

// Le module de la balise Google (`google-analytics.ts`) ne doit jamais entrer dans le JavaScript
// initial par la mise en page racine : seul `DeferredGoogleAnalytics` le charge, à la demande.
vi.mock("@/lib/google-analytics", () => {
  mocks.googleTagModuleLoaded = true;
  return {};
});
// Le filtre des envois à Vercel arrive avec les scripts de Vercel, pas avant (même budget).
vi.mock("@/lib/audience-before-send", async (importOriginal) => {
  mocks.beforeSendModuleLoaded = true;
  return importOriginal();
});

vi.mock("@/lib/when-idle", () => ({
  whenIdle: (callback: () => void) => {
    mocks.idle.push(callback);
    return () => {
      mocks.idle = mocks.idle.filter((pending) => pending !== callback);
    };
  },
}));

vi.mock("@vercel/analytics/next", () => ({
  Analytics: (props: unknown) => {
    mocks.analytics(props);
    return <div data-testid="analytics" />;
  },
}));
vi.mock("@vercel/speed-insights/next", () => ({
  SpeedInsights: (props: unknown) => {
    mocks.speedInsights(props);
    return <div data-testid="speed-insights" />;
  },
}));

import { setAudienceOptOut } from "@/lib/audience-opt-out";
import { AudienceMeasurement } from "./AudienceMeasurement";

/** Rend le composant puis simule le passage du navigateur à l'inactivité. */
async function renderMeasured() {
  const view = render(<AudienceMeasurement />);
  await act(async () => mocks.idle.splice(0).forEach((callback) => callback()));
  return view;
}

beforeEach(() => {
  mocks.idle = [];
  window.localStorage.clear();
  setAudienceOptOut(false);
  vi.clearAllMocks();
});

afterEach(cleanup);

describe("AudienceMeasurement", () => {
  // Premier test du fichier : aucun rendu précédent n'a encore chargé les modules à la demande.
  it("ne charge ni la balise Google ni le filtre de Vercel dans le JavaScript initial", async () => {
    render(<AudienceMeasurement />);
    expect(mocks.beforeSendModuleLoaded).toBe(false);
    await act(async () => mocks.idle.splice(0).forEach((callback) => callback()));
    expect(await screen.findByTestId("analytics")).toBeTruthy();
    expect(mocks.beforeSendModuleLoaded).toBe(true);
    expect(mocks.googleTagModuleLoaded).toBe(false);
  });

  it("charge Vercel Analytics et Speed Insights tant que le visiteur ne s'y oppose pas", async () => {
    await renderMeasured();
    expect(await screen.findByTestId("analytics")).toBeTruthy();
    expect(await screen.findByTestId("speed-insights")).toBeTruthy();
  });

  it("n'en charge aucun avant l'inactivité du navigateur", async () => {
    render(<AudienceMeasurement />);
    expect(mocks.idle).toHaveLength(1);
    expect(screen.queryByTestId("analytics")).toBeNull();
    expect(screen.queryByTestId("speed-insights")).toBeNull();
    expect(mocks.analytics).not.toHaveBeenCalled();
    await act(async () => mocks.idle.splice(0).forEach((callback) => callback()));
    expect(await screen.findByTestId("analytics")).toBeTruthy();
  });

  it("ne rend ni l'un ni l'autre quand l'opposition est déjà mémorisée", async () => {
    setAudienceOptOut(true);
    await renderMeasured();
    expect(screen.queryByTestId("analytics")).toBeNull();
    expect(screen.queryByTestId("speed-insights")).toBeNull();
    expect(mocks.analytics).not.toHaveBeenCalled();
    expect(mocks.speedInsights).not.toHaveBeenCalled();
  });

  it("les retire dès que l'opposition est activée pendant la visite", async () => {
    await renderMeasured();
    expect(await screen.findByTestId("analytics")).toBeTruthy();

    act(() => setAudienceOptOut(true));
    expect(screen.queryByTestId("analytics")).toBeNull();
    expect(screen.queryByTestId("speed-insights")).toBeNull();

    act(() => setAudienceOptOut(false));
    expect(await screen.findByTestId("analytics")).toBeTruthy();
  });

  it("annule les envois déjà armés une fois l'opposition activée", async () => {
    await renderMeasured();
    await waitFor(() => expect(mocks.analytics).toHaveBeenCalled());
    const analytics = mocks.analytics.mock.calls[0]![0] as {
      beforeSend: (event: unknown) => unknown;
    };
    const speedInsights = mocks.speedInsights.mock.calls[0]![0] as {
      beforeSend: (event: unknown) => unknown;
    };
    const pageview = { type: "pageview", url: "https://immojudis.test/" };

    expect(analytics.beforeSend(pageview)).toBe(pageview);
    expect(speedInsights.beforeSend(pageview)).toBe(pageview);

    act(() => setAudienceOptOut(true));
    expect(analytics.beforeSend(pageview)).toBeNull();
    expect(speedInsights.beforeSend(pageview)).toBeNull();
  });

  it("n'envoie rien depuis une page exclue de la mesure, jeton de /auth/confirmer compris", async () => {
    await renderMeasured();
    await waitFor(() => expect(mocks.analytics).toHaveBeenCalled());
    const analytics = mocks.analytics.mock.calls[0]![0] as {
      beforeSend: (event: unknown) => unknown;
    };
    const speedInsights = mocks.speedInsights.mock.calls[0]![0] as {
      beforeSend: (event: unknown) => unknown;
    };
    for (const url of [
      "https://immojudis.test/auth/confirmer?token_hash=abcdef123456&type=signup",
      "https://immojudis.test/auth/confirmer",
      "https://immojudis.test/compte",
      "https://immojudis.test/login?mode=investor",
      "https://immojudis.test/admin/clients",
      "https://immojudis.test/contribuer/jeton",
      "https://immojudis.test/mes-droits",
    ]) {
      const event = { type: "pageview", url };
      expect(analytics.beforeSend(event), url).toBeNull();
      expect(speedInsights.beforeSend(event), url).toBeNull();
    }
    for (const url of ["https://immojudis.test/sales/12", "https://immojudis.test/authors"]) {
      const event = { type: "pageview", url };
      expect(analytics.beforeSend(event), url).toBe(event);
      expect(speedInsights.beforeSend(event), url).toBe(event);
    }
  });

  it("envoie un événement de parcours avec le seul chemin, sans paramètre ni fragment", async () => {
    await renderMeasured();
    await waitFor(() => expect(mocks.analytics).toHaveBeenCalled());
    const analytics = mocks.analytics.mock.calls[0]![0] as {
      beforeSend: (event: unknown) => unknown;
    };
    const speedInsights = mocks.speedInsights.mock.calls[0]![0] as {
      beforeSend: (event: unknown) => unknown;
    };
    for (const [url, expected] of [
      ["https://immojudis.test/avocats?saleId=12", "https://immojudis.test/avocats"],
      [
        "https://immojudis.test/tribunaux/pau?utm_source=alerte&dept=64#audiences",
        "https://immojudis.test/tribunaux/pau",
      ],
      ["https://immojudis.test/authors", "https://immojudis.test/authors"],
    ]) {
      expect(analytics.beforeSend({ type: "event", url }), url).toEqual({
        type: "event",
        url: expected,
      });
      // Page vue et mesure de performance : adresse inchangée, elle n'a rien à retirer.
      const pageview = { type: "pageview", url };
      expect(analytics.beforeSend(pageview), url).toBe(pageview);
      const vital = { type: "vital", url, route: "/x" };
      expect(speedInsights.beforeSend(vital), url).toBe(vital);
    }

    setAudienceOptOut(true);
    expect(
      analytics.beforeSend({ type: "event", url: "https://immojudis.test/avocats" }),
    ).toBeNull();
  });

  it("remplace l'identifiant de la vente par [id] dans un événement envoyé depuis une fiche", async () => {
    await renderMeasured();
    await waitFor(() => expect(mocks.analytics).toHaveBeenCalled());
    const analytics = mocks.analytics.mock.calls[0]![0] as {
      beforeSend: (event: unknown) => unknown;
    };
    const speedInsights = mocks.speedInsights.mock.calls[0]![0] as {
      beforeSend: (event: unknown) => unknown;
    };
    for (const [url, expected] of [
      ["https://immojudis.test/sales/12", "https://immojudis.test/sales/[id]"],
      ["https://immojudis.test/sales/12?x=1#liste-visite", "https://immojudis.test/sales/[id]"],
      [
        "https://immojudis.test/sales/vente-abc-123?utm_source=alerte",
        "https://immojudis.test/sales/[id]",
      ],
      ["https://immojudis.test/sales/12%2F34?a=1", "https://immojudis.test/sales/[id]"],
      ["https://immojudis.test/sales/12/", "https://immojudis.test/sales/[id]/"],
    ]) {
      expect(analytics.beforeSend({ type: "event", url }), url).toEqual({
        type: "event",
        url: expected,
      });
      // Page vue et mesure de performance : adresse inchangée.
      const pageview = { type: "pageview", url };
      expect(analytics.beforeSend(pageview), url).toBe(pageview);
      const vital = { type: "vital", url, route: "/sales/[id]" };
      expect(speedInsights.beforeSend(vital), url).toBe(vital);
    }
    // Catalogue et ses variantes internes (`/sales/defaut`, `/sales/defaut/N`) : pas une fiche.
    for (const [url, expected] of [
      ["https://immojudis.test/sales", "https://immojudis.test/sales"],
      ["https://immojudis.test/sales?page=2", "https://immojudis.test/sales"],
      ["https://immojudis.test/sales/defaut", "https://immojudis.test/sales/defaut"],
      ["https://immojudis.test/sales/defaut/3?x=1", "https://immojudis.test/sales/defaut/3"],
    ]) {
      expect(analytics.beforeSend({ type: "event", url }), url).toEqual({
        type: "event",
        url: expected,
      });
      const pageview = { type: "pageview", url };
      expect(analytics.beforeSend(pageview), url).toBe(pageview);
    }

    setAudienceOptOut(true);
    expect(
      analytics.beforeSend({ type: "event", url: "https://immojudis.test/sales/12" }),
    ).toBeNull();
    expect(
      analytics.beforeSend({ type: "pageview", url: "https://immojudis.test/sales/12" }),
    ).toBeNull();
  });

  it("laisse partir un événement de parcours d'une page exclue, avec le seul chemin", async () => {
    await renderMeasured();
    await waitFor(() => expect(mocks.analytics).toHaveBeenCalled());
    const analytics = mocks.analytics.mock.calls[0]![0] as {
      beforeSend: (event: unknown) => unknown;
    };
    const speedInsights = mocks.speedInsights.mock.calls[0]![0] as {
      beforeSend: (event: unknown) => unknown;
    };
    for (const [url, expected] of [
      [
        "https://immojudis.test/login?mode=investor&redirect=%2Fsales",
        "https://immojudis.test/login",
      ],
      [
        "https://immojudis.test/auth/confirmer?token_hash=abcdef123456&type=signup#x",
        "https://immojudis.test/auth/confirmer",
      ],
      ["https://immojudis.test/compte?checkout=success", "https://immojudis.test/compte"],
      [
        "https://immojudis.test/contribuer/abcdef123456",
        "https://immojudis.test/contribuer/[jeton]",
      ],
    ]) {
      expect(analytics.beforeSend({ type: "event", url }), url).toEqual({
        type: "event",
        url: expected,
      });
      expect(analytics.beforeSend({ type: "pageview", url }), url).toBeNull();
      expect(speedInsights.beforeSend({ type: "vital", url }), url).toBeNull();
    }

    setAudienceOptOut(true);
    expect(analytics.beforeSend({ type: "event", url: "https://immojudis.test/login" })).toBeNull();
  });

  it("retire la marque d'une alerte demandée des pages vues et des mesures de performance", async () => {
    await renderMeasured();
    await waitFor(() => expect(mocks.analytics).toHaveBeenCalled());
    const url = "https://immojudis.test/sales?city=Pau&alerte=demandee";
    for (const [mock, type] of [
      [mocks.analytics, "pageview"],
      [mocks.speedInsights, "vital"],
    ] as const) {
      const { beforeSend } = mock.mock.calls[0]![0] as { beforeSend: (event: unknown) => unknown };
      expect(beforeSend({ type, url })).toEqual({
        type,
        url: "https://immojudis.test/sales?city=Pau",
      });
    }
  });

  it("masque le jeton des rapports et des comparaisons partagés", async () => {
    await renderMeasured();
    await waitFor(() => expect(mocks.analytics).toHaveBeenCalled());
    const analytics = mocks.analytics.mock.calls[0]![0] as {
      beforeSend: (event: unknown) => unknown;
    };
    const speedInsights = mocks.speedInsights.mock.calls[0]![0] as {
      beforeSend: (event: unknown) => unknown;
    };
    for (const [url, expected] of [
      [
        "https://immojudis.test/reports/shared/s3cr3t-t0ken",
        "https://immojudis.test/reports/shared/[jeton]",
      ],
      [
        "https://immojudis.test/comparaisons/s3cr3t-t0ken",
        "https://immojudis.test/comparaisons/[jeton]",
      ],
    ]) {
      for (const type of ["pageview", "event"]) {
        expect(analytics.beforeSend({ type, url }), url).toEqual({ type, url: expected });
      }
      expect(speedInsights.beforeSend({ type: "vital", url, route: "/x" }), url).toEqual({
        type: "vital",
        url: expected,
        route: "/x",
      });
    }
  });
});
