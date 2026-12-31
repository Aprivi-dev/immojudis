// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { SaleAutoUnlockNotice } from "./SaleAutoUnlockNotice";

afterEach(cleanup);

describe("bandeau du déblocage automatique", () => {
  it("dit ce qui s'est passé, quand le déblocage est rendu et ce qui est enregistré", () => {
    render(<SaleAutoUnlockNotice />);
    const text = (screen.getByRole("status").textContent ?? "").replace(/\s+/g, " ");
    expect(text).toContain("L’analyse complète de cette vente est ouverte");
    expect(text).toContain(
      "Votre compte gratuit comprend le déblocage d’une vente : il s’est appliqué à celle-ci, la première dont vous ouvrez la fiche.",
    );
    expect(text).toContain(
      "Il vous est rendu si la vente est retirée ou annulée avant d’avoir lieu (conditions générales, article 2).",
    );
    expect(text).toContain("Le déblocage est enregistré sur votre compte (vente et date).");
    expect(
      screen.getByRole("link", { name: "Politique de confidentialité" }).getAttribute("href"),
    ).toBe("/privacy");
  });
});
