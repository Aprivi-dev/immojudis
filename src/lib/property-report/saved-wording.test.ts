import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { analysisForWithheldGap } from "./market-snapshot-reading";
import { analysisInSaleWording, inSaleWording } from "./out-of-court-wording";
import { outOfCourtWording } from "./report-wording";
import { inCurrentWording, savedCheckpointLabel } from "./saved-wording";

/** Phrases enregistrées par une version antérieure du code, et celle que le code écrit aujourd'hui. */
const LEGACY_PHRASES: Array<[legacy: string, current: string, producer: string]> = [
  [
    "Sans référence marché, toute décote apparente reste indicative.",
    "Sans référence marché, tout écart avec le marché reste indicatif.",
    "valuation-audit.ts",
  ],
  [
    "Augmenter la décote de sécurité ou segmenter le périmètre.",
    "Augmenter la marge de sécurité ou segmenter le périmètre.",
    "valuation-audit.ts",
  ],
  [
    "Compléter ces données avant de qualifier la décote apparente.",
    "Compléter ces données avant de comparer la mise à prix à la médiane DVF.",
    "valuation-audit.ts",
  ],
  [
    "Revoir la stratégie : la mise à prix ne présente pas de décote apparente.",
    "Revoir le scénario : la mise à prix dépasse déjà la médiane DVF.",
    "valuation-audit.ts",
  ],
  [
    "Utiliser la médiane comme repère, mais appliquer une décote de prudence avant le plafond.",
    "Utiliser la médiane comme repère, mais prévoir une marge de sécurité avant le plafond.",
    "valuation-audit.ts",
  ],
  [
    "Ne pas fixer la mise maximale sans devis ou visite technique : le coût complet peut absorber toute la décote.",
    "Ne pas fixer l’enchère plafond sans devis ou visite technique : le coût complet peut absorber tout l’écart avec le marché.",
    "renovation-analysis.ts",
  ],
  [
    "Ne pas fixer l’enchère plafond sans devis ou visite technique : le coût complet peut absorber toute la décote.",
    "Ne pas fixer l’enchère plafond sans devis ou visite technique : le coût complet peut absorber tout l’écart avec le marché.",
    "renovation-analysis.ts",
  ],
  [
    "Croiser marché, services, façade/rue et signaux source pour ajuster décote, liquidité et stratégie de plafond.",
    "Croiser marché, services, façade/rue et signaux source pour ajuster valeur, liquidité et stratégie de plafond.",
    "neighborhood-analysis.ts",
  ],
  ["Décote du bien loué", "Réduction pour bien loué", "bid-ceiling-engine.ts"],
  ["Coût total maximal", "Budget total maximal", "ceiling-step-labels.ts"],
];

describe("inCurrentWording", () => {
  it.each(LEGACY_PHRASES)("« %s » devient « %s »", (legacy, current) => {
    expect(inCurrentWording(legacy)).toBe(current);
  });

  it("donne la phrase que le code écrit encore aujourd'hui", () => {
    for (const [, current, producer] of LEGACY_PHRASES) {
      const source = readFileSync(join(__dirname, "..", producer), "utf8");
      expect(source, producer).toContain(current);
    }
  });

  it("remplace les phrases à toute profondeur d'un instantané, sans toucher au reste", () => {
    const saved = {
      valuationAudit: {
        score: 74,
        available: true,
        decisionImpact: LEGACY_PHRASES[4][0],
        checkpoints: [
          { key: "outliers", label: "Valeurs écartées", action: LEGACY_PHRASES[1][0] },
          { key: "deviation", label: "Décote vs marché", action: LEGACY_PHRASES[2][0] },
        ],
        nextActions: [LEGACY_PHRASES[1][0], "Documenter les limites DVF dans le rapport partagé."],
        limitations: [LEGACY_PHRASES[0][0]],
      },
      steps: [{ key: "rented", label: "Décote du bien loué", amount: -12_000, kind: "minus" }],
      empty: null,
    };

    expect(inCurrentWording(saved)).toEqual({
      valuationAudit: {
        score: 74,
        available: true,
        decisionImpact: LEGACY_PHRASES[4][1],
        checkpoints: [
          { key: "outliers", label: "Valeurs écartées", action: LEGACY_PHRASES[1][1] },
          // Le libellé d'un point se relit avec sa clé (`savedCheckpointLabel`), pas ici.
          { key: "deviation", label: "Décote vs marché", action: LEGACY_PHRASES[2][1] },
        ],
        nextActions: [LEGACY_PHRASES[1][1], "Documenter les limites DVF dans le rapport partagé."],
        limitations: [LEGACY_PHRASES[0][1]],
      },
      steps: [{ key: "rented", label: "Réduction pour bien loué", amount: -12_000, kind: "minus" }],
      empty: null,
    });
  });

  it("laisse tel quel un texte non reconnu, même s'il contient le mot ou une ancienne phrase", () => {
    for (const text of [
      "Décote de départ",
      "décote",
      `${LEGACY_PHRASES[1][0]} `,
      `Action : ${LEGACY_PHRASES[1][0]}`,
      LEGACY_PHRASES[1][0].toUpperCase(),
    ]) {
      expect(inCurrentWording(text)).toBe(text);
    }
    expect(inCurrentWording(undefined)).toBeUndefined();
    expect(inCurrentWording(12)).toBe(12);
  });
});

