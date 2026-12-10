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

const tabBar = () => screen.getByRole("navigation", { name: "Onglets" });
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

  it("garde les onglets d'un visiteur tant que la session se lit", () => {
    state.user = { id: "user-1" };
    state.loading = true;
    render(<SiteTabBar />);
    expect(tabs().map(([label]) => label)).toEqual(["Chercher", "Préparer", "Offres", "Connexion"]);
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
    expect(links.filter((link) => link.getAttribute("aria-current") === "page")).toEqual([
      within(tabBar()).getByRole("link", { name: "Chercher" }),
    ]);
    expect(screen.queryByRole("navigation", { name: "Navigation principale" })).toBeNull();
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

  it("réserve sa hauteur en fin de page pour ne rien masquer du contenu", () => {
    const { container } = render(<SiteTabBar />);
    const spacer = container.firstElementChild;
    expect(spacer?.getAttribute("aria-hidden")).toBe("true");
    expect(spacer?.className).toContain("h-[var(--site-tab-bar-height)]");
    expect(spacer?.className).toContain("lg:hidden");
  });

  it("publie sa hauteur dans src/styles.css, zone sûre comprise, et la réserve au défilement", () => {
    const css = readFileSync("src/styles.css", "utf8");
    expect(css).toContain(":root:has([data-site-tab-bar])");
    expect(css).toContain(
      "--site-tab-bar-height: calc(3.5rem + env(safe-area-inset-bottom, 0px));",
    );
    expect(css).toContain("scroll-padding-bottom: var(--site-tab-bar-height);");
  });
});

describe("showsTabBar", () => {
  it("s'affiche sur les listes et les pages de rubrique", () => {
    for (const pathname of [
      "/",
      "/sales",
      "/sales/",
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
