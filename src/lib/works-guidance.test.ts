import { describe, expect, it } from "vitest";
import { dpeRentalNote, suggestWorksScenario } from "./works-guidance";

describe("suggestWorksScenario", () => {
  it("reads the published condition before the DPE class", () => {
    expect(suggestWorksScenario("Rafraîchissement à prévoir", "G")?.scenario).toBe(
      "rafraichissement",
    );
    expect(suggestWorksScenario("Appartement à rénover", null)?.scenario).toBe("confort");
    expect(suggestWorksScenario("Maison très dégradée", null)?.scenario).toBe("premium");
    expect(suggestWorksScenario("Bon état général", null)).toEqual({
      scenario: null,
      reason: "Suggéré par l’état décrit (« Bon état général »).",
    });
  });

  it.each([
    "Entièrement rénové en 2022",
    "Maison entièrement rénovée",
    "Rénovation complète réalisée en 2021",
    "Bien ayant fait l’objet d’une rénovation complète",
    "Appartement refait à neuf",
    "Bon état d’entretien",
    "Le bien est en très bon état général d'entretien.",
    "Bon état, aucun travaux à prévoir",
    "Bon état, pas de gros travaux",
    "Bon état, non dégradé",
    "Aucun travaux à prévoir",
  ])("ne suggère aucun travaux pour « %s »", (condition) => {
    expect(suggestWorksScenario(condition, null)).toEqual({
      scenario: null,
      reason: `Suggéré par l’état décrit (« ${condition} »).`,
    });
  });

  it.each([
    ["À rénover", "confort"],
    ["Non rénové", "confort"],
    ["Bien n’ayant jamais été rénové", "confort"],
    ["Doit être entièrement rénové", "confort"],
    ["Devrait être rénové", "confort"],
    ["Nécessite d’être rénové", "confort"],
    ["A besoin d’être rénové", "confort"],
    ["Mérite d’être rafraîchi", "rafraichissement"],
    ["Peut être rénové", "confort"],
    ["Rénovation à prévoir en 2027", "confort"],
    ["Rénovation prévue en 2027", "confort"],
    ["Cuisine rénovée, reste de la maison à rénover", "confort"],
    ["Rénové en 2010, très dégradé depuis", "premium"],
    ["Aucun travaux récent, vétuste", "confort"],
    ["Vétuste et dégradé", "premium"],
    ["Bien sinistré", "premium"],
    ["Mauvais état général", "confort"],
    ["Le bien est en mauvais état", "confort"],
    ["Travaux à prévoir", "confort"],
    ["Défaut d’entretien", "rafraichissement"],
    ["Bon état d’entretien, peintures à prévoir", "rafraichissement"],
  ])("garde la suggestion pour « %s »", (condition, scenario) => {
    expect(suggestWorksScenario(condition, null)?.scenario).toBe(scenario);
  });

  it.each([
    "Cuisine rénovée",
    "Partiellement rénové",
    "En partie rénové",
    "À moitié rénové",
    "Rénové à 50 %",
    "Ni rénové ni entretenu",
    "Ne semblant pas avoir été rénové",
    "Vient d’être rénové",
    "Rénovée en 1985",
    "Rénové dans les années 80",
    "Entièrement rénové en 1985",
    "Rez-de-chaussée rénové, étage non aménagé",
    "Rénové, toiture à changer",
    "Rénové en 2022, prévoir travaux de toiture",
    "Rénové en 2015, électricité à refaire",
    "Rénové, reste la cuisine à faire",
    "Maison rénovée, dépendance en mauvais état",
    "Isolation refaite, DPE amélioré",
    "Travaux de rénovation effectués en 2020",
    "Une rénovation a été effectuée en 2015",
    "Rénovation soignée",
    "Rafraîchissement récent",
    "Pas de gros travaux à prévoir",
    "Pas à rénover",
    "Pas en bon état",
    "Bon état, toiture à changer",
    "Bon état d’entretien, cave humide",
    "Aucune dégradation apparente",
    "Sans dégradation",
    "Ni vétuste ni dégradé",
    "Ni vétuste, ni insalubre",
    "Aucun sinistre déclaré",
    "N’est pas considéré comme insalubre",
  ])("ne conclut pas pour « %s »", (condition) => {
    expect(suggestWorksScenario(condition, null)).toBeNull();
    expect(suggestWorksScenario(condition, "G")?.reason).toContain("classe DPE G");
  });

  it("falls back on a poor DPE class and otherwise suggests nothing", () => {
    expect(suggestWorksScenario(null, "f")?.scenario).toBe("confort");
    expect(suggestWorksScenario(null, "D")).toBeNull();
    expect(suggestWorksScenario("", null)).toBeNull();
  });
});

describe("dpeRentalNote", () => {
  it("follows the loi Climat et résilience calendar", () => {
    expect(dpeRentalNote("G")?.text).toContain("1er janvier 2025");
    expect(dpeRentalNote("F")?.text).toContain("1er janvier 2028");
    expect(dpeRentalNote("E")?.text).toContain("1er janvier 2034");
    expect(dpeRentalNote("D")?.tone).toBe("neutral");
    expect(dpeRentalNote("Z")).toBeNull();
    expect(dpeRentalNote(null)).toBeNull();
  });
});
