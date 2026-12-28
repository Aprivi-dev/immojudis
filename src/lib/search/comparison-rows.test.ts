import { describe, expect, it } from "vitest";
import {
  comparisonGroups,
  onlyDifferences,
  type ComparisonFacts,
  type ComparisonViewer,
  type FactRead,
} from "./comparison-rows";
import type { SelectedSale } from "./sale-comparison";

const ACCOUNT: ComparisonViewer = {
  kind: "account",
  readVisits: null,
  readCeiling: async () => null,
};
const VISITOR: ComparisonViewer = { kind: "visitor" };
const SHARED: ComparisonViewer = { kind: "shared" };

function sale(id: string, overrides: Partial<SelectedSale> = {}): SelectedSale {
  return {
    id,
    city: "Lyon",
    department: "69",
    propertyType: "apartment",
    venueType: "tribunal",
    saleDate: "2027-01-06T13:00:00.000Z",
    startingPriceEur: 90_000,
    surfaceM2: 48,
    surfaceKind: "habitable",
    occupancy: "vacant",
    rooms: 2,
    bedrooms: 1,
    bathrooms: 1,
    pointsToVerify: [],
    partialRights: false,
    ...overrides,
  };
}

const ready = <T>(data: T): FactRead<T> => ({ data, isError: false });
const failed = { data: undefined, isError: true };

/** Mêmes faits pour chaque vente, sauf ceux que le test remplace. */
function facts(count: number, overrides: Partial<ComparisonFacts> = {}): ComparisonFacts {
  const each = <T>(data: T) => Array.from({ length: count }, () => ready(data));
  return {
    details: each({ hasVisitDates: true, documentCount: 4 }),
    bands: each("under" as const),
    visits: each(["2 janvier 2027 à 14 h 00"]),
    ceilings: each(null),
    pepiteIds: ready(new Set<string>()),
    ...overrides,
  };
}

/** Texte des cases d'une ligne ; les lignes secondaires suivent après « | ». Insécables ramenées à des espaces. */
function cells(
  label: string,
  sales: SelectedSale[],
  read = facts(sales.length),
  viewer: ComparisonViewer = ACCOUNT,
): string[] | undefined {
  return comparisonGroups(sales, read, viewer)
    .flatMap(({ rows }) => rows)
    .find((row) => row.label === label)
    ?.cells.map(({ text, detail, crossReference }) =>
      [text, detail, crossReference].filter(Boolean).join(" | ").replace(/\s/g, " "),
    );
}

