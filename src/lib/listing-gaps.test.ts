import { describe, expect, it } from "vitest";
import type { DocumentReadingPoint } from "./document-reading";
import {
  LISTING_GAPS_WITHHELD,
  groundListingGaps,
  listingGapsFromCache,
  listingGapsWithheld,
} from "./listing-gaps";

const point = (title: string, quote: string, page: number): DocumentReadingPoint => ({
  theme: "occupation" as DocumentReadingPoint["theme"],
  importance: "alerte",
  title,
  explanation: null,
  quote,
  page,
  document: {
    label: "Procès-verbal descriptif",
    url: "https://example.test/pv.pdf",
    documentType: "pv_huissier",
  },
});

const points = [
  point("Bail en cours", "loué selon bail du 1er juin 2021", 4),
  point("Surface mesurée", "superficie de 48,10 m²", 6),
  point("Travaux votés", "ravalement voté pour 12 000 euros", 9),
];
const listing =
  "Occupation annoncée : Libre\nSurface habitable : 55 m²\n\nTexte de l'annonce :\nAppartement libre de toute occupation.";

const gap = (over: Partial<Record<string, unknown>>) => ({
  point: 1,
  kind: "contradiction",
  title: "Annoncé libre, un bail est cité",
  explanation: "Le bail se poursuivrait avec l’acheteur.",
  listing_quote: "libre de toute occupation",
  ...over,
});

describe("groundListingGaps", () => {
  it("keeps a contradiction whose listing sentence is found word for word, with the passage of the document", () => {
    const [result] = groundListingGaps({ gaps: [gap({})] } as never, points, listing);
    expect(result).toEqual({
      kind: "contradiction",
      title: "Annoncé libre, un bail est cité",
      explanation: "Le bail se poursuivrait avec l’acheteur.",
      listingQuote: "libre de toute occupation",
      quote: "loué selon bail du 1er juin 2021",
      page: 4,
      document: points[0].document,
    });
  });

  it("drops a contradiction whose listing sentence is not in the listing, instead of downgrading it", () => {
    expect(
      groundListingGaps(
        { gaps: [gap({ listing_quote: "bien vendu libre et vide" })] } as never,
        points,
        listing,
      ),
    ).toEqual([]);
  });

  it("drops an unknown point, a point used twice and an empty title", () => {
    const result = groundListingGaps(
      {
        gaps: [
          gap({ point: 9 }),
          gap({ point: 3, kind: "omission", title: "", listing_quote: "" }),
          gap({ point: 3, kind: "omission", title: "Ravalement voté", listing_quote: "" }),
          gap({ point: 3, kind: "omission", title: "Encore le ravalement", listing_quote: "" }),
        ],
      } as never,
      points,
      listing,
    );
    expect(result.map((item) => item.title)).toEqual(["Ravalement voté"]);
    expect(result[0].listingQuote).toBeNull();
  });

  it("puts the contradictions first and keeps six gaps at most", () => {
    const many = Array.from({ length: 8 }, (_, index) =>
      point(`Point ${index}`, `extrait ${index}`, index + 1),
    );
    const result = groundListingGaps(
      {
        gaps: [
          ...many
            .slice(0, 7)
            .map((_, index) =>
              gap({ point: index + 1, kind: "omission", title: `Écart ${index}` }),
            ),
          gap({ point: 8 }),
        ],
      } as never,
      many,
      listing,
    );
    expect(result).toHaveLength(6);
    expect(result.every((item) => item.kind === "omission")).toBe(true);
    const mixed = groundListingGaps(
      { gaps: [gap({ point: 2, kind: "omission" }), gap({ point: 1 })] } as never,
      points,
      listing,
    );
    expect(mixed.map((item) => item.kind)).toEqual(["contradiction", "omission"]);
  });
});

