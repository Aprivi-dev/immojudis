import { describe, expect, it } from "vitest";
import { EXAMPLE_MARKET_ESTIMATE, EXAMPLE_SALE } from "@/lib/example-sale";
import { buildNearbyServicesAnalysis } from "@/lib/nearby-services";
import { buildNeighborhoodAnalysis } from "@/lib/neighborhood-analysis";
import { buildStreetFacadeAnalysis } from "@/lib/street-facade-analysis";
import type { AuctionSale } from "@/lib/types";

describe("neighborhood analysis", () => {
  it("does not count coordinates and unmeasured services as documented dimensions", () => {
    const sale = {
      ...EXAMPLE_SALE,
      description: null,
      source_description: null,
      llm_display_description: null,
      about_description: null,
      investment_summary: null,
      risk_notes: null,
      source_blocks: {},
      source_blocks_by_source: {},
      score_factors: [],
      risks: [],
    };
    const input = {
      sale,
      nearbyServices: buildNearbyServicesAnalysis(sale),
      streetFacade: buildStreetFacadeAnalysis(sale),
      environmentalContext: null,
    };
    const withMarket = buildNeighborhoodAnalysis({
      ...input,
      marketEstimate: EXAMPLE_MARKET_ESTIMATE,
    });
    expect(withMarket.status).toBe("market_only");
    expect(withMarket.dimensions).toEqual(["Marché DVF"]);
    expect(withMarket.signals.find((signal) => signal.kind === "street")?.status).toBe("to_enrich");
    const withoutMarket = buildNeighborhoodAnalysis({ ...input, marketEstimate: null });
    expect(withoutMarket.status).toBe("location_only");
    expect(withoutMarket.dimensions).toEqual([]);
    expect(withoutMarket.summary).toContain("à qualifier");
  });

  it("profiles a neighborhood from market, services, street-level map and source signals", () => {
    const nearbyServices = buildNearbyServicesAnalysis(EXAMPLE_SALE);
    const streetFacade = buildStreetFacadeAnalysis(EXAMPLE_SALE);
    const analysis = buildNeighborhoodAnalysis({
      sale: EXAMPLE_SALE,
      marketEstimate: EXAMPLE_MARKET_ESTIMATE,
      nearbyServices,
      streetFacade,
      environmentalContext: null,
    });

    expect(analysis).toMatchObject({
      available: true,
      status: "profiled",
      confidence: "medium",
      marketPositionLabel: "forte · 12 ventes · 150 m",
      locationQualityLabel: "Coordonnées exploitables",
    });
    expect(analysis.dimensions).toEqual(
      expect.arrayContaining(["Marché DVF", "Services mentionnés", "Signaux source"]),
    );
    expect(analysis.signals.find((signal) => signal.kind === "market")?.detail).toContain(
      "12 ventes comparables · ",
    );
  });

  it("montre la phrase repérée d'une longue description, pas son début", () => {
    const sale: AuctionSale = {
      ...EXAMPLE_SALE,
      source_blocks: {},
      source_blocks_by_source: {},
      risks: [],
      source_description: null,
      description: `${"Maison de village avec cave et grenier. ".repeat(8)}Rue bruyante en journée. ${"Chauffage au gaz. ".repeat(12)}`,
    };
    const { signals } = buildNeighborhoodAnalysis({
      sale,
      marketEstimate: null,
      nearbyServices: buildNearbyServicesAnalysis(sale),
      streetFacade: buildStreetFacadeAnalysis(sale),
      environmentalContext: null,
    });
    expect(signals.find(({ kind }) => kind === "source")?.detail).toMatch(
      /^… Rue bruyante en journée\. Chauffage .*gaz\. …$/,
    );
  });

  it("keeps a market-only neighborhood profile explicit", () => {
    const sale = {
      ...EXAMPLE_SALE,
      latitude: null,
      longitude: null,
      address: null,
      postal_code: null,
      city: null,
      department: null,
      title: "Bien test",
      tribunal: null,
      tribunal_name: null,
      description: null,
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
    };
    const analysis = buildNeighborhoodAnalysis({
      sale,
      marketEstimate: EXAMPLE_MARKET_ESTIMATE,
      nearbyServices: buildNearbyServicesAnalysis(sale),
      streetFacade: buildStreetFacadeAnalysis(sale),
      environmentalContext: null,
    });

    expect(analysis).toMatchObject({
      available: true,
      status: "market_only",
      confidence: "medium",
      serviceCoverageLabel: "Services à qualifier",
      locationQualityLabel: "Localisation à géocoder",
    });
    expect(analysis.decisionImpact).toContain("environnement visible");
  });

  it("marks neighborhood analysis as missing without market, location or source signals", () => {
    const sale = {
      ...EXAMPLE_SALE,
      latitude: null,
      longitude: null,
      address: null,
      postal_code: null,
      city: null,
      department: null,
      title: "Bien test",
      tribunal: null,
      tribunal_name: null,
      description: null,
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
    };
    const analysis = buildNeighborhoodAnalysis({
      sale,
      marketEstimate: null,
      nearbyServices: buildNearbyServicesAnalysis(sale),
      streetFacade: buildStreetFacadeAnalysis(sale),
      environmentalContext: null,
    });

    expect(analysis).toMatchObject({
      available: false,
      status: "missing",
      confidence: "low",
      dimensions: [],
      signals: [],
    });
    expect(analysis.limitations[0]).toContain("pas encore recoupé");
  });

  it("does not read the pipeline's own risk notes back as neighborhood signals", () => {
    const sale = {
      ...EXAMPLE_SALE,
      latitude: null,
      longitude: null,
      address: null,
      postal_code: null,
      city: null,
      department: null,
      tribunal: null,
      tribunal_name: null,
      description: null,
      source_description: null,
      llm_display_description: null,
      about_description: null,
      investment_summary: null,
      risk_notes: "Quartier calme, commerces et écoles à proximité, proche du métro.",
      source_blocks: null,
      source_blocks_by_source: null,
      score_factors: [],
      documents_rich: [],
      risks: [],
    };
    const analysis = buildNeighborhoodAnalysis({
      sale,
      marketEstimate: null,
      nearbyServices: buildNearbyServicesAnalysis(sale),
      streetFacade: buildStreetFacadeAnalysis(sale),
      environmentalContext: null,
    });

    expect(analysis).toMatchObject({ available: false, status: "missing", dimensions: [] });
  });
});

