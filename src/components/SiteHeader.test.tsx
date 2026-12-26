// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { requestOpenNotifications } from "@/lib/notification-center-events";
import { Navbar } from "./Navbar";
import { SiteHeader, SitePillFallback } from "./SiteHeader";

const state = vi.hoisted(() => ({
  pathname: "/avocats",
  user: null as null | { id: string },
  profile: null as null | { account_type: string },
  hasAnalysisAccess: undefined as boolean | undefined,
}));

vi.mock("next/navigation", () => ({ usePathname: () => state.pathname }));
vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({ user: state.user, profile: state.profile, loading: false }),
}));
const signOut = vi.hoisted(() => vi.fn());
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { auth: { signOut } },
}));
vi.mock("@/hooks/use-has-analysis-access", () => ({
  useHasAnalysisAccess: () => state.hasAnalysisAccess,
}));
vi.mock("next/dynamic", () => ({
  default: () => () => null,
}));
// Le préchargement ne se voit pas dans le DOM : on relève les props passées à `Link`.
const linkProps = vi.hoisted(
  () => [] as Array<{ href: unknown; prefetch: unknown; children: unknown }>,
);
vi.mock("next/link", async (importOriginal) => {
  const actual = await importOriginal<typeof import("next/link")>();
  const { createElement } = await import("react");
  const Link = actual.default;
  return {
    ...actual,
    default: function RecordingLink(props: React.ComponentProps<typeof Link>) {
      linkProps.push({ href: props.href, prefetch: props.prefetch, children: props.children });
      return createElement(Link, props);
    },
  };
});

