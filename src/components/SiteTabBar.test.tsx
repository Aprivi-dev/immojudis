// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SiteTabBar, showsTabBar } from "./SiteTabBar";

const state = vi.hoisted(() => ({
  pathname: "/",
  user: null as null | { id: string },
  profile: null as null | { account_type: string },
  loading: false,
}));

vi.mock("next/navigation", () => ({ usePathname: () => state.pathname }));
vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({ user: state.user, profile: state.profile, loading: state.loading }),
}));
// Lien réduit à une ancre qui expose `prefetch` : le vrai `<Link>` ne l'écrit pas dans le HTML.
vi.mock("next/link", () => ({
  default: ({
    href,
    prefetch,
    children,
    ...rest
  }: {
    href: string;
    prefetch?: boolean;
    children: React.ReactNode;
  }) => (
    <a href={href} data-prefetch={String(prefetch)} {...rest}>
      {children}
    </a>
  ),
}));

beforeEach(() => {
  state.pathname = "/";
  state.user = null;
  state.profile = null;
  state.loading = false;
});
afterEach(cleanup);

const tabBar = () => screen.getByRole("navigation", { name: "Accès rapide" });
const tabs = () =>
  within(tabBar())
    .getAllByRole("link")
    .map((link) => [link.textContent, link.getAttribute("href")]);

describe("SiteTabBar : onglets selon le compte", () => {
  it("propose Chercher, Préparer, Offres et Connexion à un visiteur", () => {
    render(<SiteTabBar />);
    expect(tabs()).toEqual([
      ["Chercher", "/sales"],
      ["Préparer", "/preparer-une-enchere"],
      ["Offres", "/offres"],
      ["Connexion", "/login"],
    ]);
  });

  it("tant que la session se lit, n'affiche que « Chercher » : aucun onglet ne change ensuite de place", () => {
    state.user = { id: "user-1" };
    state.loading = true;
    const { rerender } = render(<SiteTabBar />);
    // Les quatre places de la grille sont gardées ; les trois dernières restent vides, sans lien.
    expect(within(tabBar()).getByRole("list").className).toContain("grid-cols-4");
    expect(tabs()).toEqual([["Chercher", "/sales"]]);

    // Session lue : « Chercher » reste à sa place, les onglets du compte prennent les suivantes.
    state.loading = false;
    rerender(<SiteTabBar />);
    expect(tabs().map(([label]) => label)).toEqual([
      "Chercher",
      "Mes ventes",
      "Préparer",
      "Compte",
    ]);

    // Même chose pour un visiteur : ses onglets ne passent jamais par une autre disposition.
    state.user = null;
    rerender(<SiteTabBar />);
    expect(tabs()[0]).toEqual(["Chercher", "/sales"]);
  });

  it("propose Mes ventes (les favoris, sans compteur) et Compte à un compte investisseur", () => {
    state.user = { id: "user-1" };
    render(<SiteTabBar />);
    expect(tabs()).toEqual([
      ["Chercher", "/sales"],
      ["Mes ventes", "/favoris"],
      ["Préparer", "/preparer-une-enchere"],
      ["Compte", "/compte"],
    ]);
    // Aucune pastille : le calcul des échéances n'a pas encore d'écran.
    expect(within(tabBar()).getByRole("link", { name: "Mes ventes" }).textContent).toBe(
      "Mes ventes",
    );
  });

  it("propose Mes publications et l'annuaire à un compte avocat", () => {
    state.user = { id: "user-1" };
    state.profile = { account_type: "b2b" };
    render(<SiteTabBar />);
    expect(tabs()).toEqual([
      ["Chercher", "/sales"],
      ["Mes publications", "/espace-pro"],
      ["Annuaire", "/avocats"],
      ["Compte", "/compte"],
    ]);
  });
});

