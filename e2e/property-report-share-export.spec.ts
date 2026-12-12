import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { EXAMPLE_MARKET_ESTIMATE } from "@/lib/example-sale";
import { createTextPdf } from "@/lib/simple-pdf";
import { e2eSession, storeSession } from "./support/session";
import { toastMessage } from "./support/toast";

/**
 * Sauvegarde, export PDF et partage par lien du rapport, depuis la fiche d'une vente, pour un compte
 * de l'offre Analyse : les boutons de la section « Conserver votre analyse » (`PropertyReportActions`)
 * sont cliqués, les routes `/api/property-reports…` sont simulées par `page.route`. Le serveur Next
 * répond aux lectures Supabase de la page grâce à `e2e/support/server-fetch-mock.cjs` (même vente que
 * `e2e/sale-unlock.spec.ts`). La page publique du lien n'est pas parcourue ici : elle lit la base
 * avec la clé de service, absente de l'environnement e2e.
 */

const SALE_ID = "11111111-1111-4111-8111-111111111111";
const REPORT_ID = "52525252-5252-4525-8525-525252525252";
const userId = "76000000-0000-4000-8000-0000000000ac";
const email = "rapport.e2e@example.test";
const now = new Date().toISOString();
const session = e2eSession({ userId, email });
const { user } = session;
// Une vente au tribunal, bien libre, toujours à venir quelle que soit la date d'exécution.
const sale = {
  id: SALE_ID,
  title: "Appartement 60 m² à Lyon",
  city: "Lyon",
  department: "69",
  postal_code: "69003",
  address: "1 rue du Test",
  tribunal: "Tribunal judiciaire de Lyon",
  tribunal_code: "TJ-LYON",
  tribunal_name: "Tribunal judiciaire de Lyon",
  property_type: "apartment",
  starting_price_eur: 90000,
  sale_date: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
  latitude: 45.76,
  longitude: 4.85,
  occupancy_status: "vacant",
  app_surface_m2: 60,
  habitable_surface_m2: 60,
  sale_venue_type: "tribunal",
  sale_legal_framework: "saisie_immobiliere",
  sale_verification_status: "verified",
  status: "upcoming",
  documents_rich: [],
  documents: [],
  risks: [],
  score_factors: [],
  quality_flags: [],
  media: [],
  created_at: now,
  updated_at: now,
};

/** Un vrai PDF, produit par le générateur de l'application. */
const REFERENCE_PDF = Buffer.from(
  createTextPdf({ title: "Rapport Appartement - Lyon 69", lines: ["Mise à prix : 90 000 €"] }),
);
const PDF_FILENAME = "rapport-appartement-lyon-69-52525252.pdf";

type ReportRow = {
  id: string;
  sale_id: string;
  title: string;
  share_enabled: boolean;
  share_expires_at: string | null;
};

type Calls = { save: number; exports: number; sharePosts: number; shareDeletes: number };

