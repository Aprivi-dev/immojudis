import { expect, test, type Page } from "@playwright/test";
import { richDocumentReading } from "@/test/document-findings-cases";

/**
 * Les blocs « dossier » de la fiche d'une vente au tribunal, du point de vue d'un compte connecté :
 * « Ce que l'annonce ne dit pas », « Interroger le dossier », « Le calendrier de libération »,
 * « La vente aura-t-elle vraiment lieu ? » et « Les frais préalables ». Le navigateur est intercepté
 * par `page.route` ; le serveur Next répond aux lectures Supabase de la page grâce au préchargement
 * `e2e/support/server-fetch-mock.cjs` (même vente que `e2e/sale-unlock.spec.ts`).
 */

const SALE_ID = "11111111-1111-4111-8111-111111111111";
const userId = "76000000-0000-4000-8000-0000000000ab";
const email = "dossier.e2e@example.test";
const now = new Date().toISOString();
const user = {
  id: userId,
  aud: "authenticated",
  role: "authenticated",
  email,
  email_confirmed_at: now,
  created_at: now,
  updated_at: now,
  app_metadata: { provider: "email", providers: ["email"] },
  user_metadata: { account_type: "b2c" },
};
const session = {
  access_token: fakeJwt({ sub: userId, email, role: "authenticated" }),
  refresh_token: "refresh-e2e",
  token_type: "bearer",
  expires_in: 3600,
  expires_at: Math.floor(Date.now() / 1000) + 3600,
  user,
};
// Une saisie immobilière au tribunal, bien annoncé occupé, audience dans trente jours.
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
  occupancy_status: "occupied",
  app_surface_m2: 60,
  habitable_surface_m2: 60,
  sale_venue_type: "tribunal",
  sale_legal_framework: "judicial_seizure",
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

const PV_URL = "https://pieces.example.test/pv-descriptif.pdf";
const pvDocument = { label: "Procès-verbal descriptif", url: PV_URL, documentType: "pv_huissier" };

type Access = "analyse" | "decouverte";

/**
 * Compte connecté sur la fiche : offre Analyse (tout est ouvert) ou Découverte sans déblocage
 * (aperçus). `gapsOutage` : la première comparaison de l'annonce répond 503 (panne du modèle).
 * `documentReading` : les pièces sont lues et leurs constats montrent chaque cas (`richDocumentReading`).
 */
