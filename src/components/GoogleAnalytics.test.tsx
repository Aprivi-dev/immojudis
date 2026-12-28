// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  idle: [] as Array<() => void>,
  pathname: "/sales",
  scripts: [] as Array<{ src?: string }>,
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
  default: (props: { src?: string }) => {
    mocks.scripts.push(props);
    return <script data-testid="gtag-script" data-src={props.src} />;
  },
}));

import { setAnalyticsConsent } from "@/lib/analytics-consent";
import { setAudienceOptOut } from "@/lib/audience-opt-out";
import { GTM_SCRIPT_URL } from "@/lib/google-analytics";
import { recordGoogleConversion } from "@/lib/google-conversions";
import { GoogleAnalytics } from "./GoogleAnalytics";

async function becomeIdle() {
  await act(async () => mocks.idle.splice(0).forEach((callback) => callback()));
}

function events(): unknown[][] {
  return (window.dataLayer ?? [])
    .map((entry) => Array.from(entry as ArrayLike<unknown>))
    .filter((call) => call[0] === "event");
}

function pageViews(): unknown[][] {
  return events().filter((call) => call[1] === "page_view");
}

function eventNames(): unknown[] {
  return events().map((call) => call[1]);
}

beforeEach(() => {
  mocks.idle = [];
  mocks.pathname = "/sales";
  mocks.scripts = [];
  window.localStorage.clear();
  window.dataLayer = [];
  setAudienceOptOut(false);
});

afterEach(cleanup);

describe("GoogleAnalytics", () => {
  it("ne charge rien sans accord", async () => {
    render(<GoogleAnalytics />);
    await becomeIdle();
    expect(screen.queryByTestId("gtag-script")).toBeNull();
    expect(pageViews()).toHaveLength(0);
  });

  it("ne charge rien après un refus ni avec l'opposition à la mesure d'audience", async () => {
    setAnalyticsConsent("denied");
    const { unmount } = render(<GoogleAnalytics />);
    await becomeIdle();
    expect(screen.queryByTestId("gtag-script")).toBeNull();
    unmount();

    setAnalyticsConsent("granted");
    setAudienceOptOut(true);
    render(<GoogleAnalytics />);
    await becomeIdle();
    expect(screen.queryByTestId("gtag-script")).toBeNull();
  });

  it("charge la balise après l'accord et compte chaque page", async () => {
    setAnalyticsConsent("granted");
    const view = render(<GoogleAnalytics />);

    expect(screen.getByTestId("gtag-script").getAttribute("data-src")).toBe(GTM_SCRIPT_URL);
    // La page vue attend à son tour l'inactivité (titre de la page posé).
    expect(pageViews()).toHaveLength(0);
    await becomeIdle();
    expect(pageViews()).toHaveLength(1);

    mocks.pathname = "/tribunaux";
    window.history.pushState({}, "", "/tribunaux?utm_source=lettre&q=secret");
    view.rerender(<GoogleAnalytics />);
    await becomeIdle();
    const views = pageViews();
    expect(views).toHaveLength(2);
    expect(views[1]![2]).toMatchObject({
      page_location: `${window.location.origin}/tribunaux?utm_source=lettre`,
    });
  });

  it("envoie après la page vue une conversion faite avant le chargement de la balise", async () => {
    setAnalyticsConsent("granted");
    window.history.pushState({}, "", "/sales/vente-1234");
    recordGoogleConversion("checkout_returned", { status: "success", product: "unit" });
    render(<GoogleAnalytics />);
    expect(eventNames()).toEqual([]);

    await becomeIdle();
    expect(eventNames()).toEqual(["page_view", "purchase"]);
    expect(events()[1]![2]).toMatchObject({ product: "unit" });
    expect(JSON.stringify(events()[1])).not.toContain("vente-1234");
  });

  it("garde une conversion faite sur une page exclue pour la page mesurée suivante", async () => {
    setAnalyticsConsent("granted");
    const { unmount } = render(<GoogleAnalytics />);
    await becomeIdle();
    unmount(); // `DeferredGoogleAnalytics` retire la balise sur `/login`.
    recordGoogleConversion("signup_confirmed", undefined);
    expect(eventNames()).toEqual(["page_view"]);

    render(<GoogleAnalytics />);
    await becomeIdle();
    expect(eventNames()).toEqual(["page_view", "page_view", "sign_up"]);
  });

  it("retire la balise dès le retrait de l'accord", async () => {
    setAnalyticsConsent("granted");
    render(<GoogleAnalytics />);
    await becomeIdle();
    expect(screen.getByTestId("gtag-script")).toBeTruthy();

    act(() => setAnalyticsConsent("denied"));
    expect(screen.queryByTestId("gtag-script")).toBeNull();
  });
});
