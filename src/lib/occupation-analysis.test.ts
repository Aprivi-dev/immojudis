import { describe, expect, it } from "vitest";
import { EXAMPLE_SALE } from "@/lib/example-sale";
import { buildOccupancyAnalysis } from "@/lib/occupation-analysis";
import type { AuctionSale } from "@/lib/types";

describe("occupation analysis", () => {
  const cleanSale = {
    ...EXAMPLE_SALE,
    description: "Appartement.",
    source_description: null,
    llm_display_description: null,
    about_description: null,
    investment_summary: null,
    risk_notes: null,
    source_blocks: {},
    source_blocks_by_source: {},
    score_factors: [],
    documents_rich: [],
    risks: [],
  };

  it("does not treat copies of one publication as independent confirmation", () => {
    const text = "Studio loué avec bail en cours.";
    const analysis = buildOccupancyAnalysis({
      ...cleanSale,
      occupancy_status: "rented",
      description: text,
      source_description: text,
      source_blocks: { page_text: text, occupation: "rented" },
      source_blocks_by_source: { licitor: { page_text: text, occupation: "rented" } },
    });
    expect(analysis.status).toBe("rented");
    expect(analysis.confidence).toBe("medium");
    expect(analysis.confidenceLabel).toBe("Statut repéré, à confirmer");
  });

  it("compte deux publications de la même source, montrées sous le même nom, comme deux sources", () => {
    const analysis = buildOccupancyAnalysis({
      ...cleanSale,
      occupancy_status: null,
      source_blocks_by_source: {
        "licitor:primary": { page_text: "Appartement loué." },
        "licitor:1": { page_text: "Appartement loué." },
      },
    });
    expect(analysis.sources).toContain("Données source Licitor");
    expect(analysis.confidence).toBe("medium");
  });

  it.each(["Présence d'un meuble", "Présence d’un placard", "Présence d’une fenêtre"])(
    "does not turn a physical observation into occupation: %s",
    (description) => {
      const analysis = buildOccupancyAnalysis({
        ...cleanSale,
        occupancy_status: "rented",
        description,
      });
      expect(analysis.status).toBe("rented");
      expect(analysis.evidence).toHaveLength(1);
    },
  );

  // Le champ est un code de la base : il se lit par sa classe (`occupancyClass`), pas par les motifs
  // des textes, que `owner_occupied` ou `squatted` ne déclenchaient pas (« À confirmer » avant le lot 10).
  it.each([
    ["occupied", "Occupé"],
    ["owner_occupied", "Occupé par le propriétaire"],
    ["squatted", "Occupé sans droit ni titre"],
  ])("qualifies the structured status %s as occupied", (occupancy_status, label) => {
    const analysis = buildOccupancyAnalysis({ ...cleanSale, occupancy_status });
    expect(analysis).toMatchObject({
      status: "occupied",
      label: "Occupé",
      confidence: "medium",
      confidenceLabel: "Statut repéré, à confirmer",
    });
    expect(analysis.evidence).toEqual([
      { status: "occupied", label, excerpt: label, source: "Champ occupation" },
    ]);
  });

  // Relecture juridique du 13/11/2026 : un statut lu sur le seul champ le dit, et un bien occupé
  // renvoie l'estimation du délai de libération à un avocat.
  it("says when the status rests on the collected field alone, and sends the eviction delay to counsel", () => {
    const occupied = buildOccupancyAnalysis({ ...cleanSale, occupancy_status: "occupied" });
    expect(occupied.limitations).toEqual(
      expect.arrayContaining([
        "Le statut provient des données collectées sur la vente ; aucun extrait de pièce ne le confirme dans ce rapport.",
        "Le délai de libération dépend du statut de l'occupant et de la procédure d'expulsion applicable ; il est à faire estimer par un avocat.",
      ]),
    );
    const rented = buildOccupancyAnalysis({ ...cleanSale, occupancy_status: "rented" });
    expect(rented.limitations).toContain(
      "Le statut provient des données collectées sur la vente ; aucun extrait de pièce ne le confirme dans ce rapport.",
    );
    expect(rented.limitations.join(" ")).not.toContain("délai de libération");
  });

  it("flags an occupied structured status contradicted by a vacant text", () => {
    const analysis = buildOccupancyAnalysis({
      ...cleanSale,
      occupancy_status: "squatted",
      description: "Appartement libre de toute occupation.",
    });
    expect(analysis.status).toBe("conflicting");
  });

  it("treats rented and occupied as compatible signals", () => {
    const analysis = buildOccupancyAnalysis({
      ...cleanSale,
      occupancy_status: "rented",
      source_description: "Présence d’une personne dans le logement.",
    });
    expect(analysis.status).toBe("rented");
    expect(analysis.evidence.map((item) => item.status)).toContain("occupied");
  });

  it("keeps a late contradiction in the decision and visible evidence", () => {
    const analysis = buildOccupancyAnalysis({
      ...cleanSale,
      occupancy_status: "vacant",
      source_blocks: {
        ...Object.fromEntries(
          Array.from({ length: 10 }, (_, i) => [
            `occupation_${i}`,
            `Libre de toute occupation, constat ${i}.`,
          ]),
        ),
        occupation_finale: "Présence d’une personne dans le logement.",
      },
    });
    expect(analysis.status).toBe("conflicting");
    expect(analysis.evidence).toHaveLength(8);
    expect(analysis.evidence.map((item) => item.status)).toEqual(
      expect.arrayContaining(["free", "occupied"]),
    );
  });

  it("does not treat vacancy at a historical inspection as current availability", () => {
    const analysis = buildOccupancyAnalysis({
      ...EXAMPLE_SALE,
      occupancy_status: "vacant",
      source_description: "Le logement était inoccupé lors du constat.",
      source_blocks: {},
      risks: [],
    });
    expect(analysis.status).toBe("to_confirm");
    expect(analysis.summary).toContain("Inoccupé au constat");
    expect(analysis.summary).toContain("disponibilité actuelle reste à confirmer");
  });
  it("qualifies free properties from a structured status and source confirmation", () => {
    const analysis = buildOccupancyAnalysis({
      ...EXAMPLE_SALE,
      occupancy_status: "vacant",
      source_blocks: {
        occupation: "Libre de toute occupation",
      },
      risks: [],
    });

    expect(analysis).toMatchObject({
      available: true,
      status: "free",
      label: "Libre",
      confidence: "medium",
      hasLeaseSignal: false,
    });
    expect(analysis.decisionImpact).toContain("jouissance");
    expect(analysis.nextActions).toContain(
      "Confirmer l'absence d'occupation le jour de la visite ou auprès de votre avocat.",
    );
    expect(analysis.nextActions).toContain(
      "Demander à votre avocat les conséquences pratiques avant de déposer la garantie.",
    );
  });

  it("detects lease and tenant signals even when the structured status is unknown", () => {
    const analysis = buildOccupancyAnalysis({
      ...EXAMPLE_SALE,
      occupancy_status: "unknown",
      description: "Appartement loué selon bail d'habitation, loyer mensuel à vérifier.",
      risks: [],
    });

    expect(analysis).toMatchObject({
      available: true,
      status: "rented",
      label: "Loué",
      hasLeaseSignal: true,
    });
    expect(analysis.nextActions).toEqual(
      expect.arrayContaining([
        "Relever bail, loyer, dépôt, impayés, durée restante et clauses de sortie.",
      ]),
    );
  });

  // Jusqu'au lot 12, la contradiction venait d'un risque de l'exemple (« sans bail annexé au
  // dossier ») lu « Loué », et « bail non produit » masquait l'occupant déclaré : le texte qui
  // contredit le champ est maintenant seul en jeu.
  it("flags conflicting occupancy signals before bidding assumptions are fixed", () => {
    const analysis = buildOccupancyAnalysis({
      ...cleanSale,
      occupancy_status: "vacant",
      description: "Présence d'une personne se déclarant occupante, bail non produit.",
    });

    expect(analysis).toMatchObject({
      available: true,
      status: "conflicting",
      confidence: "low",
      confidenceLabel: "Signaux contradictoires à arbitrer",
    });
    expect(analysis.decisionImpact).toContain("enchère plafond");
  });

  it("keeps unknown occupation explicit when only weak source data is present", () => {
    const analysis = buildOccupancyAnalysis({
      ...EXAMPLE_SALE,
      occupancy_status: "unknown",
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
    });

    expect(analysis).toMatchObject({
      available: true,
      status: "to_confirm",
      confidence: "low",
      summary: "À confirmer · 1 indice.",
    });
    expect(analysis.limitations[0]).toContain("ne permet pas encore");
  });

  // Test de caractérisation (lot 11) : des textes réels typiques des annonces et des blocs
  // source, lus avec un statut inconnu. Colonnes : où le texte se trouve, le texte, le statut
  // rendu. « libre » et « vide » ne comptent que dans une phrase d'occupation : les lignes sous
  // « avant : free » étaient de faux « Libre » (relecture juridique du 13/11/2026).
  it.each([
    ["description", "Appartement libre.", "free"],
    ["description", "Maison libre avec jardin.", "free"],
    ["description", "Le lot 1 est libre de toute occupation", "free"],
    ["description", "Libre de toute occupation.", "free"],
    ["description", "Lot vendu libre", "free"],
    ["description", "Appartement vendu libre de tout occupant.", "free"],
    ["description", "Maison libre dès la signature de l'acte.", "free"],
    ["description", "Vendu libre.", "free"],
    ["description", "Le bien était loué mais il est désormais libre", "free"],
    ["description", "Logement vide de tout occupant.", "free"],
    ["description", "Bien inoccupé depuis 2024.", "free"],
    ["description", "Appartement loué selon bail d'habitation.", "rented"],
    ["description", "Appartement occupé par le propriétaire.", "occupied"],
    // avant : free
    ["description", "Appartement loué vide.", "rented"],
    ["description", "Maison sur vide sanitaire, chauffage au fioul.", "to_confirm"],
    ["description", "Vide sanitaire.", "to_confirm"],
    ["description", "Accès libre au jardin.", "to_confirm"],
    ["description", "Parking en accès libre devant l'immeuble.", "to_confirm"],
    ["description", "Présence d'un vide-ordures dans les parties communes.", "to_confirm"],
    ["description", "Bien vendu libre de toute inscription hypothécaire.", "to_confirm"],
    // « vacant » après le bien vendu (lot 12), sauf nié ou statistique de la commune
    ["description", "Logement vacant depuis 2023.", "free"],
    ["description", "Appartement vacant.", "free"],
    // avant : to_confirm
    ["description", "Maison vacante.", "free"],
    // avant : free
    ["description", "Aucun logement vacant.", "to_confirm"],
    ["description", "Aucun logement libre.", "to_confirm"],
    // statistique de la commune, pas l'occupation du bien
    ["description", "Part des logements vacants dans la commune : 8 %.", "to_confirm"],
    ["description", "Taxe sur les logements vacants applicable.", "to_confirm"],
    // désignation seule d'un bail (lot 12)
    ["description", "Bail commercial.", "rented"],
    ["description", "Bail d'habitation.", "rented"],
    // location en cours : « bail » et « loyer » dans une phrase de location (lot 12)
    ["description", "Studio loué avec bail en cours.", "rented"],
    ["description", "Local commercial, bail commercial en cours.", "rented"],
    ["description", "Bail d'habitation en cours.", "rented"],
    ["description", "Locataire en place.", "rented"],
    ["description", "Le bien est occupé par un occupant suivant bail du 3 mars 2021.", "rented"],
    ["description", "Locaux occupés en vertu d'un bail commercial.", "rented"],
    ["description", "Local commercial donné à bail.", "rented"],
    ["description", "Loyer mensuel de 650 € hors charges.", "rented"],
    ["description", "Loyer annuel de 12 000 € HT.", "rented"],
    ["description", "Moyennant un loyer mensuel de 480 euros.", "rented"],
    // avant : to_confirm (le pluriel « loyers » n'était pas lu)
    ["description", "Loyers perçus : 6 000 € par an.", "rented"],
    // blocs source nommés d'après l'occupation
    ["occupation", "Libre de toute occupation", "free"],
    ["occupation", "Libre", "free"],
    ["situationLocative", "LIBRE", "free"],
    ["critere_occupation_du_bien", "Libre de toute occupation", "free"],
    ["occupancy_status", "vacant", "free"],
    ["occupancy", "free", "free"],
    // valeur d'un champ nommé d'après le bail ou l'occupation (lot 12)
    ["bail", "Bail commercial", "rented"],
    ["situationLocative", "Bail d'habitation", "rented"],
    ["occupancy", "tenant", "rented"],
    // avant : rented
    ["bail", "aucun", "to_confirm"],
  ])("lit « %s : %s » comme %s", (where, text, status) => {
    const analysis = buildOccupancyAnalysis({
      ...cleanSale,
      occupancy_status: "unknown",
      ...(where === "description" ? { description: text } : { source_blocks: { [where]: text } }),
    });
    expect(analysis.status).toBe(status);
  });

  // Lot 12 : « free » hors d'un champ d'occupation, « vacant » hors du bien vendu, « bail » et
  // « loyer » hors d'une phrase de location en cours ou d'une désignation de bail, « tenant » dans un
  // texte ne disent rien de l'occupation. Avant, chacune de ces phrases était lue « Libre » (les deux
  // premières) ou « Loué » avec un signal de bail.
  it.each([
    "Appartement T2, éligible à la fibre (Orange, Free, SFR).",
    "Terrain vacant à proximité, appartement au 2e étage.",
    "Box fermé, loyer de marché estimé à 80 euros.",
    "Loyer potentiel de 650 € par mois.",
    "Loyer mensuel estimé à 600 € charges comprises.",
    "Terrain ayant fait l'objet d'un bail à construction expiré en 2010.",
    "Ancien bail commercial résilié en 2019.",
    "Présence lors du constat, sans bail annexé au dossier.",
    "Le bail commercial a été signé en 1990 puis résilié.",
    "Aucun bail en cours.",
    "Pas de loyer perçu.",
    "Mise à prix fixée en tenant compte de l'état du bien.",
  ])("ne lit aucune occupation dans « %s »", (description) => {
    const analysis = buildOccupancyAnalysis({
      ...cleanSale,
      occupancy_status: "unknown",
      description,
    });
    expect(analysis).toMatchObject({
      status: "to_confirm",
      label: "À confirmer",
      hasLeaseSignal: false,
    });
  });

  // Avant le lot 12, « bail non produit » (à confirmer) masquait l'occupant déclaré.
  it("garde l'occupant déclaré quand le bail n'est pas produit", () => {
    const analysis = buildOccupancyAnalysis({
      ...cleanSale,
      occupancy_status: "unknown",
      description:
        "Présence d'une personne se déclarant occupante ; bail non produit dans les pièces communiquées.",
    });
    expect(analysis.status).toBe("occupied");
    expect(analysis.evidence).toContainEqual(
      expect.objectContaining({ status: "occupied", source: "Description annonce" }),
    );
  });

  it.each([
    { type: "bail", document_type: "bail", label: "Bail" },
    { type: null, label: "Bail commercial du 1er janvier 2015" },
  ])("lit une pièce du dossier qui est un bail comme un indice de location : %j", (piece) => {
    const analysis = buildOccupancyAnalysis({
      ...cleanSale,
      occupancy_status: "unknown",
      documents_rich: [{ url: "https://example.test/bail.pdf", extraction_status: null, ...piece }],
    });
    expect(analysis).toMatchObject({ status: "rented", hasLeaseSignal: true });
    expect(analysis.evidence).toContainEqual({
      status: "rented",
      label: "Loué",
      excerpt: piece.label,
      source: "Pièces du dossier",
    });
  });

  it("ne lit pas une autre pièce du dossier comme un bail", () => {
    const analysis = buildOccupancyAnalysis({
      ...cleanSale,
      occupancy_status: "unknown",
      documents_rich: [
        {
          url: "https://example.test/ccv.pdf",
          extraction_status: null,
          type: "cahier_conditions_vente",
          label: "Cahier des conditions de vente",
        },
      ],
    });
    expect(analysis).toMatchObject({ status: "to_confirm", hasLeaseSignal: false });
  });

  it("ne lit pas l'opérateur Free comme un démenti d'un bien occupé", () => {
    const analysis = buildOccupancyAnalysis({
      ...cleanSale,
      occupancy_status: "occupied",
      description: "Appartement T2, éligible à la fibre (Orange, Free, SFR).",
    });
    expect(analysis).toMatchObject({ status: "occupied", label: "Occupé" });
  });

  it("ne fait pas d'un vide sanitaire une hypothèse favorable", () => {
    const analysis = buildOccupancyAnalysis({
      ...cleanSale,
      occupancy_status: "unknown",
      description: "Maison sur vide sanitaire, accès libre au jardin.",
    });
    expect(analysis).toMatchObject({
      status: "to_confirm",
      label: "À confirmer",
      confidenceLabel: "Occupation à confirmer dans les pièces",
    });
    expect(analysis.decisionImpact).not.toContain("Hypothèse favorable");
  });

  it("does not read the pipeline's own risk notes back as occupation evidence", () => {
    const analysis = buildOccupancyAnalysis({
      ...cleanSale,
      occupancy_status: "unknown",
      risk_notes: "Risques juridiques: bien loué, bail en cours, locataire en place.",
    });

    expect(analysis.status).toBe("to_confirm");
    expect(analysis.evidence.map((item) => item.source)).not.toContain("Notes de risques");
  });

  // Une phrase type de la collecte sur le thème « occupation » parle de bail et de locataire quel que soit
  // le bien : elle ne prouve rien. Seuls le libellé, la preuve et les extraits du risque sont lus.
  const COLLECTED_OCCUPATION_RISK = {
    risk_type: "occupation",
    risk_label: "Occupation",
    evidence: null,
    evidence_json: {
      reasoning:
        "La mention décrit une occupation, un bail, un locataire ou une occupation sans droit. Source analysée : PV descriptif / commissaire de justice.",
      why_it_matters: "Peut retarder la jouissance, la revente ou la relocation.",
      next_action: "Confirmer le titre d'occupation, le bail, le loyer et le délai de libération.",
    },
    occurrences: [],
  } as unknown as NonNullable<AuctionSale["risks"]>[number];

  it.each([
    ["squatted", "occupied"],
    ["owner_occupied", "occupied"],
    ["occupied", "occupied"],
    ["vacant", "free"],
    ["unknown", "to_confirm"],
    ["rented", "rented"],
  ])("ne tire aucun bail de l'explication type d'un risque : %s", (occupancy_status, status) => {
    const analysis = buildOccupancyAnalysis({
      ...cleanSale,
      occupancy_status,
      risks: [COLLECTED_OCCUPATION_RISK],
    });
    expect(analysis).toMatchObject({
      status,
      hasLeaseSignal: status === "rented",
      hasEvictionSignal: false,
    });
    expect(analysis.sources).toEqual(["Champ occupation"]);
  });

  // Un mot ne transforme jamais un squat ou un propriétaire occupant en bien loué ou libre : une vraie
  // contradiction s'affiche « Signaux contradictoires », une phrase sans constat ne change rien.
  it.each([
    ["squatted", "Le bien est loué suivant bail du 3 mars 2021.", "conflicting"],
    ["squatted", "Appartement libre.", "conflicting"],
    ["squatted", "Occupé sans droit ni titre par l'ancien locataire.", "occupied"],
    ["squatted", "Appartement pouvant être loué 650 € par mois.", "occupied"],
    ["owner_occupied", "Locataire en place.", "conflicting"],
    ["owner_occupied", "Bien vendu libre.", "conflicting"],
    ["owner_occupied", "Le bien n'est pas loué.", "occupied"],
    ["owner_occupied", "Éventuel locataire : se renseigner.", "occupied"],
    // un occupant sans précision peut être un locataire
    ["occupied", "Le bien est loué suivant bail du 3 mars 2021.", "rented"],
    ["rented", "Le bien est occupé par le débiteur.", "conflicting"],
    ["vacant", "Les lieux ne sont pas libres.", "conflicting"],
    // un occupant rapporté sans être constaté suffit à ne plus afficher « Libre »
    ["vacant", "Le bien semble occupé par le débiteur.", "to_confirm"],
    [
      "vacant",
      "L'adjudicataire fera son affaire personnelle de l'expulsion de tout occupant.",
      "free",
    ],
  ])("confronte le statut « %s » et « %s » : %s", (occupancy_status, description, status) => {
    expect(buildOccupancyAnalysis({ ...cleanSale, occupancy_status, description }).status).toBe(
      status,
    );
  });

  it.each([
    // « non compris » n'exclut que ce qui l'est de la vente
    ["Appartement loué 540 € par mois, charges non comprises.", "rented", "conflicting"],
    ["Local loué 850 € par mois, TVA non comprise.", "rented", "conflicting"],
    ["Le locataire en place verse 540 €, eau non comprise.", "rented", "conflicting"],
    ["Maison occupée par le débiteur, dépendances non comprises.", "occupied", "conflicting"],
    ["Bien occupé par Mme X, hors vente du mobilier.", "occupied", "conflicting"],
    ["Bien occupé par Mme X (mobilier non compris dans la vente).", "occupied", "conflicting"],
    ["Appartement libre de toute occupation, meubles non compris.", "free", "free"],
    ["Les lots 5 et 6, non compris dans la vente, sont loués.", "to_confirm", "to_confirm"],
    // une clause générale s'arrête devant un constat
    [
      "L'adjudicataire fera son affaire personnelle de l'occupation du bien actuellement occupé par le débiteur.",
      "occupied",
      "conflicting",
    ],
    [
      "L'adjudicataire fera son affaire de l'expulsion des occupants, le débiteur occupant toujours les lieux.",
      "occupied",
      "conflicting",
    ],
    [
      "L'acquéreur fera son affaire personnelle du bail en cours consenti à la société X.",
      "rented",
      "conflicting",
    ],
    [
      "L'adjudicataire fera son affaire du locataire en place, M. X, titulaire d'un bail du 3 mars 2018.",
      "rented",
      "conflicting",
    ],
    [
      "L'adjudicataire fera son affaire de l'occupation du bien, lequel est occupé par Madame X.",
      "occupied",
      "conflicting",
    ],
    [
      "L'adjudicataire fera son affaire de l'occupation : le bien est occupé par le débiteur.",
      "occupied",
      "conflicting",
    ],
    [
      "L'adjudicataire fera son affaire de l'occupation des lieux (bien occupé par le débiteur).",
      "occupied",
      "conflicting",
    ],
    [
      "L'adjudicataire fera son affaire de l'occupation, sachant que la maison est occupée par le débiteur.",
      "occupied",
      "conflicting",
    ],
    [
      "L'acquéreur poursuivra l'expulsion si, au jour de la vente, le bien est occupé par un tiers.",
      "to_confirm",
      "free",
    ],
    // une annexe énumérée avec le logement n'est pas le sujet de « libre »
    ["APPARTEMENT T3 AVEC CAVE ET GARAGE LIBRE DE TOUTE OCCUPATION.", "free", "free"],
    ["Appartement et garage libres de toute occupation.", "free", "free"],
    ["T3 + CAVE + PARKING - LIBRE D'OCCUPATION.", "free", "free"],
    ["Appartement 3 pièces\nCave et parking\nLibre de toute occupation", "free", "free"],
    ["L'appartement est loué, le parking est libre de toute occupation.", "rented", "conflicting"],
    // une hypothèse ou une règle ne cite aucun occupant
    [
      "Dans le cas où les lieux ne sont pas libres, l'adjudicataire procédera à l'expulsion.",
      "to_confirm",
      "free",
    ],
    [
      "Au cas où les lieux ne sont pas libres, l'adjudicataire en fera son affaire.",
      "to_confirm",
      "free",
    ],
    [
      "Pour le cas où le bien n'est pas libre, l'adjudicataire en fera son affaire.",
      "to_confirm",
      "free",
    ],
    ["Tant que le bien n'est pas libre, aucune indemnité n'est due.", "to_confirm", "free"],
    [
      "Aucun recours ne sera admis au motif que les lieux ne sont pas libres.",
      "to_confirm",
      "free",
    ],
    [
      "Le débiteur saisi qui demeure dans les lieux est redevable d'une indemnité d'occupation.",
      "to_confirm",
      "free",
    ],
    [
      "Le saisi qui se maintient dans les lieux est redevable d'une indemnité d'occupation.",
      "to_confirm",
      "free",
    ],
    [
      "Le débiteur qui occupe les lieux perd tout droit à compter de l'adjudication.",
      "to_confirm",
      "to_confirm",
    ],
    // dans une annonce en liste, une ligne ne porte pas sur les autres
    [
      "Appartement 2 pièces loué 450 € par mois\nUne question sur la vente ?",
      "rented",
      "conflicting",
    ],
    ["Maison\nMobilier non compris\nLouée 850 €", "rented", "conflicting"],
    ["LE BIEN DEVRA ETRE RENDU\nLIBRE DE TOUTE OCCUPATION", "to_confirm", "free"],
    // « libre après » un événement accompli
    [
      "Appartement libre de toute occupation après l'expulsion réalisée le 3 mars 2025.",
      "free",
      "free",
    ],
    ["Appartement libre de toute occupation après le départ du locataire en 2023.", "free", "free"],
    ["Appartement libre de toute occupation après le décès de la propriétaire.", "free", "free"],
    [
      "Appartement libre de toute occupation après libération par le débiteur.",
      "to_confirm",
      "free",
    ],
    // un autre bien, un projet ou une location finie
    ["Bien libre. Le gardien occupe le logement du rez-de-chaussée.", "free", "free"],
    ["Bien libre. Le vendeur, qui habite la maison voisine, assurera les visites.", "free", "free"],
    ["Bien libre de toute occupation. La maison a été louée 700 € jusqu'en 2023.", "free", "free"],
    ["Bien libre de toute occupation. Appartement facilement loué 700 €.", "free", "free"],
    [
      "Bien libre de toute occupation. Une fois rénové, l'appartement serait loué 700 €.",
      "free",
      "free",
    ],
    [
      "Si vous recherchez un investissement, cet appartement loué 620 € est fait pour vous.",
      "rented",
      "conflicting",
    ],
    // « libre » nié, partiel, à venir ou démenti
    [
      "Immeuble libre de toute occupation sauf le RDC occupé par M. X.",
      "conflicting",
      "conflicting",
    ],
    ["Le studio est libre au 1er mars, actuellement loué 400 €.", "rented", "conflicting"],
    [
      "Bien libre selon le vendeur. Mme X s'y maintient sans droit ni titre.",
      "conflicting",
      "conflicting",
    ],
    [
      "Bien libre de toute occupation. Un locataire est dans les lieux depuis 2019.",
      "conflicting",
      "conflicting",
    ],
    ["Taxe d'habitation sur les logements vacants.", "to_confirm", "free"],
    // filet : un mot d'occupation non retenu interdit « Libre » sur la foi de la source
    ["Le bien est-il occupé ?", "to_confirm", "to_confirm"],
    [
      "Si l'immeuble est loué, l'adjudicataire sera subrogé dans les droits du bailleur.",
      "to_confirm",
      "free",
    ],
    ["Les maisons sont louées.", "to_confirm", "to_confirm"],
    ["Vendu avec locataires en place.", "to_confirm", "to_confirm"],
    ["Le bien a été squatté il y a deux ans.", "to_confirm", "to_confirm"],
    ["Nul ne sait si le débiteur y demeure.", "to_confirm", "to_confirm"],
    [
      "Si l'immeuble est loué, l'adjudicataire fera son affaire du bail en cours.",
      "to_confirm",
      "free",
    ],
    [
      "L'adjudicataire fera son affaire de toute occupation, des lieux loués ou occupés.",
      "to_confirm",
      "free",
    ],
    [
      "Combles à aménager si la copropriété l'autorise Loué 600 € par mois",
      "to_confirm",
      "to_confirm",
    ],
    ["Les pièces ne disent pas si le bien est occupé.", "to_confirm", "to_confirm"],
    ["Appartement donné en location à Mme X.", "to_confirm", "to_confirm"],
    ["Le logement fait l'objet d'une location en cours.", "to_confirm", "to_confirm"],
    ["Un bail a été consenti à M. X.", "to_confirm", "to_confirm"],
    ["Mme X nous a indiqué occuper les lieux.", "to_confirm", "to_confirm"],
    [
      "Dans cette maison vit une famille ; M. X et ses enfants vivent dans deux pièces.",
      "to_confirm",
      "to_confirm",
    ],
    ["APPT T3. OCC. PAR LE PROPRIETAIRE.", "to_confirm", "to_confirm"],
    ["L'appartement constitue la résidence principale du débiteur.", "to_confirm", "to_confirm"],
    [
      "Appartement libre de tout locataire. Résidence principale du débiteur.",
      "to_confirm",
      "to_confirm",
    ],
    // une négation nette dit la même chose que la source ; bornée, elle laisse place à un occupant
    ["Le bien n'est ni loué ni occupé.", "to_confirm", "free"],
    ["Le bien n'est pas occupé.", "to_confirm", "free"],
    ["Appartement non loué.", "to_confirm", "free"],
    ["Le bien n'est pas occupé par son propriétaire.", "to_confirm", "to_confirm"],
    ["Le bien n'est pas loué meublé.", "to_confirm", "to_confirm"],
    ["Rien n'indique que le bien n'est pas occupé.", "to_confirm", "to_confirm"],
    // ni une occupation finie, ni un autre bien, ni la distribution des pièces
    ["Le locataire a quitté les lieux.", "to_confirm", "free"],
    ["Le bien n'est plus occupé.", "to_confirm", "free"],
    ["La maison voisine est louée.", "to_confirm", "free"],
    ["Le commerce du rez-de-chaussée, au pied des immeubles, reste ouvert.", "to_confirm", "free"],
    ["Sous-sol occupé par un garage.", "to_confirm", "free"],
    // « le tout » désigne l'ensemble vendu
    ["Appartement et cave, le tout occupé.", "occupied", "conflicting"],
    ["Un immeuble à usage mixte, le tout loué.", "rented", "conflicting"],
    // une mise à prix sans enchères n'est pas une hypothèse sur l'occupation
    [
      "Baisse de mise à prix en cas de carence d'enchères, bien occupé par le débiteur.",
      "occupied",
      "conflicting",
    ],
    [
      "Baisse de mise à prix en cas de désertion d'enchères, appartement libre de toute occupation.",
      "free",
      "free",
    ],
    // « non » finit le champ qui le porte
    ["Parking : non\nLoué 450 €", "rented", "conflicting"],
    ["Parking : non Loué 450 €", "rented", "conflicting"],
    ["Ascenseur : non\nLibre de toute occupation", "free", "free"],
    ["Ascenseur : non Libre de toute occupation", "free", "free"],
    // une ligne longue suivie d'une majuscule est complète
    [
      "Appartement de 62 m² à rénover, pouvant être divisé avec accord de la copropriété\nLoué 600 €",
      "rented",
      "conflicting",
    ],
    [
      "L'adjudicataire fera son affaire du départ du débiteur qui occupe les lieux.",
      "occupied",
      "conflicting",
    ],
    ["Appartement libre de toute occupation d'après le constat.", "free", "free"],
    // « libre » n'est pas démenti par une location passée ou niée
    ["Appartement libre de toute occupation. Il a été loué par le passé.", "free", "free"],
    ["Appartement libre de toute occupation. Il a longtemps été loué.", "free", "free"],
    ["Appartement libre de toute occupation. Il a été occupé pendant dix ans.", "free", "free"],
    ["Appartement libre de toute occupation. Il n'est loué à personne.", "free", "free"],
  ])("lit « %s » : %s, et %s si la source dit le bien vacant", (description, status, vacant) => {
    const read = (occupancy_status: string) =>
      buildOccupancyAnalysis({ ...cleanSale, occupancy_status, description }).status;
    expect(read("unknown")).toBe(status);
    expect(read("vacant")).toBe(vacant);
  });

  it.each([
    "Tous les lots sont loués.",
    "La maison est habitée.",
    "Loué, loyer non communiqué.",
    "Libre de toute occupation : non",
  ])("ne dit jamais « Libre » sur « %s », même si la source dit le bien vacant", (description) => {
    const sale = { ...cleanSale, occupancy_status: "vacant", description };
    expect(buildOccupancyAnalysis(sale).status).toBe("to_confirm");
  });

  it("montre les deux indices d'une contradiction lue dans un même texte", () => {
    const analysis = buildOccupancyAnalysis({
      ...cleanSale,
      occupancy_status: "unknown",
      description: "Maison occupée par le propriétaire. Studio loué.",
    });
    expect(analysis.status).toBe("conflicting");
    expect(analysis.evidence.map((item) => item.status)).toEqual([
      "to_confirm",
      "rented",
      "occupied",
    ]);
  });

  it("lit un long texte sans ponctuation en temps raisonnable", () => {
    for (const word of ["loue ", "occupe ", "bien libre ", "voisin loue ", "a. ", "libre, "]) {
      const description = word.repeat(Math.ceil(40_000 / word.length));
      const start = performance.now();
      buildOccupancyAnalysis({ ...cleanSale, occupancy_status: "unknown", description });
      // Moins de 100 ms mesurés ; la marge évite un échec sur une machine chargée.
      expect(performance.now() - start, word).toBeLessThan(500);
    }
  });

  it("n'annonce aucun délai de libération sur la foi d'une clause générale", () => {
    const analysis = buildOccupancyAnalysis({
      ...cleanSale,
      occupancy_status: "vacant",
      description:
        "Appartement libre. L'adjudicataire fera son affaire personnelle de l'expulsion de tout occupant.",
    });
    expect(analysis).toMatchObject({ status: "free", hasEvictionSignal: false });
  });

  it.each(["Monsieur Paul EXEMPLE", "EXEMPLE", "M. EXEMPLE et Mme MODELE"])(
    "ne montre jamais le preneur d'un bail : %s",
    (holder) => {
      const analysis = buildOccupancyAnalysis({
        ...cleanSale,
        occupancy_status: null,
        description: `Bail d'habitation du 1er mars 2020 au profit de ${holder}.`,
      });
      expect(analysis.status).toBe("rented");
      expect(JSON.stringify(analysis)).not.toMatch(/exemple|modele/i);
      expect(analysis.evidence.map((item) => item.excerpt)).toContain(
        "Bail d'habitation du 1er mars 2020 au profit d'un locataire",
      );
    },
  );

  // Statut inconnu, texte seul. Chaque règle a ses phrases : ce qui est nié, supposé ou général n'est pas
  // un constat ; ce qui est affirmé reste lu ; deux lots donnent deux constats.
  it.each([
    // « libre » nié : le bien est occupé, sans que l'on sache par qui
    ["Les lieux ne sont pas libres de toute occupation.", "occupied"],
    ["Les lieux ne sont pas libres.", "occupied"],
    ["Le bien n'est pas libre d'occupation.", "occupied"],
    ["Le bien ne sera pas libre de toute occupation au jour de la vente.", "occupied"],
    ["Bien non libre.", "occupied"],
    ["Le bien n'est pas inoccupé.", "occupied"],
    ["L'appartement est occupé et ne sera libre qu'après expulsion.", "occupied"],
    ["Le bien n'est pas libre de toute location ou occupation.", "occupied"],
    // « libre de location » nié : le bien est loué
    ["Le bien n'est pas libre de location.", "rented"],
    ["Les lieux ne sont plus libres de tout bail.", "rented"],
    ["Le logement est libre d'occupation mais n'est pas libre de location.", "conflicting"],
    ["Si le bien n'est pas libre de location, l'acquéreur reprendra le bail.", "to_confirm"],
    ["Le bien n'était pas libre de location en 2019.", "to_confirm"],
    ["L'appartement voisin n'est pas libre de location.", "to_confirm"],
    ["Le parking n'est pas libre de location.", "to_confirm"],
    // le champ dit qui occupe, ou autre chose du propriétaire
    ["Occupation : par le propriétaire", "occupied"],
    ["Occupation : propriétaire", "occupied"],
    ["Statut d'occupation : débiteurs saisis.", "occupied"],
    ["Occupation : par le propriétaire voisin", "to_confirm"],
    ["Occupation : propriétaire à contacter", "to_confirm"],
    ["Occupation : propriétaire non occupant", "to_confirm"],
    ["Indemnité d'occupation : propriétaire", "to_confirm"],
    // le débiteur vit sur place, ou « demeure » dit autre chose
    ["Le débiteur demeure sur place.", "occupied"],
    ["Les débiteurs demeurent toujours dans les lieux.", "occupied"],
    ["Le débiteur ne demeure plus sur place.", "to_confirm"],
    ["Le débiteur demeurait sur place.", "to_confirm"],
    ["Le débiteur demeurerait sur place.", "to_confirm"],
    ["Si le débiteur demeure sur place, il devra une indemnité.", "to_confirm"],
    ["Le propriétaire voisin demeure sur place.", "to_confirm"],
    ["Le débiteur demeure redevable des charges.", "to_confirm"],
    // bail au profit de quelqu'un : en cours, ou fini, projeté, supposé, d'un autre bien
    ["Bail d'habitation au profit d'un tiers.", "rented"],
    ["Un bail d'habitation a été consenti le 1er mars 2020 au profit d'un tiers.", "rented"],
    ["Aucun bail d'habitation au profit d'un tiers.", "to_confirm"],
    ["Ancien bail d'habitation au profit d'un tiers.", "to_confirm"],
    ["Bail d'habitation au profit d'un tiers. Ce bail a été résilié.", "to_confirm"],
    ["Projet de bail d'habitation au profit d'un tiers.", "to_confirm"],
    ["Le bien était loué à un tiers, le bail est résilié.", "to_confirm"],
    ["Le contrat de location est résilié, moyennant un loyer mensuel de 500 euros.", "to_confirm"],
    ["Le bien est loué suivant bail résilié.", "to_confirm"],
    ["Loué suivant bail commercial expiré le 30 juin 2023.", "to_confirm"],
    ["Projet de bail commercial en cours de négociation.", "to_confirm"],
    ["Le garage est loué.", "to_confirm"],
    ["Le bien est loué à ce jour.", "rented"],
    ["Le bien est loué, le locataire a donné congé pour le 30 juin.", "rented"],
    ["Le bail expire le 30 juin 2028, le bien est loué.", "rented"],
    ["Le bien est actuellement loué, l'ancien bail ayant expiré.", "rented"],
    ["Appartement voisin de la gare, loué à un tiers.", "rented"],
    ["Un parking loué.", "rented"],
    ["La maison voisine est louée et le bien est loué.", "rented"],
    // occupant parti, ou qui y vit encore
    ["Le débiteur ne réside plus dans les lieux.", "to_confirm"],
    ["Le débiteur n'habite plus les lieux.", "to_confirm"],
    ["Le propriétaire n'y habite plus.", "to_confirm"],
    ["La partie saisie n'occupe plus le bien.", "to_confirm"],
    ["Le débiteur réside dans les lieux.", "occupied"],
    ["Le débiteur n'occupe plus que l'étage.", "occupied"],
    ["Le débiteur ne travaille plus et réside dans les lieux.", "occupied"],
    // « libre » promis ou mis en doute
    ["Le bien sera libre de location.", "to_confirm"],
    ["Il n'est pas certain que le bien soit libre de toute occupation.", "to_confirm"],
    ["Le bien devrait être libre de toute occupation.", "to_confirm"],
    ["Le bien est libre à la vente.", "free"],
    ["Le bien sera vendu libre de toute occupation.", "free"],
    ["Si un bail d'habitation a été consenti au profit d'un tiers, il se poursuit.", "to_confirm"],
    [
      "L'appartement voisin fait l'objet d'un bail d'habitation au profit d'un tiers.",
      "to_confirm",
    ],
    ["Bail d'habitation au profit d'un tiers pour le garage.", "to_confirm"],
    // location ou occupant niés : rien n'est dit du reste
    ["Aucun locataire, aucun bail en cours.", "to_confirm"],
    ["Le bien n'est pas loué.", "to_confirm"],
    ["Maison non louée.", "to_confirm"],
    ["Le logement n'est ni loué ni occupé.", "to_confirm"],
    ["Il n'y a pas de locataire.", "to_confirm"],
    ["Sans locataire ni occupant.", "to_confirm"],
    ["Absence d'occupant constatée par le commissaire de justice.", "to_confirm"],
    ["Aucun occupant n'a été rencontré.", "to_confirm"],
    ["Le bien n'est plus occupé depuis 2023.", "to_confirm"],
    ["Le locataire a quitté les lieux en mars 2024.", "to_confirm"],
    ["Le bien n'est pas loué. Il est occupé par le débiteur.", "occupied"],
    ["Il est occupé par le débiteur, qui n'est pas locataire.", "occupied"],
    // possibilité
    ["Appartement pouvant être loué 650 € par mois.", "to_confirm"],
    ["Le bien peut être loué meublé.", "to_confirm"],
    ["Studio destiné à être loué.", "to_confirm"],
    ["Le bien peut être loué ; loyer de 700 € envisageable.", "to_confirm"],
    ["Le bien serait loué.", "to_confirm"],
    // clause générale
    ["L'adjudicataire fera son affaire personnelle de l'expulsion de tout occupant.", "to_confirm"],
    ["En cas d'occupation, l'expulsion de l'occupant sera à sa charge.", "to_confirm"],
    ["Il sera subrogé dans les droits du locataire, le cas échéant.", "to_confirm"],
    ["Expulsion des occupants éventuels aux frais de l'acquéreur.", "to_confirm"],
    ["Si le bien est loué, l'adjudicataire supportera le bail.", "to_confirm"],
    ["L'immeuble sera vendu libre ou occupé, sans garantie.", "to_confirm"],
    ["Le vendeur ne garantit pas que le bien soit libre de toute occupation.", "to_confirm"],
    ["État des risques pour l'information des acquéreurs et des locataires.", "to_confirm"],
    ["Le bien est-il loué ?", "to_confirm"],
    // plusieurs lots, plusieurs phrases
    ["Lot 1 : appartement loué. Lot 2 : appartement libre.", "conflicting"],
    ["Immeuble : logement vacant au 2e étage, trois logements occupés.", "conflicting"],
    ["Un local commercial loué et un appartement vide.", "conflicting"],
    ["Maison occupée par le propriétaire ; studio loué.", "conflicting"],
    ["Appartement libre. Parking loué 80 € par mois.", "free"],
    ["Appartement libre. Les charges récupérables sont dues par le locataire.", "free"],
    // constats clairs
    ["Libre de toute location et occupation.", "free"],
    ["Occupé par le débiteur.", "occupied"],
    ["Occupé sans droit ni titre.", "occupied"],
    ["Logement squatté depuis plusieurs mois.", "occupied"],
    ["Lors de la visite du 03.03.2025, le logement était occupé par M. Martin.", "occupied"],
    ["Loué suivant bail du 3 mars 2021, loyer mensuel 650 €.", "rented"],
    ["Loué à M. Durand depuis 2019, loyer de 1.200 € par mois.", "rented"],
    ["Appartement non meublé loué 500 €.", "rented"],
    ["Appartement loué, l'adjudicataire fera son affaire personnelle du bail en cours.", "rented"],
    // distribution du bien, équipement : pas un occupant
    ["Le rez-de-chaussée est occupé par une cuisine et un séjour.", "to_confirm"],
    ["L'étage est occupé par trois grandes chambres et un dressing.", "to_confirm"],
    ["Maison murée, porte anti-squat.", "to_confirm"],
    // autre chose que le bien vendu : le reste de l'immeuble, le quartier, un lot hors vente
    ["Surface habitée : 85 m²", "to_confirm"],
    ["Copropriété de 24 lots principalement occupés par leurs propriétaires.", "to_confirm"],
    ["Nature des parties : privatives occupées", "to_confirm"],
    ["Prix au m² des biens loués dans le quartier : 12 €", "to_confirm"],
    ["Les lots 5 et 6, non compris dans la vente, sont loués.", "to_confirm"],
    // un bien libre le reste quand la phrase voisine parle d'autre chose
    [
      "Appartement libre de toute occupation. Le rez-de-chaussée de l'immeuble est occupé par une banque.",
      "free",
    ],
    [
      "Appartement vendu libre. Le local commercial du rez-de-chaussée est loué à une boulangerie.",
      "free",
    ],
    [
      "Copropriété : 85 % des lots occupés par leurs propriétaires. Bien vendu libre de toute occupation.",
      "free",
    ],
    ["Libre de toute occupation. Le rez-de-chaussée est occupé par un grand séjour.", "free"],
    ["Bien libre de toute occupation. Surface habitée : 85 m².", "free"],
    ["Bien libre de toute occupation. Les occupants ont restitué les clés le 4 mai 2024.", "free"],
    ["Bien libre de toute occupation. Il était loué 650 € par mois jusqu'en 2023.", "free"],
    ["Appartement libre de tout occupant avec cave et parking loué.", "free"],
    // il ne l'est plus quand elle parle de lui
    ["Le logement est vendu libre ; il est occupé par le débiteur.", "conflicting"],
    ["Lot 1 : studio libre. Lot 2 : locataire en place.", "conflicting"],
    ["Le studio est vacant ; les deux autres logements sont loués.", "conflicting"],
    [
      "Lors de notre visite, les lieux étaient occupés par Madame X. Le bien sera vendu libre de toute occupation.",
      "conflicting",
    ],
    ["Bien libre de toute occupation. Le saisi y réside toujours.", "conflicting"],
    // « libre de tout bail » dit l'absence de bail, pas l'absence d'occupant
    ["Libre de tout bail.", "to_confirm"],
    ["Bien libre de tout locataire, le propriétaire y réside.", "occupied"],
    ["Bien libre de tout locataire ; Monsieur X, débiteur, y demeure.", "occupied"],
    ["Le bien est libre de tout bail. La partie saisie y réside avec sa famille.", "occupied"],
    ["Libre de toute location ; le débiteur se maintient dans les lieux.", "occupied"],
    ["Les lieux sont libres de toute location mais occupés par le saisi.", "occupied"],
    // « libre » promis, dû, supposé ou d'autre chose que le bien
    ["Le saisi devra rendre les lieux libres de toute occupation.", "to_confirm"],
    ["Le vendeur s'engage à délivrer le bien libre de toute occupation.", "to_confirm"],
    [
      "Dès que le bien sera libre de toute occupation, l'adjudicataire entrera en jouissance.",
      "to_confirm",
    ],
    ["Le bien est présumé libre de toute occupation.", "to_confirm"],
    ["La maison paraît inoccupée.", "to_confirm"],
    ["Aucune garantie n'est donnée que le bien est libre de toute occupation.", "to_confirm"],
    ["Le bien sera libre au 1er janvier.", "to_confirm"],
    ["Deux emplacements de stationnement, un libre.", "to_confirm"],
    ["Une façade sur rue, trois libres", "to_confirm"],
    // entrée en jouissance
    [
      "a) Si l'immeuble est libre de location et d'occupation, à l'expiration du délai de surenchère.",
      "to_confirm",
    ],
    [
      "c) Si l'immeuble est loué partiellement, pour les parties libres selon le paragraphe a et pour les parties louées selon le paragraphe b.",
      "to_confirm",
    ],
    [
      "L'adjudicataire fera son affaire personnelle de la situation locative, le bien étant loué 600 € par mois.",
      "rented",
    ],
    // tableau mis à plat : « non » et « sans » sont la valeur du champ qui précède
    ["Ascenseur : non Loué : oui", "rented"],
    ["Parking : sans Locataire : M. X", "rented"],
    ["Bail en cours : non", "to_confirm"],
  ])("lit « %s » comme %s", (description, status) => {
    expect(
      buildOccupancyAnalysis({ ...cleanSale, occupancy_status: "unknown", description }).status,
    ).toBe(status);
  });
});
