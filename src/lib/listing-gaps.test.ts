import { describe, expect, it } from "vitest";
import type { DocumentReadingPoint } from "./document-reading";
import { groundListingGaps, listingGapsFromCache } from "./listing-gaps";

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

describe("listingGapsFromCache", () => {
  it("reads a stored list and ignores what is not a gap", () => {
    expect(
      listingGapsFromCache({ gaps: [{ title: "A", quote: "q", page: 2 }, { title: "B" }, null] }),
    ).toEqual([{ title: "A", quote: "q", page: 2 }]);
    expect(listingGapsFromCache({ gaps: [] })).toEqual([]);
    expect(listingGapsFromCache({})).toBeNull();
    expect(listingGapsFromCache(null)).toBeNull();
  });
});
