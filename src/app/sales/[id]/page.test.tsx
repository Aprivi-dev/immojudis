import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  lookup: vi.fn(),
  rent: vi.fn(),
  tension: vi.fn(),
  partialRights: vi.fn(async (): Promise<boolean | null> => false),
}));

vi.mock("@/lib/public-sale.server", () => ({ lookupPublicSale: mocks.lookup }));
vi.mock("@/lib/rent-reference.server", () => ({
  loadSaleRentReference: mocks.rent,
  loadSaleHousingTension: mocks.tension,
}));
vi.mock("@/lib/partial-rights.server", () => ({ saleMentionsPartialRights: mocks.partialRights }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw Object.assign(new Error("NEXT_HTTP_ERROR_FALLBACK;404"), {
      digest: "NEXT_HTTP_ERROR_FALLBACK;404",
    });
  },
  // Same digest shape as the real one: NEXT_REDIRECT;<type>;<url>;<status>;
  permanentRedirect: (url: string) => {
    throw Object.assign(new Error("NEXT_REDIRECT"), {
      digest: `NEXT_REDIRECT;replace;${url};308;`,
    });
  },
}));
vi.mock("./sale-detail-page", () => ({
  SaleDetailPage: ({
    id,
    rentReference,
    housingTension,
    rentalYield,
    partialRights,
  }: {
    id: string;
    rentReference?: { source: string } | null;
    housingTension?: { zoning: string } | null;
    rentalYield?: { kind: string } | null;
    partialRights?: boolean | null;
  }) => (
    <div
      data-testid="detail"
      data-rent-source={rentReference?.source ?? "none"}
      data-tension={housingTension?.zoning ?? "none"}
      data-yield={rentalYield?.kind ?? "none"}
      data-partial-rights={String(partialRights)}
    >
      {id}
    </div>
  ),
}));

import { saleOverStatus } from "@/lib/sale-over-notice";
import type { AuctionSale } from "@/lib/types";
import Page, { generateMetadata, generateStaticParams, revalidate } from "./page";

const ID = "005a914d-563c-427b-88a4-740cbf851afb";
const sale = {
  id: ID,
  property_type: "apartment",
  app_surface_m2: 50,
  city: "Romainville",
  department: "93",
  sale_venue_type: "tribunal",
  sale_verification_status: "verified",
  sale_date: "2099-10-20T09:00:00+02:00",
  starting_price_eur: 85_000,
  tribunal: "TJ Bobigny",
  media: [{ type: "image", url: "https://media.example.test/photo.jpg" }],
};
const params = Promise.resolve({ id: ID });

