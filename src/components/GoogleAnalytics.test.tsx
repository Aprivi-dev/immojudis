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
import { GoogleAnalytics } from "./GoogleAnalytics";

async function becomeIdle() {
  await act(async () => mocks.idle.splice(0).forEach((callback) => callback()));
}

function pageViews(): unknown[][] {
  return (window.dataLayer ?? [])
    .map((entry) => Array.from(entry as ArrayLike<unknown>))
    .filter((call) => call[0] === "event" && call[1] === "page_view");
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

  it("retire la balise dès le retrait de l'accord", async () => {
    setAnalyticsConsent("granted");
    render(<GoogleAnalytics />);
    await becomeIdle();
    expect(screen.getByTestId("gtag-script")).toBeTruthy();

    act(() => setAnalyticsConsent("denied"));
    expect(screen.queryByTestId("gtag-script")).toBeNull();
  });
});
