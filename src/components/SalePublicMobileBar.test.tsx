// @vitest-environment jsdom

import { act, cleanup, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setAudienceOptOut } from "@/lib/audience-opt-out";
import { CookieConsentBanner } from "./CookieConsentBanner";
import { SalePublicMobileBar } from "./SalePublicMobileBar";

type Callback = (entries: Array<{ isIntersecting: boolean }>) => void;

interface FakeObserver {
  callback: Callback;
  rootMargin: string | undefined;
  target: Element | null;
  disconnected: boolean;
}

function mockIntersectionObserver() {
  const observers: FakeObserver[] = [];
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      record: FakeObserver;
      constructor(callback: Callback, options?: IntersectionObserverInit) {
        this.record = {
          callback,
          rootMargin: options?.rootMargin,
          target: null,
          disconnected: false,
        };
        observers.push(this.record);
      }
      observe(target: Element) {
        this.record.target = target;
      }
      disconnect() {
        this.record.disconnected = true;
      }
    },
  );
  /** L'observateur en service : le dernier créé. */
  return () => observers[observers.length - 1];
}

/** Le bandeau des cookies, fixé en bas de l'écran, de 218 px de haut. */
function stubFixedCookieBanner() {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  const realComputedStyle = window.getComputedStyle.bind(window);
  vi.spyOn(window, "getComputedStyle").mockImplementation((element, pseudo) => {
    const style = realComputedStyle(element, pseudo);
    if (element instanceof HTMLElement && element.dataset.testid === "cookie-consent-banner") {
      return { ...style, position: "fixed" } as CSSStyleDeclaration;
    }
    return style;
  });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
    height: 218,
  } as DOMRect);
}

/** Comme la fiche : le bouton d'inscription, passé à la barre par une référence en état. */
function Page({ signupKey = "a" }: { signupKey?: string }) {
  const [signup, setSignup] = useState<HTMLAnchorElement | null>(null);
  return (
    <>
      <a key={signupKey} href="/login" ref={setSignup}>
        Créer mon compte gratuit
      </a>
      <SalePublicMobileBar signup={signup} className="bar">
        <a href="/login">Créer mon compte</a>
      </SalePublicMobileBar>
    </>
  );
}

beforeEach(() => {
  window.localStorage.clear();
  setAudienceOptOut(false);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("barre du bas de la fiche visiteur", () => {
  it("apparaît dès le premier écran quand le bouton d'inscription est plus bas (n° 74), s'efface tant qu'il est à l'écran (n° 43)", () => {
    const observer = mockIntersectionObserver();
    render(<Page />);
    // Avant la première mesure (rendu serveur compris) : rien.
    expect(screen.queryByTestId("public-mobile-bar")).toBeNull();
    expect(observer().target?.textContent).toBe("Créer mon compte gratuit");

    act(() => observer().callback([{ isIntersecting: false }]));
    expect(screen.getByTestId("public-mobile-bar").className).toBe("bar");
    expect(screen.getByRole("link", { name: "Créer mon compte" })).toBeTruthy();

    act(() => observer().callback([{ isIntersecting: true }]));
    expect(screen.queryByTestId("public-mobile-bar")).toBeNull();

    // Plusieurs passages regroupés dans un rappel (fil d'exécution occupé) : le dernier compte.
    act(() => observer().callback([{ isIntersecting: false }, { isIntersecting: true }]));
    expect(screen.queryByTestId("public-mobile-bar")).toBeNull();
    act(() => observer().callback([{ isIntersecting: true }, { isIntersecting: false }]));
    expect(screen.getByTestId("public-mobile-bar")).toBeTruthy();
  });

  it("suit le bouton d'inscription quand il est remplacé, pas l'ancien nœud détaché", () => {
    const observer = mockIntersectionObserver();
    const { rerender } = render(<Page signupKey="a" />);
    const first = observer();
    const firstTarget = first.target;

    rerender(<Page signupKey="b" />);
    expect(first.disconnected).toBe(true);
    expect(observer().target).not.toBe(firstTarget);
    expect(observer().target?.isConnected).toBe(true);
  });

  it("ne compte pas à l'écran un bouton caché par le bandeau des cookies", async () => {
    const observer = mockIntersectionObserver();
    render(<Page />);
    expect(observer().rootMargin).toBe("0px 0px -0px 0px");

    // Le bandeau publie sa hauteur : la bande qu'il couvre sort de la zone observée.
    const first = observer();
    await act(async () => {
      document.documentElement.style.setProperty("--cookie-banner-height", "218px");
    });
    expect(first.disconnected).toBe(true);
    expect(observer().rootMargin).toBe("0px 0px -218px 0px");
    expect(observer().target?.textContent).toBe("Créer mon compte gratuit");

    // Une hauteur qui ne serait pas en px ferait lever `IntersectionObserver` : elle compte pour rien.
    await act(async () => {
      document.documentElement.style.setProperty("--cookie-banner-height", "12rem");
    });
    expect(observer().rootMargin).toBe("0px 0px -0px 0px");

    await act(async () => {
      document.documentElement.style.setProperty("--cookie-banner-height", "218px");
    });
    expect(observer().rootMargin).toBe("0px 0px -218px 0px");
    await act(async () => {
      document.documentElement.style.removeProperty("--cookie-banner-height");
    });
    expect(observer().rootMargin).toBe("0px 0px -0px 0px");
  });

  it("reste affichée sans IntersectionObserver (navigateur ancien)", () => {
    vi.stubGlobal("IntersectionObserver", undefined);
    render(<Page />);
    expect(screen.getByTestId("public-mobile-bar")).toBeTruthy();
  });

  it("cohabite avec le bandeau des cookies : ni l'un ni l'autre n'écrit les réserves du bas de l'écran", async () => {
    // Les réserves (défilement, fin de page) se calculent dans `src/styles.css` à partir des hauteurs
    // publiées : écrite en ligne, celle du dernier venu écrasait l'autre, et chacun la remettait à
    // vide en partant.
    stubFixedCookieBanner();
    const observer = mockIntersectionObserver();
    const root = document.documentElement;
    const reserve = () => [root.style.scrollPaddingBottom, document.body.style.paddingBottom];
    const mountBar = () => {
      const view = render(<Page />);
      act(() => observer().callback([{ isIntersecting: false }]));
      expect(view.getByTestId("public-mobile-bar")).toBeTruthy();
      return view;
    };

    // La barre d'abord (premier écran), le bandeau ensuite ; la barre s'efface la première.
    let bar = mountBar();
    expect(reserve()).toEqual(["", ""]);
    let banner = render(<CookieConsentBanner />);
    expect(root.style.getPropertyValue("--cookie-banner-height")).toBe("218px");
    expect(reserve()).toEqual(["", ""]);
    bar.unmount();
    expect(reserve()).toEqual(["", ""]);
    banner.unmount();
    expect(root.style.getPropertyValue("--cookie-banner-height")).toBe("");
    expect(reserve()).toEqual(["", ""]);

    // Le bandeau d'abord, la barre ensuite ; le bandeau s'en va le premier (réponse du visiteur).
    banner = render(<CookieConsentBanner />);
    await act(async () => {});
    bar = mountBar();
    expect(reserve()).toEqual(["", ""]);
    banner.unmount();
    await act(async () => {});
    expect(root.style.getPropertyValue("--cookie-banner-height")).toBe("");
    expect(reserve()).toEqual(["", ""]);
    bar.unmount();
    expect(reserve()).toEqual(["", ""]);
  });
});
