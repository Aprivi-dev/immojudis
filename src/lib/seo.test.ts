import { describe, expect, it } from "vitest";
import { formatDate } from "@/lib/format/dates";
import type { AuctionSale } from "@/lib/types";
import { resetWithdrawnSources, setWithdrawnSources } from "@/lib/withdrawn-sources";
import { getSaleProcedure } from "@/lib/sale-procedure";
import { postponedNewDay } from "@/lib/postponed-sale";
import { publicSaleOverNotice } from "@/lib/sale-over-notice";
import {
  atTribunal,
  breadcrumbStructuredData,
  GENERIC_SALE_SEO_TITLE,
  organizationStructuredData,
  SALE_TITLE_MAX_LENGTH,
  saleHeadline as headlineFor,
  saleHearingStartDate,
  saleHearingTime,
  saleReference,
  saleSeoDescription as seoDescriptionFor,
  saleSeoTitle as seoTitleFor,
  saleShortHeading,
  saleStructuredData as structuredDataFor,
  saleVenueSentence as venueSentenceFor,
  tribunalCityName,
  tribunalDisplayName,
} from "./seo";

// Le type de vente vient de la procédure lue une fois là où la vente arrive, comme sur la page
// (`src/app/sales/[id]/page.tsx`) : les cas ci-dessous restent décrits par les colonnes de la vente.
// Sans vente, le type n'est pas lu (« unknown » n'y sert pas).
const venueOf = (value: AuctionSale | null) =>
  value ? getSaleProcedure(value).venueType : "unknown";
const saleHeadline = (value: AuctionSale | null) => headlineFor(value, venueOf(value));
const saleVenueSentence = (value: AuctionSale) => venueSentenceFor(venueOf(value));
const saleSeoTitle = (value: AuctionSale | null) => seoTitleFor(value, venueOf(value));
const saleSeoDescription = (value: AuctionSale | null) => seoDescriptionFor(value, venueOf(value));
const saleStructuredData = (value: AuctionSale, context: Parameters<typeof structuredDataFor>[2]) =>
  structuredDataFor(value, venueOf(value), context);

const NOW = new Date("2026-10-09T10:00:00Z");

function sale(overrides: Partial<AuctionSale> = {}): AuctionSale {
  return {
    id: "005a914d-563c-427b-88a4-740cbf851afb",
    property_type: "apartment",
    app_surface_m2: 50,
    city: "Romainville",
    department: "93",
    sale_venue_type: "tribunal",
    sale_verification_status: "verified",
    sale_date: "2026-10-20T09:00:00+02:00",
    starting_price_eur: 85_000,
    tribunal: "TJ Bobigny",
    tribunal_name: null,
    tribunal_city: null,
    media: [{ type: "image", url: "https://media.example.test/photo.jpg" }],
    // Technical date of the row (moves with every collection run): must never be published.
    updated_at: "2026-10-18T08:00:00Z",
    ...overrides,
  } as AuctionSale;
}

describe("sale headline", () => {
  it("builds the heading announced by the plan", () => {
    expect(saleHeadline(sale())).toBe(
      "Appartement 50 m² à Romainville (93) – vente au tribunal le 20 octobre 2026",
    );
  });

  it("writes the hearing date exactly like formatDate (Paris time, day key not shifted)", () => {
    for (const saleDate of [
      "2026-10-20",
      "2026-12-31T23:30:00Z",
      "2026-07-14T22:30:00Z",
      "2026-11-01T09:30:00Z",
    ]) {
      expect(saleHeadline(sale({ sale_date: saleDate }))).toMatch(
        new RegExp(` le ${formatDate(saleDate, null)}$`),
      );
    }
    expect(saleHeadline(sale({ sale_date: "pas une date" }))).not.toContain(" le ");
  });

  it("describes the other procedures without inventing a tribunal", () => {
    expect(saleHeadline(sale({ sale_venue_type: "notary" }))).toContain("vente chez le notaire");
    expect(saleHeadline(sale({ sale_venue_type: "state" }))).toContain("vente par l’État");
  });

  it("leaves out what is unknown instead of inventing it", () => {
    expect(
      saleHeadline(sale({ app_surface_m2: null, city: null, department: null, sale_date: null })),
    ).toBe("Appartement – vente au tribunal");
    expect(saleHeadline(sale({ property_type: null }))).toMatch(/^Bien immobilier 50 m²/);
  });

  it("is the generic title when there is no sale", () => {
    expect(saleHeadline(null)).toBe(GENERIC_SALE_SEO_TITLE);
  });
});

