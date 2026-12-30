import { expect, test, type Page } from "@playwright/test";

/**
 * Accueil « Les tableaux répondent » : premier écran, scènes liées au défilement, curseur de la
 * balance, mouvement réduit, absence de script et largeur de 320 px. Aucun appel à la base.
 */

/** Le premier écran et ses quatre temps, épinglés pendant 3,7 hauteurs d'écran. */
const heroOf = (page: Page) => page.getByRole("region", { name: /^Jusqu’où/ });

/** Fait défiler le premier écran jusqu'à l'un de ses quatre temps. */
async function scrollToBeat(page: Page, beat: number) {
  await heroOf(page).evaluate((hero, step) => {
    const stage = hero.querySelector<HTMLElement>('[data-hero="stage"]')!;
    const travel = (hero as HTMLElement).offsetHeight - stage.offsetHeight;
    window.scrollTo(0, hero.getBoundingClientRect().top + window.scrollY + (travel * step) / 4);
  }, beat);
}

const beatOf = (page: Page, title: string) =>
  heroOf(page)
    .locator('[data-hero="beat"]')
    .filter({ has: page.getByRole("heading", { name: title }) });

test.describe("premier écran", () => {
  test("pose la question, mène au catalogue et propose l'inscription", async ({ page }) => {
    await page.goto("/");
    const hero = heroOf(page);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(/Jusqu’où\s*enchérir\s*\?/);
    await expect(hero.getByRole("img", { name: /^Peinture\s: la Justice/ })).toBeVisible();
    await expect(hero.getByRole("link", { name: "Voir les ventes" })).toHaveAttribute(
      "href",
      "/sales",
    );
    await expect(hero.getByRole("link", { name: "Créer un compte" })).toBeVisible();
  });

  test("répond en quatre temps, au fil du défilement", async ({ page }) => {
    await page.goto("/");
    for (const [index, title] of [
      "Les ventes, sur une carte",
      "Les pièces, page citée",
      "Le calcul du plafond",
      "Votre enchère plafond",
    ].entries()) {
      await scrollToBeat(page, index + 1);
      await expect(beatOf(page, title)).toHaveCSS("opacity", "1");
      await expect(heroOf(page).locator('[data-hero="opening"]')).toHaveCSS("opacity", "0");
    }
    await expect(beatOf(page, "Votre enchère plafond")).toContainText(/136\s000\s€/);
    await expect(
      heroOf(page).getByRole("link", { name: "Voir une fiche exemple" }),
    ).toHaveAttribute("href", "/annonce-exemple");
  });
});

test("le premier écran garde ses textes quand la hauteur de la fenêtre change", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1200, height: 640 });
  await page.goto("/");
  await scrollToBeat(page, 1);
  await expect(beatOf(page, "Les ventes, sur une carte")).toHaveCSS("opacity", "1");
  // Fenêtre basse : la scène n'est plus épinglée, les quatre temps se lisent d'un coup.
  await page.setViewportSize({ width: 1200, height: 540 });
  for (const title of [
    "Les ventes, sur une carte",
    "Les pièces, page citée",
    "Le calcul du plafond",
    "Votre enchère plafond",
  ])
    await expect(beatOf(page, title)).toHaveCSS("opacity", "1");
  await page.setViewportSize({ width: 1200, height: 640 });
  await scrollToBeat(page, 2);
  await expect(beatOf(page, "Les pièces, page citée")).toHaveCSS("opacity", "1");
  await expect(beatOf(page, "Les ventes, sur une carte")).toHaveCSS("opacity", "0");
});

test("le retable s'ouvre quand la page défile", async ({ page }) => {
  await page.goto("/");
  const retable = page.getByRole("region", { name: "Ce qu’Immojudis ajoute à l’annonce" });
  const opening = () =>
    retable.evaluate((element) => parseFloat(getComputedStyle(element).getPropertyValue("--open")));
  // La section juste sous l'écran : ses portes sont posées fermées.
  await retable.evaluate((element) =>
    window.scrollTo(
      0,
      element.getBoundingClientRect().top + window.scrollY - window.innerHeight * 1.1,
    ),
  );
  await expect.poll(opening).toBe(0);
  // Le bas de la section au bas de l'écran : la page a parcouru toute la scène.
  await retable.evaluate((element) => element.scrollIntoView({ block: "end" }));
  await expect.poll(opening).toBe(1);
});

test("la balance suit l'enchère choisie au clavier", async ({ page }) => {
  await page.goto("/");
  const balance = page.getByRole("region", { name: "Testez une enchère" });
  const slider = balance.getByRole("slider", { name: "Votre enchère" });
  // Avant l'hydratation, la touche ne change rien : on réessaie.
  await expect(async () => {
    await slider.press("End");
    await expect(slider).toHaveAttribute("aria-valuetext", /180\s000\s€/, { timeout: 500 });
  }).toPass();
  await expect(balance).toContainText("Votre marge de sécurité a disparu.");
  await page.keyboard.press("Home");
  await expect(balance).toContainText("Vous restez sous votre plafond.");
});

/** Sans animation, chaque texte des scènes est posé dans la page, et la page n'est pas allongée. */
async function expectStillScenes(page: Page) {
  const hero = heroOf(page);
  await expect(hero.locator('[data-hero="stage"]')).toHaveCSS("position", "relative");
  for (const title of [
    "Les ventes, sur une carte",
    "Les pièces, page citée",
    "Le calcul du plafond",
    "Votre enchère plafond",
  ])
    await expect(beatOf(page, title)).toHaveCSS("opacity", "1");
  await expect(page.getByText("Les pièces du dossier")).toBeVisible();
}

test.describe("mouvement réduit", () => {
  test.use({ reducedMotion: "reduce" });

  test("rien ne s'anime, et tout se lit", async ({ page }) => {
    await page.goto("/");
    await expectStillScenes(page);
    await page.locator("footer").scrollIntoViewIfNeeded();
    await expect(page.locator("video[data-home-loop][src]")).toHaveCount(0);
  });
});

test.describe("sans script", () => {
  // Playwright dépose la réponse au bandeau cookies par un script, que Firefox attendrait sans fin ;
  // le bandeau, lui, ne s'affiche pas sans script.
  test.use({ javaScriptEnabled: false, storageState: { cookies: [], origins: [] } });

  test("tout se lit", async ({ page }) => {
    await page.goto("/");
    await expectStillScenes(page);
  });
});

test.describe("largeur de 320 px", () => {
  test.use({ viewport: { width: 320, height: 640 } });

  test("l'accueil ne déborde pas à l'horizontale", async ({ page }) => {
    await page.goto("/");
    // Fait défiler la page pour que chaque scène soit passée avant la mesure.
    const height = await page.evaluate(() => document.documentElement.scrollHeight);
    for (let y = 0; y < height; y += 500) {
      await page.evaluate((top) => window.scrollTo(0, top), y);
    }
    const sizes = await page.evaluate(() => ({
      scroll: document.documentElement.scrollWidth,
      client: document.documentElement.clientWidth,
    }));
    expect(sizes.scroll).toBeLessThanOrEqual(sizes.client);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  });
});
