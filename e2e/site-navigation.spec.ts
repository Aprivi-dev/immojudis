import { expect, test, type Page } from "@playwright/test";

/**
 * Barre de navigation en pilule : bascule entre le menu (1023 px) et la navigation du bureau
 * (1024 px), page courante annoncée, et usage au clavier du menu (focus piégé, Échap). Barre
 * d'onglets mobile : présente sur les listes et les pages de rubrique, jamais sur une fiche.
 */

const mainNavigation = (page: Page) =>
  page.getByRole("navigation", { name: "Navigation principale" });
// Sélecteur direct : le dialogue ouvert rend le reste de la page inerte, donc absent de l'arbre d'accessibilité.
const menuButton = (page: Page) => page.locator('button[aria-label="Ouvrir le menu"]');
const tabBar = (page: Page) => page.getByRole("navigation", { name: "Onglets" });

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
    await expect(async () => {
      await opener.click();
      await expect(page.getByRole("dialog")).toBeVisible({ timeout: 1500 });
    }).toPass();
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
    await expect(async () => {
      await menuButton(page).click();
      await expect(page.getByRole("dialog")).toBeVisible({ timeout: 1500 });
    }).toPass();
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
    await expect(mainNavigation(page).getByRole("link", { name: "Tribunaux" })).toHaveCount(0);
  });

  test("n'affiche pas la barre d'onglets", async ({ page }) => {
    await page.goto("/offres");
    await expect(mainNavigation(page)).toBeVisible();
    await expect(tabBar(page)).toBeHidden();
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