describe("inCurrentWording : ancien résumé des comparables actifs", () => {
  const LEGACY_END =
    " Aucun bien retenu selon les critères de comparaison ; aucune référence recommandée.";
  const CURRENT_END = " Aucun bien retenu selon les critères de comparaison.";

  it.each([
    ['3 candidat(s) dans "Bordeaux - 1 km".', "un périmètre simple"],
    ['12 candidat(s) dans "Lyon 3e ; T3".', "un périmètre qui porte un point-virgule"],
    ['0 candidat(s) dans "".', "un périmètre vide"],
  ])("garde le début « %s » (%s) et remplace la fin", (start) => {
    expect(inCurrentWording(`${start}${LEGACY_END}`)).toBe(`${start}${CURRENT_END}`);
  });

  it("donne le résumé que le code écrit encore aujourd'hui", () => {
    const source = readFileSync(join(__dirname, "..", "active-comparables-analysis.ts"), "utf8");
    expect(source).toContain(`.${CURRENT_END}\``);
    expect(source).not.toContain(LEGACY_END.trim());
  });

  it("se relit à toute profondeur d'un instantané", () => {
    const summary = `4 candidat(s) dans "Bordeaux".${LEGACY_END}`;
    expect(
      inCurrentWording({ activeComparablesAnalysis: { summary, nextActions: [summary] } }),
    ).toEqual({
      activeComparablesAnalysis: {
        summary: `4 candidat(s) dans "Bordeaux".${CURRENT_END}`,
        nextActions: [`4 candidat(s) dans "Bordeaux".${CURRENT_END}`],
      },
    });
  });

  it("laisse tel quel un texte qui ne suit pas tout le gabarit", () => {
    for (const text of [
      // Fin seule, ou début d'une autre phrase.
      LEGACY_END.trim(),
      `Comparables actifs : 3 candidat(s) dans "Bordeaux".${LEGACY_END}`,
      `trois candidat(s) dans "Bordeaux".${LEGACY_END}`,
      `3 candidat(s) dans Bordeaux.${LEGACY_END}`,
      // Fin modifiée ou suivie d'autre chose.
      `3 candidat(s) dans "Bordeaux".${LEGACY_END} `,
      `3 candidat(s) dans "Bordeaux".${LEGACY_END.toUpperCase()}`,
      `3 candidat(s) dans "Bordeaux". Aucune référence recommandée.`,
      // Début sur deux lignes.
      `3 candidat(s) dans "Bor\ndeaux".${LEGACY_END}`,
      // Phrase courante : déjà dans les mots du jour.
      `3 candidat(s) dans "Bordeaux".${CURRENT_END}`,
    ]) {
      expect(inCurrentWording(text)).toBe(text);
    }
  });
});