describe("short heading of the public page", () => {
  it("names the property, its surface and its city, without the sale type nor the date", () => {
    expect(saleShortHeading(sale())).toBe("Appartement de 50 m² à Romainville");
  });

  it("leaves out what is unknown", () => {
    expect(saleShortHeading(sale({ app_surface_m2: null }))).toBe("Appartement à Romainville");
    expect(saleShortHeading(sale({ city: null }))).toBe("Appartement de 50 m²");
    expect(saleShortHeading(sale({ property_type: null, app_surface_m2: null, city: null }))).toBe(
      "Bien immobilier",
    );
    expect(saleShortHeading(null)).toBe(GENERIC_SALE_SEO_TITLE);
  });

  it("écrit la commune comme la liste, dans tous les titres de la vente", () => {
    const aix = sale({ city: "Aix-En-Provence", department: "13" });
    const graph = saleStructuredData(aix, { origin: "https://immojudis.test", now: NOW })[
      "@graph"
    ] as Array<Record<string, unknown>>;
    const breadcrumb = graph.find((node) => node["@type"] === "BreadcrumbList") as {
      itemListElement: Array<{ name: string }>;
    };
    const about = graph[0].about as { name: string; address: { addressLocality: string } };

    expect(saleShortHeading(aix)).toBe("Appartement de 50 m² à Aix-en-Provence");
    expect(saleSeoTitle(aix)).toBe("Appartement à Aix-en-Provence – enchères");
    expect(saleSeoDescription(aix)).toMatch(/^Appartement 50 m² à Aix-en-Provence \(13\), vente/);
    expect(saleHeadline(aix)).toMatch(/^Appartement 50 m² à Aix-en-Provence \(13\) – /);
    expect(breadcrumb.itemListElement.at(-1)?.name).toBe("Appartement de 50 m² à Aix-en-Provence");
    expect(about.name).toBe("Appartement à Aix-en-Provence");
    expect(about.address.addressLocality).toBe("Aix-en-Provence");
    expect(JSON.stringify(graph)).not.toContain("Aix-En-Provence");
  });

  it("says the type of sale in full at the head of the subtitle", () => {
    expect(saleVenueSentence(sale())).toBe("Vente au tribunal");
    expect(saleVenueSentence(sale({ sale_venue_type: "notary" }))).toBe("Vente chez le notaire");
    expect(saleVenueSentence(sale({ sale_venue_type: "state" }))).toBe("Vente par l’État");
  });

  it("never gives two different lots the same reference", () => {
    const first = saleReference("005a914d-563c-427b-88a4-740cbf851afb");
    const second = saleReference("0f1e2d3c-563c-427b-88a4-740cbf851afb");
    expect(first).toBe("005a914d");
    expect(first).not.toBe(second);
  });
});

describe("sale title", () => {
  it("never contains the site name (the layout template adds it)", () => {
    for (const candidate of [sale(), sale({ sale_venue_type: "state" }), null]) {
      expect(saleSeoTitle(candidate)).not.toMatch(/immojudis/i);
    }
    expect(GENERIC_SALE_SEO_TITLE).not.toMatch(/immojudis/i);
  });

  it("stays within 60 characters once the layout suffix is added", () => {
    const long = sale({ city: "Saint-Rémy-lès-Chevreuse-sur-Mer-de-la-Vallée", department: "78" });
    for (const candidate of [sale(), long, sale({ city: null })]) {
      const title = saleSeoTitle(candidate);
      expect(title.length).toBeLessThanOrEqual(SALE_TITLE_MAX_LENGTH);
      expect(`${title} - Immojudis`.length).toBeLessThanOrEqual(60);
    }
  });

  it("keeps the most informative variant that fits, always with a search word", () => {
    expect(saleSeoTitle(sale())).toBe("Appartement à Romainville – vente au tribunal");
    expect(saleSeoTitle(sale({ city: "Pau", department: "64", app_surface_m2: 80 }))).toBe(
      "Appartement 80 m² à Pau (64) – vente au tribunal",
    );
    expect(saleSeoTitle(sale({ city: "Saint-Germain-en-Laye" }))).toBe(
      "Appartement à Saint-Germain-en-Laye – enchères",
    );
  });

  it("puts « enchères » or « vente » in the title of every kind of sale", () => {
    const tokens: [Partial<AuctionSale>, string][] = [
      [{ sale_venue_type: "tribunal" }, "vente au tribunal"],
      [{ sale_venue_type: "notary" }, "enchères notaire"],
      [{ sale_venue_type: "state" }, "vente par l’État"],
      [{ sale_venue_type: "online" }, "enchères en ligne"],
    ];
    for (const [overrides, token] of tokens) {
      const title = saleSeoTitle(sale({ city: "Pau", department: "64", ...overrides }));
      expect(title, token).toContain(token);
      expect(title.length).toBeLessThanOrEqual(SALE_TITLE_MAX_LENGTH);
    }
    for (const candidate of [
      sale({ city: null }),
      sale({ city: "Saint-Rémy-lès-Chevreuse-sur-Mer-de-la-Vallée", department: "78" }),
      sale({ sale_venue_type: "notary", city: "Collonges-sous-Salève", department: "74" }),
    ]) {
      expect(saleSeoTitle(candidate)).toMatch(/enchères|vente/);
    }
  });

  it("does not repeat the tribunal wording", () => {
    for (const name of ["TJ Bobigny", "Tribunal judiciaire de Bobigny"]) {
      const text = `${saleSeoTitle(sale({ tribunal: name }))} ${saleSeoDescription(sale({ tribunal: name }))}`;
      expect(text).not.toMatch(/tribunal\s+tribunal/i);
    }
  });
});