describe("lignes du comparateur", () => {
  it("vont du prix aux caractéristiques, repliées", () => {
    const read = facts(1, { pepiteIds: ready(new Set(["a"])) });
    const groups = comparisonGroups([sale("a")], read, ACCOUNT);
    expect(
      groups.map(({ title, folded, rows }) => [title, folded, rows.map((r) => r.label)]),
    ).toEqual([
      [
        "Prix",
        undefined,
        ["Mise à prix", "Mise à prix / m²", "Mon enchère plafond", "Repère du marché", "Pépite"],
      ],
      ["Calendrier", undefined, ["Date de vente", "Visite"]],
      ["À vérifier", undefined, ["Occupation", "Points à vérifier", "Documents publiés"]],
      [
        "Caractéristiques",
        true,
        ["Type de vente", "Département", "Surface", "Pièces", "Chambres", "Salles de bains"],
      ],
    ]);
  });

  it("dit la mise à prix et son prix au m², ou pourquoi ils manquent", () => {
    const sales = [sale("a"), sale("b", { startingPriceEur: 0 }), sale("c", { surfaceM2: null })];
    expect(cells("Mise à prix", sales)).toEqual(["90 000 €", "Prix non communiqué", "90 000 €"]);
    expect(cells("Mise à prix / m²", sales)).toEqual([
      "1 875 €/m²",
      "Non calculable",
      "Surface non renseignée",
    ]);
    expect(cells("Surface", [sale("a"), sale("b", { surfaceKind: null })])).toEqual([
      "48 m² (habitable)",
      "48 m² (nature à préciser)",
    ]);
  });

  it("n'a pas de prix au m² pour un droit partiel, dit par la vente ou par le repère du marché", () => {
    const sales = [sale("a", { partialRights: true }), sale("b"), sale("c")];
    const bands = [ready("occupied"), ready("partial_rights"), ready("under")];
    expect(cells("Mise à prix / m²", sales, facts(3, { bands }))).toEqual([
      "Non calculable",
      "Non calculable",
      "1 875 €/m²",
    ]);
  });

  it("sans mention connue, attend le repère du marché avant de donner le prix au m²", () => {
    const loading = { data: undefined, isError: false };
    const perM2 = (sales: SelectedSale[], band: FactRead<string | null>) =>
      cells("Mise à prix / m²", sales, facts(sales.length, { bands: sales.map(() => band) }));
    const sales = [
      sale("a", { partialRights: undefined }),
      sale("b"),
      sale("c", { partialRights: true }),
      sale("d", { surfaceM2: null }),
    ];
    const known = ["1 875 €/m²", "Non calculable", "Surface non renseignée"];
    expect(perM2(sales, loading)).toEqual(["Chargement…", ...known]);
    expect(perM2(sales, failed)).toEqual(["Non disponible", ...known]);
    expect(perM2(sales, ready(null))).toEqual(["1 875 €/m²", ...known]);
  });

  it("compare l'enchère plafond enregistrée à la mise à prix", () => {
    const read = facts(4, {
      ceilings: [ready(125_000), ready(80_000), ready(90_000), ready(null)],
    });
    expect(
      cells("Mon enchère plafond", [sale("a"), sale("b"), sale("c"), sale("d")], read),
    ).toEqual([
      "125 000 € | 35 000 € au-dessus de la mise à prix",
      "80 000 € | 10 000 € sous la mise à prix",
      "90 000 € | Égale à la mise à prix",
      "Non enregistrée",
    ]);
  });

  it("n'a pas de ligne d'enchère plafond pour un visiteur ni dans un lien partagé", () => {
    const read = facts(1, { ceilings: [ready(125_000)] });
    for (const viewer of [VISITOR, SHARED]) {
      expect(cells("Mon enchère plafond", [sale("a")], read, viewer)).toBeUndefined();
      expect(JSON.stringify(comparisonGroups([sale("a")], read, viewer))).not.toMatch(
        /125|plafond/,
      );
    }
  });

  it.each([
    ["under", "Sous la fourchette des ventes comparables"],
    ["near", "Dans la fourchette des ventes comparables"],
    ["above", "Au-dessus de la fourchette des ventes comparables"],
    ["occupied", "Non situé : bien occupé"],
    ["occupancy_unknown", "Non situé : occupation non précisée"],
    ["partial_rights", "Non situé : nue-propriété, usufruit ou quote-part"],
    ["insufficient_surface", "Non situé : surface inconnue"],
    ["insufficient_type", "Non situé : type de bien non pris en charge"],
    ["insufficient", "Non situé : pas assez de ventes comparables"],
    [null, "Non situé"],
    ["-38 %", "Non situé"],
  ] as const)("situe la mise à prix (%s), sans chiffre", (band, text) => {
    expect(cells("Repère du marché", [sale("a")], facts(1, { bands: [ready(band)] }))).toEqual([
      text,
    ]);
  });

  it("ne montre la ligne « Pépite » que si une vente est concernée", () => {
    const sales = [sale("A"), sale("B")];
    expect(cells("Pépite", sales)).toBeUndefined();
    expect(cells("Pépite", sales, facts(2, { pepiteIds: ready(new Set(["a"])) }))).toEqual([
      "Pépite",
      "Pas de repère",
    ]);
    expect(cells("Pépite", sales, facts(2, { pepiteIds: failed }))).toEqual([
      "Non disponible",
      "Non disponible",
    ]);
  });

  it("rapproche deux ventes du même jour, jamais une clôture ni une vente reportée", () => {
    const sameDay = "6 janvier 2027 | Même jour que";
    expect(
      cells("Date de vente", [
        sale("a"),
        sale("b", { saleDate: "2027-01-06T08:00:00.000Z" }),
        sale("c", { closesAt: "2027-01-06T17:00:00.000Z" }),
      ]),
    ).toEqual([`${sameDay} le bien 2`, `${sameDay} le bien 1`, "Clôture le 6 janvier 2027"]);
    expect(cells("Date de vente", [sale("a"), sale("b"), sale("c")])?.[0]).toBe(
      `${sameDay} les biens 2 et 3`,
    );
    expect(
      cells("Date de vente", [
        sale("a"),
        sale("b", { postponed: true }),
        sale("c", { saleDate: null }),
      ]),
    ).toEqual(["6 janvier 2027", "Reportée : nouvelle date à confirmer", "Date à confirmer"]);
    expect(
      cells("Date de vente", [
        sale("a", { postponed: true, postponedNewDate: "2099-03-12T08:30:00.000Z" }),
        sale("b", { postponed: true, postponedNewDate: "2026-01-12T08:30:00.000Z" }),
      ]),
    ).toEqual(["Reportée au 12 mars 2099", "Reportée : nouvelle date à confirmer"]);
    const offers = { postponed: true, postponedNewDate: "2026-01-12T08:30:00.000Z" };
    expect(
      cells("Date de vente", [
        sale("a", { ...offers, closesAt: "2099-03-20T11:00:00.000Z" }),
        sale("b", { ...offers, closesAt: "2026-01-20T11:00:00.000Z" }),
      ]),
    ).toEqual(["Reportée : clôture le 20 mars 2099", "Reportée : nouvelle date à confirmer"]);
  });

  it("ne donne les créneaux de visite et l'occupation qu'à qui y a droit", () => {
    const sales = [sale("a")];
    expect(cells("Visite", sales)).toEqual(["2 janvier 2027 à 14 h 00"]);
    expect(cells("Visite", sales, facts(1, { visits: [ready([])] }))).toEqual(["Non communiquée"]);
    expect(cells("Occupation", sales)).toEqual(["Libre"]);
    expect(cells("Occupation", [sale("a", { occupancy: null })])).toEqual(["Non renseignée"]);

    for (const viewer of [VISITOR, SHARED]) {
      expect(cells("Visite", sales, facts(1), viewer)).toEqual([
        "Annoncée : dates avec un compte gratuit",
      ]);
    }
    // Aucune date structurée : la visite peut n'être que dans le texte de l'annonce.
    const noDates = facts(1, { details: [ready({ hasVisitDates: false, documentCount: 4 })] });
    for (const viewer of [VISITOR, SHARED]) {
      expect(cells("Visite", sales, noDates, viewer)).toEqual(["Voir la fiche"]);
    }
    expect(cells("Occupation", sales, facts(1), VISITOR)).toEqual(["Avec un compte gratuit"]);
    expect(cells("Occupation", sales, facts(1), SHARED)).toEqual(["Libre"]);
  });

  it("compte les points à vérifier et les documents publiés", () => {
    const sales = [
      sale("a", { pointsToVerify: ["surface", "occupancy"] }),
      sale("b"),
      sale("c", { pointsToVerify: undefined }),
    ];
    const read = facts(3, {
      details: [4, 1, 0].map((documentCount) => ready({ hasVisitDates: false, documentCount })),
    });
    expect(cells("Points à vérifier", sales, read)).toEqual([
      "2 : surface, occupation",
      "Aucun signalé",
      "Voir la fiche",
    ]);
    expect(cells("Documents publiés", sales, read)).toEqual(["4 documents", "1 document", "Aucun"]);
  });

  it("ne dit « Aucun signalé » que si tout est évalué et si le tableau ne montre aucun manque", () => {
    const see = ["Voir la fiche"];
    for (const missing of [
      { surfaceM2: null },
      { occupancy: null },
      { saleDate: null },
      { postponed: true },
      { pointsToVerify: undefined },
    ]) {
      expect(cells("Points à vérifier", [sale("a", missing)]), JSON.stringify(missing)).toEqual(
        see,
      );
    }
    // L'occupation n'est pas évaluée pour un visiteur.
    expect(cells("Points à vérifier", [sale("a")], facts(1), VISITOR)).toEqual(see);
  });

  it("ne dit pas à un visiteur qu'un bien est occupé, mais le dit au compte et au lien partagé", () => {
    const read = facts(1, { bands: [ready("occupied")] });
    expect(cells("Repère du marché", [sale("a")], read, VISITOR)).toEqual([
      "Non situé : voir la fiche",
    ]);
    for (const viewer of [ACCOUNT, SHARED]) {
      expect(cells("Repère du marché", [sale("a")], read, viewer)).toEqual([
        "Non situé : bien occupé",
      ]);
    }
  });

  it("ne mesure pas l'écart entre un plafond lu aujourd'hui et la mise à prix d'une sauvegarde", () => {
    const read = facts(2, { ceilings: [ready(125_000), ready(125_000)] });
    const sales = [
      sale("a", { savedAt: "2026-12-01T10:00:00.000Z" }),
      sale("b", { savedAt: null }),
    ];
    expect(cells("Mon enchère plafond", sales, read)).toEqual(["125 000 €", "125 000 €"]);
  });

  it("dit « À confirmer » pour une valeur retenue et pour ce qui s'en déduit", () => {
    const held = sale("a", {
      startingPriceEur: null,
      saleDate: null,
      occupancy: null,
      withheld: ["price", "date", "occupancy"],
    });
    const read = facts(1, { ceilings: [ready(125_000)] });
    for (const label of [
      "Mise à prix",
      "Mise à prix / m²",
      "Repère du marché",
      "Date de vente",
      "Visite",
      "Occupation",
    ]) {
      expect(cells(label, [held], read), label).toEqual(["À confirmer"]);
    }
    expect(cells("Mon enchère plafond", [held], read)).toEqual(["125 000 €"]);
    expect(cells("Surface", [held], read)).toEqual(["48 m² (habitable)"]);
  });

  it("limite une panne aux seules cases de sa lecture", () => {
    const sales = [sale("a"), sale("b")];
    const healthy = comparisonGroups(sales, facts(2), ACCOUNT).flatMap(({ rows }) => rows);
    for (const [key, label] of [
      ["details", "Documents publiés"],
      ["bands", "Repère du marché"],
      ["visits", "Visite"],
      ["ceilings", "Mon enchère plafond"],
    ] as const) {
      const read = facts(2);
      read[key][0] = failed;
      const broken = comparisonGroups(sales, read, ACCOUNT).flatMap(({ rows }) => rows);
      const changed = broken.flatMap((row, r) =>
        row.cells.flatMap((cell, c) =>
          cell.text === healthy[r].cells[c].text ? [] : [[row.label, c, cell.text]],
        ),
      );
      expect(changed, key).toEqual([[label, 0, "Non disponible"]]);
    }
  });
});

