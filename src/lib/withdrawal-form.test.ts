import { describe, expect, it } from "vitest";
import { withdrawalInformationLines } from "./withdrawal-form";

describe("withdrawalInformationLines", () => {
  it("states the 14-day right, the proportional payment and the model form", () => {
    const lines = withdrawalInformationLines({
      publisher: {
        entityName: "Immojudis SAS",
        address: "1 rue de Paris, 75001 Paris",
        contactEmail: "contact@immojudis.test",
      },
      withdrawalUrl: "https://immojudis.com/renoncer-au-contrat",
      orderedOn: "2026-10-09T10:00:00.000Z",
    });
    const text = lines.join("\n");
    expect(text).toContain("14 jours");
    expect(text).toContain("montant proportionnel");
    expect(lines).toContain(
      "Pour vous rétracter, utilisez la fonction « Renoncer au contrat ici » : https://immojudis.com/renoncer-au-contrat. Le lien figure aussi en bas de chaque page du site et dans Mon compte, après connexion. Vous pouvez aussi renvoyer le formulaire ci-dessous par email à contact@immojudis.test.",
    );
    expect(text).not.toContain("mes-droits");
    expect(lines).toContain(
      "Modèle de formulaire de rétractation (à compléter et renvoyer uniquement si vous souhaitez vous rétracter)",
    );
    expect(text).toContain("À l'attention de Immojudis SAS, 1 rue de Paris, 75001 Paris");
    expect(text).toContain("Commandé le : 2026-10-09T10:00:00.000Z");
    expect(text).toContain("Nom du consommateur");
  });

  it("falls back to the legal notice when the publisher is not filled in yet", () => {
    const text = withdrawalInformationLines({
      publisher: { entityName: null, address: null, contactEmail: null },
      withdrawalUrl: "https://immojudis.com/renoncer-au-contrat",
      orderedOn: "x",
    }).join("\n");
    expect(text).toContain("mentions légales");
    expect(text).not.toContain("null");
  });
});
