import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { hashShareToken } from "@/lib/share-token";
import { appSaleRowToAuctionSale } from "@/lib/property-report/serialization";
import { reportSourceFingerprint } from "@/lib/property-report/source-integrity";

/**
 * La page partagée lue de bout en bout : `getSharedPropertyReport` réel, seule la base est simulée.
 * La ligne renvoyée porte des colonnes et des entrées privées que la page ne doit jamais rendre.
 */

const db = vi.hoisted(() => ({
  rows: {} as Record<string, Record<string, unknown> | null>,
  failures: {} as Record<string, unknown>,
  filters: [] as [string, string, unknown][],
  rpc: vi.fn(),
}));

// Comme supabase-js : une panne revient dans `error`, et une ligne n'est rendue que si elle
// satisfait chaque filtre `eq` de la requête.
vi.mock("@/integrations/supabase/client.server", () => {
  const from = (table: string) => {
    const filters: [string, unknown][] = [];
    const query = {
      select: () => query,
      eq: (column: string, value: unknown) => {
        db.filters.push([table, column, value]);
        filters.push([column, value]);
        return query;
      },
      maybeSingle: async () => {
        if (db.failures[table]) return { data: null, error: db.failures[table] };
        const row = db.rows[table] ?? null;
        const kept = row && filters.every(([column, value]) => row[column] === value);
        return { data: kept ? row : null, error: null };
      },
    };
    return query;
  };
  return { supabaseAdmin: { from, rpc: db.rpc } };
});

import SharedReportPage from "./page";

const TOKEN = "abcDEF123_-abcDEF123_-abcDEF123";
const SALE_ID = "51515151-5151-4515-8515-515151515151";
const OWNER_ID = "0ff1ce00-0000-4000-8000-00000000a11c";

const saleRow = {
  id: SALE_ID,
  title: "Appartement à Lyon",
  city: "Lyon",
  department: "69",
  property_type: "apartment",
  starting_price_eur: 87500,
  status: "upcoming",
};

/** Repères privés : aucun ne doit apparaître dans la page. */
const PRIVATE_MARKERS = [
  "NOTE-PRIVEE-7391",
  "DUPONTEL",
  OWNER_ID,
  hashShareToken(TOKEN),
  "MARCHE-BRUT-4402",
  "ENVIRONNEMENT-BRUT-5513",
  "LOYER-PRIVE-6624",
  "1987",
  "4321",
];

function sharedRow() {
  return {
    id: "report-1",
    user_id: OWNER_ID,
    sale_id: SALE_ID,
    // Le titre est rendu, filtré des noms de particuliers comme le texte des annonces.
    title: "Rapport : appartement occupé par Monsieur Bernard DUPONTEL",
    user_notes: "NOTE-PRIVEE-7391 : plafond personnel à ne pas dire",
    report_kind: "opportunity",
    share_enabled: true,
    share_token: null,
    share_token_hash: hashShareToken(TOKEN),
    shared_at: "2026-12-01T10:00:00.000Z",
    share_expires_at: null,
    share_view_count: 3,
    updated_at: "2026-12-01T10:00:00.000Z",
    report_snapshot: {
      plan: "analyse",
      sourceFingerprint: reportSourceFingerprint(appSaleRowToAuctionSale(saleRow as never)),
      sale: { title: "Appartement à Lyon", startingPrice: 87500 },
      analysis: { opportunity: { acquisitionCosts: { totalCost: 99800 } } },
      sourceTraceability: { entries: [], limitations: [] },
    },
    market_snapshot: { marker: "MARCHE-BRUT-4402" },
    environmental_snapshot: { marker: "ENVIRONNEMENT-BRUT-5513" },
    ceiling_snapshot: {
      available: true,
      maxBid: 81200,
      safetyDiscountPct: 8,
      basisLabel: "Médiane locale",
      monthlyRent: 1987,
      personalRentalScenario: {
        inputs: { monthlyRent: 1987, annualPropertyTax: 4321, note: "LOYER-PRIVE-6624" },
        result: { monthlyCashFlow: 4321 },
      },
      personalSimulation: {
        version: 2,
        expectedMaxBid: 81200,
        choices: {
          project: "louer",
          profile: "prudent",
          works: { key: "devis", amount: 31000 },
          fpt: 5000,
          monthlyRent: 1987,
          annualPropertyTax: 4321,
        },
        rentalScenario: {
          acquisitionCost: 120000,
          monthlyRent: 1987,
          vacancyRatePct: 5,
          annualNonRecoverableCharges: 600,
          annualPropertyTax: 4321,
          annualLandlordInsurance: 200,
          monthlyDebtService: null,
        },
      },
    },
  };
}

