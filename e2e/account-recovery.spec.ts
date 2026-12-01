import { expect, test, type Locator, type Page } from "@playwright/test";
import { pageStatus } from "./support/toast";

const email = "nouveau.compte.e2e@example.test";
const password = "un-mot-de-passe-solide";

/** Demandes de récupération reçues par le faux Supabase, dans l'ordre. */
async function recordRecoveries(page: Page): Promise<string[]> {
  const recoveries: string[] = [];
  await page.route("https://ci.supabase.co/**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/auth/v1/recover") {
      recoveries.push(route.request().postData() ?? "");
      await route.fulfill({ status: 200, json: {} });
      return;
    }
    await route.fulfill({ status: 200, json: [] });
  });
  return recoveries;
}

/**
 * Attend que React ait pris la main sur la page. Un clic antérieur partirait en envoi natif du
 * formulaire (rechargement, aucune demande). L'annonceur de route de Next.js n'est ajouté au
 * document qu'après le premier rendu client validé, donc après l'hydratation de la page.
 */
async function waitForHydration(page: Page) {
  await expect(page.locator("next-route-announcer")).toBeAttached();
}

test("mot de passe oublié : message neutre, sans dire si le compte existe", async ({ page }) => {
  const recoveries = await recordRecoveries(page);

  await page.goto("/mot-de-passe-oublie");
  // Saisie possiblement antérieure à l'hydratation : l'adresse doit tout de même partir.
  await page.getByLabel("Adresse email du compte").fill("quelquun@example.test");
  await waitForHydration(page);
  await page.getByRole("button", { name: "Recevoir le lien de réinitialisation" }).click();

  await expect(pageStatus(page)).toContainText("Si un compte correspond");
  expect(recoveries).toHaveLength(1);
  expect(recoveries[0]).toContain("quelquun@example.test");
});

test("mot de passe oublié : un champ vide n'envoie aucune demande", async ({ page }) => {
  const recoveries = await recordRecoveries(page);

  await page.goto("/mot-de-passe-oublie");
  await waitForHydration(page);
  const field = page.getByLabel("Adresse email du compte");
  const send = page.getByRole("button", { name: "Recevoir le lien de réinitialisation" });
  await send.click();

  // Le navigateur refuse l'envoi (`required`) et signale le champ : le message neutre n'apparaît
  // pas. L'erreur affichée par la page, elle, n'est atteignable qu'en contournant cette validation
  // (couverte par le test unitaire du composant).
  expect(await field.evaluate((input: HTMLInputElement) => input.validity.valueMissing)).toBe(true);
  await expect(pageStatus(page)).toHaveCount(0);

  // La demande suivante est la première et la seule reçue : le clic à vide n'a rien envoyé.
  await field.fill("quelquun@example.test");
  await send.click();
  await expect(pageStatus(page)).toContainText("Si un compte correspond");
  expect(recoveries).toHaveLength(1);
  expect(recoveries[0]).toContain("quelquun@example.test");
});

test("lien de réinitialisation expiré : un seul message et le chemin pour en redemander un", async ({
  page,
}) => {
  await page.route("https://ci.supabase.co/**", (route) =>
    route.fulfill({ status: 200, json: { data: { session: null } } }),
  );

  await page.goto("/reinitialiser-mot-de-passe#error=access_denied&error_code=otp_expired");

  await expect(page.getByText(/Ce lien est invalide ou a expiré/)).toHaveCount(1);
  // Next.js ajoute son propre annonceur de route (role="alert", vide) : on ne compte que la page.
  await expect(page.locator("main").getByRole("alert")).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Enregistrer le mot de passe" })).toHaveCount(0);
  await page.getByRole("link", { name: "Demander un nouveau lien" }).click();
  await expect(page).toHaveURL(/\/mot-de-passe-oublie/);
});

