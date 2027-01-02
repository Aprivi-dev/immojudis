import { describe, expect, it } from "vitest";
import { EXAMPLE_SALE } from "@/lib/example-sale";
import { buildRenovationAnalysis } from "@/lib/renovation-analysis";
import type { AuctionSale } from "@/lib/types";

describe("renovation analysis", () => {
  it("does not treat repeated source fields as independent condition confirmation", () => {
    const text = "Appartement en bon état général.";
    const analysis = buildRenovationAnalysis({
      sale: {
        ...EXAMPLE_SALE,
        description: text,
        source_description: text,
        source_blocks: { etat: text },
        source_blocks_by_source: { licitor: { etat: text } },
        risks: [],
        documents_rich: [],
        risk_notes: null,
      },
      surfaceM2: 21,
    });
    expect(analysis.status).toBe("good");
    expect(analysis.confidence).toBe("medium");
    expect(analysis.confidenceLabel).toBe("Indice travaux repéré, à confirmer");
  });
  it("detects a light refresh from structured source data and estimates a budget range", () => {
    const analysis = buildRenovationAnalysis({
      sale: {
        ...EXAMPLE_SALE,
        source_blocks: {
          etat: "Rafraîchissement à prévoir",
        },
        risks: [],
      },
      surfaceM2: 42.6,
    });

    expect(analysis).toMatchObject({
      available: true,
      status: "light_refresh",
      priority: "medium",
      budgetLevel: "light",
      budgetRange: {
        lowEur: 6390,
        highEur: 14910,
        lowPerM2: 150,
        highPerM2: 350,
      },
    });
    expect(analysis.nextActions).toEqual(
      expect.arrayContaining(["Reporter l'enveloppe travaux dans le calcul d’enchère plafond."]),
    );
  });

  it("keeps heavy works as a high-priority bidding risk", () => {
    const analysis = buildRenovationAnalysis({
      sale: {
        ...EXAMPLE_SALE,
        source_blocks: null,
        risks: [
          {
            risk_type: "physical",
            risk_label: "travaux",
            severity: 5,
            evidence:
              "Toiture à refaire, structure à reprendre et humidité importante relevées dans le PV.",
          },
        ],
      },
      surfaceM2: 80,
    });

    expect(analysis).toMatchObject({
      available: true,
      status: "heavy_works",
      priority: "high",
      budgetLevel: "heavy",
      budgetRange: {
        lowEur: 64000,
        highEur: 120000,
      },
    });
    expect(analysis.decisionImpact).toContain("devis");
  });

  it("recognizes favorable condition signals without forcing a works alert", () => {
    const analysis = buildRenovationAnalysis({
      sale: {
        ...EXAMPLE_SALE,
        description: "Appartement rénové, en bon état, sans travaux à prévoir.",
        source_description: null,
        llm_display_description: null,
        about_description: null,
        investment_summary: null,
        risk_notes: null,
        source_blocks: null,
        source_blocks_by_source: null,
        score_factors: [],
        documents_rich: [],
        risks: [],
      },
      surfaceM2: 50,
    });

    expect(analysis).toMatchObject({
      available: true,
      status: "good",
      priority: "low",
      budgetLevel: "none",
      budgetRange: {
        lowEur: 0,
        highEur: 6000,
      },
    });
    expect(analysis.nextActions).toEqual(
      expect.arrayContaining([
        "Conserver une marge de sécurité pour les défauts non visibles ou non documentés.",
      ]),
    );
  });

  it("keeps missing works data explicit when no reliable signal is available", () => {
    const analysis = buildRenovationAnalysis({
      sale: {
        ...EXAMPLE_SALE,
        description: "Appartement T2 avec balcon.",
        source_description: null,
        llm_display_description: null,
        about_description: null,
        investment_summary: null,
        risk_notes: null,
        source_blocks: null,
        source_blocks_by_source: null,
        score_factors: [],
        documents_rich: [],
        risks: [],
      },
      surfaceM2: 42,
    });

    expect(analysis).toMatchObject({
      available: false,
      status: "unknown",
      priority: "unknown",
      budgetRange: null,
      confidenceLabel: "Aucun indice travaux exploitable",
    });
    expect(analysis.limitations[0]).toContain("Aucun état fiable");
  });

  it("does not read the pipeline's own risk notes back as works evidence", () => {
    const analysis = buildRenovationAnalysis({
      sale: {
        ...EXAMPLE_SALE,
        description: null,
        source_description: null,
        llm_display_description: null,
        about_description: null,
        investment_summary: null,
        risk_notes: "Travaux: réfection complète de la toiture, gros travaux de rénovation.",
        source_blocks: null,
        source_blocks_by_source: null,
        score_factors: [],
        documents_rich: [],
        risks: [],
      },
      surfaceM2: 42,
    });

    expect(analysis).toMatchObject({ available: false, status: "unknown" });
  });
});