async function render(token = TOKEN) {
  return renderToStaticMarkup(await SharedReportPage({ params: Promise.resolve({ token }) }));
}

beforeEach(() => {
  db.rows = {
    saved_property_reports: sharedRow(),
    user_profiles: { user_id: OWNER_ID, account_tier: "premium", user_role: "user" },
    v_auction_sales_app: saleRow,
    auction_sales: { id: SALE_ID },
  };
  db.failures = {};
  db.filters = [];
  db.rpc.mockReset().mockResolvedValue({ data: 4, error: null });
});

describe("shared report page read from the database", () => {
  it("renders the report and none of the owner's private columns or inputs", async () => {
    const html = await render();
    const text = html.replace(/\s/g, "");

    // Le rapport est bien rendu (sinon l'absence des repères ne prouverait rien).
    expect(text).toContain("Scénariopersonnelsauvegardé");
    expect(text).toMatch(/81\D?200/);
    expect(text).toMatch(/87\D?500/);
    expect(text).toContain("Rapport:appartementoccupéparunoccupant");
    expect(db.filters).toContainEqual([
      "saved_property_reports",
      "share_token_hash",
      hashShareToken(TOKEN),
    ]);
    for (const marker of PRIVATE_MARKERS) expect(html, marker).not.toContain(marker);
    expect(text).not.toMatch(/1\D?987/);
    expect(text).not.toMatch(/4\D?321/);
    expect(html).not.toContain(TOKEN);
  });

  it("answers 404 for a digest that matches no shared report", async () => {
    const error = await render("zyxWVU987_-zyxWVU987_-zyxWVU987").catch(
      (caught: unknown) => caught,
    );

    expect(error).toMatchObject({ digest: expect.stringMatching(/^NEXT_HTTP_ERROR_FALLBACK;404/) });
  });

  it("answers 404 for a link whose sharing was disabled", async () => {
    db.rows.saved_property_reports = { ...sharedRow(), share_enabled: false };

    const error = await render().catch((caught: unknown) => caught);

    expect(error).toMatchObject({ digest: expect.stringMatching(/^NEXT_HTTP_ERROR_FALLBACK;404/) });
  });

  it("answers 404 when the sale is no longer published", async () => {
    db.rows.v_auction_sales_app = null;

    const error = await render().catch((caught: unknown) => caught);

    expect(error).toMatchObject({ digest: expect.stringMatching(/^NEXT_HTTP_ERROR_FALLBACK;404/) });
  });

  it("asks for an updated report when the sale changed since it was saved", async () => {
    db.rows.v_auction_sales_app = { ...saleRow, starting_price_eur: 92000 };

    const html = await render();

    expect(html).toContain("Rapport à actualiser");
    expect(html).not.toMatch(/87\D?500/);
    expect(html).not.toMatch(/92\D?000/);
  });

  it("explains an expired link, or one closed by the end of the owner's offer, without a 404", async () => {
    db.rows.saved_property_reports = {
      ...sharedRow(),
      share_expires_at: "2020-01-01T00:00:00.000Z",
    };
    const expired = await render();
    expect(expired).toContain("Ce rapport n’est plus partagé");
    expect(expired).toContain("Ce lien a expiré");

    // Propriétaire sans profil ni abonnement : son offre a pris fin.
    db.rows.saved_property_reports = sharedRow();
    db.rows.user_profiles = null;
    const ended = await render();
    expect(ended).toContain("Ce rapport n’est plus partagé");
    expect(ended).toContain("l’offre de la personne qui vous l’a transmis a pris fin");
  });

  it("lets a database failure reach the error page instead of a 404", async () => {
    const outage = new Error("connect ETIMEDOUT");
    db.failures.saved_property_reports = outage;

    const error = await render().catch((caught: unknown) => caught);

    expect(error).toBe(outage);
    expect(error).not.toHaveProperty("digest");
  });

  it("lets a failure of the owner's plan lookup reach the error page as well", async () => {
    const outage = new Error("statement timeout");
    db.failures.user_profiles = outage;

    await expect(render()).rejects.toBe(outage);
  });
});
