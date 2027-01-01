import { describe, expect, it } from "vitest";
import { isRequestedAddress } from "./address-point";

const found = (houseNumber: string | null, street: string | null, kind = "housenumber") => ({
  kind,
  houseNumber,
  street,
  city: "Saint-Denis",
});

describe("isRequestedAddress", () => {
  it.each([
    ["1 avenue Carnot, 33150 Cenon", found("1", "Avenue Carnot")],
    ["1, av. Carnot", found("1", "Avenue Carnot")],
    ["1 bis rue de Vaugirard", found("1B", "Rue de Vaugirard")],
    ["1bis, rue de Vaugirard", found("1bis", "Rue de Vaugirard")],
    ["12-14 rue de Rivoli", found("14", "Rue de Rivoli")],
    ["Lot 3, appartement 4, 12 rue de la Paix", found("12", "Rue de la Paix")],
    ["Résidence du Parc 12 rue St Jean", found("12", "Rue Saint-Jean")],
    ["3 rue du 8 Mai 1945", found("3", "Rue du 8 Mai 1945")],
    ["12 Le Bourg", found("12", "Le Bourg")],
    ["12 rue du Moulin 93200 Saint-Denis", found("12", "Rue du Moulin")],
    ["12 rue du Moulin St Denis", found("12", "Rue du Moulin")],
    ["12 rue du Moulin à Saint-Denis", found("12", "Rue du Moulin")],
    ["12 rue du Moulin - bâtiment B", found("12", "Rue du Moulin")],
    ["12 D rue de la Paix", found("12d", "Rue de la Paix")],
    ["12 L, rue de la Paix", found("12L", "Rue de la Paix")],
    ["12 quater rue de la Paix", found("12quater", "Rue de la Paix")],
    ["12 blvd Foch", found("12", "Boulevard Foch")],
    ["12 sq. Foch", found("12", "Square Foch")],
    ["12 r. Foch", found("12", "Rue Foch")],
    ["12 chem. du Moulin", found("12", "Chemin du Moulin")],
    ["12 rue du Gén. Leclerc", found("12", "Rue du Général Leclerc")],
    ["12 rue du Cdt Charcot", found("12", "Rue du Commandant Charcot")],
    ["12 av. du Pdt Wilson", found("12", "Avenue du Président Wilson")],
    ["12 rue du Prof. Calmette", found("12", "Rue du Professeur Calmette")],
    ["12 Gde Rue", found("12", "Grande Rue")],
    ["12 rue du Sacré-Cœur", found("12", "Rue du Sacré Coeur")],
  ])("« %s » est l'adresse trouvée", (address, candidate) => {
    expect(isRequestedAddress(address, candidate)).toBe(true);
  });

  it.each([
    ["rue de Rivoli", found(null, "Rue de Rivoli", "street")],
    ["Lieu-dit La Grenière", found(null, "La Grenière", "locality")],
    ["12 rue de Rivoli", found(null, "Rue de Rivoli", "street")],
    ["rue de Rivoli", found("12", "Rue de Rivoli")],
    ["12 rue de Rivoli", found("14", "Rue de Rivoli")],
    ["12 bis rue de Rivoli", found("12", "Rue de Rivoli")],
    ["12 rue de Rivoli", found("12B", "Rue de Rivoli")],
    ["12 ter rue de Rivoli", found("12B", "Rue de Rivoli")],
    ["12 et 14 rue de Rivoli", found("14", "Rue de Rivoli")],
    ["4 place de l'Hôtel de Ville", found("4", "Rue de l'Hôtel de Ville")],
    ["rue du 8 Mai 1945", found("8", "Rue du 8 Mai 1945")],
    ["12 rue de Rivoli", found("12", null)],
    ["12 rue du Moulin Neuf 33000 Bordeaux", found("12", "Rue du Moulin")],
    ["12 rue Victor Hugo", found("12", "Rue Victor")],
    ["12 D rue de la Paix", found("12", "Rue de la Paix")],
    ["12 L rue de la Paix", found("12", "Rue de la Paix")],
    ["12 quater rue de la Paix", found("12quinquies", "Rue de la Paix")],
    ["Appt 12 rue de la Paix", found("12", "Rue de la Paix")],
    ["Lot 12, rue de la Paix", found("12", "Rue de la Paix")],
  ])("« %s » n'est pas l'adresse trouvée", (address, candidate) => {
    expect(isRequestedAddress(address, candidate)).toBe(false);
  });
});
