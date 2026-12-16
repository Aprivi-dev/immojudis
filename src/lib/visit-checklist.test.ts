import { describe, expect, it } from "vitest";
import { EXAMPLE_SALE } from "@/lib/example-sale";
import type { AuctionSale } from "@/lib/types";
import { VISIT_CHECK_KEYS } from "./visit-checks";
import { WORKS_BREAKDOWN_KINDS } from "./works-breakdown";
import {
  visitChecklist,
  visitWorksMessage,
  visitWorksPostName,
  type VisitChecklist,
} from "./visit-checklist";

const NOW = new Date("2099-10-01T10:00:00+02:00");

/** Une vente au tribunal à venir, avec une visite publiée. */
const upcoming = (values: Partial<AuctionSale> = {}): AuctionSale => ({
  ...EXAMPLE_SALE,
  status: "upcoming",
  sale_date: "2099-11-19T09:30:00+01:00",
  visit_dates: ["Le 3 novembre 2099 de 10 h à 11 h"],
  ...values,
});

/** Une vente d'un autre lieu, sans la procédure de l'exemple (qui est celle d'un tribunal). */
const elsewhere = (venue: AuctionSale["sale_venue_type"], values: Partial<AuctionSale> = {}) =>
  upcoming({ sale_venue_type: venue, sale_procedure: null, source_blocks: null, ...values });

function build(sale: AuctionSale, options: Partial<Parameters<typeof visitChecklist>[0]> = {}) {
  return visitChecklist({
    sale,
    ceilingTerm: "enchère plafond",
    typeToConfirm: false,
    now: NOW,
    ...options,
  });
}

function rubric(checklist: VisitChecklist | null, id: string) {
  const found = checklist?.rubrics.find((item) => item.id === id);
  if (!found) throw new Error(`rubrique ${id} absente`);
  return found;
}

const texts = (checklist: VisitChecklist | null, id: string) =>
  rubric(checklist, id).lines.map((line) => line.text);

