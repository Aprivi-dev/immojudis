// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  idle: [] as Array<() => void>,
  pathname: "/",
  analyticsModuleLoads: 0,
  bannerModuleLoads: 0,
  bannerImportFails: false,
}));

vi.mock("@/lib/when-idle", () => ({
  whenIdle: (callback: () => void) => {
    mocks.idle.push(callback);
    return () => {
      mocks.idle = mocks.idle.filter((pending) => pending !== callback);
    };
  },
}));

vi.mock("@/hooks/use-public-pathname", () => ({
  usePublicPathname: () => mocks.pathname,
}));

vi.mock("next/script", () => ({
  default: (props: { src?: string }) => <script data-testid="gtag-script" data-src={props.src} />,
}));

// Les compteurs s'incrémentent à l'évaluation du module : ils comptent les imports faits.
vi.mock("./GoogleAnalytics", async (importOriginal) => {
  mocks.analyticsModuleLoads += 1;
  return importOriginal();
});
// Un import qui échoue n'est pas retenu : le suivant évalue à nouveau le module.
vi.mock("./CookieConsentBanner", async (importOriginal) => {
  mocks.bannerModuleLoads += 1;
  if (mocks.bannerImportFails) throw new Error("Réseau coupé");
  return importOriginal();
});

import { setAnalyticsConsent } from "@/lib/analytics-consent";
import { setAudienceOptOut } from "@/lib/audience-opt-out";
import { enableGoogleAnalytics, GA_MEASUREMENT_ID } from "@/lib/google-analytics";
import { ANALYTICS_EXCLUDED_PATHS } from "@/lib/google-analytics-state";
import { DeferredGoogleAnalytics } from "./DeferredGoogleAnalytics";

async function becomeIdle() {
  await act(async () => mocks.idle.splice(0).forEach((callback) => callback()));
}

