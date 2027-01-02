import { describe, expect, it } from "vitest";
import type { DocumentReadingPoint } from "@/lib/document-reading";
import { leaseMentionSources } from "@/lib/lease-mention";
import type { AuctionSale } from "@/lib/types";

const vacant = (fields: Partial<AuctionSale> = {}) =>
  ({ occupancy_status: "vacant", ...fields }) as AuctionSale;

const point = (quote: string): DocumentReadingPoint => ({
  theme: "occupation",
  importance: "alerte",
  title: "Occupation",
  explanation: null,
  quote,
  page: 3,
  document: { label: "Procès-verbal descriptif", url: null, documentType: "pv_huissier" },
});

describe("leaseMentionSources", () => {
  it.each([
    "Le logement est loué.",
    "Appartement libre. Le logement est loué suivant bail d'habitation.",
    "L'appartement est actuellement loué.",
    "L'appartement situé au 3e étage est loué depuis 2019.",
    "Les logements sont loués meublés.",
    "Les lots sont loués.",
    "Appartement loué.",
    "Bien vendu loué.",
    "Maison actuellement louée à un couple.",
    "Bien actuellement loué",
    "Loué à un tiers.",
    "Loué depuis 2019.",
    "Loué depuis plus de dix ans.",
    "Studio occupé par un locataire.",
    "Les lieux sont occupés par des locataires.",
    "Occupé par le locataire en vertu d'un bail d'habitation.",
    "Locataire en place.",
    "Vendu avec locataires en place",
    "Le locataire est toujours en place.",
    "Bail en cours.",
    "Bail commercial en cours.",
    "Un bail d'habitation est en cours.",
    "Un bail a été consenti.",
    "Le bien est loué. Cave et parking en sous-sol.",
    "Bail en cours. Jardin de 200 m².",
    "Le bien est loué. Charges : 80 € par mois.",
    "Le bien est loué. Immeuble construit en 1975.",
    "Le bien est loué. Pas d'ascenseur.",
    "Logement loué vide depuis le 3 mars 2021.",
    "Un bail commercial a été conclu pour neuf ans.",
    "Le bien est donné à bail.",
    "Local loué moyennant un loyer mensuel de 650 €.",
    "Logement (lot n° 4) loué moyennant loyer.",
    "Les lieux sont\nloués à une société.",
  ])("cite l'annonce : %s", (source_description) => {
    expect(leaseMentionSources(vacant({ source_description }), [])).toEqual(["l’annonce"]);
  });

  it.each([
    "Le locataire est parti.",
    "La locataire est partie en mars.",
    "Le locataire a quitté les lieux.",
    "L'ancien locataire en place a restitué les clés.",
    "Vendu libre de locataire.",
    "Appartement libre de toute location ou occupation.",
    "Bien libre, sans locataire ni bail.",
    "Le bien sera libre, le locataire en place ayant donné congé.",
    "Le bien est loué, congé délivré pour le 31 mars.",
    "Locataire en place expulsé le 12 janvier.",
    "Anciennement loué.",
    "Le bien était loué jusqu'en 2019.",
    "Appartement loué de 2012 à 2019.",
    "Appartement loué en 2015.",
    "Le bien a été loué par le passé.",
    "Le précédent bail en cours a expiré.",
    "Dernier locataire en place : inconnu.",
    "Il avait été loué meublé.",
    "Un bail a été consenti en 2010 et résilié en 2018.",
    "Un bail a été consenti en 2010. Il a été résilié en 2018.",
    "Un bail a été consenti, aujourd'hui caduc.",
    "Bail en cours de résiliation.",
    "Le locataire est décédé.",
    "Il n'y a plus de locataire.",
    "Il n'y a pas de locataire en place.",
    "Jamais loué.",
    "Appartement jamais loué.",
    "Aucun bail en cours, l'ancien locataire a quitté les lieux.",
    "Aucun locataire en place.",
    "Le logement n'est pas loué.",
    "Le logement n'est\npas actuellement loué.",
    "Le logement n'est plus loué.",
    "Le logement n'est ni loué ni occupé.",
    "Bien non loué.",
    "Loyer de 700 € envisageable.",
    "Loyer mensuel estimé à 650 €.",
    "Loyer potentiel de 800 € par mois.",
    "Loyer de marché : 12 €/m².",
    "Valeur locative : 700 €.",
    "Valeur locative cadastrale de 2 300 €.",
    "Idéal pour être loué.",
    "Idéal investissement locatif.",
    "Il pourrait être loué. Loyer potentiel estimé.",
    "Peut être loué meublé.",
    "Le bien peut être loué 650 € par mois.",
    "Une fois rénové, l'appartement serait loué 900 €.",
    "Si le bien est loué, l'adjudicataire en fera son affaire.",
    "Au cas où un bail est en cours.",
    "Le bien est-il loué ?",
    "Bien loué ?",
    "Studio destiné à être loué meublé.",
    "Un appartement qui sera loué.",
    "L'acquéreur fera son affaire de tout bail en cours.",
    "Occupation à confirmer : bien loué selon un tiers.",
    "Le voisin déclare que le logement est loué.",
    "Le droit de préemption du locataire est sans objet.",
    "Parking loué en sus.",
    "Le parking du logement est loué.",
    "Appartement avec garage actuellement loué.",
    "La cave est louée à un tiers.",
    "Emplacement de stationnement loué.",
    "Le terrain est loué à un agriculteur.",
    "Chaudière louée.",
    "La chaudière de l'appartement est louée.",
    "Le compteur d'eau du logement est loué.",
    "Panneaux photovoltaïques loués à une société.",
    "Immeuble voisin loué.",
    "L'appartement voisin est loué.",
    "Les autres lots sont loués.",
    "Les logements de la résidence sont loués.",
    "Au rez-de-chaussée, un local commercial est loué.",
    "Charges récupérables sur le locataire.",
    "Taxe à la charge du locataire.",
    "Bail emphytéotique.",
    "Bail emphytéotique en cours.",
    "Bail à construction en cours.",
    "Caution versée par le locataire.",
    "Avis de valeur en tenant compte d'un bail.",
    "Le bail en cours prendra fin le 30 juin 2027.",
    "Bail en cours de signature.",
    "Bail en cours : néant",
    "Biens loués : 0",
    "Occupation : bien loué ou occupé",
    "Exemple : bien loué 700 €",
    "Un des appartements est loué.",
    "Le studio d'à côté est loué.",
    "La maison du gardien est louée.",
    "Le bien est loué. Depuis, il est vacant.",
    "Le locataire ayant rendu les clés, il est vide.",
    "Un bail a été consenti. Le bien est aujourd'hui vide.",
    "Appartement loué puis repris",
    "Le bien est loué. Les lieux ont été repris par huissier.",
    "En 2018, le bien est loué à un tiers",
    "Maison louée avant la saisie",
    "Occupé par un locataire au jour du premier constat",
    "L'appartement du dessus est loué",
    "Les appartements de la copropriété sont loués",
    "Un bail a été signé pour la fibre",
    "Rendement : appartement loué 700 €",
    "Investisseur : bien loué 700 € par mois",
    "Elle est louée pour son calme",
    "Un bail a été consenti le 3 mars 2021.",
    "Le bien est loué. Il n'est plus occupé.",
    "Appartement de trois pièces.",
  ])("ne dit rien de : %s", (source_description) => {
    expect(leaseMentionSources(vacant({ source_description }), [])).toEqual([]);
  });

  it("nomme la pièce et sa page, après l'annonce", () => {
    const points = [
      point("le logement est vide"),
      point("les lieux sont occupés par un locataire en vertu d'un bail"),
    ];
    const piece = "la pièce «\u00a0PV de commissaire de justice\u00a0», page 3";
    expect(leaseMentionSources(vacant(), points)).toEqual([piece]);
    expect(
      leaseMentionSources(vacant({ source_description: "Appartement loué." }), points),
    ).toEqual(["l’annonce", piece]);
  });

  it("lit aussi la citation d'un constat sur l'occupation", () => {
    const finding = (quote: string | null, page: number | null = 3) => ({
      subject: "occupation" as const,
      state: "to_check" as const,
      title: "",
      note: null,
      proofs: [{ quote, label: "", documentType: "pv_huissier", page, href: null }],
    });
    expect(leaseMentionSources(vacant(), [], [finding("Le logement est loué.")])).toEqual([
      "la pièce «\u00a0PV de commissaire de justice\u00a0», page 3",
    ]);
    expect(leaseMentionSources(vacant(), [], [finding(null)])).toEqual([]);
    // Sans page : l'annonce, déjà lue à part.
    expect(leaseMentionSources(vacant(), [], [finding("Le logement est loué.", null)])).toEqual([]);
  });

  it("dit le type de la pièce, jamais son libellé, qui peut nommer une personne", () => {
    const cited = (document: Record<string, string>) =>
      leaseMentionSources(
        vacant({ documents_rich: [document] as unknown as AuctionSale["documents_rich"] }),
        [],
      );
    expect(cited({ label: "Bail - M. Paul MARTIN", type: "bail" })).toEqual([
      "la pièce «\u00a0Bail / occupation\u00a0»",
    ]);
    expect(cited({ label: "bail_dupont_jean.pdf", type: "autre" })).toEqual([
      "une pièce du dossier",
    ]);
    const risks = [
      {
        risk_type: "legal",
        risk_label: "occupation",
        severity: 4,
        evidence: null,
        occurrences: [
          {
            document_label: "Constat Dupont",
            document_type: "pv_descriptif",
            page_number: 7,
            excerpt: "loué à un tiers",
          },
        ],
      },
    ] as unknown as AuctionSale["risks"];
    expect(leaseMentionSources(vacant({ risks }), [])).toEqual([
      "la pièce «\u00a0PV descriptif\u00a0», page 7",
    ]);
  });

  it.each([
    "Bail résilié",
    "Bail emphytéotique",
    "bail_ancien_locataire.pdf",
    "Bail du parking",
    "Projet de bail",
    "Congé du bail",
    "Attestation d'occupation",
  ])("ne tire rien d'une pièce nommée : %s", (label) => {
    const documents_rich = [{ label, type: "bail" }] as unknown as AuctionSale["documents_rich"];
    expect(leaseMentionSources(vacant({ documents_rich }), [])).toEqual([]);
  });

  it("ne dit rien d'un bien qui n'est pas annoncé libre", () => {
    for (const occupancy_status of ["rented", "occupied", "unknown", null]) {
      expect(
        leaseMentionSources(vacant({ occupancy_status, source_description: "Loué." }), []),
      ).toEqual([]);
    }
  });
});
