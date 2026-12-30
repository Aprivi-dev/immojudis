import { expect, test, type Page } from "@playwright/test";
import { holdScripts } from "./support/hydration";

/**
 * Ce qui est saisi avant l'arrivée des scripts reste dans le formulaire. Le champ laissé vide, que l'adresse
 * préremplit, dit que la page répond.
 */

const SALE = "4655881c-249d-4eab-beba-f2624d8a1af0";

/** Le formulaire servi, avant tout script, et ses quatre champs. */
async function openServedForm(page: Page, address: string) {
  const releaseScripts = await holdScripts(page);
  await page.goto(address, { waitUntil: "commit" });
  const form = page.getByRole("form", { name: "Formulaire de contact" });
  return {
    releaseScripts,
    name: form.getByLabel("Nom"),
    email: form.getByLabel("Adresse email"),
    subject: form.getByLabel("Sujet"),
    message: form.getByLabel("Message"),
  };
}

test("le nom, l'email et le sujet saisis très tôt restent, le message se préremplit", async ({
  page,
}) => {
  const form = await openServedForm(page, `/contact?sujet=erreur&vente=${SALE}`);
  await form.name.fill("Camille Exemple");
  await form.email.fill("camille@example.test");
  await form.subject.selectOption("professionnel");

  form.releaseScripts();
  await expect(form.message).toHaveValue(new RegExp(`Vente concernée : ${SALE}`));
  await expect(form.name).toHaveValue("Camille Exemple");
  await expect(form.email).toHaveValue("camille@example.test");
  await expect(form.subject).toHaveValue("professionnel");
});

test("le message saisi très tôt reste, le sujet de l'adresse se préremplit", async ({ page }) => {
  const form = await openServedForm(page, "/contact?sujet=professionnel");
  await form.message.fill("Une question posée très tôt.");

  form.releaseScripts();
  await expect(form.subject).toHaveValue("professionnel");
  await expect(form.message).toHaveValue("Une question posée très tôt.");
});

test("un envoi refusé avant l'arrivée des scripts dit pourquoi et garde la saisie", async ({
  page,
}) => {
  const form = await openServedForm(page, "/contact");
  await form.name.fill("Camille Exemple");
  // Adresse incomplète : l'envoi est refusé avant tout appel à un service.
  await form.email.fill("camille");
  await form.subject.selectOption("professionnel");
  await form.message.fill("Une question posée très tôt, assez longue pour être acceptée.");
  await page.getByRole("button", { name: "Envoyer le message" }).click({ noWaitAfter: true });

  await expect(page.getByText("Vérifiez les champs signalés.")).toBeVisible();
  form.releaseScripts();
  await expect(form.name).toHaveValue("Camille Exemple");
  await expect(form.subject).toHaveValue("professionnel");
  await expect(form.message).toHaveValue(/^Une question posée très tôt/);
});