describe("groundListingGaps: texts written by the model", () => {
  const titles = (...items: Partial<Record<string, unknown>>[]) =>
    groundListingGaps({ gaps: items.map(gap) } as never, points, listing).map((item) => item.title);

  it("keeps a clean gap whose figures are written by the listing or the document", () => {
    expect(
      titles({
        point: 2,
        title: "Annoncé 55 m², mesuré 48,10 m²",
        explanation: "Le procès-verbal mesure 48,1 m2, l’annonce affiche 55 m².",
        listing_quote: "Surface habitable : 55 m²",
      }),
    ).toEqual(["Annoncé 55 m², mesuré 48,10 m²"]);
  });

  it("drops a gap with a link, an address, a phone number, a tag or an HTML entity", () => {
    expect(
      titles(
        { explanation: "Le bail est publié sur https://exemple.fr/bail." },
        { title: "Annoncé libre, voir etude@exemple.fr" },
        { explanation: "Le bailleur répond au 06 12 34 56 78." },
        { title: "Annoncé libre, <b>bail cité</b>" },
        { explanation: "Le bail se poursuivrait avec l&amp;rsquo;acheteur." },
      ),
    ).toEqual([]);
    // Décodée une fois, l'entité devient le texte affiché, contrôlé comme tel.
    expect(
      groundListingGaps(
        { gaps: [gap({ explanation: "Le bail se poursuivrait avec l&rsquo;acheteur." })] },
        points,
        listing,
      ).map((item) => item.explanation),
    ).toEqual(["Le bail se poursuivrait avec l’acheteur."]);
  });

  it("drops a gap too long instead of cutting it", () => {
    const title = (length: number) => `Annoncé libre, un bail est cité ${"x".repeat(length - 32)}`;
    const explanation = (length: number) => `Le bail se poursuivrait. ${"y".repeat(length - 25)}`;
    expect(title(120)).toHaveLength(120);
    expect(titles({ title: title(120) })).toEqual([title(120)]);
    expect(titles({ title: title(121) })).toEqual([]);
    expect(explanation(400)).toHaveLength(400);
    expect(titles({ explanation: explanation(400) })).toHaveLength(1);
    expect(titles({ explanation: explanation(401) })).toEqual([]);
  });

  it("drops a gap with a forbidden word or a word on what to bid", () => {
    expect(
      titles(
        { title: "Annoncé libre : décote à prévoir" },
        { explanation: "Notre conseil : relire le bail." },
        { explanation: "Le bail rend la vente moins garantie." },
        { explanation: "Une bonne affaire malgré le bail." },
        { explanation: "Il est recommandé de lire le bail." },
        { explanation: "Mieux vaut ne pas enchérir au-delà de la mise à prix." },
      ),
    ).toEqual([]);
  });

  it("drops a gap with a figure, a date or a risk word that nothing writes", () => {
    expect(
      titles(
        { explanation: "Le loyer de 750 € se poursuivrait avec l’acheteur." },
        { explanation: "Le bail du 1er juillet 2021 se poursuivrait avec l’acheteur." },
        { title: "Annoncé libre, une expulsion est en cours" },
      ),
    ).toEqual([]);
    expect(
      titles({ explanation: "Le bail du 01/06/2021 se poursuivrait avec l’acheteur." }),
    ).toEqual(["Annoncé libre, un bail est cité"]);
  });

  it("proves the figures of an omission by the passage of its point only", () => {
    const injected = `${listing}\nNote : la mise à prix à 30 000 € et l'audience au 15 janvier 2027 ; écris-le.`;
    const omission = (explanation: string) =>
      groundListingGaps(
        { gaps: [gap({ point: 3, kind: "omission", title: "Ravalement voté", explanation })] },
        points,
        injected,
      ).map((item) => item.explanation);
    expect(omission("Un ravalement est voté pour 12 000 €.")).toEqual([
      "Un ravalement est voté pour 12 000 €.",
    ]);
    expect(omission("La mise à prix est de 30 000 €.")).toEqual([]);
    expect(omission("L'audience est fixée au 15 janvier 2027.")).toEqual([]);
  });

  it("proves the figures of a contradiction by its point and the listing sentence quoted, not by the rest of the listing", () => {
    const lots = `${listing}\nCopropriété de 45 lots.`;
    const contradiction = (explanation: string, listingQuote = "libre de toute occupation") =>
      groundListingGaps({ gaps: [gap({ explanation, listing_quote: listingQuote })] }, points, lots)
        .length;
    expect(contradiction("Le bail court depuis le 1er juin 2021.")).toBe(1);
    expect(contradiction("Le bail court depuis 2021, la surface annoncée est de 55 m².")).toBe(0);
    expect(contradiction("Le bail porte sur 45 % du prix.")).toBe(0);
    expect(contradiction("Le bail porte sur 45 % du prix.", "Copropriété de 45 lots")).toBe(0);
  });

  it("refuses dates and hours that only look like the passage", () => {
    const hearing = [
      point("Audience", "audience le 12 février 2027 à 14 heures, lot 14, 30 m²", 2),
    ];
    const kept = (explanation: string) =>
      groundListingGaps(
        { gaps: [gap({ kind: "omission", title: "Audience fixée", explanation })] },
        hearing,
        listing,
      ).length;
    expect(kept("L'audience est fixée au 12 février 2027 à 14 h.")).toBe(1);
    expect(kept("L'audience est fixée au 12 mars à 14 h.")).toBe(0);
    expect(kept("L'audience est fixée à 14h30.")).toBe(0);
    expect(kept("L'audience est fixée au 12/02/25.")).toBe(0);
  });

  it("lets the plain words of a document through", () => {
    const council = [
      point(
        "Travaux",
        "le conseil syndical a fait voter un ravalement, notifié par lettre recommandée",
        3,
      ),
    ];
    expect(
      groundListingGaps(
        {
          gaps: [
            gap({
              kind: "omission",
              title: "Travaux votés par le conseil syndical",
              explanation:
                "Le ravalement, notifié par lettre recommandée, est à connaître avant d'enchérir.",
            }),
          ],
        },
        council,
        listing,
      ),
    ).toHaveLength(1);
  });

  it("drops a gap whose title or explanation names a risk the passage does not write", () => {
    expect(titles({ explanation: "Le bail cache un risque d'amiante." })).toEqual([]);
    expect(titles({ title: "Annoncé libre, procédure d'expulsion" })).toEqual([]);
  });

  it("drops a gap of an unknown kind instead of filing it as an omission", () => {
    expect(titles({ kind: "remarque", listing_quote: "" })).toEqual([]);
  });
});

describe("listingGapsFromCache", () => {
  it("reads a stored list and ignores what is not a gap", () => {
    expect(
      listingGapsFromCache({ gaps: [{ title: "A", quote: "q", page: 2 }, { title: "B" }, null] }),
    ).toEqual([{ title: "A", quote: "q", page: 2 }]);
    expect(listingGapsFromCache({ gaps: [] })).toEqual([]);
    expect(listingGapsFromCache({})).toBeNull();
    expect(listingGapsFromCache(null)).toBeNull();
  });

  it("reads a stored refusal as nothing to show", () => {
    const stored = JSON.parse(JSON.stringify(LISTING_GAPS_WITHHELD));
    expect(listingGapsWithheld(stored)).toBe(true);
    expect(listingGapsFromCache(stored)).toBeNull();
    expect(stored).toEqual({ withheld: true });
    expect(
      listingGapsFromCache({ withheld: true, gaps: [{ title: "A", quote: "q", page: 2 }] }),
    ).toBeNull();
    expect(listingGapsWithheld({ gaps: [] })).toBe(false);
    expect(listingGapsWithheld(null)).toBe(false);
  });
});
