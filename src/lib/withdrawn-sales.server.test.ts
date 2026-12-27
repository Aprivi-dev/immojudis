import { beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeSupabase, type FakeRow, type FakeSupabase } from "@/test/fake-supabase";

const mocks = vi.hoisted(() => ({ db: null as unknown as FakeSupabase }));

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: new Proxy({}, { get: (_, key) => Reflect.get(mocks.db.client, key) }),
}));

import { readWithdrawnSales } from "./withdrawn-sales.server";

const ID = "0b6f2d5e-1c3a-4e8b-9f7d-2a4c6e8b0d11";
const URL = "https://annonces.example/vente-1";

/** Ligne telle que la requête la rend : les clés de `raw_payload` y sont des colonnes. */
function row(overrides: FakeRow = {}): FakeRow {
  return {
    id: ID,
    source_url: URL,
    source_urls: [],
    property_type: "house",
    city: "Bordeaux",
    sale_date: "2027-01-14T10:00:00+01:00",
    starting_price_eur: 80_000,
    app_surface_m2: 90,
    status: "cancelled",
    listing_status: "cancelled",
    source_absence: null,
    catalogue_quarantined: false,
    ...overrides,
  };
}

async function read(sale: FakeRow, tables: Record<string, FakeRow[]> = {}) {
  mocks.db = createFakeSupabase({ auction_sales: [sale], ...tables });
  return (await readWithdrawnSales([ID])).get(ID);
}

beforeEach(() => vi.clearAllMocks());

describe("readWithdrawnSales", () => {
  it("nomme une vente que son annonce dit annulée ou retirée", async () => {
    expect(await read(row())).toMatchObject({
      saleId: ID,
      heading: "Maison de 90 m² à Bordeaux",
      startingPriceEur: 80_000,
      saleDate: "2027-01-14T10:00:00+01:00",
      outcome: "cancelled",
    });
    expect(await read(row({ status: "withdrawn", listing_status: "withdrawn" }))).toMatchObject({
      outcome: "withdrawn",
    });
  });

  it("dit l'annonce disparue de la source, quel que soit le statut qu'elle portait", async () => {
    const absence = { status: "withdrawn", source_absence: { source: "licitor" } };
    for (const listing_status of [null, "upcoming", "withdrawn"]) {
      expect(await read(row({ ...absence, listing_status }))).toMatchObject({
        outcome: "source_absence",
      });
    }
  });

  it.each([
    ["sans trace de la collecte", { listing_status: null }],
    ["au statut différent de celui de l'annonce", { listing_status: "upcoming" }],
    ["en quarantaine", { publication_quarantine: "motif" }],
    ["masquée par la projection du catalogue", { catalogue_quarantined: true }],
    ["sans URL source, où l'exclusion ne se vérifie pas", { source_url: null }],
    ["encore à venir", { status: "upcoming", listing_status: "upcoming" }],
  ])("ne rend rien d'une vente %s", async (_, overrides) => {
    expect(await read(row(overrides))).toBeUndefined();
  });

  it.each(["opposition", "correction", "autre"])(
    "ne rend rien d'une vente exclue de la lecture (%s), même par l'URL d'un doublon",
    async (reason) => {
      const other = "https://annonces.example/doublon";
      const exclusion = (source_url: string) => ({
        document_reading_exclusions: [{ source_url, reason }],
      });
      expect(await read(row(), exclusion(URL))).toBeUndefined();
      expect(await read(row({ source_urls: [other] }), exclusion(other))).toBeUndefined();
      expect(await read(row(), exclusion(other))).toBeDefined();
    },
  );

  it("laisse vide une valeur que la relecture retient", async () => {
    const sale = await read(row(), {
      v_auction_ai_review_projection_read_model: [
        {
          auction_sale_id: ID,
          field_key: "property.city",
          review_state: "unresolved",
          citation_status: "not_required",
          is_publishable: false,
        },
      ],
    });
    expect(sale).toMatchObject({ city: null });
    expect(sale!.heading).not.toContain("Bordeaux");
  });
});
