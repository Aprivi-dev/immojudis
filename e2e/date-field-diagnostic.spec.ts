import {
  devices,
  test,
  type BrowserContextOptions,
  type CDPSession,
  type Page,
} from "@playwright/test";

/**
 * PROVISOIRE, à retirer avec la cause trouvée : sur mobile-chromium, la CI donne le focus au champ date
 * sans le donner à son mois, son jour ni son année. Compare une page vide et la recherche, selon ce que
 * l'émulation du téléphone change. Écrit ce qu'il voit, sans rien vérifier.
 */
const { defaultBrowserType: _browser, ...pixel } = devices["Pixel 7"];
const WIDE = "téléphone, page trop large";
const VARIANTS: [string, BrowserContextOptions][] = [
  ["téléphone", pixel],
  [WIDE, pixel],
  ["sans isMobile", { ...pixel, isMobile: false }],
  ["sans tactile", { ...pixel, hasTouch: false }],
  ["échelle 1", { ...pixel, deviceScaleFactor: 1 }],
  ["fenêtre étroite", { viewport: pixel.viewport }],
];

async function parts(cdp: CDPSession): Promise<string> {
  const { nodes } = await cdp.send("Accessibility.getFullAXTree");
  return nodes
    .filter(
      (node) =>
        node.role?.value === "spinbutton" ||
        node.properties?.some((p) => p.name === "focused" && p.value.value),
    )
    .map((node) => {
      const focused = node.properties?.some((p) => p.name === "focused" && p.value.value);
      return `${node.role?.value}:${String(node.name?.value).slice(0, 14)}=${node.value?.value ?? ""}${focused ? "*" : ""}`;
    })
    .join(" | ");
}

const watchFocus = () => {
  const lines: string[] = [];
  Object.assign(window, { focusLog: lines });
  const name = (target: EventTarget | null) =>
    target instanceof Element
      ? (target.getAttribute("aria-label") ?? target.id ?? "") || target.nodeName
      : String(target);
  for (const type of ["focusin", "focusout", "focus", "blur", "pointerdown", "scroll"]) {
    window.addEventListener(
      type,
      (event) =>
        lines.push(`${Math.round(performance.now())} ${type} ${name(event.target).slice(0, 24)}`),
      true,
    );
  }
};
const focusLog = (page: Page) =>
  page.evaluate(() => (window as unknown as { focusLog: string[] }).focusLog.join(" ; "));

const fieldState = (page: Page, selector: string) =>
  page.evaluate((query) => {
    const field = document.querySelector<HTMLInputElement>(query)!;
    const style = getComputedStyle(field);
    const { x, y, width, height } = field.getBoundingClientRect();
    return `actif=${document.activeElement === field} page=${document.hasFocus()} valeur=« ${field.value} » cadre=${[x, y, width, height].map(Math.round).join(",")} ${style.visibility} ${style.display} ${style.appearance} fenêtre=${innerWidth}x${innerHeight} défilement=${Math.round(scrollY)}`;
  }, selector);

for (const [name, options] of VARIANTS) {
  test(`diagnostic du champ date : ${name}`, async ({ browser, baseURL, storageState }, info) => {
    test.skip(info.project.name !== "mobile-chromium", "Le seul projet en cause");
    test.setTimeout(90_000);
    const out: string[] = [`##### ${name}`];
    const context = await browser.newContext({
      ...options,
      baseURL,
      storageState,
      ignoreHTTPSErrors: true,
    });

    const bare = await context.newPage();
    await bare.setContent(
      '<input id="a" type="date" value="2027-01-05"><input id="b" type="date" min="2027-01-05">',
    );
    const bareCdp = await context.newCDPSession(bare);
    await bare.focus("#b");
    out.push(`page vide, focus : ${await parts(bareCdp)}`);
    await bare.keyboard.type("02022027", { delay: 50 });
    out.push(`page vide, frappe : ${await parts(bareCdp)} ${await fieldState(bare, "#b")}`);
    await bare.close();

    const page = await context.newPage();
    await page.addInitScript(watchFocus);
    await page.route("**/api/catalogue/preview*", (route) =>
      route.fulfill({ json: { items: [], count: 0, mirrors: [] } }),
    );
    await page.route("https://ci.supabase.co/**", (route) => route.fulfill({ json: [] }));
    await page.goto("/sales?minSaleDate=2027-01-05");
    // La page d'avant la correction, plus large que l'écran.
    if (name === WIDE) {
      await page.addStyleTag({
        content: '[aria-label="Filtres rapides"]{position:static!important}',
      });
    }
    const cdp = await context.newCDPSession(page);
    const selector = '[aria-label="Date de vente maximum"]';
    const to = page.locator(selector);
    const chip = page.getByRole("button", { name: /Date de vente/ }).filter({ visible: true });
    for (let i = 0; i < 20 && !(await to.isVisible()); i += 1) {
      await chip.click();
      await to.waitFor({ timeout: 1000 }).catch(() => undefined);
    }
    out.push(`ouverte : ${await parts(cdp)}`);
    const step = async (label: string, act: () => Promise<unknown>) => {
      await act();
      out.push(`${label} : ${await parts(cdp)} ${await fieldState(page, selector)}`);
    };
    await step("focus()", () => to.focus());
    await step("une demi-seconde après", () => page.waitForTimeout(500));
    await step("« 02 »", () => page.keyboard.type("02", { delay: 50 }));
    await step("blur puis focus", async () => {
      await to.blur();
      await to.focus();
    });
    await step("Tab depuis la première date", async () => {
      await page.locator('[aria-label="Date de vente minimum"]').focus();
      for (let i = 0; i < 6; i += 1) {
        await page.keyboard.press("Tab");
        if (await to.evaluate((field) => field === document.activeElement)) break;
      }
    });
    await step("clic à gauche du champ", () => to.click({ position: { x: 14, y: 12 } }));
    await step("frappe entière", () => page.keyboard.type("02022027", { delay: 50 }));
    out.push(`focus : ${await focusLog(page)}`);
    await context.close();
    console.log(`\n${out.join("\n")}\n`);
  });
}