test.describe("inscription avec confirmation par email", () => {
  let signupData: Record<string, unknown> | null = null;

  test.beforeEach(async ({ page }) => {
    signupData = null;
    // Confirmation activée : Supabase renvoie l'utilisateur sans session.
    await page.route("https://ci.supabase.co/**", async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === "/auth/v1/signup") {
        signupData =
          (route.request().postDataJSON() as { data?: Record<string, unknown> }).data ?? null;
        await route.fulfill({
          status: 200,
          json: {
            id: "76000000-0000-4000-8000-000000000042",
            aud: "authenticated",
            role: "",
            email,
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
            app_metadata: { provider: "email", providers: ["email"] },
            user_metadata: {},
          },
        });
        return;
      }
      if (url.pathname === "/auth/v1/resend") {
        await route.fulfill({ status: 200, json: { message_id: "e2e" } });
        return;
      }
      await route.fulfill({ status: 200, json: [] });
    });
  });

  test("explique le motif, remplace le formulaire par un panneau et permet de renvoyer l'email", async ({
    page,
  }) => {
    // Horloge simulée : « Renvoyer l'email » est bloqué 30 s après l'envoi.
    await page.clock.install();
    await page.goto("/login?mode=investor&reason=alerte");

    await expect(page.getByTestId("login-reason")).toHaveText(
      "Créez votre compte gratuit pour enregistrer cette alerte, sans carte bancaire.",
    );
    await expect(page.getByText("Au moins 12 caractères.")).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Créer un compte", exact: true }),
    ).toHaveAttribute("aria-pressed", "true");

    await page.getByLabel("Prénom", { exact: true }).fill("Camille");
    await page.getByLabel("Nom", { exact: true }).fill("Durand");
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Mot de passe", { exact: true }).fill(password);
    await page.getByRole("button", { name: "Créer mon compte gratuit" }).click();

    const panel = pageStatus(page);
    await expect(panel).toContainText(
      `Un email de confirmation a été envoyé à ${email}, cliquez sur le lien pour continuer.`,
    );
    await expect(page.getByLabel("Mot de passe", { exact: true })).toHaveCount(0);
    expect(signupData).toMatchObject({ first_name: "Camille", last_name: "Durand" });

    await expect(page.getByRole("button", { name: /Renvoyer l'email \(\d+ s\)/ })).toBeDisabled();
    await page.clock.fastForward(30_000);
    await page.getByRole("button", { name: "Renvoyer l'email" }).click();
    await expect(panel).toContainText(`Email renvoyé à ${email}`);

    await page.getByRole("button", { name: "Changer d'adresse" }).click();
    await expect(page.getByLabel("Email")).toHaveValue(email);
    await expect(pageStatus(page)).toHaveCount(0);
  });

  test("garde des cibles tactiles d'au moins 44 px sur le formulaire", async ({ page }) => {
    await page.goto("/login?mode=investor");

    for (const control of [
      page.getByRole("button", { name: "Afficher le mot de passe" }),
      page.getByRole("button", { name: "Se connecter", exact: true }).first(),
      page.getByRole("button", { name: "Créer un compte", exact: true }),
    ]) {
      const box = await control.boundingBox();
      expect(box?.height ?? 0).toBeGreaterThanOrEqual(43.5);
      expect(box?.width ?? 0).toBeGreaterThanOrEqual(43.5);
    }
  });
});

/**
 * Autoremplissage WebKit simulé : la valeur est posée par le setter natif, sans aucun événement
 * (`fill` en émettrait, et React verrait la saisie). `/login` est prérendu en statique : son
 * formulaire n'apparaît qu'avec React, une saisie avant l'hydratation n'y est pas possible.
 */
async function autofill(field: Locator, value: string) {
  await field.evaluate((input: HTMLInputElement, text) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, text);
  }, value);
}

test.describe("formulaires de connexion autoremplis sans événement", () => {
  // Un autoremplissage WebKit ne déclenche aucun onChange : la demande doit tout de même partir
  // avec les valeurs affichées dans les champs.
  let requests: Record<string, Record<string, unknown>> = {};

  test.beforeEach(async ({ page }) => {
    requests = {};
    await page.route("https://ci.supabase.co/**", async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === "/auth/v1/token") {
        requests.login = route.request().postDataJSON() as Record<string, unknown>;
        await route.fulfill({
          status: 400,
          json: { error_code: "invalid_credentials", msg: "Invalid login credentials" },
        });
        return;
      }
      if (url.pathname === "/auth/v1/signup") {
        requests.signup = route.request().postDataJSON() as Record<string, unknown>;
        // Confirmation activée : Supabase renvoie l'utilisateur sans session.
        await route.fulfill({
          status: 200,
          json: {
            id: "76000000-0000-4000-8000-000000000043",
            aud: "authenticated",
            role: "",
            email,
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
            app_metadata: { provider: "email", providers: ["email"] },
            user_metadata: {},
          },
        });
        return;
      }
      await route.fulfill({ status: 200, json: [] });
    });
  });

  test("connexion : l'adresse et le mot de passe des champs partent", async ({ page }) => {
    await page.goto("/login");
    await waitForHydration(page);
    await autofill(page.getByLabel("Email"), email);
    await autofill(page.getByLabel("Mot de passe", { exact: true }), password);
    await page.locator("form").getByRole("button", { name: "Se connecter" }).click();

    await expect(page.getByText("Email ou mot de passe incorrect.")).toBeVisible();
    expect(requests.login).toMatchObject({ email, password });
  });

  test("inscription : le nom, l'adresse et le mot de passe des champs partent", async ({
    page,
  }) => {
    await page.goto("/login?mode=investor");
    await waitForHydration(page);
    await autofill(page.getByLabel("Prénom", { exact: true }), "Camille");
    await autofill(page.getByLabel("Nom", { exact: true }), "Durand");
    await autofill(page.getByLabel("Email"), email);
    await autofill(page.getByLabel("Mot de passe", { exact: true }), password);
    await page.getByRole("button", { name: "Créer mon compte gratuit" }).click();

    await expect(pageStatus(page)).toContainText(`envoyé à ${email}`);
    expect(requests.signup).toMatchObject({
      email,
      password,
      data: { first_name: "Camille", last_name: "Durand" },
    });
  });
});