beforeEach(() => {
  linkProps.length = 0;
  state.pathname = "/avocats";
  state.user = null;
  state.profile = null;
  state.hasAnalysisAccess = undefined;
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("SiteHeader", () => {
  it("expose les quatre rubriques de la navigation principale", () => {
    const labels = ["Chercher", "Préparer une enchère", "Marché", "Offres"];
    render(<SiteHeader />);
    const nav = within(screen.getByRole("navigation", { name: "Navigation principale" }));
    expect(nav.getAllByRole("link").map((link) => link.textContent)).toEqual(labels);
    expect(nav.getByRole("link", { name: "Préparer une enchère" }).getAttribute("href")).toBe(
      "/preparer-une-enchere",
    );
    expect(nav.getByRole("link", { name: "Marché" }).getAttribute("href")).toBe(
      "/observatoire-encheres-immobilieres",
    );
  });

  it("ouvre la liste des pages d'une rubrique, puis la ferme à Échap en rendant le focus", () => {
    render(<SiteHeader />);
    const nav = within(screen.getByRole("navigation", { name: "Navigation principale" }));
    // « Offres » n'a qu'une page : pas de bouton.
    expect(nav.getAllByRole("button").map((button) => button.getAttribute("aria-label"))).toEqual([
      "Pages de la rubrique Chercher",
      "Pages de la rubrique Préparer une enchère",
      "Pages de la rubrique Marché",
    ]);
    const toggle = nav.getByRole("button", { name: "Pages de la rubrique Chercher" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    // Fermé, le volet est dans la page (pour les moteurs) mais masqué : hors de portée du clavier.
    const panel = document.getElementById(toggle.getAttribute("aria-controls") ?? "");
    expect(panel?.hidden).toBe(true);
    expect(nav.queryByRole("link", { name: "Tribunaux" })).toBeNull();

    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(panel?.hidden).toBe(false);
    expect(
      within(panel!)
        .getAllByRole("link")
        .map((link) => [link.textContent, link.getAttribute("href")]),
    ).toEqual([
      ["Toutes les ventes", "/sales"],
      ["Par département", "/ventes-encheres-immobilieres"],
      ["Audiences à venir", "/audiences-a-venir"],
      ["Tribunaux", "/tribunaux"],
    ]);

    within(panel!).getByRole("link", { name: "Tribunaux" }).focus();
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(toggle);
    expect(panel?.hidden).toBe(true);
    expect(nav.queryByRole("link", { name: "Tribunaux" })).toBeNull();
  });

  it("ferme la liste à Échap même quand le focus n'est pas dans la rubrique (clic sous Safari)", () => {
    render(<SiteHeader />);
    const toggle = screen.getByRole("button", { name: "Pages de la rubrique Marché" });
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    // Safari ne donne pas le focus au bouton cliqué : il reste sur la page.
    expect(document.activeElement).toBe(document.body);
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
  });

  it("écrit dans la page les volets de chaque rubrique, fermés, reliés à leur bouton", () => {
    render(<SiteHeader />);
    for (const name of ["Chercher", "Préparer une enchère", "Marché"]) {
      const toggle = screen.getByRole("button", { name: `Pages de la rubrique ${name}` });
      const panel = document.getElementById(toggle.getAttribute("aria-controls") ?? "");
      expect(panel?.tagName, name).toBe("UL");
      expect(panel?.hidden, name).toBe(true);
    }
    const hrefs = [...document.querySelectorAll("header a")].map((link) =>
      link.getAttribute("href"),
    );
    for (const href of ["/tribunaux", "/avocats", "/ressources"]) expect(hrefs).toContain(href);
  });

  it("n'écrit pas les volets dans l'en-tête de secours : le HTML ne les porte qu'une fois", () => {
    const { container } = render(<SitePillFallback />);
    const nav = within(screen.getByRole("navigation", { name: "Navigation principale" }));
    expect(nav.getAllByRole("button")).toHaveLength(3);
    for (const button of nav.getAllByRole("button")) {
      expect(button.hasAttribute("aria-controls")).toBe(false);
    }
    expect(container.querySelector('a[href="/tribunaux"]')).toBeNull();
  });

  it("donne aux rubriques et à leurs boutons 44 px de haut (32 px de large : 44 ne tient pas à 1024 px)", () => {
    render(<SiteHeader />);
    const nav = within(screen.getByRole("navigation", { name: "Navigation principale" }));
    for (const link of nav.getAllByRole("link")) {
      expect(link.className, link.textContent ?? "").toContain("min-h-11");
    }
    for (const button of nav.getAllByRole("button")) {
      const classes = button.className.split(" ");
      expect(classes, button.getAttribute("aria-label") ?? "").toEqual(
        expect.arrayContaining(["h-11", "w-8"]),
      );
    }
  });

  it("n'affiche le raccourci personnel qu'à partir de « xl » : à 1024 px, il ne tient pas", () => {
    state.user = { id: "user-1" };
    render(<SiteHeader />);
    const shortcut = screen.getByRole("link", { name: "Mes ventes" });
    expect(shortcut.className.split(" ")).toEqual(expect.arrayContaining(["hidden", "xl:inline"]));
  });

  it("ferme la liste d'une rubrique au toucher ailleurs et au choix d'une page", () => {
    render(<SiteHeader />);
    const toggle = screen.getByRole("button", { name: "Pages de la rubrique Marché" });
    fireEvent.click(toggle);
    fireEvent.pointerDown(document.body);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");

    fireEvent.click(toggle);
    fireEvent.click(screen.getByRole("link", { name: "Méthode Pépite" }));
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
  });

  it("donne « Mes ventes » (les favoris) à une personne connectée, « Mes publications » à un compte pro", () => {
    state.user = { id: "user-1" };
    const { unmount } = render(<SiteHeader />);
    expect(screen.getByRole("link", { name: "Mes ventes" }).getAttribute("href")).toBe("/favoris");
    unmount();

    state.profile = { account_type: "b2b" };
    render(<SiteHeader />);
    expect(screen.getByRole("link", { name: "Mes publications" }).getAttribute("href")).toBe(
      "/espace-pro",
    );
    expect(screen.queryByRole("link", { name: "Mes ventes" })).toBeNull();
  });

  it("écrit Immojudis d'une seule façon", () => {
    render(<SiteHeader />);
    expect(
      screen.getByRole("link", { name: /^Immo\s*judis\s*,\s*accueil$/ }).textContent,
    ).toContain("Immojudis");
  });

  it("marque la rubrique de la page courante, et elle seule", () => {
    render(<SiteHeader />);
    const nav = within(screen.getByRole("navigation", { name: "Navigation principale" }));
    // L'annuaire des avocats est rangé dans « Préparer une enchère », qui mène à une autre page :
    // la rubrique est « true », pas « page ».
    expect(
      nav.getByRole("link", { name: "Préparer une enchère" }).getAttribute("aria-current"),
    ).toBe("true");
    expect(nav.getByRole("link", { name: "Offres" }).getAttribute("aria-current")).toBeNull();
    expect(
      screen.getAllByRole("link").filter((link) => link.hasAttribute("aria-current")),
    ).toHaveLength(1);
  });

  it("annonce « page » sur un seul lien, celui de la page même, volet ouvert", () => {
    render(<SiteHeader />);
    fireEvent.click(
      screen.getByRole("button", { name: "Pages de la rubrique Préparer une enchère" }),
    );
    const current = screen
      .getAllByRole("link")
      .filter((link) => link.getAttribute("aria-current") === "page");
    expect(current.map((link) => link.textContent)).toEqual(["Annuaire des avocats"]);
    expect(
      screen.getByRole("link", { name: "Préparer une enchère" }).getAttribute("aria-current"),
    ).toBe("true");
  });

  it("annonce « page » sur la rubrique quand on est sur la page où elle mène", () => {
    state.pathname = "/offres";
    render(<SiteHeader />);
    expect(screen.getByRole("link", { name: "Offres" }).getAttribute("aria-current")).toBe("page");
  });

  it("propose Connexion à un visiteur et Mon compte à une personne connectée", () => {
    const { unmount } = render(<SiteHeader />);
    expect(screen.getByRole("link", { name: "Connexion" }).getAttribute("href")).toBe("/login");
    expect(screen.queryByRole("button", { name: /Mon compte/ })).toBeNull();
    unmount();

    state.user = { id: "user-1" };
    render(<SiteHeader />);
    expect(screen.getByRole("button", { name: /Mon compte/ })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Connexion" })).toBeNull();
  });

  it("ne précharge pas /login depuis Connexion et Créer un compte (supabase-js sur chaque page)", () => {
    render(<SiteHeader />);
    const loginLinks = linkProps.filter(
      (link) => link.children === "Connexion" || link.children === "Créer un compte",
    );
    expect(loginLinks.map((link) => link.href).sort()).toEqual(["/login", "/login?mode=investor"]);
    expect(loginLinks.every((link) => link.prefetch === false)).toBe(true);
  });

  it("ne précharge /login depuis aucun lien de l'en-tête, « S’inscrire » mobile compris", () => {
    render(<SiteHeader />);
    const loginLinks = linkProps.filter(
      (link) => typeof link.href === "string" && link.href.startsWith("/login"),
    );
    expect(loginLinks.some((link) => link.children === "S’inscrire")).toBe(true);
    expect(loginLinks.filter((link) => link.prefetch !== false)).toEqual([]);
  });

  it("garde le bouton du menu dans la pilule à 320 px : « S’inscrire » se replie dans le menu sous 360 px", () => {
    render(<SiteHeader />);
    const signup = screen.getByRole("link", { name: "S’inscrire" });
    expect(signup.parentElement?.className).toContain("max-[359px]:hidden");
    // Le bouton du menu n'est jamais masqué : il donne accès à « Créer un compte ».
    const menuButton = screen.getByRole("button", { name: "Ouvrir le menu" });
    expect(menuButton.parentElement?.contains(signup)).toBe(true);
    expect(menuButton.className).not.toMatch(/(^|\s)hidden/);
  });

  it("ne monte pas le menu mobile avant le premier appui, puis le ferme et rend le focus au bouton", async () => {
    render(<SiteHeader />);
    const button = screen.getByRole("button", { name: "Ouvrir le menu" });
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("dialog")).toBeNull();

    fireEvent.click(button);
    expect(await screen.findByRole("dialog")).toBeTruthy();
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(button.getAttribute("aria-controls")).toBe("site-mobile-navigation");

    // Le contenu du menu est chargé à sa première ouverture.
    fireEvent.click(await screen.findByRole("button", { name: "Fermer le menu" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(button);
  });

  it("ouvre le menu « Mon compte » avec les pages de l'espace personnel et la déconnexion", async () => {
    state.user = { id: "user-1" };
    render(<SiteHeader />);
    const trigger = await waitFor(() => {
      const found = screen.getByRole("button", { name: /Mon compte/ });
      expect(found.getAttribute("aria-haspopup")).toBe("dialog");
      return found;
    });
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
    fireEvent.click(trigger);
    // Le raccourci de l'en-tête porte le même nom : on lit celui du menu.
    const menu = within(await screen.findByRole("dialog"));
    const link = await menu.findByRole("link", { name: "Mes ventes" });
    expect(link.getAttribute("href")).toBe("/favoris");

    fireEvent.click(screen.getByRole("button", { name: "Déconnexion" }));
    await waitFor(() => expect(signOut).toHaveBeenCalledTimes(1));
  });

  it("donne accès, depuis le menu mobile, à Connexion, Ressources et aux pages légales", async () => {
    state.pathname = "/sales";
    render(<SiteHeader placement="sticky" center={<input aria-label="Ville" />} />);
    fireEvent.click(screen.getByRole("button", { name: "Ouvrir le menu" }));

    const menu = within(await screen.findByRole("navigation", { name: "Navigation mobile" }));
    expect(menu.getByRole("link", { name: "Ressources" }).getAttribute("href")).toBe("/ressources");
    // Chaque rubrique, avec toutes ses pages (l'observatoire n'a pas d'onglet mobile).
    for (const [label, href] of [
      ["Toutes les ventes", "/sales"],
      ["Tribunaux", "/tribunaux"],
      ["Annuaire des avocats", "/avocats"],
      ["Comment ça marche", "/comment-ca-marche"],
      ["Observatoire des adjudications immobilières", "/observatoire-encheres-immobilieres"],
      ["Offres", "/offres"],
      ["À propos", "/a-propos"],
      ["Contact", "/contact"],
    ]) {
      expect(menu.getByRole("link", { name: label }).getAttribute("href"), label).toBe(href);
    }
    expect(menu.getByRole("link", { name: "Toutes les ventes" }).getAttribute("aria-current")).toBe(
      "page",
    );
    expect(menu.getByRole("link", { name: "Mentions légales" }).getAttribute("href")).toBe(
      "/legal",
    );
    expect(menu.getByRole("link", { name: "Conditions générales" })).toBeTruthy();
    expect(menu.getByRole("link", { name: "Confidentialité" })).toBeTruthy();
    expect(menu.getByRole("link", { name: "Mes droits" })).toBeTruthy();
    expect(menu.getByRole("link", { name: "Renoncer au contrat ici" }).getAttribute("href")).toBe(
      "/renoncer-au-contrat",
    );
    const dialog = within(screen.getByRole("dialog"));
    expect(dialog.getByRole("link", { name: "Connexion" }).getAttribute("href")).toBe("/login");
  });

  it("ajoute les pages de l'espace personnel au menu mobile d'une personne connectée", async () => {
    state.user = { id: "user-1" };
    render(<SiteHeader />);
    fireEvent.click(screen.getByRole("button", { name: "Ouvrir le menu" }));
    const menu = within(await screen.findByRole("navigation", { name: "Navigation mobile" }));
    for (const label of ["Mes ventes", "Mes alertes", "Mes comparaisons", "Mon compte"]) {
      expect(menu.getByRole("link", { name: label })).toBeTruthy();
    }
    // L'offre n'est pas encore connue : aucune entrée propre à un compte sans Analyse.
    expect(menu.queryByRole("link", { name: "Mes ventes débloquées" })).toBeNull();
  });

  it("ne marque dans le menu mobile que le lien le plus précis, « page » sur sa page exacte", async () => {
    state.user = { id: "user-1" };
    state.hasAnalysisAccess = false;
    state.pathname = "/compte/ventes-debloquees";
    render(<SiteHeader />);
    fireEvent.click(screen.getByRole("button", { name: "Ouvrir le menu" }));
    const menu = within(await screen.findByRole("navigation", { name: "Navigation mobile" }));
    // « Mon compte » (/compte) couvre aussi cette page : il n'est pas marqué.
    expect(
      menu
        .getAllByRole("link")
        .filter((link) => link.hasAttribute("aria-current"))
        .map((link) => [link.textContent, link.getAttribute("aria-current")]),
    ).toEqual([["Mes ventes débloquées", "page"]]);
  });

  it("marque le raccourci « Mes ventes » sur ses pages : « page » sur les favoris, « true » ailleurs", () => {
    state.user = { id: "user-1" };
    state.pathname = "/favoris";
    const { unmount } = render(<SiteHeader />);
    expect(screen.getByRole("link", { name: "Mes ventes" }).getAttribute("aria-current")).toBe(
      "page",
    );
    unmount();

    state.pathname = "/alertes";
    render(<SiteHeader />);
    expect(screen.getByRole("link", { name: "Mes ventes" }).getAttribute("aria-current")).toBe(
      "true",
    );
  });

  it("propose « Mes ventes débloquées » aux comptes sans l'offre Analyse seulement", async () => {
    state.user = { id: "user-1" };
    state.hasAnalysisAccess = false;
    const { unmount } = render(<SiteHeader />);
    fireEvent.click(screen.getByRole("button", { name: "Ouvrir le menu" }));
    const menu = within(await screen.findByRole("navigation", { name: "Navigation mobile" }));
    expect(menu.getByRole("link", { name: "Mes ventes débloquées" }).getAttribute("href")).toBe(
      "/compte/ventes-debloquees",
    );
    unmount();

    state.hasAnalysisAccess = true;
    render(<SiteHeader />);
    fireEvent.click(screen.getByRole("button", { name: "Ouvrir le menu" }));
    const analysisMenu = within(
      await screen.findByRole("navigation", { name: "Navigation mobile" }),
    );
    expect(analysisMenu.queryByRole("link", { name: "Mes ventes débloquées" })).toBeNull();
  });
});

describe("SiteHeader : notifications sur mobile", () => {
  it("relie le bouton du menu au texte des non-lus seulement pour une personne connectée", () => {
    const { unmount } = render(<SiteHeader />);
    expect(
      screen.getByRole("button", { name: "Ouvrir le menu" }).getAttribute("aria-describedby"),
    ).toBeNull();
    unmount();

    state.user = { id: "user-1" };
    render(<SiteHeader />);
    expect(
      screen.getByRole("button", { name: "Ouvrir le menu" }).getAttribute("aria-describedby"),
    ).toBe("site-mobile-menu-unread");
  });

  it("ouvre le menu mobile quand un message demande de voir les notifications sous lg", async () => {
    state.user = { id: "user-1" };
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    render(<SiteHeader />);
    expect(screen.queryByRole("dialog")).toBeNull();
    act(() => requestOpenNotifications());
    expect(await screen.findByRole("dialog")).toBeTruthy();
  });

  it("laisse la cloche de la barre répondre à partir de lg, sans ouvrir le menu mobile", () => {
    state.user = { id: "user-1" };
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    render(<SiteHeader />);
    act(() => requestOpenNotifications());
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("Navbar", () => {
  it("laisse le catalogue et la console d'administration afficher leur propre en-tête", () => {
    for (const pathname of ["/sales", "/admin", "/admin/quality"]) {
      state.pathname = pathname;
      const { container, unmount } = render(<Navbar />);
      expect(container.querySelector("header")).toBeNull();
      unmount();
    }
  });

  it("s'affiche sur les autres pages, accueil compris", () => {
    for (const pathname of ["/", "/offres"]) {
      state.pathname = pathname;
      const { container, unmount } = render(<Navbar />);
      expect(container.querySelector("header"), pathname).not.toBeNull();
      unmount();
    }
  });
});
