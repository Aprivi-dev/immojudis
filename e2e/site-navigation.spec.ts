import { expect, test, type Page } from "@playwright/test";
import { clickUntilVisible } from "./support/hydration";

/**
 * Barre de navigation en pilule : bascule entre le menu (1023 px) et la navigation du bureau
 * (1024 px), page courante annoncée, et usage au clavier du menu (focus piégé, Échap). Barre
 * d'onglets mobile : présente sur les listes et les pages de rubrique, jamais sur une fiche.
 */

const mainNavigation = (page: Page) =>
  page.getByRole("navigation", { name: "Navigation principale" });
// Sélecteur direct : le dialogue ouvert rend le reste de la page inerte, donc absent de l'arbre d'accessibilité.
const menuButton = (page: Page) => page.locator('button[aria-label="Ouvrir le menu"]');
const tabBar = (page: Page) => page.getByRole("navigation", { name: "Accès rapide" });

test.describe("à 1024 px : la navigation du bureau", () => {
  test.use({ viewport: { width: 1024, height: 720 } });

  test("remplace le bouton de menu et marque la page courante", async ({ page }) => {
    await page.goto("/offres");
    await expect(mainNavigation(page)).toBeVisible();
    await expect(menuButton(page)).toBeHidden();
    const current = mainNavigation(page).locator("a[aria-current=page]");
    await expect(current).toHaveCount(1);
    await expect(current).toHaveText("Offres");
  });

  test("montre au clavier un anneau de focus d'au moins 2 px", async ({ page }) => {
    await page.goto("/offres");
    await expect(mainNavigation(page)).toBeVisible();
    let ring = { style: "none", width: 0 };
    for (let press = 0; press < 12; press += 1) {
      await page.keyboard.press("Tab");
      const inside = await page.evaluate(
        () => !!document.activeElement?.closest('nav[aria-label="Navigation principale"]'),
      );
      if (!inside) continue;
      ring = await page.evaluate(() => {
        const style = getComputedStyle(document.activeElement as Element);
        return { style: style.outlineStyle, width: Number.parseFloat(style.outlineWidth) };
      });
      break;
    }
    expect(ring.style).not.toBe("none");
    expect(ring.width).toBeGreaterThanOrEqual(2);
  });
});

/** Simule une session (investisseur `b2c` ou professionnel `b2b`) sans joindre Supabase. */
async function signIn(page: Page, accountType: "b2c" | "b2b") {
  const user = {
    id: "76000000-0000-4000-8000-000000000003",
    aud: "authenticated",
    role: "authenticated",
    email: "navigation.e2e@example.test",
    email_confirmed_at: new Date().toISOString(),
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    app_metadata: { provider: "email", providers: ["email"] },
    user_metadata: { account_type: accountType, full_name: "Navigation E2E" },
  };
  await page.addInitScript((storedUser) => {
    window.localStorage.setItem(
      "encheres-immo-auth",
      JSON.stringify({
        access_token: "e2e-access-token",
        refresh_token: "e2e-refresh-token",
        token_type: "bearer",
        expires_in: 3600,
        expires_at: Math.floor(Date.now() / 1000) + 3600,
        user: storedUser,
      }),
    );
  }, user);
  await page.route("https://ci.supabase.co/**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/auth/v1/user") {
      await route.fulfill({ status: 200, json: user });
      return;
    }
    if (url.pathname === "/rest/v1/user_profiles") {
      await route.fulfill({
        status: 200,
        headers: { "content-type": "application/json", "content-range": "0-0/1" },
        json: [{ user_id: user.id, email: user.email, account_type: accountType }],
      });
      return;
    }
    await route.fulfill({ status: 200, json: [] });
  });
}

/** Libellés de la pilule qui passent à la ligne, faute de place (un texte sur deux lignes). */
const wrappedPillLabels = (page: Page) =>
  page.evaluate(() => {
    const pill = document.querySelector("header[data-site-header]")!;
    const walker = document.createTreeWalker(pill, NodeFilter.SHOW_TEXT);
    const wrapped: string[] = [];
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.textContent?.trim();
      if (!text || node.parentElement?.closest(".sr-only")) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      const rects = [...range.getClientRects()].filter((rect) => rect.width > 0);
      if (new Set(rects.map((rect) => Math.round(rect.top))).size > 1) wrapped.push(text);
    }
    return wrapped;
  });

