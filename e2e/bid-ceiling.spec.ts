import { expect, test, type Page } from "@playwright/test";
import { clickUntilVisible, holdScripts } from "./support/hydration";

// Parcours du calcul de l'enchère plafond sur l'annonce exemple : elle est rendue sans compte ni
// appel réseau (annonce fictive, estimation DVF d'exemple), donc stable en CI.
//
// Les cas « Maison avec terrain » et « Louer sans loyer de référence » demandent une vente dont la
// fiche est lue par le serveur dans Supabase (`lookupPublicSale`) : avec l'URL factice de la CI,
// cette lecture échoue côté serveur et la page répond 500, ce qu'un `page.route` ne peut pas
// simuler. Ils sont couverts par `surface.test.ts`, `bid-ceiling-defaults.test.ts`,
// `bid-ceiling-engine.test.ts`, `CeilingHypothesesPanel.test.tsx` et `CeilingPlanner.test.tsx`.

async function openCalculation(page: Page) {
  await page.goto("/annonce-exemple#calculation");
  const calculation = page.locator("#calculation");
  await expect(
    page.getByRole("heading", { name: "D’où vient votre enchère plafond" }),
  ).toBeVisible();
  // Le plafond et ses hypothèses sont dans le panneau de décision, à côté du calcul.
  await expect(page.getByRole("region", { name: "Synthèse de la vente" })).toContainText(
    /Enchère plafond \(simulation\).*€.*Équilibré/,
  );
  return calculation;
}

test("l'enchère plafond de l'exemple est chiffrée, avec ses lignes dépliables et ses définitions", async ({
  page,
}) => {
  const calculation = await openCalculation(page);

  await expect(calculation).not.toContainText("À compléter");
  await expect(calculation).not.toContainText("Marge de sécurité non tenue");
  await expect(calculation.getByText(/\d.*€/).first()).toBeVisible();

  // « Le calcul, étape par étape » est ouvert d'emblée (maquette validée) ; chaque ligne se déplie.
  const steps = calculation.locator("#why-this-ceiling");
  await expect(steps.getByRole("heading", { name: "Le calcul, étape par étape" })).toBeVisible();
  const firstStep = steps.locator("ol summary").first();
  await clickUntilVisible(firstStep, steps.locator("ol > li:first-child details[open]"));

  // Un terme du métier s'explique et renvoie vers le guide (simulation « Si vous l'emportez à… »).
  const term = calculation.getByRole("button", { name: "Définition : adjudication" });
  await clickUntilVisible(
    calculation.getByRole("heading", { name: "Si vous l’emportez à…" }),
    term,
  );
  const definition = calculation.getByRole("note");
  await clickUntilVisible(term, definition);
  await expect(definition).toContainText("Attribution du bien au dernier enchérisseur");
  await expect(definition.getByRole("link", { name: "En savoir plus" })).toHaveAttribute(
    "href",
    "/ventes-immobilieres-judiciaires#lexique-adjudication",
  );
  await page.keyboard.press("Escape");
  await expect(definition).toHaveCount(0);
});

test("la fiche déjà affichée reste en place quand la page se met à répondre", async ({ page }) => {
  const releaseScripts = await holdScripts(page);
  await page.goto("/annonce-exemple#calculation", { waitUntil: "commit" });
  // Le titre visible : la fiche a remplacé son gabarit de chargement. Sur téléphone, le calcul est encore replié.
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  const calculation = page.locator("#calculation");
  const served = await calculation.elementHandle();

  releaseScripts();
  // Le volet ne s'ouvre qu'une fois la fiche prête, compte déjà vérifié.
  await clickUntilVisible(
    calculation.getByRole("button", { name: "Modifier les hypothèses" }),
    page.getByLabel(/^Frais préalables \(/),
  );
  expect(await served?.evaluate((section) => section.isConnected)).toBe(true);
});

test("vider « Frais préalables » ne réinjecte pas le défaut, on peut ressaisir", async ({
  page,
}) => {
  const calculation = await openCalculation(page);
  // Ancré sur le début du nom : les définitions du glossaire (« Définition : frais préalables ») ont aussi ce libellé.
  const fees = page.getByLabel(/^Frais préalables \(/);
  await clickUntilVisible(
    calculation.getByRole("button", { name: "Modifier les hypothèses" }),
    fees,
  );
  const defaultFees = await fees.inputValue();
  expect(Number(defaultFees)).toBeGreaterThan(0);

  await fees.fill("");
  await expect(fees).toHaveValue("");
  await expect(fees).toHaveAttribute("placeholder", defaultFees);

  await fees.fill("800");
  await expect(fees).toHaveValue("800");
  await fees.press("Tab");
  await expect(fees).toHaveValue("800");

  // Laissé vide en quittant le champ, il retrouve sa valeur par défaut.
  await fees.fill("");
  await fees.press("Tab");
  await expect(fees).toHaveValue(defaultFees);
});

test("un prix au m² ou un loyer à 0 compte pour « non saisi »", async ({ page }) => {
  const calculation = await openCalculation(page);
  await clickUntilVisible(
    calculation.getByRole("radio", { name: /Louer/ }),
    calculation.getByRole("radio", { name: /Louer/, checked: true }),
  );
  const price = page.getByLabel("Prix au m² du bien");
  await clickUntilVisible(
    calculation.getByRole("button", { name: "Modifier les hypothèses" }),
    price,
  );

  const estimatedPrice = await price.inputValue();
  await price.fill("9999");
  await expect(calculation.getByText(/Votre prix remplace l’estimation/)).toBeVisible();
  await price.fill("0");
  await expect(calculation.getByText(/Votre prix remplace l’estimation/)).toHaveCount(0);
  await price.press("Tab");
  await expect(price).toHaveValue(estimatedPrice);

  // Le libellé suit l'origine du loyer : estimé (département ou carte de l'ANIL, charges comprises) tant
  // qu'il n'est pas saisi, « hors charges » une fois saisi.
  const rent = page.getByLabel(/^Loyer (mensuel hors charges|estimé|d’annonce estimé)/);
  const referenceRent = await rent.inputValue();
  await rent.fill("0");
  await rent.press("Tab");
  await expect(rent).toHaveValue(referenceRent);
  await expect(
    calculation.getByText(
      "Loyer non renseigné : le plafond ne tient pas compte du rendement. Saisissez un loyer.",
    ),
  ).toHaveCount(0);
});

test("un choix enregistré revient au rechargement, sans erreur de page", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => {
    // Une requête que le rechargement interrompt : WebKit en fait une erreur de page.
    if (!error.message.endsWith("due to access control checks.")) errors.push(error.message);
  });
  const calculation = await openCalculation(page);
  const rent = calculation.getByRole("radio", { name: /Louer/, checked: true });
  await clickUntilVisible(calculation.getByRole("radio", { name: /Louer/ }), rent);

  await page.reload();
  await expect(rent).toBeVisible();
  const back = calculation.getByRole("button", { name: "Revenir aux hypothèses Immojudis" });
  await expect(back).toBeVisible();
  expect(errors).toEqual([]);
});
