import { describe, expect, it } from "vitest";
import { currentItem, isCurrentPath, SITE_SECTIONS, sectionPaths } from "@/lib/navigation";

/** Rubrique de l'en-tête marquée comme courante sur `pathname` (`SectionNav`). */
function currentSection(pathname: string | null): string | undefined {
  return currentItem(pathname, SITE_SECTIONS, sectionPaths)?.label;
}

describe("isCurrentPath (page marquée comme courante)", () => {
  it("marque l'entrée sur sa page et sur ses sous-pages", () => {
    expect(isCurrentPath("/sales", "/sales")).toBe(true);
    expect(isCurrentPath("/sales/abc", "/sales")).toBe(true);
    expect(isCurrentPath("/tribunaux/tribunal-judiciaire-bobigny", "/tribunaux")).toBe(true);
    expect(isCurrentPath("/salesx", "/sales")).toBe(false);
    expect(isCurrentPath(null, "/sales")).toBe(false);
  });
});

describe("rubrique de l'en-tête marquée comme courante", () => {
  it("marque « Chercher » sur les ventes, les pages par département, les tribunaux et les audiences", () => {
    for (const pathname of [
      "/sales",
      "/sales/abc",
      "/ventes-encheres-immobilieres",
      "/ventes-encheres-immobilieres/gironde",
      "/tribunaux/tribunal-judiciaire-bobigny",
      "/audiences-a-venir",
    ]) {
      expect(currentSection(pathname), pathname).toBe("Chercher");
    }
  });

  it("marque « Préparer une enchère » sur ses guides, l'annuaire des avocats et les ressources", () => {
    for (const pathname of [
      "/preparer-une-enchere",
      "/ressources/lire-le-cahier-des-conditions-de-vente",
      "/avocats",
      "/simulateur-frais-encheres",
      "/comment-ca-marche",
    ]) {
      expect(currentSection(pathname), pathname).toBe("Préparer une enchère");
    }
  });

  it("marque « Marché » sur l'observatoire et les méthodes, « Offres » sur les offres", () => {
    expect(currentSection("/observatoire-encheres-immobilieres")).toBe("Marché");
    expect(currentSection("/methode-pepites")).toBe("Marché");
    expect(currentSection("/offres")).toBe("Offres");
  });

  it("ne marque aucune rubrique hors de leurs pages", () => {
    for (const pathname of ["/", "/a-propos", "/compte", "/legal", null]) {
      expect(currentSection(pathname), String(pathname)).toBeUndefined();
    }
  });
});
