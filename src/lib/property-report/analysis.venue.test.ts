import { DEFAULT_OPEN_FEE_REGIMES } from "@/lib/fee-regime-open";
import { describe, expect, it, vi } from "vitest";
import type { AuctionSale } from "@/lib/types";
import { buildPlanEntitlements } from "./entitlements";
import { buildCeilingSnapshot } from "./ceiling-snapshot";

vi.mock("@/lib/sale-market-estimates", () => ({ getStoredSaleMarketContext: vi.fn() }));

const { buildReportSnapshot } = await import("./analysis");

function snapshotOf(sale: Partial<AuctionSale>) {
  const full = {
    id: "sale-venue",
    title: "Maison à Pau",
    city: "Pau",
    department: "64",
    property_type: "house",
    starting_price_eur: 92_000,
    app_surface_m2: 92,
    app_surface_kind: "habitable",
    ...sale,
  } as AuctionSale;
  return buildReportSnapshot({
    sale: full,
    marketEstimate: null,
    activeComparables: { scopeLabel: "", sales: [] },
    cadastreParcels: [],
    dpeDiagnostics: [],
    urbanPlanningSignals: [],
    valuationBacktest: null,
    ceilingSnapshot: buildCeilingSnapshot(full, null, {}, DEFAULT_OPEN_FEE_REGIMES),
    plan: buildPlanEntitlements("analyse"),
  });
}

describe("type de vente du rapport", () => {
  it.each(["tribunal", "notary", "state"] as const)(
    "conserve le type de vente %s pour la page « Dossier de financement »",
    (venue) => {
      expect(snapshotOf({ sale_venue_type: venue }).sale.venueType).toBe(venue);
    },
  );

  it("garde le contrôle du type de vente, dont « conflict », pour la page « Dossier de financement »", () => {
    expect(
      snapshotOf({ sale_venue_type: "tribunal", sale_verification_status: "conflict" }).sale
        .venueVerificationStatus,
    ).toBe("conflict");
    expect(
      snapshotOf({ sale_venue_type: "tribunal", sale_verification_status: "verified" }).sale
        .venueVerificationStatus,
    ).toBe("verified");
  });

  it("garde le cadre juridique, dont « insolvency », pour le délai de paiement du dossier de financement", () => {
    expect(
      snapshotOf({ sale_venue_type: "tribunal", sale_legal_framework: "insolvency" }).sale
        .legalFramework,
    ).toBe("insolvency");
    expect(
      snapshotOf({ sale_venue_type: "tribunal", sale_legal_framework: "judicial_seizure" }).sale
        .legalFramework,
    ).toBe("judicial_seizure");
    expect(snapshotOf({ sale_venue_type: "tribunal" }).sale.legalFramework).toBe("unknown");
  });

  it("garde « unknown » quand le type n'est pas qualifié", () => {
    expect(snapshotOf({ sale_venue_type: undefined }).sale.venueType).toBe("unknown");
  });
});

describe("date d'une vente reportée", () => {
  const former = { opens_at: "2020-01-10T09:00:00Z", closes_at: "2020-01-10T12:00:00Z" };
  const postponed = (newDate: string | null) =>
    snapshotOf({
      sale_venue_type: "tribunal",
      status: "postponed",
      sale_date: newDate ?? former.opens_at,
      postponed_new_date: newDate,
      sale_procedure: { sale_session: former } as AuctionSale["sale_procedure"],
    });

  it("sans nouvelle date connue, ne garde ni l'ancienne audience ni son créneau", () => {
    expect(postponed(null).sale).toMatchObject({
      saleDate: null,
      saleWindow: null,
      saleSession: null,
      postponedToUnknownDate: true,
    });
  });

  it("garde la nouvelle date connue, sans l'ancien créneau", () => {
    const newDate = "2099-03-12T09:00:00Z";
    const { sale } = postponed(newDate);
    expect(sale).toMatchObject({ saleDate: newDate, saleSession: null });
    expect(sale).not.toHaveProperty("postponedToUnknownDate");
  });
});