describe("SiteTabBar : accessibilité", () => {
  it("porte un nom distinct de celui de l'en-tête et marque l'onglet courant, lui seul", () => {
    state.pathname = "/ventes-encheres-immobilieres/gironde";
    render(<SiteTabBar />);
    const links = within(tabBar()).getAllByRole("link");
    // Une page de la rubrique, pas la page où mène l'onglet : « true », jamais « page ».
    expect(links.filter((link) => link.hasAttribute("aria-current"))).toEqual([
      within(tabBar()).getByRole("link", { name: "Chercher" }),
    ]);
    expect(
      links.find((link) => link.hasAttribute("aria-current"))?.getAttribute("aria-current"),
    ).toBe("true");
    expect(screen.queryByRole("navigation", { name: "Navigation principale" })).toBeNull();
  });

  it("annonce « page » sur la page même où mène l'onglet", () => {
    state.pathname = "/sales";
    render(<SiteTabBar />);
    expect(
      within(tabBar()).getByRole("link", { name: "Chercher" }).getAttribute("aria-current"),
    ).toBe("page");
  });

  it("donne à chaque onglet une cible tactile d'au moins 44 px", () => {
    render(<SiteTabBar />);
    for (const link of within(tabBar()).getAllByRole("link")) {
      expect(link.className, link.textContent ?? "").toContain("min-h-11");
    }
  });

  it("ne précharge ni le catalogue (rendu à la demande) ni /login (client Supabase)", () => {
    render(<SiteTabBar />);
    const prefetch = (name: string) =>
      within(tabBar()).getByRole("link", { name }).getAttribute("data-prefetch");
    expect(prefetch("Chercher")).toBe("false");
    expect(prefetch("Connexion")).toBe("false");
    expect(prefetch("Offres")).toBe("undefined");
  });
});

describe("SiteTabBar : place dans la page", () => {
  it("se fixe en bas sous « lg », au-dessus du bandeau des cookies, la zone sûre comprise", () => {
    render(<SiteTabBar />);
    const bar = tabBar();
    expect(bar.className).toContain("fixed");
    expect(bar.className).toContain("bottom-0");
    expect(bar.className).toContain("lg:hidden");
    expect(bar.className).toContain("pb-[env(safe-area-inset-bottom,0px)]");
    expect(bar.className).toContain("h-[var(--site-tab-bar-height)]");
    // Remontée par transform (pas de décalage de la page à l'arrivée du bandeau).
    expect(bar.style.transform).toBe("translateY(calc(var(--cookie-banner-height, 0px) * -1))");
    // Sous les en-têtes et dialogues (z-50) : le menu, la carte et les filtres la recouvrent.
    expect(bar.className).toContain("z-40");
  });

  it("réserve sa hauteur en fin de page par la marge de body, sans élément avant la barre", () => {
    // Un élément avant la barre laissait le bandeau des cookies, quand il reste dans le flux
    // (écran peu haut), passer sous la barre : la marge de `body` le garde au-dessus.
    const { container } = render(<SiteTabBar />);
    expect(container.firstElementChild).toBe(tabBar());
    const css = readFileSync("src/styles.css", "utf8");
    expect(css).toMatch(
      /:root:has\(\[data-site-tab-bar\]\) body \{\s*padding-bottom: var\(--site-tab-bar-height\);/,
    );
  });

  it("publie sa hauteur dans src/styles.css, zone sûre comprise, et la réserve au défilement", () => {
    const css = readFileSync("src/styles.css", "utf8");
    expect(css).toContain(":root:has([data-site-tab-bar])");
    expect(css).toContain(
      "--site-tab-bar-height: calc(3.5rem + env(safe-area-inset-bottom, 0px));",
    );
    expect(css).toMatch(/scroll-padding-bottom: calc\([^;]*\+ var\(--site-tab-bar-height\) \+/);
  });
});

describe("showsTabBar", () => {
  it("s'affiche sur les listes et les pages de rubrique", () => {
    for (const pathname of [
      "/",
      "/sales",
      "/tribunaux",
      "/ventes-encheres-immobilieres/gironde",
      "/preparer-une-enchere",
      "/ressources/lire-le-cahier-des-conditions-de-vente",
      "/observatoire-encheres-immobilieres",
      "/offres",
      "/favoris",
      "/compte",
    ]) {
      expect(showsTabBar(pathname), pathname).toBe(true);
    }
  });

  it("ne s'affiche jamais sur la fiche d'une vente, l'annonce exemple ni l'administration", () => {
    for (const pathname of [
      "/sales/abc",
      "/annonce-exemple",
      "/properties/maison-demo",
      "/admin",
      "/admin/quality",
    ]) {
      expect(showsTabBar(pathname), pathname).toBe(false);
    }
  });

  it("n'est pas rendue sur la fiche d'une vente", () => {
    state.pathname = "/sales/abc";
    const { container } = render(<SiteTabBar />);
    expect(container.innerHTML).toBe("");
  });
});