describe("visitChecklist", () => {
  it("range les cinq rubriques dans l'ordre de la visite", () => {
    expect(build(upcoming())?.rubrics.map((item) => item.title)).toEqual([
      "Avant d’y aller",
      "Sur place : le bien",
      "Sur place : l’immeuble et les abords",
      "Occupation",
      "Après la visite",
    ]);
  });

  it("au tribunal : le cahier des conditions de vente et le pied sur l'avocat", () => {
    const checklist = build(upcoming());
    expect(rubric(checklist, "avant").lines[1]).toEqual({
      text: "Relire le cahier des conditions de vente, en particulier le procès-verbal de description, et les diagnostics.",
      target: "pieces",
    });
    expect(checklist?.footer).toBe(
      "Seul un avocat peut vous conseiller sur l’occupation du bien et les droits qui s’y attachent.",
    );
  });

  it.each(["notary", "state"] as const)("hors tribunal (%s) : le cahier des charges", (venue) => {
    const checklist = build(elsewhere(venue));
    expect(rubric(checklist, "avant").lines[1]).toEqual({
      text: "Relire le cahier des charges et les diagnostics.",
      target: "pieces",
    });
    expect(checklist?.footer).toBe(
      "Pour savoir ce que l’occupation du bien change pour vous, interrogez un avocat ou un notaire.",
    );
  });

  it.each(["unknown", "online"] as const)(
    "type de vente inconnu (%s) : les documents de la vente",
    (venue) => {
      const checklist = build(elsewhere(venue));
      expect(rubric(checklist, "avant").lines[1]).toEqual({
        text: "Relire les documents de la vente et les diagnostics.",
        target: "pieces",
      });
      expect(checklist?.footer).toBe(
        "Pour savoir ce que l’occupation du bien change pour vous, interrogez un avocat ou un notaire.",
      );
    },
  );

  it("un bien bâti : toutes les lignes du bien", () => {
    const lines = texts(build(upcoming()), "bien");
    expect(lines).toHaveLength(10);
    expect(lines[0]).toMatch(/^Nombre de pièces et surfaces, à comparer/);
    expect(lines).toContain("Électricité : tableau, prises, compteur.");
    expect(lines.at(-1)).toBe("Sols et murs.");
  });

  it.each(["land", "Terrain à bâtir"])(
    "un terrain (%s) : seule la ligne des surfaces reste",
    (type) => {
      const checklist = build(upcoming({ property_type: type }));
      expect(texts(checklist, "bien")).toEqual([
        "Nombre de pièces et surfaces, à comparer aux documents de la vente (procès-verbal de description s’il y en a un, diagnostics), et pas seulement à l’annonce.",
      ]);
      // Les autres rubriques ne changent pas.
      expect(texts(checklist, "abords")).toHaveLength(3);
    },
  );

  it("un type terrain à confirmer (relecture ou titre contradictoire) : rien n'est masqué", () => {
    // `propertyTypeToConfirm` (listing-evidence.test.ts) dit quand le type est à confirmer.
    expect(
      texts(build(upcoming({ property_type: "land" }), { typeToConfirm: true }), "bien"),
    ).toHaveLength(10);
  });

  it("avec un plafond : la ligne de mise à jour, au nom du plafond de la fiche", () => {
    expect(rubric(build(upcoming()), "apres").lines).toEqual([
      { text: "Faire chiffrer les travaux par un professionnel si le bien est à rénover." },
      { text: "Reporter vos montants dans « Détail de vos travaux ».", target: "works" },
      { text: "Mettre à jour votre enchère plafond.", target: "ceiling" },
    ]);
    expect(texts(build(upcoming(), { ceilingTerm: "offre plafond" }), "apres")).toContain(
      "Mettre à jour votre offre plafond.",
    );
  });

  it("sans plafond : pas de ligne de mise à jour", () => {
    const lines = texts(build(upcoming(), { ceilingTerm: null }), "apres");
    expect(lines).toHaveLength(2);
    expect(lines.join(" ")).not.toMatch(/plafond/);
  });

  it("une visite publiée : son créneau, lié aux rendez-vous", () => {
    expect(build(upcoming())?.date).toEqual({
      text: "Prochaine visite publiée : Le 3 novembre 2099 de 10 h à 11 h",
      target: "visit",
    });
  });

  it("sans visite publiée : la date est à demander, sans lien", () => {
    expect(build(upcoming({ visit_dates: null, source_blocks: null }))?.date).toEqual({
      text: "Aucune date de visite publiée : demandez-la à l’organisateur de la vente.",
    });
  });

  // Des visites publiées, que `#rendez-vous` montre, mais aucune annonçable comme prochaine : la
  // liste ne dit pas qu'il n'y en a aucune.
  const toConfirm = {
    text: "Créneau de visite à confirmer auprès de l’organisateur de la vente.",
    target: "visit",
  };

  it("visites publiées toutes passées : le créneau est à confirmer", () => {
    expect(build(upcoming({ visit_dates: ["Le 3 septembre 2099 de 10 h à 11 h"] }))?.date).toEqual(
      toConfirm,
    );
  });

  it("date en cours de vérification : aucun créneau, même publié, et il est à confirmer", () => {
    expect(build(upcoming(), { dateBlocked: true })?.date).toEqual(toConfirm);
  });

  it("visite publiée sans jour lisible : le créneau est à confirmer", () => {
    expect(
      build(upcoming({ visit_dates: ["Mardi de 10 h à 11 h, sur rendez-vous"] }))?.date,
    ).toEqual(toConfirm);
  });

  it.each(["Pas de visite le 3 novembre 2099", "Visite annulée le 3 novembre 2099"])(
    "visite publiée niée ou annulée (« %s ») : le créneau est à confirmer",
    (text) => {
      expect(build(upcoming({ visit_dates: [text] }))?.date).toEqual(toConfirm);
    },
  );

  it.each([
    ["passée", { status: "past" }],
    ["passée (date échue)", { sale_date: "2099-09-01T09:30:00+02:00" }],
    ["reportée", { status: "postponed" }],
    ["annulée", { status: "cancelled" }],
  ] as const)("rien pour une vente %s", (_label, values) => {
    expect(build(upcoming(values as Partial<AuctionSale>))).toBeNull();
  });

  it("un bien bâti : chaque constat porte son poste du détail des travaux, la surface aucun", () => {
    expect(
      rubric(build(upcoming()), "bien").lines.map((line) => [line.text, line.works ?? null]),
    ).toEqual([
      [expect.stringMatching(/^Nombre de pièces et surfaces/), null],
      [
        "Humidité et infiltrations : murs, plafonds, bas des fenêtres.",
        { kind: "autre", label: "Humidité" },
      ],
      ["Fissures : murs, plafonds, façade.", { kind: "autre", label: "Fissures" }],
      ["Électricité : tableau, prises, compteur.", { kind: "electricite", label: "" }],
      ["Plomberie et eau chaude.", { kind: "plomberie", label: "" }],
      ["Chauffage et ventilation.", { kind: "chauffage", label: "" }],
      ["Fenêtres et portes.", { kind: "menuiseries", label: "" }],
      ["Toiture et façade, quand elles sont visibles.", { kind: "toiture", label: "" }],
      ["Cuisine et salle de bains.", { kind: "cuisine", label: "" }],
      ["Sols et murs.", { kind: "sols", label: "" }],
    ]);
  });

  it("une réponse « Vu » / « Pas pu voir » : les lignes du bien et les deux premières des abords", () => {
    const checklist = build(upcoming());
    const checks = checklist?.rubrics.flatMap((item) =>
      item.lines.filter((line) => line.check).map((line) => [item.id, line.check]),
    );
    // Chaque clé sur une seule ligne, dans l'ordre de la liste ; ni occupation, ni avant, ni après, ni
    // « Noter ce que vous n'avez pas pu voir ».
    expect(checks?.map(([, check]) => check)).toEqual([...VISIT_CHECK_KEYS]);
    expect(checks?.filter(([id]) => id === "bien")).toHaveLength(10);
    expect(rubric(checklist, "abords").lines.map((line) => line.check ?? null)).toEqual([
      "parties_communes",
      "bruit_acces",
      null,
    ]);
    expect(checklist?.date.check).toBeUndefined();
  });

  it("un terrain : seule la ligne des surfaces garde sa réponse dans le bien", () => {
    expect(
      rubric(build(upcoming({ property_type: "land" })), "bien").lines.map((line) => line.check),
    ).toEqual(["surfaces"]);
  });

  it("un terrain : aucune ligne ne porte de poste, et aucune autre rubrique n'en porte", () => {
    const land = build(upcoming({ property_type: "land" }));
    expect(land?.rubrics.flatMap((item) => item.lines).filter((line) => line.works)).toEqual([]);
    expect(
      build(upcoming())
        ?.rubrics.filter((item) => item.lines.some((line) => line.works))
        .map((item) => item.id),
    ).toEqual(["bien"]);
  });
});

