// @vitest-environment jsdom

import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SalePublicMobileBar } from "./SalePublicMobileBar";

/** La hauteur de la barre, plus celle du bandeau des cookies quand il est affiché (P3). */
const BAR_SCROLL_PADDING = "calc(88px + var(--cookie-banner-height, 0px))";

type Callback = (
  entries: Array<{ isIntersecting: boolean; boundingClientRect: { top: number } }>,
) => void;

function mockIntersectionObserver() {
  const observers: { callback: Callback; target: Element | null }[] = [];
  class FakeObserver {
    callback: Callback;
    constructor(callback: Callback) {
      this.callback = callback;
      observers.push({ callback, target: null });
    }
    observe(target: Element) {
      observers[observers.length - 1].target = target;
    }
    disconnect() {}
  }
  vi.stubGlobal("IntersectionObserver", FakeObserver);
  return observers;
}

/** Un écran d'au moins 1024 px : la fiche de vente y colle à droite, sans barre du bas. */
function mockDesktopScreen() {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === "(min-width: 1024px)",
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
}

function renderBar() {
  return render(
    <>
      <a href="/login" data-sale-signup>
        Créer mon compte gratuit
      </a>
      <SalePublicMobileBar className="bar">
        <a href="/login">Créer mon compte</a>
      </SalePublicMobileBar>
    </>,
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  document.documentElement.style.scrollPaddingBottom = "";
});

describe("barre du bas de la fiche visiteur", () => {
  it("apparaît dès le premier écran quand le bouton d'inscription est plus bas (n° 74)", () => {
    const observers = mockIntersectionObserver();
    renderBar();
    // Avant la première mesure (rendu serveur compris) : rien.
    expect(screen.queryByTestId("public-mobile-bar")).toBeNull();
    expect(observers[0].target?.textContent).toBe("Créer mon compte gratuit");

    // Sous le premier écran : la barre le met à portée.
    act(() =>
      observers[0].callback([{ isIntersecting: false, boundingClientRect: { top: 1200 } }]),
    );
    const bar = screen.getByTestId("public-mobile-bar");
    expect(bar.className).toBe("bar");
    expect(screen.getByRole("link", { name: "Créer mon compte" })).toBeTruthy();
  });

  it("s'efface tant que le bouton d'inscription est à l'écran, revient une fois passé (n° 43)", () => {
    const observers = mockIntersectionObserver();
    renderBar();
    act(() =>
      observers[0].callback([{ isIntersecting: false, boundingClientRect: { top: 1200 } }]),
    );
    expect(screen.getByTestId("public-mobile-bar")).toBeTruthy();

    act(() => observers[0].callback([{ isIntersecting: true, boundingClientRect: { top: 400 } }]));
    expect(screen.queryByTestId("public-mobile-bar")).toBeNull();

    act(() =>
      observers[0].callback([{ isIntersecting: false, boundingClientRect: { top: -400 } }]),
    );
    expect(screen.getByTestId("public-mobile-bar")).toBeTruthy();
  });

  it("réserve sa hauteur au défilement : le focus ne passe pas dessous (n° 8)", () => {
    const observers = mockIntersectionObserver();
    document.documentElement.style.scrollPaddingBottom = "12px";
    const { unmount } = renderBar();
    expect(document.documentElement.style.scrollPaddingBottom).toBe("12px");

    act(() =>
      observers[0].callback([{ isIntersecting: false, boundingClientRect: { top: 1200 } }]),
    );
    expect(document.documentElement.style.scrollPaddingBottom).toBe(BAR_SCROLL_PADDING);

    act(() => observers[0].callback([{ isIntersecting: true, boundingClientRect: { top: 400 } }]));
    expect(document.documentElement.style.scrollPaddingBottom).toBe("12px");

    act(() =>
      observers[0].callback([{ isIntersecting: false, boundingClientRect: { top: -400 } }]),
    );
    unmount();
    expect(document.documentElement.style.scrollPaddingBottom).toBe("12px");
  });

  it("n'existe pas à partir de 1024 px, même bouton d'inscription hors de l'écran", () => {
    mockDesktopScreen();
    const observers = mockIntersectionObserver();
    document.documentElement.style.scrollPaddingBottom = "12px";
    renderBar();
    act(() =>
      observers[0].callback([{ isIntersecting: false, boundingClientRect: { top: 1200 } }]),
    );
    expect(screen.queryByTestId("public-mobile-bar")).toBeNull();
    expect(document.documentElement.style.scrollPaddingBottom).toBe("12px");
  });

  it("reste affichée sans IntersectionObserver (navigateur ancien)", () => {
    vi.stubGlobal("IntersectionObserver", undefined);
    renderBar();
    expect(screen.getByTestId("public-mobile-bar")).toBeTruthy();
    expect(document.documentElement.style.scrollPaddingBottom).toBe(BAR_SCROLL_PADDING);
  });
});