describe("sale description", () => {
  it("starts with a capital and names the tribunal once", () => {
    const description = saleSeoDescription(sale());
    expect(description).toMatch(/^[A-ZÀÂÉÈÊÎÔÛ]/);
    expect(description).toContain("au tribunal judiciaire de Bobigny le 20 octobre 2026");
    expect(description).toContain("Mise à prix : 85 000 €");
    expect(description).toMatch(/\.$/); // never cut in the middle of a sentence
    expect(description).not.toMatch(/au tribunal Tribunal/);
    expect(description.length).toBeLessThanOrEqual(158);
  });

  it("has a generic, accented fallback", () => {
    expect(saleSeoDescription(null)).toMatch(/^Vente aux enchères immobilière/);
  });
});

describe("tribunal names", () => {
  it.each([
    ["TJ Perpignan", "Perpignan"],
    ["Tribunal judiciaire de Bordeaux", "Bordeaux"],
    ["TJ d'Aix-en-Provence", "Aix-en-Provence"],
    ["Tribunal judiciaire d’Avignon", "Avignon"],
    ["TJ", null],
  ])("reduces %s to its city", (raw, city) => {
    expect(tribunalCityName(raw)).toBe(city);
  });

  it("writes the article correctly", () => {
    expect(tribunalDisplayName({ tribunal: "TJ Perpignan" })).toBe(
      "Tribunal judiciaire de Perpignan",
    );
    expect(tribunalDisplayName({ tribunal: "TJ Avignon" })).toBe("Tribunal judiciaire d’Avignon");
    expect(tribunalDisplayName({ tribunal: "TJ Le Mans" })).toBe("Tribunal judiciaire du Mans");
    expect(tribunalDisplayName({ tribunal: "Tribunal de proximité de Lunel" })).toBe(
      "Tribunal de proximité de Lunel",
    );
  });
});

describe("court in a sentence", () => {
  it("takes the article for a tribunal and keeps 'auprès de' for anything else", () => {
    expect(atTribunal("Tribunal judiciaire de Bordeaux")).toBe(
      "au tribunal judiciaire de Bordeaux",
    );
    expect(atTribunal("TJ Nantes")).toBe("au tribunal judiciaire de Nantes");
    expect(atTribunal("Étude de Me Dupont")).toBe("auprès de Étude de Me Dupont");
  });
});

describe("hearing time", () => {
  it("only shows a time that is really known", () => {
    expect(saleHearingTime("2026-10-23T00:00:00+00:00")).toBeNull();
    expect(saleHearingTime("2026-10-22T22:00:00+00:00")).toBeNull(); // midnight in Paris
    expect(saleHearingTime("2026-10-20T07:30:00+00:00")).toBe("9 h 30");
    expect(saleHearingStartDate("2026-10-23T00:00:00+00:00")).toBe("2026-10-23");
    expect(saleHearingStartDate("2026-10-20T07:30:00+00:00")).toBe("2026-10-20T07:30:00.000Z");
  });
});