describe("« Seulement les différences »", () => {
  const labels = (
    sales: SelectedSale[],
    read = facts(sales.length),
    viewer: ComparisonViewer = ACCOUNT,
  ) => {
    const { groups, hiddenRows } = onlyDifferences(comparisonGroups(sales, read, viewer));
    return {
      shown: groups.map(({ title, rows }) => [title, rows.map((r) => r.label)]),
      hiddenRows,
    };
  };

  it("garde les textes différents, une donnée absente face à une donnée connue comprise", () => {
    expect(
      labels([
        sale("a"),
        sale("b", { occupancy: null, bedrooms: null, pointsToVerify: ["occupancy"] }),
      ]),
    ).toEqual({
      shown: [
        ["À vérifier", ["Occupation", "Points à vérifier"]],
        ["Caractéristiques", ["Chambres"]],
      ],
      hiddenRows: 12,
    });
  });

  it("ne garde rien quand tout est identique, renvois entre colonnes compris", () => {
    expect(labels([sale("a"), sale("b"), sale("c")]).shown).toEqual([]);
  });

  it("ne dit jamais identiques des valeurs masquées à un visiteur ou retenues", () => {
    // Un bien libre, un bien occupé : l'aperçu d'un visiteur ne porte ni l'un ni l'autre.
    const sales = [sale("a", { occupancy: null }), sale("b", { occupancy: null })];
    expect(labels(sales, facts(2), VISITOR).shown).toEqual([
      ["Calendrier", ["Visite"]],
      ["À vérifier", ["Occupation", "Points à vérifier"]],
    ]);
    const held = { surfaceM2: null, withheld: ["surface" as const], pointsToVerify: undefined };
    expect(labels([sale("a", held), sale("b", held)]).shown).toEqual([
      ["Prix", ["Mise à prix / m²", "Repère du marché"]],
      ["À vérifier", ["Points à vérifier"]],
      ["Caractéristiques", ["Surface"]],
    ]);
    // Absente des deux annonces, une donnée est bien la même.
    const absent = { bedrooms: null, saleDate: null, pointsToVerify: ["date" as const] };
    expect(labels([sale("a", absent), sale("b", absent)]).shown).toEqual([]);
  });

  it("ne dit pas identiques des lectures en panne ou en attente", () => {
    const pending = { data: undefined, isError: false };
    const read = facts(2, { bands: [failed, failed], visits: [pending, pending] });
    expect(labels([sale("a"), sale("b")], read).shown).toEqual([
      ["Prix", ["Repère du marché"]],
      ["Calendrier", ["Visite"]],
    ]);
  });
});
