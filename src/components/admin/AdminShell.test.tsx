// @vitest-environment jsdom

import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ pathname: "/admin" }));
vi.mock("next/navigation", () => ({ usePathname: () => mocks.pathname }));
// Initiales « CA », distinctes de la valeur de repli « AD » : le test prouve qu'elles viennent de
// l'adresse du compte.
vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({ user: { email: "camille@example.test" } }),
}));

import { AdminFrame } from "./AdminFrame";
import { AdminShell } from "./AdminShell";

afterEach(cleanup);

/** Le cadre posé par le layout /admin, avec une vue à l'adresse donnée. */
function renderShell(pathname: string) {
  mocks.pathname = pathname;
  render(
    <AdminFrame>
      <AdminShell title="Vue" description="Description">
        <p>Contenu</p>
      </AdminShell>
    </AdminFrame>,
  );
  // Le menu est rendu deux fois (barre latérale et tiroir mobile) : la barre latérale suffit.
  return screen.getAllByRole("navigation", { name: "Navigation administrateur" })[0];
}

describe("AdminShell", () => {
  it("propose dix entrées : Comptes regroupe inscriptions et clients, Pépites est dans Qualité", () => {
    const menu = renderShell("/admin");
    const links = within(menu).getAllByRole("link");
    expect(links.map((link) => [link.textContent, link.getAttribute("href")])).toEqual([
      ["Vue d’ensemble", "/admin"],
      ["Opérations", "/admin/operations"],
      ["Agent IA", "/admin/agent-ia"],
      ["Emails", "/admin/emails"],
      ["Qualité des données", "/admin/quality"],
      ["Comptes", "/admin/comptes"],
      ["Pilotage", "/admin/pilotage"],
      ["Avocats", "/admin/lawyers"],
      ["Conformité", "/admin/compliance"],
      ["Configuration", "/admin/settings"],
    ]);
  });

  it("met « Sécurité du compte » sous l'adresse de l'administrateur, hors du menu", () => {
    const menu = renderShell("/admin/securite");
    const [security] = screen.getAllByRole("link", { name: "Sécurité du compte" });
    expect(security.getAttribute("href")).toBe("/admin/securite");
    expect(security.getAttribute("aria-current")).toBe("page");
    expect(menu.contains(security)).toBe(false);
    expect(within(menu).queryByRole("link", { current: "page" })).toBeNull();
  });

  it("garde Publications joignable par son adresse sans entrée de menu active", () => {
    const menu = renderShell("/admin/publications");
    expect(within(menu).queryByRole("link", { name: "Publications" })).toBeNull();
    expect(within(menu).queryByRole("link", { current: "page" })).toBeNull();
  });

  // Section active de chaque vue, telle que chaque page la déclarait avant que le cadre passe dans
  // le layout (dont « active la rubrique Emails de la navigation », venu de admin-emails-page.test).
  it.each([
    ["/admin", "Vue d’ensemble"],
    ["/admin/operations", "Opérations"],
    ["/admin/agent-ia", "Agent IA"],
    ["/admin/emails", "Emails"],
    ["/admin/quality", "Qualité des données"],
    ["/admin/comptes", "Comptes"],
    ["/admin/pilotage", "Pilotage"],
    ["/admin/lawyers", "Avocats"],
    ["/admin/compliance", "Conformité"],
    ["/admin/settings", "Configuration"],
  ])("active l'entrée de la vue %s, et elle seule", (pathname, label) => {
    renderShell(pathname);
    for (const menu of screen.getAllByRole("navigation", { name: "Navigation administrateur" })) {
      const current = within(menu).getAllByRole("link", { current: "page" });
      expect(current.map((link) => link.textContent)).toEqual([label]);
    }
    for (const security of screen.getAllByRole("link", { name: "Sécurité du compte" })) {
      expect(security.getAttribute("aria-current")).toBeNull();
    }
  });

  // Venu de admin-quality-page.test : « l'adresse de l'administrateur reste affichée ».
  it("affiche l'adresse du compte connecté dans la barre latérale et dans le tiroir", () => {
    renderShell("/admin/quality");
    expect(screen.getAllByText("camille@example.test")).toHaveLength(2);
    expect(screen.getAllByText("CA")).toHaveLength(2);
    expect(screen.queryByText("AD")).toBeNull();
  });

  it("garde le bouton du menu mobile à côté du titre de la vue, dans son en-tête", () => {
    renderShell("/admin/emails");
    const main = screen.getByRole("main");
    const header = main.querySelector("header.admin-topbar") as HTMLElement;
    const open = within(header).getByRole("button", {
      name: "Ouvrir la navigation administrateur",
    });
    expect(open.getAttribute("aria-expanded")).toBe("false");
    expect(within(header).getByRole("heading", { level: 1 }).textContent).toBe("Vue");
    expect(open.parentElement?.contains(header.querySelector("dialog"))).toBe(true);
    // Même ordre qu'avant : barre latérale, puis en-tête et contenu de la vue.
    expect(main.querySelector(":scope > aside.admin-sidebar")).toBeTruthy();
    expect(main.querySelector(":scope > div > header + div.admin-console-content")).toBeTruthy();
    expect(screen.getByText("Contenu").parentElement?.className).toBe("admin-console-content");
  });
});
