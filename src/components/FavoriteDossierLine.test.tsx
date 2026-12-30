// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { FavoriteDossierLine } from "./FavoriteDossierLine";

afterEach(cleanup);

describe("FavoriteDossierLine", () => {
  it("affiche un statut et un plafond enregistrés", () => {
    const { container } = render(
      <FavoriteDossierLine
        favorite={{ saleId: "sale-1", personalStatus: "bidding", bidCeilingEur: 185_000 }}
      />,
    );
    expect(container.textContent).toContain("Je prépare mon enchère");
    expect(container.textContent).toMatch(/185\s000\s€/);
  });

  it("n'affiche aucune valeur absente, seulement de quoi la noter", () => {
    const { container } = render(
      <FavoriteDossierLine
        favorite={{ saleId: "sale-1", personalStatus: null, bidCeilingEur: null }}
      />,
    );
    expect(container.textContent).toBe("Noter mon statut sur la fiche");
  });

  it("n'affiche jamais « 0 € » : un plafond nul compte comme absent", () => {
    const { container } = render(
      <FavoriteDossierLine
        favorite={{ saleId: "sale-1", personalStatus: null, bidCeilingEur: 0 }}
      />,
    );
    expect(container.textContent).not.toMatch(/(^|\s)0\s€/);
    expect(container.textContent).not.toContain("Mon plafond");
  });

  it("renvoie vers la fiche avec « Retour à mes ventes » dès que le lien est approché", () => {
    render(
      <FavoriteDossierLine
        favorite={{ saleId: "sale-1", personalStatus: null, bidCeilingEur: 185_000 }}
      />,
    );
    const link = screen.getByRole("link", { name: "Modifier sur la fiche" });
    expect(link.getAttribute("href")).toBe("/sales/sale-1");
    fireEvent.pointerEnter(link);
    expect(link.getAttribute("href")).toBe("/sales/sale-1?from=%2Ffavoris");
  });
});