async function setup(page: Page, { exportStatus = 200 }: { exportStatus?: number } = {}) {
  const calls: Calls = { save: 0, exports: 0, sharePosts: 0, shareDeletes: 0 };
  let report: ReportRow | null = null;

  await page.route("https://ci.supabase.co/**", (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/auth/v1/user") return route.fulfill({ json: { user } });
    if (url.pathname === "/auth/v1/token") return route.fulfill({ json: session });
    if (url.pathname === "/rest/v1/user_profiles") {
      return route.fulfill({
        headers: { "content-range": "0-0/1" },
        json: [
          {
            user_id: userId,
            email,
            account_type: "b2c",
            account_tier: "analyse",
            user_role: "user",
            professional_status: "not_applicable",
          },
        ],
      });
    }
    if (url.pathname.includes("v_auction_sales_unlocked")) {
      return route.fulfill({ headers: { "content-range": "0-0/1" }, json: [] });
    }
    if (
      url.pathname.includes("v_auction_sales_discovery") ||
      url.pathname.includes("v_auction_sales_app")
    ) {
      return route.fulfill({ headers: { "content-range": "0-0/1" }, json: [sale] });
    }
    return route.fulfill({ json: [] });
  });
  await storeSession(page, session);
  // Le presse-papiers du navigateur est remplacé : le lien copié est relu par le test.
  await page.addInitScript(() => {
    const copied: string[] = [];
    Object.defineProperty(window, "__copiedTexts", { value: copied });
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: async (text: string) => void copied.push(text) },
    });
  });

  await page.route(/\/api\/feature-entitlements(?:\?.*)?$/, (route) =>
    route.fulfill({
      json: {
        plan: {
          plan: "analyse",
          hasAnalysisAccess: true,
          currentPeriodEnd: null,
          limits: {},
          features: {},
        },
        usage: {},
      },
    }),
  );
  await page.route("**/api/billing/offer", (route) =>
    route.fulfill({
      json: { configured: true, trialDays: 7, trialAvailable: false, label: "59 € / mois" },
    }),
  );
  await page.route("**/api/favorites**", (route) => route.fulfill({ json: { favorites: [] } }));
  await page.route(`**/api/sales/${SALE_ID}/unlock`, (route) =>
    route.fulfill({
      json: {
        status: {
          saleId: SALE_ID,
          unlocked: false,
          unlockable: false,
          analysisAccess: true,
          limit: null,
          used: 0,
          remaining: null,
        },
      },
    }),
  );
  for (const path of ["document-reading", "passages", "auction-scenarios", "lawyer-questions"]) {
    await page.route(`**/api/sales/${SALE_ID}/${path}`, (route) =>
      route.fulfill({ status: 403, json: { error: "Accès réservé." } }),
    );
  }
  // L'estimation de marché donne au simulateur le scénario que le rapport enregistre.
  await page.route("**/api/market-estimate", (route) =>
    route.fulfill({
      json: { ok: true, error: null, status: "ready", estimate: EXAMPLE_MARKET_ESTIMATE },
    }),
  );
  await page.route("**/api/sales/ai-review**", (route) =>
    route.fulfill({ json: { projections: [] } }),
  );

  await page.route(/\/api\/property-reports(?:\?.*)?$/, async (route) => {
    if (route.request().method() === "POST") {
      calls.save += 1;
      report = {
        id: REPORT_ID,
        sale_id: SALE_ID,
        title: "Rapport Appartement - Lyon 69",
        share_enabled: report?.share_enabled ?? false,
        share_expires_at: report?.share_expires_at ?? null,
      };
      return route.fulfill({ status: 201, json: { report, plan: null } });
    }
    return route.fulfill({ json: { reports: report ? [report] : [], plan: null } });
  });
  await page.route(`**/api/property-reports/${REPORT_ID}/export`, (route) => {
    calls.exports += 1;
    if (exportStatus !== 200) {
      return route.fulfill({
        status: exportStatus,
        json: { ok: false, error: "Export PDF réservé à l’offre Analyse.", code: "FORBIDDEN" },
      });
    }
    return route.fulfill({
      status: 200,
      headers: {
        "content-type": "application/pdf",
        "content-disposition": `attachment; filename="${PDF_FILENAME}"`,
        "cache-control": "private, no-store",
      },
      body: REFERENCE_PDF,
    });
  });
  await page.route(`**/api/property-reports/${REPORT_ID}/share`, (route) => {
    const origin = new URL(route.request().url()).origin;
    if (route.request().method() === "DELETE") {
      calls.shareDeletes += 1;
      report = { ...report!, share_enabled: false, share_expires_at: null };
      // Comme la route : l'état du lien seul, sans le rapport.
      return route.fulfill({
        json: {
          reportId: REPORT_ID,
          share: {
            enabled: false,
            token: null,
            url: null,
            sharedAt: now,
            expiresAt: null,
            viewCount: 0,
          },
        },
      });
    }
    calls.sharePosts += 1;
    const token = `jeton-e2e-${calls.sharePosts}-abcdefghijklmnop`;
    const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
    report = { ...report!, share_enabled: true, share_expires_at: expiresAt };
    return route.fulfill({
      json: {
        report,
        plan: null,
        share: { enabled: true, token, url: `${origin}/reports/shared/${token}`, expiresAt },
      },
    });
  });

  return calls;
}