describe("public sale page", () => {
  beforeEach(() => {
    mocks.lookup.mockReset();
    mocks.rent.mockReset();
    mocks.rent.mockResolvedValue(null);
    mocks.tension.mockReset();
    mocks.tension.mockResolvedValue(null);
    process.env.SITE_URL = "https://immojudis.com";
  });

  it("answers 404 for a sale that is not public", async () => {
    mocks.lookup.mockResolvedValue({ status: "missing" });
    await expect(Page({ params })).rejects.toMatchObject({
      digest: "NEXT_HTTP_ERROR_FALLBACK;404",
    });
  });

  it("redirects permanently (308) an identifier merged into another sale to the kept one", async () => {
    const KEPT = "99999999-aaaa-4bbb-8ccc-dddddddddddd";
    mocks.lookup.mockResolvedValue({ status: "merged", targetId: KEPT });
    await expect(Page({ params })).rejects.toMatchObject({
      digest: `NEXT_REDIRECT;replace;/sales/${KEPT};308;`,
    });
    // Nothing is announced to search engines for the old address.
    expect((await generateMetadata({ params })).robots).toEqual({ index: false, follow: false });
  });

  it("keeps a missing sale out of search engines", async () => {
    mocks.lookup.mockResolvedValue({ status: "missing" });
    const metadata = await generateMetadata({ params });
    expect(metadata.robots).toEqual({ index: false, follow: false });
    expect(metadata.title).toBe("Annonce introuvable");
    expect(metadata.alternates).toBeUndefined();
  });

  it("répond à une vente inconnue par la 404 du segment, h1 aligné sur le titre (repasse n° 46)", async () => {
    mocks.lookup.mockResolvedValue({ status: "missing" });
    const { default: SaleNotFound } = await import("./not-found");
    const html = renderToStaticMarkup(<SaleNotFound />);
    const title = (await generateMetadata({ params })).title;
    expect(html).toContain(`<h1`);
    expect(html.match(/<h1[^>]*>([^<]*)<\/h1>/)?.[1]).toBe(title);
    expect(html).toContain('href="/sales"');
  });

  it("builds per-sale metadata without repeating the site name", async () => {
    mocks.lookup.mockResolvedValue({ status: "found", sale });
    const metadata = await generateMetadata({ params });
    expect(metadata.title).toBe("Appartement à Romainville – vente au tribunal");
    expect(String(metadata.title)).not.toMatch(/immojudis/i);
    expect(metadata.description).toMatch(
      /^Appartement 50 m² à Romainville \(93\), vente au tribunal/,
    );
    expect(metadata.alternates).toEqual({ canonical: `/sales/${ID}` });
    expect(metadata.openGraph).toMatchObject({ siteName: "Immojudis", locale: "fr_FR" });
    expect(metadata.twitter).toMatchObject({ card: "summary_large_image" });
    expect(metadata.robots).toBeUndefined();
  });

  it.each([
    ["offres en cours", "2026-01-12T08:30:00Z", "2099-03-20T11:00:00Z", "clôture le 20 mars 2099"],
    ["un seul jour", "2099-03-12T08:30:00Z", "2099-03-12T11:00:00Z", "reportée au 12 mars 2099"],
    ["offres closes", "2026-01-12T08:30:00Z", "2026-01-20T11:00:00Z", "date à confirmer"],
    [
      "nouvelle date le jour de la clôture",
      "2026-01-12T08:30:00Z",
      "2099-03-20T11:00:00Z",
      "clôture le 20 mars 2099",
      "2099-03-20T11:00:00Z",
    ],
    [
      "clôture à minuit",
      "2026-01-12T08:30:00Z",
      "2099-03-20T23:00:00Z",
      "clôture le 20 mars 2099",
      "2099-03-20T23:00:00Z",
    ],
  ])("décrit une vente reportée par son échéance : %s", async (...values) => {
    const [, opens_at, closes_at, when, newDate = opens_at] = values;
    const postponed = {
      ...sale,
      sale_venue_type: "notary",
      status: "postponed",
      sale_date: newDate,
      postponed_new_date: newDate,
      sale_procedure: { sale_window: { opens_at, closes_at } },
    };
    mocks.lookup.mockResolvedValue({ status: "found", sale: postponed });
    const { description } = await generateMetadata({ params });
    expect(description).toContain(`${when}. Mise à prix`);
    // La fiche et la description disent le même statut.
    expect(description).toContain(saleOverStatus(postponed as unknown as AuctionSale));
  });

  it("keeps a thin sale out of the index but follows its links", async () => {
    const thin = { ...sale, city: null, app_surface_m2: null, starting_price_eur: null };
    mocks.lookup.mockResolvedValue({ status: "found", sale: thin });
    const metadata = await generateMetadata({ params });
    expect(metadata.robots).toEqual({ index: false, follow: true });
    // The page itself is still served normally (title, canonical).
    expect(metadata.alternates).toEqual({ canonical: `/sales/${ID}` });
  });

  it("trusts the database verdict over the TypeScript predicate", async () => {
    mocks.lookup.mockResolvedValue({ status: "found", sale, indexable: false });
    expect((await generateMetadata({ params })).robots).toEqual({ index: false, follow: true });
    const thin = { ...sale, city: null };
    mocks.lookup.mockResolvedValue({ status: "found", sale: thin, indexable: true });
    expect((await generateMetadata({ params })).robots).toBeUndefined();
  });

  it("shares the site preview image and announces the lower-case address, whatever the URL case", async () => {
    mocks.lookup.mockResolvedValue({ status: "found", sale });
    const metadata = await generateMetadata({ params: Promise.resolve({ id: ID.toUpperCase() }) });
    const image = { url: "/opengraph-image", width: 1200, height: 630, alt: "Immojudis" };
    expect(metadata.alternates).toEqual({ canonical: `/sales/${ID}` });
    expect(metadata.openGraph).toMatchObject({ url: `/sales/${ID}`, images: [image] });
    expect(metadata.twitter).toMatchObject({ images: ["/opengraph-image"] });

    const html = renderToStaticMarkup(
      await Page({ params: Promise.resolve({ id: ID.toUpperCase() }) }),
    );
    const json = /<script type="application\/ld\+json">(.*?)<\/script>/.exec(html)![1];
    expect(json).toContain(`https://immojudis.com/sales/${ID}`);
    expect(json).not.toContain(ID.toUpperCase());
    // La fiche reçoit l'identifiant en minuscules, pas celui de l'adresse saisie.
    expect(html).toMatch(new RegExp(`data-testid="detail"[^>]*>${ID}</div>`));
    expect(html).not.toContain(`>${ID.toUpperCase()}<`);
  });

  it("renders the sale with its structured data, in absolute URLs", async () => {
    mocks.lookup.mockResolvedValue({ status: "found", sale });
    const html = renderToStaticMarkup(await Page({ params }));
    const json = /<script type="application\/ld\+json">(.*?)<\/script>/.exec(html)![1];
    const data = JSON.parse(json.replaceAll("\\u003c", "<"));
    expect(data["@graph"][0].url).toBe(`https://immojudis.com/sales/${ID}`);
    expect(data["@graph"][0].offers).not.toHaveProperty("availability");
    expect(data["@graph"][1]["@type"]).toBe("Event");
    expect(html).toContain('data-testid="detail"');
  });

  it("hands the commune rent reference read on the server to the sale page", async () => {
    mocks.lookup.mockResolvedValue({ status: "found", sale });
    mocks.rent.mockResolvedValue({ source: "anil_commune", rentPerM2: 15.99 });
    const html = renderToStaticMarkup(await Page({ params }));
    expect(mocks.rent).toHaveBeenCalledWith(sale);
    expect(html).toContain('data-rent-source="anil_commune"');

    // A sale without a resolved reference still renders (department fallback in the browser).
    mocks.rent.mockResolvedValue(null);
    expect(renderToStaticMarkup(await Page({ params }))).toContain('data-rent-source="none"');
  });

  it("hands the housing tension zoning of the commune to the sale page", async () => {
    mocks.lookup.mockResolvedValue({ status: "found", sale });
    mocks.tension.mockResolvedValue({ zoning: "tendue", communeCode: "33063" });
    const html = renderToStaticMarkup(await Page({ params }));
    expect(mocks.tension).toHaveBeenCalledWith(sale);
    expect(html).toContain('data-tension="tendue"');
    mocks.tension.mockResolvedValue(null);
    expect(renderToStaticMarkup(await Page({ params }))).toContain('data-tension="none"');
  });

  it("retire le rendement d'un droit partiel lu dans l'annonce, même si la bande publique est ancienne", async () => {
    mocks.lookup.mockResolvedValue({
      status: "found",
      sale: { ...sale, market_gap_band: "around", occupancy_status: "vacant" },
    });
    mocks.rent.mockResolvedValue({
      source: "anil_commune",
      rentPerM2: 9,
      reliability: "reliable",
    });
    const shown = async () =>
      /data-yield="(\w+)" data-partial-rights="(\w+)"/
        .exec(renderToStaticMarkup(await Page({ params })))
        ?.slice(1);

    expect(await shown()).toEqual(["yield", "false"]);
    expect(mocks.partialRights).toHaveBeenCalledWith(ID);
    mocks.partialRights.mockResolvedValueOnce(true);
    expect(await shown()).toEqual(["withheld", "true"]);
    mocks.partialRights.mockResolvedValueOnce(null);
    expect(await shown()).toEqual(["none", "null"]);
  });

  it("gives up on the rent reference after 1.5 s and renders with the department fallback", async () => {
    vi.useFakeTimers();
    try {
      mocks.lookup.mockResolvedValue({ status: "found", sale });
      // A slow database: the read never answers.
      mocks.rent.mockReturnValue(new Promise(() => undefined));
      const rendering = Page({ params });
      await vi.advanceTimersByTimeAsync(1_499);
      let settled = false;
      void rendering.then(() => (settled = true));
      await vi.advanceTimersByTimeAsync(0);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(renderToStaticMarkup(await rendering)).toContain('data-rent-source="none"');
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not read any rent for a sale that is not public", async () => {
    mocks.lookup.mockResolvedValue({ status: "unavailable" });
    renderToStaticMarkup(await Page({ params }));
    expect(mocks.rent).not.toHaveBeenCalled();
    expect(mocks.tension).not.toHaveBeenCalled();
  });

  it("still renders when the server cannot read the sale, without structured data", async () => {
    mocks.lookup.mockResolvedValue({ status: "unavailable" });
    const html = renderToStaticMarkup(await Page({ params }));
    expect(html).not.toContain("ld+json");
    expect((await generateMetadata({ params })).robots).toEqual({ index: false, follow: false });
  });

  it("is generated on demand and refreshed at most every hour", async () => {
    expect(revalidate).toBe(3600);
    expect(await generateStaticParams()).toEqual([]);
  });
});