describe("retour de « Ajouter au détail des travaux »", () => {
  const humidity = { kind: "autre", label: "Humidité" } as const;
  const electricity = { kind: "electricite", label: "" } as const;

  it("nomme le poste comme le détail des travaux : le type, puis la précision", () => {
    expect(visitWorksPostName(electricity)).toBe("Électricité");
    expect(visitWorksPostName({ kind: "salle_de_bains", label: "" })).toBe(
      WORKS_BREAKDOWN_KINDS.find((kind) => kind.key === "salle_de_bains")?.label,
    );
    expect(visitWorksPostName(humidity)).toBe("Autre (Humidité)");
  });

  it("dit l'ajout, le poste déjà là et la limite, sans prix ni mot interdit", () => {
    expect(visitWorksMessage("added", electricity)).toBe(
      "Poste « Électricité » ajouté au détail des travaux, sur cet appareil. Saisissez quantité et coût : Immojudis ne propose aucun prix.",
    );
    expect(visitWorksMessage("present", humidity)).toBe(
      "Le poste « Autre (Humidité) » est déjà dans le détail des travaux.",
    );
    expect(visitWorksMessage("full", electricity)).toBe(
      "Le détail des travaux est complet (30 postes).",
    );
    for (const outcome of ["added", "present", "full"] as const) {
      expect(visitWorksMessage(outcome, humidity)).not.toMatch(
        /conseil|recommand|garanti|décote|bonne affaire|consignation|€|\d+ ?euros/i,
      );
    }
  });
});
