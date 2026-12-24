import { describe, expect, it } from "vitest";
import { saleForAiReviewDisplay } from "@/lib/ai-review-display";
import {
  AI_REVIEW_FIELD_KEYS,
  type AiReviewFieldKey,
  type AiReviewProjectionReadModel,
} from "@/lib/ai-review-guard";
import { extractDpe } from "@/lib/dpe";
import { saleDueDate } from "@/lib/sale-window";
import { getDisplaySurface, getSaleSurface } from "@/lib/surface";
import type { AuctionSale } from "@/lib/types";
import { saleForSearchReview } from "./reviewed-sale";

const sale = {
  id: "sale-1",
  title: "Studio loué à Lyon",
  property_type: "apartment",
  city: "Lyon",
  department: "69",
  postal_code: "69003",
  address: "12 rue de la République",
  tribunal_city: "Lyon",
  tribunal_name: "Tribunal judiciaire de Lyon",
  latitude: 45.75,
  longitude: 4.85,
  sale_date: "2026-12-10T14:00:00Z",
  sale_procedure: {
    sale_window: { opens_at: "2026-12-10T14:00:00Z", closes_at: "2026-12-17T14:00:00Z" },
  },
  starting_price_eur: 80000,
  app_surface_m2: 20,
  habitable_surface_m2: 20,
  rooms_count: 1,
  occupancy_status: "occupied",
  parking_count: 1,
  source_blocks: { dpe_classe: "D" },
  source_blocks_by_source: null,
  documents_rich: null,
} as unknown as AuctionSale;

function blockingRow(field_key: string): AiReviewProjectionReadModel {
  return {
    auction_sale_id: "sale-1",
    field_key,
    review_state: "unverified",
    citation_status: "unverified",
    is_publishable: false,
    source_name: null,
    source_url: null,
  };
}

/** Ce que la bulle de la carte et la liste lisent d'une vente. */
function popupFields(copy: AuctionSale) {
  return {
    type: copy.property_type,
    city: copy.city,
    tribunalCity: copy.tribunal_city,
    tribunalName: copy.tribunal_name,
    price: copy.starting_price_eur,
    date: saleDueDate(copy).date,
    surface: getSaleSurface(copy).value,
    dpe: extractDpe(copy).class,
    title: copy.title,
  };
}

type PopupField = keyof ReturnType<typeof popupFields>;

/** Champs de la bulle que chaque champ retenu vide (la vente de départ les a tous). */
const EMPTIED: Record<AiReviewFieldKey, PopupField[]> = {
  "property.property_type": ["type", "title"],
  "property.city": ["city", "tribunalCity", "title"],
  "sale.sale_date": ["date"],
  "sale.starting_price_eur": ["price"],
  "property.habitable_surface_m2": ["surface"],
  "property.carrez_surface_m2": ["surface"],
  "property.land_surface_m2": ["surface"],
  "property.occupancy_status": [],
  "property.rooms_count": [],
  "property.parking_count": [],
  "property.source_energy_dpe_class": ["dpe"],
  "property.source_energy_ges_class": ["dpe"],
};

describe("saleForSearchReview", () => {
  // Pour chaque champ retenu, la bulle ne lit rien que la fiche aurait retiré, et inversement.
  it.each(AI_REVIEW_FIELD_KEYS)(
    "vide les champs lus par la bulle comme la copie de la fiche (%s)",
    (fieldKey) => {
      const rows = [blockingRow(fieldKey)];
      const map = popupFields(saleForSearchReview(sale, rows, "ready"));
      expect(map).toEqual(popupFields(saleForAiReviewDisplay(sale, rows, "ready")));
      const emptied = Object.entries(map)
        .filter(([, value]) => value == null)
        .map(([field]) => field);
      expect(emptied.sort()).toEqual([...EMPTIED[fieldKey]].sort());
    },
  );
});

describe("saleForSearchReview : surface présumée", () => {
  /** Un studio sans surface publiée, d'une pièce : sans relecture, « 20 m² estimés ». */
  const studio = {
    ...sale,
    title: "Studio",
    app_surface_m2: null,
    habitable_surface_m2: null,
    carrez_surface_m2: null,
  } as AuctionSale;

  it("ne présume aucune surface d'un champ retenu, comme la fiche", () => {
    expect(getDisplaySurface(saleForSearchReview(studio, [], "ready")).label).toBe(
      "20\u00a0m² estimés",
    );
    for (const fieldKey of AI_REVIEW_FIELD_KEYS) {
      const rows = [blockingRow(fieldKey)];
      expect(getDisplaySurface(saleForSearchReview(studio, rows, "ready")), fieldKey).toEqual(
        getDisplaySurface(saleForAiReviewDisplay(studio, rows, "ready")),
      );
    }
    for (const fieldKey of ["property.property_type", "property.habitable_surface_m2"]) {
      expect(
        getDisplaySurface(saleForSearchReview(studio, [blockingRow(fieldKey)], "ready")).estimated,
        fieldKey,
      ).toBe(false);
    }
  });

  it("ne vide rien sans relecture (aperçu public, offre Découverte)", () => {
    const rows = [blockingRow("property.property_type")];
    expect(saleForSearchReview(studio, rows, "disabled")).toEqual({
      ...studio,
      blocked: {
        type: false,
        city: false,
        surface: null,
        price: false,
        date: false,
        occupancy: false,
        rooms: false,
      },
    });
  });
});