describe("phrases d'annonce lues comme un signal de quartier", () => {
  it.each([
    // Un mot à double sens hors de son contexte de lieu.
    ["Cuisine avec prise électrique et arrivée d'eau.", null],
    ["La prise de possession aura lieu après paiement du prix.", null],
    ["Prise en charge des frais par l'adjudicataire.", null],
    ["Le syndicat de la résidence prise en la personne de son syndic.", null],
    ["Une recherche de fuite a été réalisée dans la salle de bains.", null],
    ["Rapport de recherche d'amiante avant travaux.", null],
    ["Garage avec mur isolé et porte sectionnelle.", null],
    ["Grenier isolé, non aménageable.", null],
    ["Appartement bien isolé, double vitrage.", null],
    ["Maison isolée par l'extérieur en 2019.", null],
    ["Maison isolée, chauffage par pompe à chaleur.", null],
    ["Obligations du vendeur vis-à-vis de la copropriété.", null],
    ["Le bien est grevé au profit d'un parent éloigné.", null],
    // Une négation.
    ["Séjour lumineux sans vis-à-vis.", null],
    ["Terrasse sans aucun vis-à-vis.", null],
    ["Environnement sans nuisance sonore.", null],
    ["Aucun bruit relevé lors de la visite.", null],
    ["Pas de nuisance ni de vis-à-vis.", null],
    ["Nuisances : néant.", null],
    ["Terrain éloigné de toute nuisance.", null],
    ["Maison à l'écart de la route passante.", null],
    ["Aucun commerce à proximité.", null],
    ["Pavillon situé à 12 km du centre-ville.", null],
    ["Centre-ville à 12 km.", null],
    // Un diagnostic, un document ou une clause.
    ["État des nuisances sonores aériennes annexé au cahier des conditions de vente.", null],
    ["Commune couverte par un plan d'exposition au bruit.", null],
    ["Diagnostics fournis : amiante, plomb, termites, bruit.", null],
    ["L'acquéreur fera son affaire personnelle des nuisances éventuelles.", null],
    ["Cloison doublée contre le bruit.", null],
    // Des atouts.
    ["Appartement au calme, sur cour.", "positive"],
    ["Appartement au calme, sans vis-à-vis, diagnostics et bruit : voir annexes.", "positive"],
    ["Maison dans un quartier très recherché.", "positive"],
    ["Secteur recherché de la commune.", "positive"],
    ["Emplacement prisé, belle exposition.", "positive"],
    ["Situé dans l'un des quartiers les plus prisés de Nantes.", "positive"],
    ["Résidence recherchée.", "positive"],
    ["Quartier de la gare, très prisé.", "positive"],
    ["Appartement sans ascenseur en centre-ville.", "positive"],
    ["Non loin du centre-ville.", "positive"],
    ["Maison proche des commerces et des écoles.", "positive"],
    // Des points à vérifier.
    ["Immeuble en bordure d'une route passante.", "watch"],
    ["Terrain longeant la voie ferrée.", "watch"],
    ["Maison isolée, sans voisin direct.", "watch"],
    ["Bien isolé en pleine campagne.", "watch"],
    ["Corps de ferme isolé.", "watch"],
    ["Terrain éloigné des commerces.", "watch"],
    ["Maison éloignée du centre-ville.", "watch"],
    ["Chambre avec vis-à-vis important.", "watch"],
    ["Nuisances sonores liées au bar du rez-de-chaussée.", "watch"],
    ["Les occupants se plaignent du bruit de la rue.", "watch"],
    ["Diagnostics à jour. Bruit de la route perceptible.", "watch"],
  ])("%s", (source_description, expected) => {
    expect(sourceStatuses({ source_description })).toEqual(expected ? [expected] : []);
  });

  it.each([
    [{ quartier: "Très recherché" }, ["positive"]],
    [{ nuisances: "Aucune" }, []],
    [{ diagnostics: { bruit: "Zone D" } }, []],
  ])("champ de l'annonce %j", (source_blocks, expected) => {
    expect(sourceStatuses({ source_blocks })).toEqual(expected);
  });
});

function sourceStatuses(texts: Partial<AuctionSale>) {
  const sale = {
    ...EXAMPLE_SALE,
    description: null,
    source_description: null,
    source_blocks: null,
    source_blocks_by_source: null,
    risks: [],
    ...texts,
  };
  return buildNeighborhoodAnalysis({
    sale,
    marketEstimate: null,
    nearbyServices: buildNearbyServicesAnalysis(sale),
    streetFacade: buildStreetFacadeAnalysis(sale),
  })
    .signals.filter((signal) => signal.kind === "source")
    .map((signal) => signal.status);
}
