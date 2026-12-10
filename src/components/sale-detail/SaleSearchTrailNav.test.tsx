// @vitest-environment jsdom

import { act, cleanup, render, screen, within } from "@testing-library/react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { axe } from "vitest-axe";
import { rememberSearchTrail } from "@/lib/search/search-trail";
import { SaleSearchTrailNav } from "./SaleSearchTrailNav";

// Comme Next : `useSearchParams` donne l'adresse de la page affichée, dès son premier rendu.
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(window.location.search),
}));

const ORIGIN = "/sales?city=Lyon";
const saleId = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [A, B, C] = [1, 2, 3].map(saleId);

function rememberPage(total: number | null = 312, origin = ORIGIN) {
  rememberSearchTrail({ returnTo: origin, saleIds: [A, B, C], offset: 24, total });
}

/** La fiche `id`, ouverte depuis `origin` (son `?from=`, celui de « Retour »). */
function openSale(id: string, origin: string | null = ORIGIN) {
  const query = origin ? `?from=${encodeURIComponent(origin)}` : "";
  window.history.replaceState(null, "", `/sales/${id}${query}`);
}

afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
  window.history.replaceState(null, "", "/");
});

describe("SaleSearchTrailNav", () => {
  it("dit la place de la vente dans la recherche et mène aux ventes voisines", () => {
    rememberPage();
    openSale(B);
    render(<SaleSearchTrailNav saleId={B} />);
    const nav = screen.getByRole("navigation", { name: "Ventes de votre recherche" });
    expect(nav.textContent).toContain("26 sur 312 dans votre recherche");
    const previous = within(nav).getByRole("link", {
      name: "Vente précédente de votre recherche",
    });
    const next = within(nav).getByRole("link", { name: "Vente suivante de votre recherche" });
    expect(previous.getAttribute("href")).toBe(`/sales/${A}?from=%2Fsales%3Fcity%3DLyon`);
    expect(next.getAttribute("href")).toBe(`/sales/${C}?from=%2Fsales%3Fcity%3DLyon`);
    // Cibles tactiles de 44 px au moins.
    for (const link of [previous, next]) {
      expect(link.className).toContain("min-h-11");
      expect(link.className).toContain("min-w-11");
    }
  });

  it("première vente de la recherche : un seul lien, la place de « Précédente » reste grisée et muette", () => {
    rememberSearchTrail({ returnTo: ORIGIN, saleIds: [A, B, C], offset: 0, total: 3 });
    openSale(A);
    render(<SaleSearchTrailNav saleId={A} />);
    const nav = screen.getByRole("navigation", { name: "Ventes de votre recherche" });
    expect(within(nav).getAllByRole("link")).toHaveLength(1);
    expect(within(nav).getByRole("link").getAttribute("aria-label")).toBe(
      "Vente suivante de votre recherche",
    );
    expect(nav.querySelector("[aria-hidden]")).not.toBeNull();
  });

  it("bout de page, recherche qui continue : lien vers la page de résultats suivante", () => {
    rememberPage(60);
    openSale(C);
    render(<SaleSearchTrailNav saleId={C} />);
    const nav = screen.getByRole("navigation", { name: "Ventes de votre recherche" });
    expect(nav.textContent).toContain("27 sur 60 dans votre recherche");
    const next = within(nav).getByRole("link", { name: "Page suivante des résultats" });
    expect(next.getAttribute("href")).toBe("/sales?city=Lyon&page=2#sales-results");
    // Le mot visible reste « Suivante » à partir de `sm`, contenu dans le nom accessible.
    expect(next.textContent).toBe("Suivante");
    expect(nav.querySelector("span[aria-hidden]")).toBeNull();
  });

  it("début de page, page précédente qui existe : lien vers la fin de cette page de résultats", () => {
    const origin = "/sales?city=Lyon&page=2";
    rememberPage(60, origin);
    openSale(A, origin);
    render(<SaleSearchTrailNav saleId={A} />);
    const nav = screen.getByRole("navigation", { name: "Ventes de votre recherche" });
    const previous = within(nav).getByRole("link", { name: "Page précédente des résultats" });
    expect(previous.getAttribute("href")).toBe("/sales?city=Lyon#sales-pagination");
    expect(previous.textContent).toBe("Précédente");
  });

  it("total inconnu : aucun chiffre inventé, et pas de page suivante supposée", () => {
    rememberPage(null);
    openSale(C);
    render(<SaleSearchTrailNav saleId={C} />);
    const nav = screen.getByRole("navigation", { name: "Ventes de votre recherche" });
    expect(nav.textContent).toContain("Dans votre recherche");
    expect(nav.textContent).not.toMatch(/sur/);
    expect(within(nav).getAllByRole("link")).toHaveLength(1);
  });

  it("arrivée directe ou liste d'une autre recherche : rien, pas même un espace réservé", () => {
    openSale(B);
    const { container, unmount } = render(<SaleSearchTrailNav saleId={B} className="mb-4" />);
    expect(container.innerHTML).toBe("");
    unmount();
    rememberPage();
    openSale(B, "/sales?city=Pau");
    const other = render(<SaleSearchTrailNav saleId={B} />);
    expect(other.container.innerHTML).toBe("");
  });

  it("lit l'origine dans l'adresse de la fiche : sans `?from=`, la recherche sans critère", () => {
    rememberSearchTrail({ returnTo: "/sales", saleIds: [A, B, C], offset: 0, total: 3 });
    openSale(B, null);
    render(<SaleSearchTrailNav saleId={B} />);
    const nav = screen.getByRole("navigation", { name: "Ventes de votre recherche" });
    expect(
      within(nav)
        .getByRole("link", { name: "Vente suivante de votre recherche" })
        .getAttribute("href"),
    ).toBe(`/sales/${C}`);
  });

  it("n'entre pas dans le HTML du serveur, puis apparaît après l'hydratation sans erreur", async () => {
    rememberPage();
    openSale(B);
    const element = <SaleSearchTrailNav saleId={B} />;
    const html = renderToString(element);
    expect(html).not.toContain("votre recherche");
    expect(html).not.toContain("<nav");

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
    rememberPage(60);
    openSale(C);
    const { container } = render(<SaleSearchTrailNav saleId={C} />);
    const result = await axe(container);
    expect(result.violations.map(({ id, help }) => ({ id, help }))).toEqual([]);
  });
});