test.describe("à 1024 px : l'en-tête tient sur une ligne", () => {
  test.use({ viewport: { width: 1024, height: 720 } });

  for (const [label, accountType] of [
    ["visiteur", null],
    ["investisseur", "b2c"],
    ["professionnel", "b2b"],
  ] as const) {
    test(`pour un ${label}, sans libellé replié ni défilement horizontal`, async ({ page }) => {
      if (accountType) await signIn(page, accountType);
      await page.goto("/offres");
      if (accountType) {
        await expect(page.getByRole("button", { name: /Mon compte/ })).toBeVisible({
          timeout: 15_000,
        });
        // Le raccourci personnel n'a pas la place à 1024 px : ses pages sont dans « Mon compte ».
        await expect(
          page.getByRole("link", {
            name: accountType === "b2b" ? "Mes publications" : "Mes ventes",
          }),
        ).toBeHidden();
      } else {
        await expect(
          page.getByRole("banner").getByRole("link", { name: "Créer un compte" }),
        ).toBeVisible();
      }
      expect(await wrappedPillLabels(page)).toEqual([]);
      const pill = await page.locator("header[data-site-header] > div").boundingBox();
      expect(pill!.x).toBeGreaterThanOrEqual(0);
      expect(pill!.x + pill!.width).toBeLessThanOrEqual(1024);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      ).toBe(true);
      // Rubriques et boutons des volets : 44 px de haut.
      for (const target of await mainNavigation(page).locator("a:visible, button:visible").all()) {
        expect((await target.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      }
    });
  }

  test("à 1280 px, le raccourci personnel s'ajoute, toujours sur une ligne", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await signIn(page, "b2b");
    await page.goto("/offres");
    await expect(page.getByRole("link", { name: "Mes publications" })).toBeVisible({
      timeout: 15_000,
    });
    expect(await wrappedPillLabels(page)).toEqual([]);
  });
});

test.describe("à 1023 px : le menu", () => {
  test.use({ viewport: { width: 1023, height: 720 } });

  test("remplace la navigation du bureau", async ({ page }) => {
    await page.goto("/offres");
    await expect(menuButton(page)).toBeVisible();
    await expect(mainNavigation(page)).toBeHidden();
  });

  test("s'ouvre en dialogue, garde le focus dedans, se ferme à Échap et rend le focus au bouton", async ({
    page,
  }) => {
    await page.goto("/offres");
    const opener = menuButton(page);
    await clickUntilVisible(opener, page.getByRole("dialog"));
    await expect(opener).toHaveAttribute("aria-expanded", "true");
    await expect
      .poll(() => page.evaluate(() => !!document.activeElement?.closest("[role=dialog]")))
      .toBe(true);

    // Tab ne sort jamais du dialogue.
    for (let press = 0; press < 25; press += 1) {
      await page.keyboard.press("Tab");
      expect(await page.evaluate(() => !!document.activeElement?.closest("[role=dialog]"))).toBe(
        true,
      );
    }

    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(opener).toBeFocused();
    await expect(opener).toHaveAttribute("aria-expanded", "false");
  });

  test("un lien du menu ferme le menu et « Retour » ne le rouvre pas", async ({ page }) => {
    await page.goto("/offres");
    await clickUntilVisible(menuButton(page), page.getByRole("dialog"));
    await page.getByRole("dialog").getByRole("link", { name: "Tribunaux", exact: true }).click();
    await expect(page).toHaveURL(/\/tribunaux/);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.goBack();
    await expect(page).toHaveURL(/\/offres/);
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });
});

