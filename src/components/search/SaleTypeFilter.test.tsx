// @vitest-environment jsdom

import { useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SaleTypeFilter as SaleTypeValue } from "@/lib/sale-types";
import { draftToSearch, searchToDraft, emptySearchDraft } from "./search-page-state";

import { buildAlertName } from "@/lib/alert-name";
import { SaleTypeFilter } from "./SaleTypeFilter";

function FilterHarness() {
  const [value, setValue] = useState<SaleTypeValue | "">("");
  return <SaleTypeFilter value={value} onChange={setValue} />;
}

describe("sale type search controls", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllEnvs();
  });
  it("offers the notarial and State sales by default", () => {
    render(<FilterHarness />);
    expect(screen.getByRole("button", { name: "Chez le notaire" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Domaniales" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Au tribunal" })).toBeTruthy();
  });
  it("hides them only when the flag is explicitly set to false", () => {
    vi.stubEnv("NEXT_PUBLIC_NOTARY_STATE_PILOTS_ENABLED", "false");
    render(<FilterHarness />);
    expect(screen.queryByRole("button", { name: "Chez le notaire" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Domaniales" })).toBeNull();
  });
  it("exposes an accessible selection and a working comparison anchor", () => {
    vi.stubEnv("NEXT_PUBLIC_NOTARY_STATE_PILOTS_ENABLED", "true");
    render(<FilterHarness />);
    expect(screen.getByRole("group", { name: "Type de vente" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Chez le notaire" }));
    expect(
      screen.getByRole("button", { name: "Chez le notaire" }).getAttribute("aria-pressed"),
    ).toBe("true");
    expect(screen.getByRole("button", { name: "Toutes" }).getAttribute("aria-pressed")).toBe(
      "false",
    );
    fireEvent.click(screen.getByRole("button", { name: "Toutes" }));
    expect(screen.getByRole("button", { name: "Toutes" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
    expect(screen.queryByRole("button", { name: "En ligne" })).toBeNull();
    expect(screen.getByRole("link", { name: "Quelle différence ?" }).getAttribute("href")).toBe(
      "/ventes-immobilieres-judiciaires#differences",
    );
  });
  it("keeps the comparison link in the compact version, and every control at 44 px", () => {
    render(<SaleTypeFilter compact value="" onChange={() => undefined} />);
    expect(screen.getByRole("link", { name: "Quelle différence ?" }).getAttribute("href")).toBe(
      "/ventes-immobilieres-judiciaires#differences",
    );
    const controls = [
      ...screen.getAllByRole("button"),
      screen.getByRole("link", { name: "Quelle différence ?" }),
    ];
    expect(controls.length).toBeGreaterThan(2);
    for (const control of controls) {
      expect(control.className, control.textContent ?? "").toContain("min-h-11");
    }
  });
  it("preserves the family when editing other filters and includes it in the alert name", () => {
    const search = { saleType: "notary" as const, city: "Bordeaux", page: 3 };
    expect(draftToSearch(searchToDraft(search), search)).toMatchObject({
      saleType: "notary",
      city: "Bordeaux",
    });
    expect(draftToSearch(emptySearchDraft(), search).saleType).toBeUndefined();
    expect(buildAlertName(search)).toContain("Chez le notaire");
  });
});

describe("SaleTypeFilter : rangée de la barre de filtres de /sales", () => {
  afterEach(cleanup);

  it("met les types en pastilles, la pleine étant la sélection, avec le lien « Quelle différence ? »", () => {
    const onChange = vi.fn();
    render(<SaleTypeFilter bar value="tribunal" onChange={onChange} />);
    const group = screen.getByRole("group", { name: "Type de vente" });
    expect(screen.getAllByRole("button").map((pill) => pill.textContent)).toEqual([
      "Toutes",
      "Au tribunal",
      "Chez le notaire",
      "Domaniales",
      "À préciser",
    ]);
    const chosen = screen.getByRole("button", { name: "Au tribunal" });
    expect(chosen.getAttribute("aria-pressed")).toBe("true");
    expect(chosen.className).toContain("bg-brand-navy");
    expect(screen.getByRole("button", { name: "Toutes" }).className).toContain("bg-white");
    // Sur mobile, la rangée défile au lieu de passer à la ligne.
    expect(group.querySelector("div")?.className).toContain("overflow-x-auto");
    expect(screen.getByRole("link", { name: "Quelle différence ?" }).className).toContain(
      "min-h-11",
    );
    fireEvent.click(screen.getByRole("button", { name: "Domaniales" }));
    expect(onChange).toHaveBeenCalledWith("state");
  });

  it("n'affiche aucun nombre d'annonces par type (aucun comptage par type n'est fait)", () => {
    render(<SaleTypeFilter bar value="" onChange={() => undefined} />);
    for (const pill of screen.getAllByRole("button")) expect(pill.textContent).not.toMatch(/\d/);
  });
});