describe("nombre d'indices", () => {
  it.each([
    [{ etat: "Rafraîchissement à prévoir" }, /· 1 indice\.$/],
    [
      { etat: "Rafraîchissement à prévoir", interieur: "Travaux de peinture à prévoir" },
      /· 2 indices\.$/,
    ],
  ])("%j", (source_blocks, summary) => {
    const analysis = buildRenovationAnalysis({
      sale: {
        ...EXAMPLE_SALE,
        description: null,
        source_description: null,
        llm_display_description: null,
        about_description: null,
        investment_summary: null,
        risk_notes: null,
        source_blocks,
        source_blocks_by_source: {},
        score_factors: [],
        documents_rich: [],
        risks: [],
      },
      surfaceM2: 40,
    });
    expect(analysis.summary).toMatch(summary);
  });
});

/** Une annonce dont la description est le seul texte lu. */
function described(description: string, sale: Partial<AuctionSale> = {}) {
  return buildRenovationAnalysis({
    sale: {
      ...EXAMPLE_SALE,
      description,
      source_description: null,
      source_blocks: null,
      source_blocks_by_source: null,
      documents_rich: [],
      risks: [],
      ...sale,
    },
    surfaceM2: 60,
  });
}

describe("état lu dans une annonce", () => {
  it.each([
    // Une mention générale ou niée ne dit rien de ce bien.
    "Aucun sinistre indemnisé au titre d'une catastrophe naturelle n'a été déclaré.",
    "L'immeuble n'a pas subi de sinistre indemnisé au titre d'une catastrophe naturelle.",
    "L'immeuble a subi un sinistre indemnisé au titre des catastrophes naturelles.",
    "Le bien ne fait l'objet d'aucun arrêté de péril.",
    "L'immeuble n'est pas frappé d'un arrêté de péril.",
    "En cas de sinistre avant la vente, l'adjudicataire sera subrogé dans les droits du vendeur.",
    "L'arrêté de péril du 3 mars 2019 a été levé.",
    "Travaux à prévoir : aucun.",
    "Le logement est loin d'être vétuste.",
    "Aucune fissure importante ni humidité importante.",
    "Le logement n'est pas considéré comme insalubre.",
    "Pas de gros travaux à prévoir.",
    "Le locataire supporte les charges, le bailleur les gros travaux de l'article 606.",
    "Ni vétuste ni dégradé.",
    "Une grille de vétusté est annexée au bail.",
    "L'adjudicataire prendra le bien dans son état, sans pouvoir prétendre à aucune diminution de prix pour mauvais état, vétusté ou dégradations.",
    // Un mot isolé, un équipement ou l'immeuble ne disent pas l'état du bien.
    "Compteur électrique neuf.",
    "Appartement de vingt-neuf mètres carrés.",
    "Maison neuf pièces avec jardin.",
    "Double vitrage récent.",
    "Appartement dans un immeuble récent.",
    "Appartement au troisième étage d'un immeuble rénové.",
    "Volets en bon état.",
    "Chaudière en bon état de fonctionnement.",
    "Cuisine rénovée.",
    // Un état favorable nié, partiel, ancien ou à venir n'en est pas un.
    "Le bien n'est pas en bon état.",
    "L'appartement n'est pas rénové.",
    "Le logement n'a jamais été rénové.",
    "Le logement n'est plus en bon état.",
    "Appartement partiellement rénové.",
    "Appartement entièrement rénové en 1985.",
    "Aucun travaux récent.",
    // Une rénovation faite, ou celle d'un quartier, n'est pas à chiffrer.
    "Quartier concerné par un programme de rénovation urbaine.",
    "Gros travaux réalisés en 2021.",
    "Désamiantage effectué en 2019.",
    "Quartier en cours de rénovation.",
    // La peinture n'est un poste que si elle est à refaire.
    "Constat plomb : absence de peinture contenant du plomb.",
    "Séjour : murs peinture, sol carrelage.",
    "Volets en mauvais état.",
  ])("ne conclut pas pour « %s »", (text) => {
    expect(described(text)).toMatchObject({ status: "unknown", budgetRange: null });
  });

  it.each([
    ["Appartement en bon état général.", "good"],
    ["Appartement entièrement rénové.", "good"],
    ["Maison entièrement rénovée, au calme.", "good"],
    ["Studio refait à neuf.", "good"],
    ["Appartement T3 avec cuisine équipée entièrement rénové.", "good"],
    ["Appartement à l'état neuf.", "good"],
    ["Appartement neuf avec balcon.", "good"],
    ["Aucun travaux à prévoir.", "good"],
    ["Le logement vient d'être rénové.", "good"],
    ["Bon état, absence de peinture contenant du plomb.", "good"],

    ["Appartement à rafraîchir.", "light_refresh"],
    ["Rafraîchissement à prévoir.", "light_refresh"],
    ["Peintures à refaire.", "light_refresh"],
    ["Petits travaux à prévoir.", "light_refresh"],

    ["Appartement vétuste, à remettre aux normes, compteur électrique neuf.", "works_to_budget"],
    ["Logement en état de vétusté.", "works_to_budget"],
    ["Mauvais état général.", "works_to_budget"],
    ["Le logement est en mauvais état.", "works_to_budget"],
    ["Travaux importants à prévoir.", "works_to_budget"],
    ["Rénovation complète à prévoir.", "works_to_budget"],
    ["Travaux de mise aux normes à prévoir.", "works_to_budget"],
    ["Le logement nécessite des travaux.", "works_to_budget"],
    ["Le logement doit être entièrement rénové.", "works_to_budget"],
    ["Appartement à rénover.", "works_to_budget"],
    ["Appartement non loué à rénover.", "works_to_budget"],
    ["Maison en cours de rénovation.", "works_to_budget"],
    ["Maison sur deux niveaux, travaux non terminés.", "works_to_budget"],

    ["Maison à réhabiliter entièrement.", "heavy_works"],
    ["Gros œuvre à reprendre.", "heavy_works"],
    ["Gros travaux à prévoir.", "heavy_works"],
    ["Vendu dans l'état où il se trouve, gros travaux à prévoir.", "heavy_works"],
    ["Maison très dégradée.", "heavy_works"],
    ["Tout est à refaire, tout à refaire.", "heavy_works"],
    ["La toiture est à refaire.", "heavy_works"],
    ["Logement inhabitable en l'état.", "heavy_works"],
    ["Immeuble sinistré.", "heavy_works"],
    ["Immeuble frappé d'un arrêté de péril.", "heavy_works"],
    ["Immeuble en pierre. Arrêté de péril. Absence de visite.", "heavy_works"],
    ["Absence de visite (arrêté de péril).", "heavy_works"],
    ["Arrêté de péril imminent du 3 mars 2024.", "heavy_works"],
    ["Sinistre incendie en 2022, logement à remettre en état.", "heavy_works"],
  ])("« %s » : %s", (text, status) => {
    expect(described(text).status).toBe(status);
  });

  it.each([
    // La clause d'état de l'immeuble, entière ou coupée.
    "L'acquéreur prendra le bien dans l'état où il se trouve, sans pouvoir prétendre à aucune diminution de prix, ni à aucune garantie contre le poursuivant pour dégradations, réparations, défauts d'entretien, vices cachés, vices de construction, vétusté, erreurs dans la désignation.",
    "vices de construction, vétusté, erreurs dans la désignation",
    "POUR DEGRADATIONS, REPARATIONS, VETUSTE, ERREURS DANS LA DESIGNATION",
    "Le bien est vendu sans garantie de l'état des constructions, vétusté comprise.",
    "Vétusté déduite.",
    // Les travaux d'une copropriété, d'une clause, d'un bail ou d'un diagnostic.
    "Des travaux de ravalement sont à prévoir dans la copropriété.",
    "Le syndic indique que des travaux de réfection de la toiture sont à réaliser par la copropriété en 2025.",
    "Copropriété de 42 lots. Travaux importants à prévoir.",
    "Aucun projet de travaux à réaliser dans l'immeuble.",
    "L'adjudicataire fera son affaire des travaux nécessaires.",
    "Toutes réparations et travaux nécessaires seront à la charge exclusive de l'acquéreur.",
    "L'acquéreur prendra le bien en l'état, même si des travaux sont nécessaires.",
    "Le locataire peut réaliser les travaux nécessaires.",
    "Installation électrique : travaux nécessaires pour lever les anomalies.",
    "Diagnostic assainissement : travaux de mise aux normes à prévoir.",
    "Maison avec grange vétuste.",
    // Le bon état d'autre chose que le logement, ou démenti ailleurs dans le texte.
    "Maison entièrement rénovée, aujourd'hui pillée et dégradée, portes arrachées.",
    "Maison rénovée mais laissée à l'abandon depuis 2018.",
    "La maison, rénovée par le précédent propriétaire, a été vandalisée.",
    "Une partie est rénovée, l'autre est à l'état brut.",
    "Maison rénovée il y a trente ans.",
    "Maison neuve inachevée, hors d'eau hors d'air.",
    "Bien à proximité d'une école entièrement rénovée.",
    "La cage d'escalier a été rénovée.",
    "Charpente rénovée.",
    "Grange attenante rénovée.",
    "Le propriétaire n'a fait aucuns travaux.",
    "Copropriété : pas de travaux à prévoir.",
    "Le locataire s'engage à tenir les lieux en parfait état d'entretien.",
    "L'adjudicataire devra maintenir l'immeuble en bon état.",
    "Bien en bon état, à l'exception de la toiture qui est à reprendre.",
    "Maison en bon état. Traces d'humidité, toiture fuyarde, plancher effondré.",
    "Aucune pièce n'est en bon état.",
    "Garage en bon état.",
    "À proximité des ruines du château.",
  ])("ne prend pas pour l'état du logement : « %s »", (text) => {
    expect(described(text).status).toBe("unknown");
  });

  it.each([
    "Travaux de rénovation en cours, non terminés.",
    "Rénovation non achevée.",
    "Travaux de rénovation entamés mais inachevés.",
    "Travaux de rénovation non réalisés.",
  ])("chiffre un chantier à finir : « %s »", (text) => {
    expect(described(text).status).toBe("works_to_budget");
  });

  it("ne reporte pas les travaux de la copropriété sur un appartement rénové", () => {
    const text = `Copropriété de 42 lots. Travaux de réfection de la toiture à prévoir. Appartement entièrement rénové en ${new Date().getFullYear() - 3}.`;
    expect(described(text).status).toBe("good");
  });

  it("lit vite un long texte répétitif", () => {
    const start = performance.now();
    for (const words of ["de la ", "pas de la ", "sans recours ", "maison de "])
      described(words.repeat(40_000 / words.length));
    expect(performance.now() - start).toBeLessThan(2_000);
  });

  it("lit une rénovation complète récente comme un état favorable", () => {
    const year = new Date().getFullYear() - 3;
    for (const text of [
      `Appartement ayant fait l'objet d'une rénovation complète en ${year}.`,
      `Rénovation complète en ${year}.`,
      `Appartement entièrement rénové en ${year}.`,
    ])
      expect(described(text).status, text).toBe("good");
  });

  it.each([
    ["Bon état général. Électricité à reprendre.", "works_to_budget"],
    ["Bon état général, peintures à refaire.", "light_refresh"],
    ["Appartement rénové, toiture à refaire.", "heavy_works"],
  ])("retient le constat le plus prudent : « %s »", (text, status) => {
    expect(described(text).status).toBe(status);
  });

  it("ne lit d'un risque que ce que disent les pièces", () => {
    const evidence_json = {
      reasoning: "La mention décrit une remise en état à prévoir.",
      next_action: "Vérifier le budget : rénovation à prévoir.",
    };
    const risk = { risk_type: "physical", risk_label: "travaux", severity: 5, evidence_json };
    const read = (evidence: string) =>
      described("Appartement T2.", { risks: [{ ...risk, evidence }] }).status;
    expect(read("Classe énergie F.")).toBe("unknown");
    expect(read("Logement vétuste.")).toBe("works_to_budget");
  });

  it("compte les gros travaux constatés dont la phrase n'est pas reprise", () => {
    const read = (severity: number) =>
      described("Appartement T2.", {
        risks: [{ risk_type: "physical", risk_label: "travaux", severity, evidence: null }],
      }).status;
    expect(read(5)).toBe("heavy_works");
    expect(read(3)).toBe("unknown");
  });

  it.each([
    ["physical", "travaux", 4, "Travaux de rénovation à prévoir."],
    ["physical", "travaux", null, "Gros travaux à prévoir."],
    ["physical", "amiante", 5, "Gros travaux à prévoir."],
    ["physical", "travaux", 5, "Recherche avant gros travaux."],
  ])("risque %s, « %s », gravité %s, « %s » : ni état ni budget", (...risk) => {
    const [risk_type, risk_label, severity, evidence] = risk;
    const analysis = described("Appartement T2.", {
      risks: [{ risk_type, risk_label, severity, evidence }],
    });
    expect(analysis).toMatchObject({ status: "unknown", budgetRange: null, evidence: [] });
  });
});