describe("sale structured data", () => {
  const origin = "https://immojudis.com";

  it("ends with a breadcrumb: Accueil, Ventes, the department, the sale itself", () => {
    const data = saleStructuredData(sale(), { origin, now: NOW }) as {
      "@graph": Array<Record<string, unknown>>;
    };
    const breadcrumb = data["@graph"].at(-1)!;
    expect(breadcrumb["@type"]).toBe("BreadcrumbList");
    expect(breadcrumb.itemListElement).toEqual([
      { "@type": "ListItem", position: 1, name: "Accueil", item: origin },
      { "@type": "ListItem", position: 2, name: "Ventes", item: `${origin}/sales` },
      {
        "@type": "ListItem",
        position: 3,
        name: "Seine-Saint-Denis",
        item: `${origin}/ventes-encheres-immobilieres/seine-saint-denis`,
      },
      {
        "@type": "ListItem",
        position: 4,
        // Le même libellé que le fil d'Ariane visible et le titre de la page.
        name: "Appartement de 50 m² à Romainville",
        item: `${origin}/sales/005a914d-563c-427b-88a4-740cbf851afb`,
      },
    ]);
  });

  it("publishes dateModified only from the date of the last visible change", () => {
    const listingOf = (overrides: Partial<AuctionSale>) =>
      (
        saleStructuredData(sale(overrides), { origin, now: NOW }) as {
          "@graph": Array<Record<string, unknown>>;
        }
      )["@graph"][0];

    // Known date: published, in ISO form.
    expect(listingOf({ content_changed_at: "2026-10-20T09:30:00Z" }).dateModified).toBe(
      "2026-10-20T09:30:00.000Z",
    );
    // No reliable date: nothing, even though `updated_at` is filled.
    for (const content_changed_at of [null, undefined, "pas une date"]) {
      const listing = listingOf({ content_changed_at });
      expect(listing, String(content_changed_at)).not.toHaveProperty("dateModified");
    }
    expect(JSON.stringify(listingOf({}))).not.toContain("2026-10-18");
  });

  it("builds a breadcrumb for an information page", () => {
    expect(breadcrumbStructuredData(origin, [{ name: "Offres", path: "/offres" }])).toEqual({
      "@type": "BreadcrumbList",
      itemListElement: [
        { "@type": "ListItem", position: 1, name: "Accueil", item: origin },
        { "@type": "ListItem", position: 2, name: "Offres", item: `${origin}/offres` },
      ],
    });
  });

  it("uses absolute URLs and the facts of the page", () => {
    const data = saleStructuredData(sale(), { origin, now: NOW }) as {
      "@graph": Array<Record<string, unknown>>;
    };
    const listing = data["@graph"][0];
    expect(listing["@type"]).toBe("RealEstateListing");
    expect(listing.url).toBe(`${origin}/sales/005a914d-563c-427b-88a4-740cbf851afb`);
    expect(listing.image).toEqual(["https://media.example.test/photo.jpg"]);
    expect(JSON.stringify(data)).not.toMatch(/"url":"\//);
  });

  it("gives the closing day of a sale open to bids for several days, not its opening", () => {
    const value = sale({ sale_venue_type: "notary" });
    const closesAt = "2026-10-28T12:00:00+01:00";
    expect(headlineFor(value, "notary", { closesAt })).toMatch(
      / – vente chez le notaire · clôture le 28 octobre 2026$/,
    );
    expect(seoDescriptionFor(value, "notary", { closesAt })).toContain(
      ", vente chez le notaire, clôture le 28 octobre 2026. Mise à prix",
    );
  });

  it("describes the starting price as an opening bid, not an asking price", () => {
    const data = saleStructuredData(sale(), { origin, now: NOW }) as {
      "@graph": Array<{ offers?: Record<string, unknown> }>;
    };
    const offers = data["@graph"][0].offers!;
    expect(offers).not.toHaveProperty("price");
    expect(offers.priceSpecification).toMatchObject({ name: "Mise à prix", price: 85_000 });
    // Nothing verifies that the sale is available (or not): the offer carries no availability.
    expect(offers).not.toHaveProperty("availability");
  });

  it("never claims SoldOut once the hearing is over: the offer has no availability at all", () => {
    const data = saleStructuredData(sale({ sale_date: "2026-10-01T09:00:00+02:00" }), {
      origin,
      now: NOW,
    }) as { "@graph": Array<{ offers?: Record<string, unknown> }> };
    expect(data["@graph"][0].offers).toBeDefined();
    expect(data["@graph"][0].offers).not.toHaveProperty("availability");
    expect(JSON.stringify(data)).not.toMatch(/SoldOut|LimitedAvailability/);
  });

  it.each([
    [
      { status: "postponed", postponed_new_date: "2026-10-20T09:00:00+02:00" },
      "EventRescheduled",
      "Vente reportée au 20 octobre 2026",
    ],
    [{ status: "postponed" }, "EventPostponed", "Vente reportée · nouvelle date à confirmer"],
    // Nouvelle date passée : le titre la dit à confirmer, l'événement aussi.
    [
      {
        status: "postponed",
        sale_date: "2026-10-01T09:00:00+02:00",
        postponed_new_date: "2026-10-01T09:00:00+02:00",
      },
      "EventPostponed",
      "Vente reportée · nouvelle date à confirmer",
    ],
    [{ status: "upcoming" }, "EventScheduled", null],
  ])("dit d'une vente %o son statut, sans la date enregistrée : %s", (overrides, event, status) => {
    const value = sale(overrides);
    const over = publicSaleOverNotice(value, venueOf(value), NOW)?.status;
    const newDay = postponedNewDay(value.postponed_new_date, undefined, NOW);
    const context = { origin, over, newDay };
    const { "@graph": graph } = structuredDataFor(value, venueOf(value), context) as {
      "@graph": Array<Record<string, unknown>>;
    };
    expect(graph[1].eventStatus).toBe(`https://schema.org/${event}`);
    const { name, description } = graph[0] as { name: string; description: string };
    if (!status) {
      expect(name).toMatch(/ le 20 octobre 2026$/);
      return;
    }
    expect(name).toContain(` – vente au tribunal · ${status.replace("Vente", "vente")}`);
    expect(description).toContain(`, vente au tribunal judiciaire de Bobigny. ${status}. Mise à`);
    expect(description.length).toBeLessThanOrEqual(158);
  });

  it("adds the hearing as an event only when date and court are known", () => {
    const withEvent = saleStructuredData(sale(), { origin, now: NOW }) as {
      "@graph": Array<Record<string, unknown>>;
    };
    expect(withEvent["@graph"]).toHaveLength(3);
    expect(withEvent["@graph"][1]).toMatchObject({
      "@type": "Event",
      startDate: "2026-10-20T07:00:00.000Z",
      location: {
        name: "Tribunal judiciaire de Bobigny",
        address: { addressLocality: "Bobigny" },
      },
    });
    for (const incomplete of [
      sale({ sale_date: null }),
      sale({ tribunal: null }),
      sale({ sale_venue_type: "notary" }),
    ]) {
      const data = saleStructuredData(incomplete, { origin, now: NOW }) as {
        "@graph": unknown[];
      };
      expect(data["@graph"].map((node) => (node as { "@type": string })["@type"])).toEqual([
        "RealEstateListing",
        "BreadcrumbList",
      ]);
    }
  });

  it("only uses images the sale page itself would show", () => {
    const image = (media: unknown) => {
      const data = saleStructuredData(sale({ media } as Partial<AuctionSale>), {
        origin,
        now: NOW,
      }) as { "@graph": Array<Record<string, unknown>> };
      return data["@graph"][0].image;
    };
    // Logo and navigation assets are skipped for the next real photo.
    expect(
      image([
        { type: "image", url: "https://media.example.test/assets/logo.png" },
        { type: "image", url: "https://media.example.test/photo.jpg" },
      ]),
    ).toEqual(["https://media.example.test/photo.jpg"]);
    // A photo hosted by a source withdrawn from the catalogue never reaches the structured data.
    setWithdrawnSources(["licitor"]);
    try {
      expect(
        image([{ type: "image", url: "https://www.licitor.com/photos/1.jpg" }]),
      ).toBeUndefined();
    } finally {
      resetWithdrawnSources();
    }
    // No plain http, no non-image media, nothing usable: no image property at all.
    expect(image([{ type: "image", url: "http://media.example.test/photo.jpg" }])).toBeUndefined();
    expect(image([{ type: "video", url: "https://media.example.test/clip.jpg" }])).toBeUndefined();
    expect(image([{ type: "image", url: "https://media.example.test/doc.pdf" }])).toBeUndefined();
  });

  it("omits the offer and the image when the page has none", () => {
    const data = saleStructuredData(sale({ starting_price_eur: null, media: [] }), {
      origin,
      now: NOW,
    }) as { "@graph": Array<Record<string, unknown>> };
    expect(data["@graph"][0]).not.toHaveProperty("offers");
    expect(data["@graph"][0]).not.toHaveProperty("image");
  });
});

describe("organization structured data", () => {
  it("declares the organization with an absolute logo and the website search", () => {
    const data = organizationStructuredData("https://immojudis.com") as {
      "@graph": Array<Record<string, unknown>>;
    };
    const [organization, website] = data["@graph"];
    expect(organization).toMatchObject({
      "@type": "Organization",
      name: "Immojudis",
      logo: { url: "https://immojudis.com/icon-512.png" },
    });
    expect(website).toMatchObject({
      "@type": "WebSite",
      url: "https://immojudis.com",
      potentialAction: {
        target: { urlTemplate: "https://immojudis.com/sales?q={search_term_string}" },
      },
    });
  });
});