describe("savedCheckpointLabel", () => {
  it("garde le libellé enregistré des autres contrôles, le courant pour celui de l'écart", () => {
    expect(savedCheckpointLabel({ key: "deviation", label: "Décote vs marché" })).toBe(
      "Mise à prix vs médiane DVF",
    );
    expect(savedCheckpointLabel({ key: "deviation" })).toBe("Mise à prix vs médiane DVF");
    expect(savedCheckpointLabel({ key: "radius", label: "Rayon de marché" })).toBe(
      "Rayon de marché",
    );
    expect(savedCheckpointLabel({ key: "radius" })).toBe("");
  });

  it("reconnaît l'ancien libellé du contrôle d'écart sans sa clé (points à risque)", () => {
    expect(savedCheckpointLabel({ label: "Décote vs marché" })).toBe("Mise à prix vs médiane DVF");
    expect(savedCheckpointLabel({ key: null, label: "Décote vs marché" })).toBe(
      "Mise à prix vs médiane DVF",
    );
    expect(savedCheckpointLabel({ label: "Rayon de marché" })).toBe("Rayon de marché");
  });

  it("ne prête pas l'ancien libellé à un point qui porte une autre clé", () => {
    expect(savedCheckpointLabel({ key: "outliers", label: "Décote vs marché" })).toBe(
      "Décote vs marché",
    );
  });
});

describe("textes enregistrés avec des valeurs techniques", () => {
  it.each([
    [
      "DPE D · impact neutral · 7 indices diagnostic.",
      "DPE D · impact énergétique neutre · 7 indices dans les sources.",
    ],
    [
      "DPE G · impact risk · 1 indice diagnostic.",
      "DPE G · impact énergétique défavorable · 1 indice dans les sources.",
    ],
    [
      "Vérifier les services mentionnés dans une source POI avant de les utiliser dans la décision.",
      "Vérifier sur une carte les services mentionnés avant de les utiliser dans la décision.",
    ],
    ["A confirmer", "À confirmer"],
    [
      "12 comparables, rayon 900 m, mode surface_matched.",
      "12 comparables, rayon 900 m, surfaces comparables.",
    ],
    [
      "Le contenu doit etre confronte au document officiel complet et a ses annexes.",
      "Le contenu doit être confronté au document officiel complet et à ses annexes.",
    ],
  ])("« %s » devient « %s »", (legacy, current) => {
    expect(inCurrentWording(legacy)).toBe(current);
  });

  it.each([
    [{ source: "Données source licitor:primary" }, { source: "Données source Licitor" }],
    [{ sources: ["Données source source_1"] }, { sources: ["Données source"] }],
    [{ confidenceLabel: "Statut extracted" }, { confidenceLabel: "Texte lu" }],
    [{ confidenceLabel: "Statut demo" }, { confidenceLabel: "Pièce référencée" }],
  ])("%j devient %j", (legacy, current) => {
    expect(inCurrentWording(legacy)).toEqual(current);
  });

  it("laisse un extrait qui ressemble à un code ou à une provenance", () => {
    const evidence = [
      { excerpt: "Statut libre", source: "Description annonce" },
      { excerpt: "Statut extracted", detail: "Données source licitor:primary" },
      { summary: "Données source absentes" },
    ];
    expect(inCurrentWording({ evidence })).toEqual({ evidence });
  });

  it.each([
    "impact neutral du chantier",
    "Données source · 9500",
    "Statut à vérifier",
    "12 comparables",
  ])("laisse « %s » tel quel", (text) => {
    expect(inCurrentWording(text)).toBe(text);
  });
});