test.describe("à 1024 px : les sous-pages d'une rubrique", () => {
  test.use({ viewport: { width: 1024, height: 720 } });

  test("s'ouvrent depuis le bouton de la rubrique et se ferment à Échap", async ({ page }) => {
    await page.goto("/offres");
    const toggle = mainNavigation(page).getByRole("button", {
      name: "Pages de la rubrique Chercher",
    });
    // Relancé tant que la page n'est pas hydratée (le premier clic peut la précéder).
    await expect(async () => {
      if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
      await expect(toggle).toHaveAttribute("aria-expanded", "true", { timeout: 1500 });
    }).toPass();
    await expect(mainNavigation(page).getByRole("link", { name: "Tribunaux" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    // Fermé, le volet reste dans la page, masqué.
    await expect(mainNavigation(page).locator('a[href="/tribunaux"]')).toBeHidden();
  });

  test("écrit les pages des rubriques dans le HTML, sans les précharger tant que le volet est fermé", async ({
    page,
  }) => {
    const prefetched: string[] = [];
    page.on("request", (request) => {
      const headers = request.headers();
      if (headers["next-router-prefetch"] || headers.rsc) prefetched.push(request.url());
    });
    const response = await page.goto("/offres");
    const served = await response!.text();
    for (const href of ["/tribunaux", "/avocats", "/ressources"]) {
      expect(served, href).toContain(`href="${href}"`);
    }
    await expect(mainNavigation(page)).toBeVisible();
    // Les liens visibles de l'en-tête, eux, sont préchargés : la mesure voit bien les requêtes.
    await expect
      .poll(() => prefetched.some((url) => new URL(url).pathname === "/preparer-une-enchere"), {
        timeout: 10_000,
      })
      .toBe(true);
    for (const path of ["/tribunaux", "/avocats", "/ressources"]) {
      expect(
        prefetched.filter((url) => new URL(url).pathname === path),
        path,
      ).toEqual([]);
    }
  });

  test("n'affiche pas la barre d'onglets", async ({ page }) => {
    await page.goto("/offres");
    await expect(mainNavigation(page)).toBeVisible();
    await expect(tabBar(page)).toBeHidden();
  });
});

test.describe("à 390 px : la page servie, sans JavaScript", () => {
  // Stockage vide : sans JavaScript, Firefox ne peut pas y poser la réponse aux cookies et se bloque.
  test.use({
    viewport: { width: 390, height: 844 },
    javaScriptEnabled: false,
    storageState: { cookies: [], origins: [] },
  });

  // Sous une frontière Suspense, React peut envoyer l'en-tête ou la barre dans un bloc masqué, qu'un
  // script met ensuite en place : l'élément est alors absent de l'écran jusque-là, ou en double.
  for (const path of ["/offres", "/sales"]) {
    test(`montre un seul en-tête et une seule barre d'onglets sur ${path}`, async ({ page }) => {
      await page.goto(path);
      for (const selector of ["header[data-site-header]", "[data-site-tab-bar]"]) {
        await expect(page.locator(selector)).toHaveCount(1);
        await expect(page.locator(selector)).toBeVisible();
      }
    });
  }
});

test.describe("à 390 px : le menu sur un réseau lent", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("s'ouvre avant l'arrivée des fichiers chargés à part", async ({ page }) => {
    const initialScripts = new Set<string>();
    let held = 0;
    await page.route("**/offres", async (route) => {
      const response = await route.fetch();
      for (const [, src] of (await response.text()).matchAll(/<script[^>]* src="([^"?]+)/g)) {
        initialScripts.add(src);
      }
      await route.fulfill({ response });
    });
    // Seuls les scripts écrits dans la page arrivent ; les autres restent en attente.
    await page.route("**/_next/static/chunks/**/*.js", async (route) => {
      if (initialScripts.has(new URL(route.request().url()).pathname)) return route.continue();
      held += 1;
    });
    await page.goto("/offres", { waitUntil: "commit" });
    await clickUntilVisible(menuButton(page), page.getByRole("dialog"));
    expect(held).toBeGreaterThan(0);
  });
});

test.describe("à 390 px : la barre d'onglets", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  for (const path of ["/", "/sales", "/preparer-une-enchere"]) {
    test(`reste en bas de l'écran sur ${path}, sans défilement horizontal`, async ({ page }) => {
      await page.goto(path);
      await expect(tabBar(page)).toBeVisible();
      const box = await tabBar(page).boundingBox();
      expect(box).not.toBeNull();
      expect(Math.round(box!.y + box!.height)).toBe(844);
      for (const link of await tabBar(page).getByRole("link").all()) {
        expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      }
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      ).toBe(true);
    });
  }

  test("marque l'onglet de la page courante", async ({ page }) => {
    await page.goto("/preparer-une-enchere");
    const current = tabBar(page).locator("a[aria-current=page]");
    await expect(current).toHaveCount(1);
    await expect(current).toHaveText("Préparer");
  });

  test("ne masque pas la fin de la page : le pied de page se lit au-dessus de la barre", async ({
    page,
  }) => {
    await page.goto("/offres");
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    const legal = page.getByRole("navigation", { name: "Informations légales" });
    const legalBox = await legal.boundingBox();
    const barBox = await tabBar(page).boundingBox();
    expect(legalBox!.y + legalBox!.height).toBeLessThanOrEqual(barBox!.y + 1);
  });

  test("n'apparaît pas sur l'annonce exemple, qui a sa propre barre", async ({ page }) => {
    await page.goto("/annonce-exemple");
    await expect(page.locator("h1").first()).toBeVisible();
    await expect(page.locator("[data-site-tab-bar]")).toHaveCount(0);
  });
});
