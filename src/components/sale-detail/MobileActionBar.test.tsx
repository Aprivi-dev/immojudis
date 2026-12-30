// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MobileActionBar } from "./MobileActionBar";

let notify: (isIntersecting: boolean, top?: number) => void = () => {};

beforeEach(() => {
  document.body.innerHTML = '<div data-hero-actions=""></div>';
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(
        callback: (
          entries: Array<{ isIntersecting: boolean; boundingClientRect: { top: number } }>,
        ) => void,
      ) {
        // Par défaut, les boutons sortent par le haut (le lecteur les a dépassés).
        notify = (isIntersecting, top = isIntersecting ? 100 : -300) =>
          callback([{ isIntersecting, boundingClientRect: { top } }]);
      }
      observe() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function hideHeroActions() {
  act(() => notify(false));
}

describe("MobileActionBar", () => {
  it("rappelle le plafond et la mise à prix quand les boutons du haut sont sortis de l'écran", () => {
    render(
      <MobileActionBar
        priceLabel="Mise à prix"
        price={90_000}
        ceiling={128_000}
        action={{ href: "#calculation", label: "Préparer mon enchère" }}
      />,
    );
    expect(screen.queryByTestId("mobile-action-bar")).toBeNull();
    // Boutons encore sous l'écran (pas atteints) : la synthèse n'est pas passée, pas de barre (n° 43).
    act(() => notify(false, 1200));
    expect(screen.queryByTestId("mobile-action-bar")).toBeNull();

    hideHeroActions();
    const bar = screen.getByTestId("mobile-action-bar");
    expect(bar.textContent).toContain("Plafond");
    expect(bar.textContent).toContain("128");
    expect(bar.textContent).toContain("Mise à prix");
    expect(bar.textContent).toContain("90");
    expect(screen.getByRole("link", { name: "Préparer mon enchère" })).toBeTruthy();
  });

  it("se recalcule au défilement : un saut instantané que l'observateur n'a pas vu", () => {
    render(
      <MobileActionBar
        priceLabel="Mise à prix"
        price={90_000}
        ceiling={128_000}
        action={{ href: "#calculation", label: "Préparer mon enchère" }}
      />,
    );
    const heroActions = document.querySelector<HTMLElement>("[data-hero-actions]")!;
    let bottom = -40;
    heroActions.getBoundingClientRect = () => ({ bottom }) as DOMRect;

    // Les boutons sont passés au-dessus de l'écran sans que l'observateur ne le signale.
    act(() => window.dispatchEvent(new Event("scroll")));
    expect(screen.getByTestId("mobile-action-bar")).toBeTruthy();

    // Retour en haut de page d'un saut : la barre s'efface.
    bottom = 300;
    act(() => window.dispatchEvent(new Event("scroll")));
    expect(screen.queryByTestId("mobile-action-bar")).toBeNull();
  });

  it("ne recalcule pas au défilement là où la barre ne s'affiche pas (1024 px et plus)", () => {
    const matchMedia = vi.fn((query: string) => ({ matches: false, media: query }));
    vi.stubGlobal("matchMedia", matchMedia);
    render(
      <MobileActionBar
        priceLabel="Mise à prix"
        price={90_000}
        ceiling={128_000}
        action={{ href: "#calculation", label: "Préparer mon enchère" }}
      />,
    );
    const heroActions = document.querySelector<HTMLElement>("[data-hero-actions]")!;
    const getBoundingClientRect = vi.fn(() => ({ bottom: -40 }) as DOMRect);
    heroActions.getBoundingClientRect = getBoundingClientRect;

    act(() => window.dispatchEvent(new Event("scroll")));
    expect(matchMedia).toHaveBeenCalledWith("(max-width: 1023.98px)");
    expect(getBoundingClientRect).not.toHaveBeenCalled();
    expect(screen.queryByTestId("mobile-action-bar")).toBeNull();
  });

  it("retire son écoute du défilement au démontage", () => {
    const add = vi.spyOn(window, "addEventListener");
    const remove = vi.spyOn(window, "removeEventListener");
    const view = render(<MobileActionBar priceLabel="Mise à prix" price={90_000} action={null} />);
    const onScroll = add.mock.calls.find(([type]) => type === "scroll")?.[1];
    expect(onScroll).toBeTypeOf("function");

    view.unmount();
    expect(remove).toHaveBeenCalledWith("scroll", onScroll);
    add.mockRestore();
    remove.mockRestore();
  });

  it("reste sur l'onglet du calcul, sans bouton, avec les deux montants", () => {
    render(
      <MobileActionBar priceLabel="Mise à prix" price={90_000} ceiling={128_000} action={null} />,
    );
    hideHeroActions();
    const bar = screen.getByTestId("mobile-action-bar");
    expect(bar.textContent).toContain("Plafond");
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("rend une action en ancre comme un simple lien interne, dont le clic remonte à la fiche", () => {
    const followed: string[] = [];
    render(
      <main
        onClickCapture={(event) => {
          followed.push((event.target as Element).closest("a")?.getAttribute("href") ?? "");
          event.preventDefault();
        }}
      >
        <MobileActionBar
          priceLabel="Mise à prix"
          price={90_000}
          ceiling={128_000}
          action={{ href: "#lawyer", label: "Mandater un avocat" }}
        />
      </main>,
    );
    hideHeroActions();
    const link = screen.getByRole("link", { name: "Mandater un avocat" });
    expect(link.getAttribute("href")).toBe("#lawyer");
    fireEvent.click(link);
    expect(followed).toEqual(["#lawyer"]);
  });

  it("ne montre rien sans action ni plafond", () => {
    render(<MobileActionBar priceLabel="Mise à prix" price={90_000} action={null} />);
    hideHeroActions();
    expect(screen.queryByTestId("mobile-action-bar")).toBeNull();
  });

  it("n'annonce pas de plafond quand il n'y en a pas", () => {
    render(
      <MobileActionBar
        priceLabel="Mise à prix"
        price={90_000}
        action={{ href: "#rendez-vous", label: "Préparer ma démarche" }}
      />,
    );
    hideHeroActions();
    expect(screen.getByTestId("mobile-action-bar").textContent).not.toContain("Plafond");
  });

  it("Analyse : « plafond · Mon dossier », le bouton ouvre le dossier de travail", () => {
    const onOpen = vi.fn();
    render(
      <MobileActionBar
        priceLabel="Mise à prix"
        price={90_000}
        ceiling={128_000}
        action={{ href: "#calculation", label: "Préparer mon enchère" }}
        dossier={{ caption: "votre plafond · 27 nov. 2026", onOpen }}
      />,
    );
    hideHeroActions();
    const bar = screen.getByTestId("mobile-action-bar");
    expect(bar.textContent).toMatch(/128.000\s€votre plafond · 27 nov. 2026/);
    expect(screen.queryByRole("link", { name: "Préparer mon enchère" })).toBeNull();
    screen.getByRole("button", { name: "Mon dossier" }).click();
    expect(onOpen).toHaveBeenCalled();
  });
});

describe("barre du bas alignée sur la fiche visiteur (repasse n° 43)", () => {
  it("garde 72 px de haut et laisse la place au panneau collant à partir de 1024 px", async () => {
    const { readFileSync } = await import("node:fs");
    const overview = readFileSync("src/components/sale-detail/SaleOverview.module.css", "utf8");
    const visitor = readFileSync("src/components/SalePublicPreview.module.css", "utf8");
    expect(overview).toContain("min-height: calc(72px + env(safe-area-inset-bottom, 0px));");
    expect(visitor).toContain("min-height: calc(72px + env(safe-area-inset-bottom, 0px));");
    expect(overview).toMatch(/@media \(min-width: 1024px\) \{\s*\.mobileBar \{\s*display: none;/);
    expect(overview).not.toContain("@media (min-width: 960px)");
    render(<MobileActionBar priceLabel="Mise à prix" price={90_000} action={null} ceiling={1} />);
    hideHeroActions();
    expect(document.querySelector(".min-\\[1024px\\]\\:hidden")).not.toBeNull();
  });
});

describe("montants de la barre du bas (P-D13)", () => {
  it("ne coupe jamais un montant en deux à 320 px", async () => {
    const { readFileSync } = await import("node:fs");
    const css = readFileSync("src/components/sale-detail/SaleOverview.module.css", "utf8");
    for (const selector of [".mobileBarPrice strong {", ".mobileBarDossier strong {"]) {
      const rule = css.slice(css.indexOf(selector));
      const body = rule.slice(0, rule.indexOf("}"));
      expect(body, selector).toContain("white-space: nowrap;");
      expect(body, selector).toContain("overflow-wrap: normal;");
    }
  });
});

describe("barres du bas et bandeau des cookies (P3)", () => {
  it("posent les deux barres sur le bandeau des cookies, pas dessous", async () => {
    const { readFileSync } = await import("node:fs");
    // La barre visiteur est là dès le premier écran (n° 74), avant le bandeau : elle s'élève par une
    // transformation, qui ne décale pas la page (CLS) quand le bandeau publie sa hauteur.
    for (const [file, selector, placement] of [
      [
        "src/components/sale-detail/SaleOverview.module.css",
        ".mobileBar {",
        "bottom: var(--cookie-banner-height, 0px);",
      ],
      [
        "src/components/SalePublicPreview.module.css",
        ".signupBar {",
        "transform: translateY(calc(var(--cookie-banner-height, 0px) * -1));",
      ],
    ]) {
      const css = readFileSync(file, "utf8");
      const rule = css.slice(css.indexOf(selector));
      expect(rule.slice(0, rule.indexOf("}")), file).toContain(placement);
    }
  });

  it("réservent au défilement la hauteur de la barre affichée, ajoutée à celle du bandeau", async () => {
    const { readFileSync } = await import("node:fs");
    // Un seul calcul, en CSS, à partir des hauteurs publiées : rien ne s'écrit en ligne sur `html`,
    // où la barre et le bandeau s'écrasaient l'un l'autre.
    expect(readFileSync("src/styles.css", "utf8")).toMatch(
      /:root \{\s*scroll-padding-bottom: calc\(\s*var\(--cookie-banner-height, 0px\) \+ var\(--site-tab-bar-height\) \+\s*var\(--sale-mobile-bar-height, 0px\) \+ var\(--map-toggle-height, 0px\)\s*\);/,
    );
    // Chaque barre publie sa hauteur tant qu'elle est là : 72 px de barre, sa marge, et la zone sûre.
    const overview = readFileSync("src/components/sale-detail/SaleOverview.module.css", "utf8");
    const preview = readFileSync("src/components/SalePublicPreview.module.css", "utf8");
    expect(overview).toMatch(
      /\n:root:has\(\.mobileBar\) \{\s*--sale-mobile-bar-height: calc\(88px \+ env\(safe-area-inset-bottom, 0px\)\);/,
    );
    expect(preview).toMatch(
      /\n:root:has\(\.signupBar\) \{\s*--sale-mobile-bar-height: calc\(88px \+ env\(safe-area-inset-bottom, 0px\)\);/,
    );
    // Plus rien là où la barre est masquée, dans la règle qui la masque à partir de 1024 px.
    expect(overview.slice(overview.lastIndexOf("@media (min-width: 1024px) {"))).toMatch(
      /\.mobileBar \{\s*display: none;\s*\}\s*:root:has\(\.mobileBar\) \{\s*--sale-mobile-bar-height: 0px;\s*\}\s*\}/,
    );

    render(<MobileActionBar priceLabel="Mise à prix" price={90_000} action={null} ceiling={1} />);
    hideHeroActions();
    expect(screen.getByTestId("mobile-action-bar")).toBeTruthy();
    // Barre affichée, rien en ligne sur `html` : échoue si la barre se remet à écrire sa réserve.
    expect(document.documentElement.style.scrollPaddingBottom).toBe("");
  });
});