/** Laisse aboutir les imports à la demande déjà lancés, sans rendre le navigateur inactif. */
async function settle() {
  await act(async () => {
    for (let turn = 0; turn < 5; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function pageViews(): unknown[][] {
  return (window.dataLayer ?? [])
    .map((entry) => Array.from(entry as ArrayLike<unknown>))
    .filter((call) => call[0] === "event" && call[1] === "page_view");
}

const disableFlag = () =>
  (window as unknown as Record<string, unknown>)[`ga-disable-${GA_MEASUREMENT_ID}`];

beforeEach(() => {
  mocks.idle = [];
  mocks.pathname = "/";
  window.localStorage.clear();
  window.dataLayer = [];
  setAudienceOptOut(false);
});

afterEach(cleanup);

describe("DeferredGoogleAnalytics : modules chargés à la demande", () => {
  // Ces tests restent les premiers du fichier, dans cet ordre : un module n'est évalué qu'une fois
  // par fichier (un import qui a échoué, lui, est retenté).
  it("réseau coupé pour le bandeau : ni bandeau, ni balise, ni erreur non gérée", async () => {
    mocks.bannerImportFails = true;
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    try {
      render(<DeferredGoogleAnalytics />);
      await settle();
      await becomeIdle();
      await settle();
      expect(mocks.bannerModuleLoads).toBe(1);
      expect(screen.queryByTestId("cookie-consent-banner")).toBeNull();
      expect(screen.queryByTestId("gtag-script")).toBeNull();
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off("unhandledRejection", unhandled);
      mocks.bannerImportFails = false;
    }
  });

  it("ne télécharge le bandeau ni après un choix ni sur une page exclue", async () => {
    mocks.bannerModuleLoads = 0;
    setAnalyticsConsent("denied");
    const denied = render(<DeferredGoogleAnalytics />);
    await settle();
    await becomeIdle();
    denied.unmount();

    // Accord : sans attendre l'inactivité, pour ne pas charger la balise avant le test suivant.
    setAnalyticsConsent("granted");
    const granted = render(<DeferredGoogleAnalytics />);
    await settle();
    granted.unmount();

    window.localStorage.clear();
    mocks.pathname = "/compte";
    const excluded = render(<DeferredGoogleAnalytics />);
    await settle();
    await becomeIdle();
    excluded.unmount();
    expect(mocks.bannerModuleLoads).toBe(0);

    // Sans choix, hors page exclue : le fichier est téléchargé.
    mocks.pathname = "/";
    render(<DeferredGoogleAnalytics />);
    expect(await screen.findByTestId("cookie-consent-banner")).toBeTruthy();
    expect(mocks.bannerModuleLoads).toBe(1);
  });

  it("n'importe pas le module de la balise tant qu'il n'y a pas d'accord", async () => {
    const { unmount } = render(<DeferredGoogleAnalytics />);
    await becomeIdle();
    expect(await screen.findByTestId("cookie-consent-banner")).toBeTruthy();
    unmount();

    setAnalyticsConsent("denied");
    render(<DeferredGoogleAnalytics />);
    await becomeIdle();
    expect(screen.queryByTestId("cookie-consent-banner")).toBeNull();
    expect(screen.queryByTestId("gtag-script")).toBeNull();
    expect(mocks.analyticsModuleLoads).toBe(0);
  });

  it("charge la balise après l'accord seulement", async () => {
    setAnalyticsConsent("granted");
    render(<DeferredGoogleAnalytics />);
    await becomeIdle();
    expect(await screen.findByTestId("gtag-script")).toBeTruthy();
    expect(screen.queryByTestId("cookie-consent-banner")).toBeNull();
    expect(mocks.analyticsModuleLoads).toBe(1);
  });

  it("efface les cookies Google Analytics restants quand il n'y a pas (ou plus) d'accord", async () => {
    document.cookie = "_ga=GA1.1.123; path=/";
    document.cookie = "_ga_FVY2EYX5MP=GS1.1.456; path=/";
    setAnalyticsConsent("denied");
    render(<DeferredGoogleAnalytics />);
    await becomeIdle();
    await waitFor(() => expect(document.cookie).not.toMatch(/_ga/));
  });
});

describe("DeferredGoogleAnalytics : bandeau sans attendre, balise après l'inactivité", () => {
  it("affiche le bandeau sans attendre l'inactivité du navigateur", async () => {
    render(<DeferredGoogleAnalytics />);
    expect(await screen.findByTestId("cookie-consent-banner")).toBeTruthy();
    expect(mocks.idle).toHaveLength(1);
  });

  it("ne charge la balise ni avant l'accord ni avant l'inactivité du navigateur", async () => {
    render(<DeferredGoogleAnalytics />);
    fireEvent.click(await screen.findByRole("button", { name: "Accepter" }));
    await settle();
    expect(screen.queryByTestId("cookie-consent-banner")).toBeNull();
    expect(screen.queryByTestId("gtag-script")).toBeNull();

    await becomeIdle();
    expect(await screen.findByTestId("gtag-script")).toBeTruthy();
  });

  it("charge la balise dès l'accord donné une fois le navigateur inactif", async () => {
    render(<DeferredGoogleAnalytics />);
    await screen.findByTestId("cookie-consent-banner");
    await becomeIdle();
    expect(screen.queryByTestId("gtag-script")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Accepter" }));
    expect(await screen.findByTestId("gtag-script")).toBeTruthy();
    expect(screen.queryByTestId("cookie-consent-banner")).toBeNull();
  });

  it("attend l'inactivité pour la balise même quand l'accord est déjà donné", async () => {
    setAnalyticsConsent("granted");
    render(<DeferredGoogleAnalytics />);
    await settle();
    expect(screen.queryByTestId("gtag-script")).toBeNull();

    await becomeIdle();
    expect(await screen.findByTestId("gtag-script")).toBeTruthy();
  });

  it("ne rend aucun bandeau côté serveur, puis l'affiche à l'hydratation sans erreur", async () => {
    const html = renderToString(<DeferredGoogleAnalytics />);
    expect(html).toBe("");
    const container = document.createElement("div");
    document.body.appendChild(container);
    container.innerHTML = html;
    const recoverable: unknown[] = [];
    const root = await act(async () =>
      hydrateRoot(container, <DeferredGoogleAnalytics />, {
        onRecoverableError: (error) => recoverable.push(error),
      }),
    );

    expect(await within(container).findByTestId("cookie-consent-banner")).toBeTruthy();
    expect(mocks.idle).toHaveLength(1);
    expect(recoverable).toEqual([]);
    act(() => root.unmount());
    container.remove();
  });

  it("ne fait jamais apparaître le bandeau pour une personne qui a déjà choisi", async () => {
    setAnalyticsConsent("denied");
    const container = document.createElement("div");
    document.body.appendChild(container);
    container.innerHTML = renderToString(<DeferredGoogleAnalytics />);
    const root = await act(async () => hydrateRoot(container, <DeferredGoogleAnalytics />));
    await settle();
    await becomeIdle();

    expect(within(container).queryByTestId("cookie-consent-banner")).toBeNull();
    act(() => root.unmount());
    container.remove();
  });
});

describe("DeferredGoogleAnalytics : pages exclues de la mesure", () => {
  const sensitivePaths = ANALYTICS_EXCLUDED_PATHS.flatMap((path) => [path, `${path}/abc-123`]);

  it("couvre les pages sensibles prévues", () => {
    expect([...ANALYTICS_EXCLUDED_PATHS].sort()).toEqual([
      "/admin",
      "/auth",
      "/compte",
      "/contribuer",
      "/login",
      "/mes-droits",
      "/renoncer-au-contrat",
    ]);
  });

  it.each(sensitivePaths)("ne monte ni la balise ni le bandeau sur %s", async (path) => {
    mocks.pathname = path;

    // Accord donné : pas de balise, pas de page vue.
    setAnalyticsConsent("granted");
    const granted = render(<DeferredGoogleAnalytics />);
    await becomeIdle();
    expect(screen.queryByTestId("gtag-script")).toBeNull();
    expect(pageViews()).toHaveLength(0);
    granted.unmount();

    // Aucun choix : pas de bandeau, ni avant ni après l'inactivité du navigateur.
    window.localStorage.clear();
    render(<DeferredGoogleAnalytics />);
    await settle();
    expect(screen.queryByTestId("cookie-consent-banner")).toBeNull();
    await becomeIdle();
    expect(screen.queryByTestId("cookie-consent-banner")).toBeNull();
  });

  it("retire le bandeau affiché en arrivant sur une page exclue, le rend au retour", async () => {
    const view = render(<DeferredGoogleAnalytics />);
    expect(await screen.findByTestId("cookie-consent-banner")).toBeTruthy();
    const bannerHeight = () =>
      document.documentElement.style.getPropertyValue("--cookie-banner-height");
    // La hauteur est publiée par un effet, juste après l'affichage du bandeau.
    await waitFor(() => expect(bannerHeight()).not.toBe(""));

    mocks.pathname = "/compte";
    view.rerender(<DeferredGoogleAnalytics />);
    expect(screen.queryByTestId("cookie-consent-banner")).toBeNull();
    expect(bannerHeight()).toBe("");

    mocks.pathname = "/";
    view.rerender(<DeferredGoogleAnalytics />);
    expect(await screen.findByTestId("cookie-consent-banner")).toBeTruthy();
  });

  it("ne confond pas un chemin voisin avec une page exclue", async () => {
    mocks.pathname = "/compte-rendu";
    render(<DeferredGoogleAnalytics />);
    await becomeIdle();
    expect(await screen.findByTestId("cookie-consent-banner")).toBeTruthy();
  });

  it("suspend les envois d'une balise déjà chargée pendant la visite d'une page exclue", async () => {
    setAnalyticsConsent("granted");
    mocks.pathname = "/";
    const view = render(<DeferredGoogleAnalytics />);
    await becomeIdle();
    await screen.findByTestId("gtag-script");
    enableGoogleAnalytics();
    expect(disableFlag()).toBe(false);

    window.history.pushState({}, "", "/compte");
    mocks.pathname = "/compte";
    view.rerender(<DeferredGoogleAnalytics />);
    expect(screen.queryByTestId("gtag-script")).toBeNull();
    await waitFor(() => expect(disableFlag()).toBe(true));

    window.history.pushState({}, "", "/");
    mocks.pathname = "/";
    view.rerender(<DeferredGoogleAnalytics />);
    expect(await screen.findByTestId("gtag-script")).toBeTruthy();
  });
});