describe("mots d'une vente chez le notaire", () => {
  const saved = {
    legalAttentionAnalysis: {
      items: [
        { key: "procedure_context", label: "Procédure de saisie", action: "" },
        { key: "consignation", action: "Identifier la garantie exigée avant audience." },
        { reason: "Extrait : Identifier la garantie exigée avant audience." },
      ],
    },
    legalAttentionPoints: ["Procédure de saisie : À lire.", "Audience"],
    audienceReadinessAnalysis: { urgencyLabel: "14 jours avant audience" },
  };

  it("ne change rien à une vente au tribunal ni à un rapport sans régime ni type de vente", () => {
    for (const [regime, venue] of [
      ["tribunal", "tribunal"],
      [null, "tribunal"],
      [undefined, undefined],
      ["inconnu", "domanial"],
    ]) {
      expect(analysisInSaleWording(saved, outOfCourtWording(regime, venue))).toBe(saved);
    }
  });

  it.each([
    ["notary_auction", undefined, "avant la vente"],
    ["notary_online", "notary", "avant toute offre"],
    [null, "notary", "avant la vente"],
  ])("remplace les phrases entières, pas les extraits : %s, %s", (regime, venue, moment) => {
    expect(analysisInSaleWording(saved, outOfCourtWording(regime, venue))).toEqual({
      legalAttentionAnalysis: {
        items: [
          {
            key: "consignation",
            action: `Identifier montant, bénéficiaire et forme de paiement exigés ${moment}.`,
          },
          saved.legalAttentionAnalysis.items[2],
        ],
      },
      legalAttentionPoints: ["Date de vente"],
      audienceReadinessAnalysis: { urgencyLabel: "14 jours avant la vente" },
    });
  });

  it.each([
    ["notary_auction", "notary", "avant la vente"],
    ["notary_online", "notary", "avant toute offre"],
    [null, "state", "avant toute offre ou enchère"],
  ])("reconnaît une consigne précédée de son libellé : %s, %s", (regime, venue, moment) => {
    expect(
      inSaleWording(
        {
          legalAttentionPoints: [
            "Garantie : Identifier la garantie exigée avant audience.",
            "Audience : Confirmer date, heure et lieu d'audience.",
            "Pièce : lue avant audience.",
          ],
        },
        outOfCourtWording(regime, venue),
      ),
    ).toEqual({
      legalAttentionPoints: [
        `Garantie : Identifier montant, bénéficiaire et forme de paiement exigés ${moment}.`,
        "Date de vente : Confirmer la date et les modalités de la vente.",
        "Pièce : lue avant audience.",
      ],
    });
  });

  it("cession de l'État : des mots vrais aux enchères, sur offres ou à l'amiable", () => {
    expect(
      inSaleWording(
        [
          "Contrôler les accès, servitudes, limites de lot et éventuelles indivisions avant enchère.",
          "Demander un avis technique ou un chiffrage artisan avant toute enchère offensive.",
          "La médiane DVF peut cadrer le scénario, en gardant une marge pour frais, travaux et audience.",
          "Transformer les travaux repérés en enveloppe basse, médiane et haute avant stratégie d'enchère.",
        ],
        "state",
      ),
    ).toEqual([
      "Contrôler les accès, servitudes, limites de lot et éventuelles indivisions avant toute offre ou enchère.",
      "Demander un avis technique ou un chiffrage artisan avant toute offre ou enchère.",
      "La médiane DVF peut cadrer le scénario, en gardant une marge pour les frais, les travaux et la concurrence d’autres acquéreurs.",
      "Transformer les travaux repérés en enveloppe basse, médiane et haute avant de fixer votre prix.",
    ]);
  });

  it("garde une pièce nommée « Procédure de saisie » parmi les sources", () => {
    const sources = { entries: [{ kind: "judicial_document", label: "Procédure de saisie" }] };
    expect(inSaleWording(sources, outOfCourtWording("notary_auction", "notary"))).toEqual(sources);
  });
});

it.each(["Décote vs marché", "Mise à prix vs médiane DVF"])(
  "retire le pourcentage d'un contrôle d'écart enregistré sans clé, avec la phrase d'alors : %s",
  (label) => {
    const analysis = inCurrentWording({
      opportunity: {
        apparentDiscountNote:
          "Bien occupé : l’écart avec la valeur estimée n’est pas indiqué, car cette valeur s’appuie sur des ventes de biens libres.",
      },
      valuationAudit: { checkpoints: [{ label, status: "ok", detail: "41 % sous la médiane." }] },
    }) as Record<string, unknown>;
    const text = JSON.stringify(analysisForWithheldGap(analysis));
    expect(text).toContain("ne tient pas compte de l’occupation.");
    expect(text).not.toContain("41 %");
  },
);
