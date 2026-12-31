import { expect, test, type Page } from "@playwright/test";

/**
 * Le déblocage du compte gratuit (une vente en tout, sans remise à zéro) sur la fiche d'une vente,
 * du point de vue d'un compte Découverte connecté. Le serveur Next répond aux appels Supabase côté serveur grâce au préchargement
 * `e2e/support/server-fetch-mock.cjs` (voir `scripts/start-e2e-server.mjs`) ; le navigateur est
 * intercepté ici par `page.route`.
 */

const SALE_ID = "11111111-1111-4111-8111-111111111111";
/** La page des offres garde la fiche d'où l'on vient, pour y revenir après le paiement. */
const OFFERS_FROM_SALE = `/offres?retour=${encodeURIComponent(`/sales/${SALE_ID}`)}`;
const userId = "76000000-0000-4000-8000-0000000000aa";
const email = "decouverte.e2e@example.test";
const user = {
  id: userId,
  aud: "authenticated",
  role: "authenticated",
  email,
  email_confirmed_at: new Date().toISOString(),
  created_at: new Date().toISOString(),
  updated_at: new Date().toISOString(),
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
// Une vente au tribunal, toujours à venir quelle que soit la date d'exécution.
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
  document_count: 3,
  risks: [],
  score_factors: [],
  quality_flags: [],
  media: [],
  created_at: new Date().toISOString(),
  updated_at: new Date().toISOString(),
};

/** La même vente dans `v_auction_sales_unlocked` : la vue gratuite ne sert pas les points détectés. */
const unlockedSale = {
  ...sale,
  risks: [
    {
      risk_type: "works",
      risk_label: "Travaux à chiffrer",
      severity: 4,
      confidence: 0.8,
      evidence: "Toiture à refaire.",
      evidence_json: {},
      occurrences: [],
    },
  ],
};

type Status = {
  saleId: string;
  unlocked: boolean;
  unlockable: boolean;
  analysisAccess: boolean;
  limit: number | null;
  used: number;
  remaining: number | null;
};
/** Ce que contient la fiche, calculé par le serveur : une vente complète, une vente presque vide. */
const completeSheet = {
  surface: "published",
  occupancy: "published",
  pieceCount: 3,
  reading: "completed",
  estimate: "possible",
  references: "sales" as "sales" | null,
  photoCount: 0,
};
const sparseSheet = {
  ...completeSheet,
  surface: "missing",
  occupancy: "missing",
  pieceCount: 0,
  reading: "pending",
  estimate: "surface",
  references: null,
};
/** Le compte gratuit comprend un déblocage : `status(0)` disponible, `status(1)` déjà utilisé. */
const status = (used: number, overrides: Partial<Status> = {}): Status => ({
  saleId: SALE_ID,
  unlocked: false,
  unlockable: true,
  analysisAccess: false,
  limit: 1,
  used,
  remaining: Math.max(0, 1 - used),
  ...overrides,
});

/**
 * Titre de la carte une fois la vente débloquée. L'estimation de marché répond 503 dans ces tests : tant que
 * ses nouvelles tentatives automatiques durent, le plafond n'est pas déclaré incomplet (« Votre enchère
 * plafond est débloquée ») ; ensuite il l'est (« Cette vente est débloquée », point P4). Le basculement
 * dépend de la vitesse de la machine, les deux titres disent que le déblocage a réussi.
 */
function unlockedHeading(page: Page) {
  return page.getByRole("heading", {
    name: /^(Votre enchère plafond|Cette vente) est débloquée$/,
  });
}

type Reply = { status: number; json: unknown };

