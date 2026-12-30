import { expect, type Locator, type Page } from "@playwright/test";

/**
 * Le moment où une page servie se met à répondre (hydratation), côté tests.
 */

/** Retient les scripts : la page ne montre que le HTML du serveur, jusqu'à l'appel de la fonction rendue. */
export async function holdScripts(page: Page): Promise<() => void> {
  let releaseScripts = () => {};
  const scriptsReleased = new Promise<void>((resolve) => {
    releaseScripts = resolve;
  });
  await page.route("**/_next/static/chunks/**/*.js*", async (route) => {
    await scriptsReleased;
    await route.continue();
  });
  return releaseScripts;
}

/**
 * N'envoie que les scripts écrits dans la page `path` : ceux qu'elle charge à part (`next/dynamic`) restent en
 * attente, comme sur un réseau lent. Rend la liste des scripts retenus.
 */
export async function holdDeferredScripts(page: Page, path: string): Promise<string[]> {
  const written = new Set<string>();
  const held: string[] = [];
  await page.route(`**${path}`, async (route) => {
    const response = await route.fetch();
    for (const [, src] of (await response.text()).matchAll(/<script[^>]* src="([^"?]+)/g)) {
      written.add(src);
    }
    await route.fulfill({ response });
  });
  await page.route("**/_next/static/chunks/**/*.js*", async (route) => {
    const { pathname } = new URL(route.request().url());
    if (written.has(pathname)) return route.continue();
    held.push(pathname);
  });
  return held;
}

/**
 * Clique jusqu'à voir l'effet : un clic qui précède l'hydratation est perdu, ou tombe à côté quand la page
 * revient à l'ancre. Pas de second clic quand l'effet est là : il refermerait un volet.
 */
export async function clickUntilVisible(control: Locator, effect: Locator) {
  await expect(async () => {
    if (!(await effect.isVisible())) await control.click({ timeout: 1000 });
    await expect(effect).toBeVisible({ timeout: 1000 });
  }).toPass();
}