/** Ouvre l'étape « Démarches » et attend les boutons du rapport, actifs une fois le scénario prêt. */
async function openReportActions(page: Page) {
  await page.goto(`/sales/${SALE_ID}`);
  await page
    .getByRole("navigation", { name: "Sommaire de la fiche" })
    .locator('a[href="#demarches"]')
    .click();
  await expect(page).toHaveURL(/#demarches$/);
  const section = page.locator("#rapport");
  await section.scrollIntoViewIfNeeded();
  const exportButton = section.getByRole("button", { name: "Export PDF" });
  await expect(exportButton).toBeEnabled({ timeout: 20_000 });
  return section;
}

const copiedTexts = (page: Page) =>
  page.evaluate(() => (window as unknown as { __copiedTexts: string[] }).__copiedTexts);

test("sauvegarde puis export : le PDF se télécharge et l'export est annoncé", async ({ page }) => {
  const calls = await setup(page);
  const section = await openReportActions(page);

  const downloadEvent = page.waitForEvent("download");
  await section.getByRole("button", { name: "Export PDF" }).click();

  const download = await downloadEvent;
  expect(download.suggestedFilename()).toBe(PDF_FILENAME);
  expect(await download.failure()).toBeNull();
  const saved = await readFile(await download.path());
  expect(saved.subarray(0, 4).toString("latin1")).toBe("%PDF");
  await expect(toastMessage(page, "PDF exporté.")).toBeVisible();
  // Le scénario courant est sauvegardé avant l'export, une fois.
  expect(calls).toMatchObject({ save: 1, exports: 1 });
});

test("export refusé : aucun téléchargement, le message d'erreur est affiché", async ({ page }) => {
  const calls = await setup(page, { exportStatus: 403 });
  const section = await openReportActions(page);
  let downloads = 0;
  page.on("download", () => (downloads += 1));

  await section.getByRole("button", { name: "Export PDF" }).click();

  await expect(toastMessage(page, "Export PDF réservé à l’offre Analyse.")).toBeVisible();
  await expect(toastMessage(page, "PDF exporté.")).toHaveCount(0);
  expect(calls.exports).toBe(1);
  expect(downloads).toBe(0);
});

test("partage : lien copié, nouveau lien après confirmation seulement, puis désactivation", async ({
  page,
}) => {
  const calls = await setup(page);
  const section = await openReportActions(page);

  await section.getByRole("button", { name: "Partager le rapport" }).click();
  await expect(toastMessage(page, "Lien de partage copié.")).toBeVisible();
  const [firstLink] = await copiedTexts(page);
  expect(new URL(firstLink).pathname).toMatch(/^\/reports\/shared\/jeton-e2e-1-/);
  const regenerate = section.getByRole("button", { name: "Générer un nouveau lien" });
  await expect(regenerate).toBeVisible();
  expect(calls.sharePosts).toBe(1);

  // Refusée, la confirmation ne crée aucun lien : l'ancien reste valable.
  let dialogType: string | null = null;
  let dialogMessage: string | null = null;
  page.once("dialog", (dialog) => {
    dialogType = dialog.type();
    dialogMessage = dialog.message();
    void dialog.dismiss();
  });
  await regenerate.click();
  await expect.poll(() => dialogType).toBe("confirm");
  expect(dialogMessage).toBe(
    "Générer un nouveau lien ? L’ancien lien de ce rapport cessera de fonctionner.",
  );
  await expect(regenerate).toBeEnabled();
  expect(calls.sharePosts).toBe(1);

  // Acceptée, un nouveau lien est créé et copié.
  page.once("dialog", (dialog) => void dialog.accept());
  await regenerate.click();
  await expect.poll(async () => (await copiedTexts(page)).length).toBe(2);
  expect(calls.sharePosts).toBe(2);
  expect(new URL((await copiedTexts(page))[1]).pathname).toMatch(
    /^\/reports\/shared\/jeton-e2e-2-/,
  );

  const disable = section.getByRole("button", { name: "Désactiver le lien du rapport" });
  await disable.click();
  await expect(toastMessage(page, "Lien de partage désactivé.")).toBeVisible();
  await expect(disable).toHaveCount(0);
  await expect(section.getByRole("button", { name: "Partager le rapport" })).toBeVisible();
  expect(calls.shareDeletes).toBe(1);
  // Relu après la désactivation, bien après les clics : la confirmation refusée n'a créé aucun lien.
  expect(calls.sharePosts).toBe(2);
  expect(await copiedTexts(page)).toHaveLength(2);
});
