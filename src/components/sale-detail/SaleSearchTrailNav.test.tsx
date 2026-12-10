// @vitest-environment jsdom

import { act, cleanup, render, screen, within } from "@testing-library/react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { axe } from "vitest-axe";
import { rememberSearchTrail } from "@/lib/search/search-trail";
import { SaleSearchTrailNav } from "./SaleSearchTrailNav";

const ORIGIN = "/sales?city=Lyon";

function rememberPage(total: number | null = 312) {
  rememberSearchTrail({ returnTo: ORIGIN, saleIds: ["a", "b", "c"], offset: 24, total });
}

afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
});

describe("SaleSearchTrailNav", () => {
  it("dit la place de la vente dans la recherche et mène aux ventes voisines", () => {
    rememberPage();
    render(<SaleSearchTrailNav saleId="b" returnTo={ORIGIN} />);
    const nav = screen.getByRole("navigation", { name: "Ventes de votre recherche" });
    expect(nav.textContent).toContain("26 sur 312 dans votre recherche");
    const previous = within(nav).getByRole("link", {
      name: "Vente précédente de votre recherche",
    });
    const next = within(nav).getByRole("link", { name: "Vente suivante de votre recherche" });
    expect(previous.getAttribute("href")).toBe("/sales/a?from=%2Fsales%3Fcity%3DLyon");
    expect(next.getAttribute("href")).toBe("/sales/c?from=%2Fsales%3Fcity%3DLyon");
    // Cibles tactiles de 44 px au moins.
    for (const link of [previous, next]) {
      expect(link.className).toContain("min-h-11");
      expect(link.className).toContain("min-w-11");
    }
  });

  it("première de la page : un seul lien, la place de « Précédente » reste grisée et muette", () => {
    rememberPage();
    render(<SaleSearchTrailNav saleId="a" returnTo={ORIGIN} />);
    const nav = screen.getByRole("navigation", { name: "Ventes de votre recherche" });
    expect(within(nav).getAllByRole("link")).toHaveLength(1);
    expect(within(nav).getByRole("link").getAttribute("aria-label")).toBe(
      "Vente suivante de votre recherche",
    );
    expect(nav.querySelector("[aria-hidden]")).not.toBeNull();
  });

  it("total inconnu : aucun chiffre inventé", () => {
    rememberPage(null);
    render(<SaleSearchTrailNav saleId="b" returnTo={ORIGIN} />);
    const nav = screen.getByRole("navigation", { name: "Ventes de votre recherche" });
    expect(nav.textContent).toContain("Dans votre recherche");
    expect(nav.textContent).not.toMatch(/sur/);
  });

  it("arrivée directe ou liste d'une autre recherche : rien, pas même un espace réservé", () => {
    const { container, unmount } = render(
      <SaleSearchTrailNav saleId="b" returnTo={ORIGIN} className="mb-4" />,
    );
    expect(container.innerHTML).toBe("");
    unmount();
    rememberPage();
    const other = render(<SaleSearchTrailNav saleId="b" returnTo="/sales?city=Pau" />);
    expect(other.container.innerHTML).toBe("");
  });

  it("n'entre pas dans le HTML du serveur, puis apparaît après l'hydratation sans erreur", async () => {
    rememberPage();
    const element = <SaleSearchTrailNav saleId="b" returnTo={ORIGIN} />;
    const html = renderToString(element);
    expect(html).toBe("");

    const host = document.createElement("div");
    host.innerHTML = html;
    document.body.appendChild(host);
    const errors: unknown[] = [];
    const root = await act(async () =>
      hydrateRoot(host, element, { onRecoverableError: (error) => errors.push(error) }),
    );
    expect(errors).toEqual([]);
    expect(
      within(host).getByRole("navigation", { name: "Ventes de votre recherche" }),
    ).toBeTruthy();
    act(() => root.unmount());
    host.remove();
  });

  it("n'a pas de défaut d'accessibilité détectable", async () => {
    rememberPage();
    const { container } = render(<SaleSearchTrailNav saleId="b" returnTo={ORIGIN} />);
    const result = await axe(container);
    expect(result.violations.map(({ id, help }) => ({ id, help }))).toEqual([]);
  });
});
