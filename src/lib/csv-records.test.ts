import { describe, expect, it } from "vitest";
import { parseCsvRecords } from "@/lib/csv-records";

describe("parseCsvRecords", () => {
  it("parses quoted CSV values", () => {
    const rows = parseCsvRecords(
      "id_mutation,nature_mutation,adresse_nom_voie,valeur_fonciere\n" +
        '2025-1,Vente,"RUE DE L\'ÉGLISE, PLACE",230000\n',
    );

    expect(rows).toEqual([
      {
        id_mutation: "2025-1",
        nature_mutation: "Vente",
        adresse_nom_voie: "RUE DE L'ÉGLISE, PLACE",
        valeur_fonciere: "230000",
      },
    ]);
  });
});
