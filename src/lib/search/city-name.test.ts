import { describe, expect, it } from "vitest";
import { saleCityName } from "./city-name";

describe("saleCityName", () => {
  it("met en minuscules les petits mots liés par un trait d'union", () => {
    expect(saleCityName("Aix-En-Provence")).toBe("Aix-en-Provence");
    expect(saleCityName("Boulogne-Sur-Mer")).toBe("Boulogne-sur-Mer");
    expect(saleCityName("Bourg-La-Reine")).toBe("Bourg-la-Reine");
    expect(saleCityName("Saint-Pierre-Des-Corps")).toBe("Saint-Pierre-des-Corps");
    expect(saleCityName("Villeneuve-Lès-Avignon")).toBe("Villeneuve-lès-Avignon");
    expect(saleCityName("Mont-De-Marsan")).toBe("Mont-de-Marsan");
    expect(saleCityName("Les Sables-D'Olonne")).toBe("Les Sables-d'Olonne");
    expect(saleCityName("Villeneuve-D’Ascq")).toBe("Villeneuve-d’Ascq");
  });

  it("laisse les noms déjà bien écrits, le premier mot et les noms en capitales", () => {
    for (const city of [
      "Aix-en-Provence",
      "Saint-Étienne",
      "Bourg-en-Bresse",
      "Le Havre",
      "La Rochelle",
      "L'Isle-Adam",
      "Paris 8e Arrondissement",
      "Longny les Villages",
      "AIX-EN-PROVENCE",
      "Clermont-Ferrand",
      "Saint-Denis",
    ]) {
      expect(saleCityName(city)).toBe(city);
    }
  });

  it("donne le nom de la commune d'une vente, ou rien quand elle est vide, faite d'espaces ou d'un tiret", () => {
    expect(saleCityName("  Le   Havre ")).toBe("Le Havre");
    for (const city of [null, undefined, "", "   ", "-", " - "]) {
      expect(saleCityName(city)).toBeNull();
    }
  });
});