async function setup(
  page: Page,
  access: Access,
  { gapsOutage = false, documentReading = false } = {},
) {
  const full = access === "analyse";
  const questions: string[] = [];
  let gapsCalls = 0;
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
            account_tier: full ? "analyse" : "free",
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
  await page.addInitScript((stored) => {
    localStorage.setItem("encheres-immo-auth", JSON.stringify(stored));
  }, session);

  await page.route(/\/api\/feature-entitlements(?:\?.*)?$/, (route) =>
    route.fulfill({
      json: {
        plan: {
          plan: access,
          hasAnalysisAccess: full,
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
      json: { configured: true, label: "18 € / mois" },
    }),
  );
  await page.route("**/api/billing/opening-notification", (route) =>
    route.fulfill({ json: { notification: { requested: false, consentedAt: null } } }),
  );
  await page.route("**/api/favorites**", (route) => route.fulfill({ json: { favorites: [] } }));
  await page.route(`**/api/sales/${SALE_ID}/unlock`, (route) =>
    route.fulfill({
      json: {
        status: {
          saleId: SALE_ID,
          unlocked: false,
          unlockable: !full,
          analysisAccess: full,
          limit: full ? null : 1,
          used: 0,
          remaining: full ? null : 1,
        },
      },
    }),
  );
  for (const path of ["document-reading", "passages", "auction-scenarios", "lawyer-questions"]) {
    await page.route(`**/api/sales/${SALE_ID}/${path}`, (route) =>
      route.fulfill({ status: 403, json: { error: "Accès réservé." } }),
    );
  }
  if (documentReading) {
    await page.route(`**/api/sales/${SALE_ID}/document-reading`, (route) =>
      route.fulfill({ json: richDocumentReading() }),
    );
  }
  await page.route("**/api/market-estimate", (route) =>
    route.fulfill({ status: 503, json: { ok: false, estimate: null } }),
  );
  await page.route("**/api/sales/ai-review**", (route) =>
    route.fulfill({ json: { projections: [] } }),
  );

  await page.route(`**/api/sales/${SALE_ID}/listing-gaps`, (route) => {
    gapsCalls += 1;
    if (gapsOutage && gapsCalls === 1) {
      return route.fulfill({
        status: 503,
        json: { ok: false, error: "Comparaison de l’annonce et des pièces indisponible." },
      });
    }
    return route.fulfill({
      json: full
        ? {
            access: "full",
            status: "ready",
            gaps: [
              {
                kind: "contradiction",
                title: "Annoncé libre, un bail est cité",
                explanation: "Le procès-verbal décrit un logement loué.",
                listingQuote: "Appartement libre de toute occupation",
                quote: "les lieux sont occupés par un locataire en vertu d'un bail",
                page: 3,
                document: pvDocument,
              },
            ],
          }
        : { access: "teaser" },
    });
  });
  await page.route(`**/api/sales/${SALE_ID}/dossier-question`, async (route) => {
    if (route.request().method() === "GET") {
      return route.fulfill({
        json: full ? { access: "full", available: true, documentCount: 2 } : { access: "teaser" },
      });
    }
    const { question } = route.request().postDataJSON() as { question: string };
    questions.push(question);
    if (questions.length === 2) {
      return route.fulfill({
        status: 503,
        json: { error: "La lecture des pièces est momentanément indisponible." },
      });
    }
    return route.fulfill({
      json: {
        result: {
          status: "answered",
          answer: "Le procès-verbal indique que le logement est loué.",
          citations: [
            {
              quote: "les lieux sont occupés par un locataire en vertu d'un bail",
              page: 3,
              document: pvDocument,
            },
          ],
          partial: false,
        },
      },
    });
  });
  await page.route(`**/api/sales/${SALE_ID}/audience-outlook`, (route) =>
    route.fulfill({
      json: full
        ? {
            access: "full",
            firstSeenAt: "2026-10-02T08:00:00Z",
            signals: [
              {
                kind: "date_moved",
                title: "La date de l’audience a changé une fois",
                detail: "L’audience était d’abord annoncée à une autre date.",
              },
            ],
            sourcesOnline: 2,
            fees: { published: 6480, pendingNote: null, unread: false, observed: null },
          }
        : { access: "teaser", signalCount: 1, feesPublished: true },
    }),
  );
  return { questions, gapsCalls: () => gapsCalls };
}

const section = (page: Page, id: string) => page.locator(`#${id}`);

/** Déplie un bloc de la fiche : replié, il n'affiche que son titre et son résumé. */
async function openFold(
  page: Page,
  id: "pieces" | "calendrier-liberation" | "tenue-de-la-vente" | "frais-prealables",
) {
  await section(page, id).locator("> summary").click();
}

test("offre Analyse : les cinq blocs s'affichent avec leurs passages et leurs sources", async ({
  page,
}) => {
  await setup(page, "analyse");
  await page.goto(`/sales/${SALE_ID}`);

  const calendar = section(page, "calendrier-liberation");
  await openFold(page, "calendrier-liberation");
  await expect(
    calendar.getByRole("heading", { name: "Le calendrier de libération" }),
  ).toBeVisible();
  await expect(calendar.getByText("Audience d’adjudication")).toBeVisible();
  await expect(
    calendar.getByText("Aucune de ces dates n’est une date de libération", { exact: false }),
  ).toBeVisible();
  await calendar.getByLabel(/Votre coût mensuel pendant l’attente/).fill("900");
  await expect(calendar.getByText(/Le coût de l’attente s’affiche sous chaque date/)).toBeVisible();
  await expect(calendar.getByText(/€/).first()).toBeVisible();

  const outlook = section(page, "tenue-de-la-vente");
  await openFold(page, "tenue-de-la-vente");
  await expect(
    outlook.getByRole("heading", { name: "La vente aura-t-elle vraiment lieu ?" }),
  ).toBeVisible();
  await expect(outlook.getByRole("article")).toContainText(
    "La date de l’audience a changé une fois",
  );
  await expect(outlook.getByRole("link", { name: /art\. R\. 322-27/ }).first()).toHaveAttribute(
    "href",
    /legifrance\.gouv\.fr/,
  );

  const fees = section(page, "frais-prealables");
  await openFold(page, "frais-prealables");
  await expect(fees.getByRole("heading", { name: "Les frais préalables" })).toBeVisible();
  await expect(fees.getByText(/6\s480\s€/).first()).toBeVisible();

  await openFold(page, "pieces");
  const gaps = section(page, "ecarts-annonce");
  await gaps.scrollIntoViewIfNeeded();
  await expect(gaps.getByText("Annoncé libre, un bail est cité")).toBeVisible();
  await expect(gaps.getByText("L’annonce dit autre chose", { exact: true })).toBeVisible();
  await expect(
    gaps.getByRole("link", { name: "Procès-verbal descriptif, page 3" }),
  ).toHaveAttribute("href", `${PV_URL}#page=3`);
});

for (const width of [320, 768, 1440]) {
  test(`offre Analyse : « Relevé dans l’annonce et les pièces » cite chaque constat, sans débord (${width} px)`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await setup(page, "analyse", { documentReading: true });
    await page.goto(`/sales/${SALE_ID}`);

    const checks = section(page, "risks");
    await expect(checks.getByText("Désordres : signalés par le document (fissures")).toBeVisible();
    await expect(checks.getByText("Signalé", { exact: true })).toHaveCount(6);
    // Un sujet écarté n’est pas un point à vérifier. « électricité » est aussi dans la note du DPE.
    await expect(checks.getByText(/^Électricité :/)).toHaveCount(0);

    await openFold(page, "pieces");
    const reading = section(page, "lecture-pieces");
    await reading.scrollIntoViewIfNeeded();
    for (const title of ["Signalé", "À vérifier", "Écarté par une pièce"])
      await expect(reading.getByRole("heading", { name: title, exact: true })).toBeVisible();
    await expect(
      reading.getByText("Phrase non reprise : elle parle d’une personne."),
    ).toBeVisible();
    await expect(
      reading.getByRole("link", { name: /^Procès-verbal descriptif du 5 octobre 2026, page 5/ }),
    ).toHaveAttribute("href", `${PV_URL}#page=5`);
    const overflow = await reading.evaluate((block) => block.scrollWidth - block.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
  });
}

test("offre Analyse : une question reçoit une réponse citée, une panne se dit sans effacer la réponse", async ({
  page,
}) => {
  const { questions } = await setup(page, "analyse");
  await page.goto(`/sales/${SALE_ID}`);

  await openFold(page, "pieces");
  const block = section(page, "questions-dossier");
  await block.scrollIntoViewIfNeeded();
  await expect(block.getByText(/Posez une question sur les 2 pièces/)).toBeVisible();
  const submit = block.getByRole("button", { name: "Poser la question" });
  await expect(submit).toBeDisabled();

  await block.getByRole("button", { name: "Le bien est-il occupé, et par qui ?" }).click();
  await expect(block.getByLabel("Votre question")).toHaveValue(
    "Le bien est-il occupé, et par qui ?",
  );
  await submit.click();

  await expect(block.getByText("Le procès-verbal indique que le logement est loué.")).toBeVisible();
  await expect(
    block.getByRole("link", { name: "Procès-verbal descriptif, page 3" }),
  ).toHaveAttribute("href", `${PV_URL}#page=3`);
  await expect(block.getByLabel("Votre question")).toHaveValue("");
  expect(questions).toEqual(["Le bien est-il occupé, et par qui ?"]);

  await block.getByLabel("Votre question").fill("Quelle est la surface mesurée ?");
  await submit.click();
  await expect(block.getByRole("alert")).toContainText(
    "La lecture des pièces est momentanément indisponible.",
  );
  await expect(block.getByText("Le procès-verbal indique que le logement est loué.")).toBeVisible();
});

test("offre Analyse : une panne de la comparaison se dit, « Réessayer » la relance une fois", async ({
  page,
}) => {
  const { gapsCalls } = await setup(page, "analyse", { gapsOutage: true });
  await page.goto(`/sales/${SALE_ID}`);

  await openFold(page, "pieces");
  const gaps = section(page, "ecarts-annonce");
  await gaps.scrollIntoViewIfNeeded();
  await expect(gaps.getByRole("alert")).toHaveText(
    "Cette analyse automatique est momentanément indisponible. Les informations de l’annonce et les pièces restent consultables. Réessayez dans quelques minutes.",
  );
  await gaps.getByRole("button", { name: "Réessayer" }).click();

  await expect(gaps.getByText("Annoncé libre, un bail est cité")).toBeVisible();
  await expect(gaps.getByRole("alert")).toHaveCount(0);
  await expect(gaps.getByRole("heading", { name: "Ce que l’annonce ne dit pas" })).toBeFocused();
  expect(gapsCalls()).toBe(2);
});

test("compte Découverte sans déblocage : chaque bloc se dit fermé pour cette vente, sans chiffre ni détail", async ({
  page,
}) => {
  const { questions } = await setup(page, "decouverte");
  await page.goto(`/sales/${SALE_ID}`);

  // La ligne d'un bloc fermé : « Fermé pour cette vente. Voir comment l’ouvrir. », le lien menant à
  // la carte du déblocage (le déblocage gratuit est disponible). Rien d'autre : ni chiffre ni détail.
  async function expectClosed(block: ReturnType<typeof section>, title: string) {
    await expect(block.getByRole("heading", { name: title })).toBeVisible();
    await expect(block.getByText("Fermé pour cette vente.")).toBeVisible();
    await expect(block.getByRole("link", { name: "Voir comment l’ouvrir" })).toHaveAttribute(
      "href",
      "#debloquer",
    );
    await expect(block).toHaveText(`${title}Fermé pour cette vente. Voir comment l’ouvrir.`);
    await expect(block).not.toContainText(/\d/);
  }

  const calendar = section(page, "calendrier-liberation");
  await calendar.scrollIntoViewIfNeeded();
  await expectClosed(calendar, "Le calendrier de libération");
  await expect(calendar.getByText("Audience d’adjudication")).toHaveCount(0);

  const outlook = section(page, "tenue-de-la-vente");
  await expectClosed(outlook, "La vente aura-t-elle vraiment lieu ?");
  await expect(outlook.getByText("La date de l’audience a changé une fois")).toHaveCount(0);
  await expect(page.getByText(/6\s480\s€/)).toHaveCount(0);

  await openFold(page, "pieces");
  const gaps = section(page, "ecarts-annonce");
  await gaps.scrollIntoViewIfNeeded();
  await expectClosed(gaps, "Ce que l’annonce ne dit pas");
  await expect(gaps.getByText("Annoncé libre, un bail est cité")).toHaveCount(0);

  const block = section(page, "questions-dossier");
  await expectClosed(block, "Interroger le dossier");
  await expect(block.getByLabel("Votre question")).toHaveCount(0);
  expect(questions).toEqual([]);
});

function fakeJwt(payload: Record<string, unknown>) {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${encode({ alg: "none", typ: "JWT" })}.${encode({
    ...payload,
    exp: Math.floor(Date.now() / 1000) + 3600,
  })}.e2e`;
}