async function setup(
  page: Page,
  options: {
    initial: Status | "error";
    sheet?: typeof completeSheet | null;
    /** Réponse au n-ième POST (1 = le premier). Par défaut : le déblocage réussit. */
    post?: (call: number) => Reply;
    /** La relecture de la vente débloquée (`v_auction_sales_unlocked`), n-ième appel. */
    unlockedRead?: (call: number) => { delayMs?: number; fail?: boolean };
    plan?: "decouverte" | "analyse";
    offerConfigured?: boolean;
    /** Achat d'une vente à l'unité tel que l'offre le décrit (absent : la réponse d'avant le lot 3). */
    saleUnlock?: { open: boolean; label: string; amountCents: number };
  },
) {
  const counters = { post: 0, get: 0, unlockedView: 0 };
  let unlocked = false;
  await page.route("https://ci.supabase.co/**", async (route) => {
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
            account_tier: "free",
            user_role: "user",
            professional_status: "not_applicable",
          },
        ],
      });
    }
    if (url.pathname.includes("v_auction_sales_unlocked")) {
      counters.unlockedView += 1;
      const read = options.unlockedRead?.(counters.unlockedView) ?? {};
      if (read.delayMs) await new Promise((resolve) => setTimeout(resolve, read.delayMs));
      if (read.fail) return route.fulfill({ status: 500, json: { message: "boom" } });
      return route.fulfill({
        headers: { "content-range": "0-0/1" },
        json: unlocked ? [unlockedSale] : [],
      });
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

  const plan = options.plan ?? "decouverte";
  await page.route(/\/api\/feature-entitlements(?:\?.*)?$/, (route) =>
    route.fulfill({
      json: {
        plan: {
          plan,
          hasAnalysisAccess: plan === "analyse",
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
      json: {
        configured: options.offerConfigured ?? true,
        label: "18 € / mois",
        ...(options.saleUnlock
          ? { saleUnlock: options.saleUnlock, firstMonthDeductionCents: 0 }
          : {}),
      },
    }),
  );
  await page.route("**/api/billing/opening-notification", (route) =>
    route.fulfill({ json: { notification: { requested: false, consentedAt: null } } }),
  );
  await page.route("**/api/favorites**", (route) => route.fulfill({ json: { favorites: [] } }));
  await page.route(`**/api/sales/${SALE_ID}/unlock`, async (route) => {
    if (route.request().method() === "POST") {
      counters.post += 1;
      const reply = options.post?.(counters.post) ?? {
        status: 200,
        json: {
          result: { ...status(1, { unlocked: true }), alreadyUnlocked: false, consumed: true },
        },
      };
      if (reply.status === 200) unlocked = true;
      // Laisse le temps d'un deuxième clic sur le bouton en cours de traitement.
      await new Promise((resolve) => setTimeout(resolve, 400));
      return route.fulfill({ status: reply.status, json: reply.json });
    }
    counters.get += 1;
    if (options.initial === "error") {
      return route.fulfill({ status: 500, json: { error: "Déblocage indisponible." } });
    }
    return route.fulfill({
      json: { status: unlocked ? status(1, { unlocked: true }) : options.initial },
    });
  });
  for (const path of ["document-reading", "passages", "auction-scenarios"]) {
    await page.route(`**/api/sales/${SALE_ID}/${path}`, (route) =>
      route.fulfill({ status: 403, json: { error: "Accès réservé." } }),
    );
  }
  await page.route(`**/api/sales/${SALE_ID}/sheet-contents`, (route) =>
    // `null` : la lecture ne répond jamais.
    options.sheet === null
      ? undefined
      : route.fulfill({ json: { contents: options.sheet ?? completeSheet } }),
  );
  await page.route("**/api/market-estimate", (route) =>
    route.fulfill({ status: 503, json: { ok: false, estimate: null } }),
  );
  await page.route("**/api/sales/ai-review**", (route) =>
    route.fulfill({ json: { projections: [] } }),
  );
  return counters;
}

// Textes de `src/lib/sale-unlocks.ts` (UNLOCK_CALL_TO_ACTION_LABEL, UNLOCK_QUOTA_REACHED_TITLE),
// `src/lib/sale-unlock-panel-texts.ts` (UNLOCK_CHOICE_TEXT, unlockQuotaReachedText) et
// `src/components/sale-detail/` (titre de la carte épuisée, ligne d'un bloc fermé).
const UNLOCK_LABEL = "Débloquer cette vente avec mon compte gratuit";
const CHOICE_TEXT =
  "Votre déblocage gratuit est disponible : utilisez-le sur cette vente pour voir son analyse complète.";
/** Première phrase de la carte quand le déblocage du compte a servi pour une autre vente. */
const QUOTA_REACHED_TEXT = "Votre déblocage gratuit a servi pour une autre vente.";
/** Titre de la carte épuisée d'une vente au tribunal dont le plafond serait chiffré. */
const CLOSED_TITLE = "Chiffrer aussi cette vente";
const ANALYSIS_OPEN_TEXT =
  "Pour ouvrir celle-ci aussi, passez à l’offre Analyse : elle ouvre toutes les ventes (contenu selon la vente).";
/** Le lien de la ligne « Fermé pour cette vente. Voir comment l’ouvrir. » d'un bloc fermé. */
const SEE_HOW_LABEL = "Voir comment l’ouvrir";

const unlockButton = (page: Page) => page.getByRole("button", { name: UNLOCK_LABEL, exact: true });
const confirmButton = (page: Page) => page.getByRole("button", { name: "Confirmer le déblocage" });

async function requestUnlock(page: Page) {
  await unlockButton(page).click();
  await confirmButton(page).click();
}

test("visiteur : la fiche publique propose de créer un compte, avec le motif de la fiche", async ({
  page,
}) => {
  await page.goto(`/sales/${SALE_ID}`);

  const create = page.getByRole("main").getByRole("link", { name: "Créer un compte" }).first();
  await expect(create).toBeVisible();
  const href = new URL((await create.getAttribute("href")) ?? "", "https://example.test");
  expect(href.pathname).toBe("/login");
  expect(href.searchParams.get("mode")).toBe("investor");
  expect(href.searchParams.get("reason")).toBe("fiche");
  expect(href.searchParams.get("redirect")).toContain(`/sales/${SALE_ID}`);

  await create.click();
  await expect(page.getByTestId("login-reason")).toContainText(
    "Créez votre compte gratuit pour voir l'adresse et les photos de cette vente. Il comprend le déblocage d’une vente, qui ouvre son analyse complète",
  );
});

test("compte Découverte : « Voir comment l’ouvrir » d'un bloc fermé mène à la carte de déblocage", async ({
  page,
}) => {
  await setup(page, { initial: status(0) });
  await page.goto(`/sales/${SALE_ID}`);
  // Délai explicite : sous charge (plusieurs workers, deux serveurs), le titre mettait plus de 5 s à paraître.
  const title = page.locator("#debloquer").getByRole("heading", { name: "Débloquer cette vente" });
  await expect(title).toBeVisible({ timeout: 15_000 });

  // La carte est le seul endroit qui dit comment ouvrir la vente : plus d'invitation dispersée.
  await expect(page.getByRole("link", { name: UNLOCK_LABEL, exact: true })).toHaveCount(0);
  await expect(page.getByRole("link", { name: /Découvrir l.(offre Analyse|analyse)/ })).toHaveCount(
    0,
  );

  // Le bloc fermé des travaux, dans « Le dossier », est loin sous la carte : le lien y ramène quand même.
  await page
    .getByRole("navigation", { name: "Sommaire de la fiche" })
    .getByRole("link", { name: "Le dossier" })
    .click();
  await expect(page).toHaveURL(/#dossier$/);
  const link = page
    .locator("#works")
    .getByRole("link", { name: SEE_HOW_LABEL, exact: true })
    .first();
  await expect(link).toHaveAttribute("href", "#debloquer");
  await link.scrollIntoViewIfNeeded();
  await expect(page.locator("#debloquer")).not.toBeInViewport();
  await link.evaluate((element) => (element as HTMLElement).click());

  await expect(page.locator("#debloquer")).toBeInViewport();
  // Le titre de la carte prend le focus, qu'elle ait un bouton ou non.
  await expect(title).toBeFocused();
  // L'adresse ne change pas : elle garde la partie.
  expect(new URL(page.url()).hash).toBe("#dossier");
});

test("un double clic sur « Confirmer le déblocage » ne consomme qu'un déblocage", async ({
  page,
}) => {
  const counters = await setup(page, { initial: status(0) });
  await page.goto(`/sales/${SALE_ID}`);
  await expect(page.getByText(CHOICE_TEXT)).toBeVisible();
  await expect(page.getByText("Travaux à chiffrer")).toHaveCount(0);

  await unlockButton(page).click();
  await expect(confirmButton(page)).toBeFocused();
  await confirmButton(page).dblclick();

  await expect(unlockedHeading(page)).toBeVisible();
  await expect(page.locator("#points-a-verifier").getByText("Travaux à chiffrer")).toBeVisible();
  // Le seul déblocage du compte a servi : plus de phrase qui invite à choisir une vente.
  await expect(page.getByText(CHOICE_TEXT)).toHaveCount(0);
  expect(counters.post).toBe(1);
});

test("après le déblocage, la fiche reste affichée avec un bandeau pendant la relecture", async ({
  page,
}) => {
  await setup(page, {
    initial: status(0),
    unlockedRead: () => ({ delayMs: 1500 }),
  });
  await page.goto(`/sales/${SALE_ID}`);
  await requestUnlock(page);

  const banner = page
    .getByRole("status")
    .filter({ hasText: "Vente débloquée. Chargement du détail…" });
  await expect(banner).toBeVisible();
  // Pas d'écran blanc ni de squelette plein écran : la fiche est toujours là.
  await expect(page.getByRole("status", { name: "Chargement de la fiche" })).toHaveCount(0);
  await expect(unlockedHeading(page)).toBeVisible();
  await expect(banner).toBeHidden();
  await expect(page.getByText(CHOICE_TEXT)).toHaveCount(0);
});

test("si la relecture échoue après le déblocage : bandeau « conservé », « Réessayer », pas de page d'erreur", async ({
  page,
}) => {
  const counters = await setup(page, {
    initial: status(0),
    // La lecture et sa nouvelle tentative automatique échouent, puis tout rentre dans l'ordre.
    unlockedRead: (call) => ({ fail: call <= 2 }),
  });
  await page.goto(`/sales/${SALE_ID}`);
  await requestUnlock(page);

  const alert = page
    .getByRole("alert")
    .filter({ hasText: "Vente débloquée, mais le détail n’a pas pu être chargé." });
  await expect(alert).toBeVisible();
  await expect(alert).toContainText("Votre déblocage est conservé.");
  await expect(page.getByText("Vos données n’ont pas été modifiées")).toHaveCount(0);

  await alert.getByRole("button", { name: "Réessayer" }).click();
  await expect(alert).toBeHidden();
  await expect(unlockedHeading(page)).toBeVisible();
  expect(counters.post).toBe(1);
});

test("déblocage déjà utilisé au chargement : lien vers la vente débloquée, offre ouverte, aucun bouton de déblocage", async ({
  page,
}) => {
  await setup(page, { initial: status(1) });
  await page.goto(`/sales/${SALE_ID}`);

  const card = page.locator("#debloquer");
  await expect(card.getByRole("heading", { name: CLOSED_TITLE })).toBeVisible();
  await expect(card.getByText(QUOTA_REACHED_TEXT)).toBeVisible();
  await expect(page.getByRole("link", { name: "Voir la vente débloquée" })).toHaveAttribute(
    "href",
    "/compte/ventes-debloquees",
  );
  await expect(page.getByText(ANALYSIS_OPEN_TEXT)).toBeVisible();
  // Les blocs fermés le disent en une ligne, qui mène à la carte ; la carte seule le détaille.
  const line = page
    .locator("#works")
    .getByRole("link", { name: SEE_HOW_LABEL, exact: true })
    .first();
  await expect(line).toHaveAttribute("href", "#debloquer");
  await expect(page.getByText(QUOTA_REACHED_TEXT)).toHaveCount(1);
  await expect(unlockButton(page)).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Voir l’offre Analyse" }).first()).toHaveAttribute(
    "href",
    OFFERS_FROM_SALE,
  );
  await expect(page.getByRole("link", { name: /Débloquer cette vente/ })).toHaveCount(0);
});

test("déblocage déjà utilisé et offre fermée : « Me prévenir de l'ouverture » plutôt qu'un lien vers l'offre", async ({
  page,
}) => {
  await setup(page, { initial: status(1), offerConfigured: false });
  await page.goto(`/sales/${SALE_ID}`);

  const card = page.locator("#debloquer");
  await expect(card.getByRole("heading", { name: CLOSED_TITLE })).toBeVisible();
  await expect(card.getByText(QUOTA_REACHED_TEXT)).toBeVisible();
  await expect(card.getByRole("button", { name: "Me prévenir de l’ouverture" })).toBeVisible();
  await expect(card.getByRole("link", { name: /offre Analyse/ })).toHaveCount(0);
  await expect(card.getByRole("link", { name: "Voir la vente débloquée" })).toBeVisible();
  await expect(card).toContainText(
    "Le compte gratuit ne débloque qu’une vente ; l’offre Analyse les ouvre toutes.",
  );
  await expect(card).toContainText("L’offre Analyse n’est pas encore ouverte à la souscription.");
  // La carte ne propose aucune façon d'ouvrir la vente : les blocs fermés ne renvoient pas vers elle.
  await expect(page.getByRole("link", { name: SEE_HOW_LABEL })).toHaveCount(0);
});

test("déblocage utilisé ailleurs entre-temps : le 409 bascule sur l'écran « déjà débloqué »", async ({
  page,
}) => {
  await setup(page, {
    initial: status(0),
    post: () => ({
      status: 409,
      json: { error: "x", code: "unlock_quota_reached", status: status(1) },
    }),
  });
  await page.goto(`/sales/${SALE_ID}`);
  await requestUnlock(page);

  await expect(page.getByRole("heading", { name: CLOSED_TITLE })).toBeVisible();
  await expect(page.locator("#debloquer").getByText(QUOTA_REACHED_TEXT)).toBeVisible();
  await expect(unlockButton(page)).toHaveCount(0);
});

test("état du déblocage indisponible : bandeau et fiche gratuite, sans bouton", async ({
  page,
}) => {
  await setup(page, { initial: "error" });
  await page.goto(`/sales/${SALE_ID}`);

  await expect(page.getByText("État de votre déblocage indisponible")).toBeVisible({
    timeout: 15_000,
  });
  await expect(unlockButton(page)).toHaveCount(0);
});

test("vente non débloquable : un texte adapté à la place du bouton", async ({ page }) => {
  await setup(page, { initial: status(0, { unlockable: false }) });
  await page.goto(`/sales/${SALE_ID}`);

  await expect(
    page.getByText("Cette vente ne peut pas être débloquée pour le moment."),
  ).toBeVisible();
  await expect(unlockButton(page)).toHaveCount(0);
  await expect(page.getByRole("link", { name: /Débloquer cette vente/ })).toHaveCount(0);
});

for (const [name, reply, message] of [
  [
    "session expirée (401)",
    { status: 401, json: { error: "Unauthorized: invalid token" } },
    "Votre session a expiré. Reconnectez-vous.",
  ],
  [
    "vente retirée entre-temps (404)",
    { status: 404, json: { error: "Vente introuvable ou plus en ligne." } },
    "Vente introuvable ou plus en ligne.",
  ],
  [
    "limite de débit (429)",
    { status: 429, json: { error: "Too many requests" } },
    "Trop de demandes. Patientez un instant avant de réessayer.",
  ],
  [
    "erreur serveur (500)",
    { status: 500, json: { error: "Déblocage indisponible." } },
    "Déblocage indisponible.",
  ],
  [
    "déblocage pas encore disponible (503)",
    { status: 503, json: { error: "Le déblocage d’une vente n’est pas encore disponible." } },
    "Le déblocage d’une vente n’est pas encore disponible.",
  ],
] as const satisfies readonly (readonly [string, Reply, string])[]) {
  test(`erreur au déblocage, ${name} : message lisible et bouton réutilisable`, async ({
    page,
  }) => {
    const counters = await setup(page, { initial: status(0), post: () => reply });
    await page.goto(`/sales/${SALE_ID}`);
    await requestUnlock(page);

    await expect(page.getByRole("alert").filter({ hasText: message })).toBeVisible();
    // Rien n'est consommé ni affiché comme débloqué : le compte peut réessayer.
    await expect(unlockedHeading(page)).toHaveCount(0);
    await expect(unlockButton(page)).toBeVisible();
    expect(counters.post).toBe(1);
  });
}

test("compte Analyse : aucun panneau ni lien de déblocage", async ({ page }) => {
  const counters = await setup(page, {
    plan: "analyse",
    initial: status(0, { analysisAccess: true, limit: null, remaining: null }),
  });
  await page.goto(`/sales/${SALE_ID}`);

  // La fiche s'affiche une fois les droits lus : c'est à ce moment qu'un compte Découverte
  // demanderait l'état de son déblocage.
  // Titre court de la fiche (type, surface, ville), le même que sur la fiche publique.
  await expect(
    page.getByRole("heading", { level: 1, name: "Appartement de 60 m² à Lyon" }),
  ).toBeVisible();
  await page.waitForTimeout(500);
  // L'état du déblocage n'est même pas demandé à un compte qui a déjà toutes les ventes.
  expect(counters.get).toBe(0);
  await expect(page.getByRole("heading", { name: "Débloquer cette vente" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: /Débloquer cette vente/ })).toHaveCount(0);
  await expect(page.locator("#debloquer")).toHaveCount(0);
});

function fakeJwt(payload: Record<string, unknown>) {
  const encode = (value: Record<string, unknown>) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${encode({ alg: "HS256", typ: "JWT" })}.${encode({
    ...payload,
    exp: Math.floor(Date.now() / 1000) + 3600,
  })}.signature`;
}

test("compte Analyse sans estimation : le prix au m² se tape au clavier sans que le panneau se ferme", async ({
  page,
}) => {
  await setup(page, { initial: status(0, { analysisAccess: true }), plan: "analyse" });
  await page.goto(`/sales/${SALE_ID}#calculation`);

  const field = page.getByLabel(/Prix au m² du bien/).locator("visible=true");
  await expect(field).toBeVisible({ timeout: 15_000 });
  await field.click();
  await page.keyboard.type("2000", { delay: 50 });
  await expect(field).toHaveValue("2000");
  await expect(field).toBeFocused();
  await expect(page.getByRole("button", { name: "Masquer les hypothèses" })).toBeVisible();
});

test("achat à l'unité fermé : déblocage utilisé, aucun bouton ni lien d'achat", async ({
  page,
}) => {
  await setup(page, {
    initial: status(1),
    saleUnlock: { open: false, label: "9 € TTC", amountCents: 900 },
  });
  await page.goto(`/sales/${SALE_ID}`);

  await expect(page.getByRole("heading", { name: CLOSED_TITLE })).toBeVisible({
    timeout: 15_000,
  });
  await expect(page.getByText(ANALYSIS_OPEN_TEXT)).toBeVisible();
  await expect(page.getByRole("button", { name: /Ouvrir cette vente pour/ })).toHaveCount(0);
  await expect(page.getByRole("link", { name: /Ouvrir cette vente pour/ })).toHaveCount(0);
  await expect(page.getByText(/à l’unité/)).toHaveCount(0);
});

test("achat à l'unité ouvert, déblocage disponible : la carte dit les prix avant le déblocage", async ({
  page,
}) => {
  await setup(page, {
    initial: status(0),
    saleUnlock: { open: true, label: "9 € TTC", amountCents: 900 },
  });
  await page.goto(`/sales/${SALE_ID}`);

  const card = page.locator("#debloquer");
  await expect(card.getByRole("heading", { name: "Débloquer cette vente" })).toBeVisible({
    timeout: 15_000,
  });
  // Avant tout clic : le déblocage gratuit reste l'action, les prix de la suite sont dits.
  await expect(card.getByTestId("unlock-next-sale")).toHaveText(
    /^Ensuite, chaque autre vente s’ouvre à l’unité pour 9\s€\sTTC, ou toutes avec l’offre Analyse \(18\s€\s\/\smois, sans engagement\)\. Voir les tarifs$/,
  );
  await expect(card.getByRole("link", { name: "Voir les tarifs" })).toHaveAttribute(
    "href",
    `${OFFERS_FROM_SALE}#tarifs`,
  );
  // Rien ne s'achète tant que le déblocage gratuit est disponible.
  await expect(card.getByRole("button", { name: /Ouvrir cette vente pour/ })).toHaveCount(0);
  await expect(unlockButton(page)).toBeVisible();
});

/** Achat à l'unité ouvert, déblocage utilisé : la page de paiement simulée et les POST reçus. */
async function setupPurchase(
  page: Page,
  sheet: typeof completeSheet | null = completeSheet,
  title = CLOSED_TITLE,
) {
  await setup(page, {
    initial: status(1),
    sheet,
    saleUnlock: { open: true, label: "9 € TTC", amountCents: 900 },
  });
  const bodies: unknown[] = [];
  await page.route("**/api/billing/sale-unlock-checkout", async (route) => {
    bodies.push(route.request().postDataJSON());
    await route.fulfill({ json: { url: "/paiement-simule" } });
  });
  await page.route("**/paiement-simule", (route) =>
    route.fulfill({ contentType: "text/html", body: "<h1>Paiement simulé</h1>" }),
  );
  await page.goto(`/sales/${SALE_ID}`);
  const card = page.locator("#debloquer");
  await expect(card.getByRole("heading", { name: title })).toBeVisible({
    timeout: 15_000,
  });
  return { card, bodies };
}

test("achat à l'unité ouvert : le prix, le consentement, puis le paiement simulé", async ({
  page,
}) => {
  const { card, bodies } = await setupPurchase(page);

  // Le prix de cette vente et celui de l'abonnement, lus dans l'offre, en une phrase.
  await expect(card.getByTestId("sale-purchase-offer")).toHaveText(
    /^9\s€\sTTC pour cette vente, en paiement unique, ou l’abonnement Analyse à 18\s€\s\/\smois, résiliable à tout moment, qui ouvre toutes les ventes \(contenu selon la vente\)\.$/,
  );
  await expect(card.getByText("Recommandée")).toHaveCount(0);
  await expect(card.getByRole("link", { name: "Voir l’offre Analyse" })).toHaveAttribute(
    "href",
    `${OFFERS_FROM_SALE}#tarifs`,
  );
  // Un seul bouton avec le prix, dans la carte.
  await expect(page.getByRole("button", { name: /Ouvrir cette vente pour/ })).toHaveCount(1);

  await card.getByRole("button", { name: "Ouvrir cette vente pour 9 € TTC" }).click();
  const consent = card.getByRole("group", { name: "Avant le paiement" });
  const boxes = consent.getByRole("checkbox");
  await expect(boxes).toHaveCount(2);
  await expect(boxes.nth(0)).not.toBeChecked();
  await expect(boxes.nth(1)).not.toBeChecked();
  await expect(boxes.nth(0)).toBeFocused();
  const pay = consent.getByRole("button", { name: "Commander avec obligation de paiement" });
  await expect(pay).toBeDisabled();
  await expect(consent.getByText("Cochez les deux cases pour accéder au paiement.")).toBeVisible();

  await boxes.nth(0).check();
  await expect(pay).toBeDisabled();
  await boxes.nth(1).check();
  await expect(pay).toBeEnabled();
  expect(bodies).toHaveLength(0);

  await pay.click();
  await page.waitForURL("**/paiement-simule");
  expect(bodies).toHaveLength(1);
  expect(bodies[0]).toMatchObject({
    saleId: SALE_ID,
    consent: {
      termsAccepted: true,
      immediatePerformanceRequested: true,
      withdrawalWaiverAcknowledged: true,
    },
  });
});

test("achat à l'unité : le bouton à 9 € ouvre « Avant le paiement », aucun paiement sans les deux cases", async ({
  page,
}) => {
  const { card, bodies } = await setupPurchase(page);

  await card.getByRole("button", { name: "Ouvrir cette vente pour 9 € TTC" }).click();
  const consent = card.getByRole("group", { name: "Avant le paiement" });
  await expect(consent).toBeVisible();
  const boxes = consent.getByRole("checkbox");
  const pay = consent.getByRole("button", { name: "Commander avec obligation de paiement" });

  // Aucune case, puis chacune des deux seule : le bouton reste inactif et rien ne part.
  const cases: Array<[boolean, boolean]> = [
    [false, false],
    [true, false],
    [false, true],
  ];
  for (const [terms, access] of cases) {
    await boxes.nth(0).setChecked(terms);
    await boxes.nth(1).setChecked(access);
    await expect(pay).toBeDisabled();
    await pay.click({ force: true });
  }
  await page.waitForTimeout(500);
  expect(bodies).toHaveLength(0);
  await expect(page).toHaveURL(new RegExp(`/sales/${SALE_ID}`));
});

test("lecture du contenu sans réponse : la fiche s'affiche et l'achat s'ouvre", async ({
  page,
}) => {
  const { card } = await setupPurchase(page, null);
  await expect(card.getByTestId("sale-sheet-summary")).toContainText("vérification en cours");
  await card.getByRole("button", { name: "Ouvrir cette vente pour 9 € TTC" }).click();
  await expect(card.getByRole("group", { name: "Avant le paiement" })).toBeVisible();
});

test("achat d'une fiche sans pièce ni estimation : l'avertissement au-dessus du bouton, puis avant le paiement", async ({
  page,
}) => {
  const { card } = await setupPurchase(page, sparseSheet, "Analyse : fermée pour cette vente");
  const warning = "À ce jour, cette fiche ne contient ni pièce ni estimation.";
  await expect(card.getByTestId("sale-sheet-warning")).toContainText(warning);

  await card.getByRole("button", { name: "Ouvrir cette vente pour 9 € TTC" }).click();
  const recap = card.getByRole("group", { name: "Avant le paiement" });
  await expect(recap.getByTestId("sale-sheet-warning")).toContainText(warning);
  await expect(recap.getByRole("listitem")).toHaveCount(5);
  await expect(recap.getByRole("checkbox")).toHaveCount(2);
});
