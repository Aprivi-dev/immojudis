// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SessionRequiredError } from "@/lib/client-api-core";
import type {
  WithdrawableContract,
  WithdrawalFilingResult,
  WithdrawalPageData,
} from "@/lib/contract-withdrawal-requests";
import { SIGNUP_NAME_MAX_LENGTH } from "@/lib/signup-name";

const mocks = vi.hoisted(() => ({
  auth: {
    user: null as { id: string } | null,
    loading: false,
    authError: null as string | null,
  },
  fetchContracts: vi.fn(),
  file: vi.fn(),
}));

vi.mock("@/hooks/use-auth", () => ({ useAuth: () => mocks.auth }));
vi.mock("@/lib/client-api", () => ({
  fetchWithdrawableContracts: mocks.fetchContracts,
  fileContractWithdrawalClient: mocks.file,
}));

import { WithdrawalPage } from "./withdrawal-page";

const CONTACT = "contact@immojudis.example";
const PURCHASE: WithdrawableContract = {
  id: "33333333-3333-4333-8333-333333333333",
  target: {
    kind: "sale_unlock_purchase",
    purchase: { paidAt: "2026-12-12T10:00:00.000Z", amountCents: 1900 },
    saleLine: "Appartement, Marseille 8e · audience du 15 janvier 2027",
  },
  waiverReminder: true,
  openWithdrawal: null,
};
const SUBSCRIPTION: WithdrawableContract = {
  id: "subscription",
  target: {
    kind: "subscription",
    subscribedAt: "2026-12-09T09:00:00.000Z",
    priceLabel: "59 € TTC / mois",
  },
  waiverReminder: false,
  openWithdrawal: null,
};
const WITHDRAWN: WithdrawableContract = {
  id: "44444444-4444-4444-8444-444444444444",
  target: {
    kind: "sale_unlock_purchase",
    purchase: { paidAt: "2026-12-05T10:00:00.000Z", amountCents: 1900 },
    saleLine: null,
  },
  waiverReminder: false,
  openWithdrawal: { requestId: "req-1", submittedAt: "2026-12-06T17:04:00.000Z" },
};

function pageData(contracts: WithdrawableContract[]): WithdrawalPageData {
  return {
    account: { email: "camille@exemple.test", firstName: "Camille", lastName: "Martin" },
    contracts,
  };
}

function filed(
  outcome: WithdrawalFilingResult["outcome"],
  message: string | null = null,
): WithdrawalFilingResult {
  return {
    outcome,
    receipt: {
      requestId: "req-2",
      contractId: PURCHASE.id,
      target: PURCHASE.target,
      declarant: "Camille Martin",
      acknowledgementEmail: "camille@exemple.test",
      submittedAt: "2026-12-21T13:32:00.000Z",
      dueAt: "2027-01-04T13:32:00.000Z",
      message,
    },
  };
}

/** Texte affiché, espaces (insécables compris) ramenés à une espace. */
function flat(value: string | null | undefined): string {
  return (value ?? "").replace(/\s+/g, " ").trim();
}

function pageText(): string {
  return flat(document.body.textContent);
}

function expectText(...sentences: string[]) {
  const text = pageText();
  for (const sentence of sentences) expect(text).toContain(flat(sentence));
}

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const tree = () => (
    <QueryClientProvider client={client}>
      <WithdrawalPage />
    </QueryClientProvider>
  );
  const view = render(tree());
  return { ...view, rerender: () => view.rerender(tree()) };
}

async function renderForm(contracts: WithdrawableContract[] = [PURCHASE, SUBSCRIPTION, WITHDRAWN]) {
  mocks.auth.user = { id: "u1" };
  mocks.fetchContracts.mockResolvedValue(pageData(contracts));
  renderPage();
  return screen.findByRole("button", { name: "Confirmer la rétractation" });
}

function httpError(status: number, message = "Erreur") {
  return Object.assign(new Error(message), { status });
}

/** Élément qui a pris le focus, une fois qu'il contient `text` (résumé, échec, bandeau). */
async function focusedContaining(text: string): Promise<HTMLElement> {
  await waitFor(() => expect(flat(document.activeElement?.textContent)).toContain(flat(text)));
  return document.activeElement as HTMLElement;
}

function confirmButton() {
  return screen.getByRole("button", { name: "Confirmer la rétractation" });
}

const TITLE = "Renoncer au contrat | Immojudis";

const INTRO =
  "Vous pouvez exercer ici votre droit de rétractation, sans avoir à donner de motif. Cette page est gratuite. Le délai est de 14 jours à compter de la conclusion du contrat : la souscription de l’abonnement Analyse, ou le paiement d’un achat à l’unité. Pour un achat à l’unité, l’article 6 des conditions générales précise quand ce droit ne s’applique plus.";

beforeEach(() => {
  document.title = TITLE;
  mocks.auth.user = null;
  mocks.auth.loading = false;
  mocks.auth.authError = null;
  vi.stubEnv("NEXT_PUBLIC_LEGAL_CONTACT_EMAIL", CONTACT);
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllEnvs();
});

describe("/renoncer-au-contrat : personne non connectée", () => {
  it("explique la connexion et le recours par email, sans formulaire ni lecture des contrats", () => {
    renderPage();
    expect(screen.getByRole("heading", { level: 1, name: "Renoncer au contrat" })).toBeTruthy();
    expectText(
      "Droit de rétractation",
      "Vous pouvez exercer ici votre droit de rétractation, sans avoir à donner de motif.",
      "Connectez-vous pour renoncer au contrat",
      "Vos contrats s’affichent après connexion, avec vos informations déjà remplies.",
      "Vous ne pouvez pas vous connecter ?",
      `Envoyez votre rétractation par email à ${CONTACT}, de préférence depuis l’adresse de votre compte. Indiquez vos prénom et nom, l’adresse de votre compte et le contrat concerné (abonnement Analyse ou achat d’une vente à l’unité), avec sa date. Vous pouvez utiliser le formulaire type de rétractation (article 6 des conditions générales). Envoyez-la avant la fin du délai de 14 jours.`,
    );
    // Seule la première phrase de l'introduction.
    expect(pageText()).not.toContain("Cette page est gratuite");
    expect(screen.getByRole("link", { name: "Me connecter" }).getAttribute("href")).toBe(
      "/login?redirect=%2Frenoncer-au-contrat&reason=renoncer",
    );
    expect(screen.getByRole("link", { name: "Mot de passe oublié ?" }).getAttribute("href")).toBe(
      "/mot-de-passe-oublie",
    );
    expect(screen.getByRole("link", { name: CONTACT }).getAttribute("href")).toBe(
      `mailto:${CONTACT}`,
    );
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("button", { name: "Confirmer la rétractation" })).toBeNull();
    expect(mocks.fetchContracts).not.toHaveBeenCalled();
  });

  it("sans adresse de contact publiée : aucune adresse inventée, renvoi vers la page Contact", () => {
    vi.stubEnv("NEXT_PUBLIC_LEGAL_CONTACT_EMAIL", "");
    renderPage();
    expectText(
      "Envoyez votre rétractation depuis la page Contact. Indiquez vos prénom et nom, l’adresse de votre compte et le contrat concerné (abonnement Analyse ou achat d’une vente à l’unité), avec sa date.",
    );
    expect(pageText()).not.toContain("@");
    expect(screen.getByRole("link", { name: "page Contact" }).getAttribute("href")).toBe(
      "/contact",
    );
  });
});

describe("/renoncer-au-contrat : formulaire", () => {
  it("renvoie vers Contact depuis l'adresse du compte", async () => {
    await renderForm();
    const sentence = screen.getByText(/C’est l’adresse de votre compte/);
    expect(within(sentence).getByRole("link", { name: "page Contact" }).getAttribute("href")).toBe(
      "/contact",
    );
  });

  it("préremplit les informations, montre l'adresse du compte en texte et tous les textes", async () => {
    await renderForm();
    expectText(
      INTRO,
      "Vérifiez vos informations, choisissez le contrat, puis confirmez. Un accusé de réception vous est envoyé par email.",
      "Tous les champs sont obligatoires, sauf mention « facultatif ».",
      "C’est l’adresse de votre compte. Si vous n’y avez plus accès, écrivez-nous depuis la page Contact.",
      "Vos abonnements et achats récents, du plus récent au plus ancien.",
      `Un contrat manque dans la liste ? Envoyez votre rétractation par email à ${CONTACT}, ou depuis la page Contact. Indiquez vos prénom et nom, l’adresse de votre compte et le contrat concerné, avec sa date.`,
      "Inutile de justifier votre décision ou de donner vos coordonnées bancaires. Ce texte est repris dans l’accusé de réception.",
      "En cliquant sur « Confirmer la rétractation », vous nous notifiez votre décision de vous rétracter du contrat choisi. Un accusé de réception est envoyé à l’adresse de votre compte. Il reprend votre déclaration, avec sa date et son heure d’envoi.",
      "Vous voulez seulement arrêter les prochains prélèvements ? Résiliez l’abonnement depuis Mon compte : la résiliation prend effet à la fin de la période mensuelle en cours.",
      "Règles applicables : article 6 des conditions générales. Pour vos autres demandes (données personnelles, fermeture du compte) : Mes droits.",
    );
    const identity = within(screen.getByRole("group", { name: "Vos informations" }));
    const first = identity.getByRole("textbox", { name: "Prénom" }) as HTMLInputElement;
    const last = identity.getByRole("textbox", { name: "Nom" }) as HTMLInputElement;
    expect(first.value).toBe("Camille");
    expect(first.getAttribute("autocomplete")).toBe("given-name");
    expect(last.value).toBe("Martin");
    expect(last.getAttribute("autocomplete")).toBe("family-name");
    // Champs obligatoires, bornés comme à l'inscription ; la validation reste celle de la page.
    expect([first.required, last.required]).toEqual([true, true]);
    expect([first.maxLength, last.maxLength]).toEqual([
      SIGNUP_NAME_MAX_LENGTH,
      SIGNUP_NAME_MAX_LENGTH,
    ]);
    expect((first.closest("form") as HTMLFormElement).noValidate).toBe(true);
    // L'adresse est un texte (lisible en entier sur un petit écran), pas un champ.
    expect(identity.getAllByRole("textbox")).toHaveLength(2);
    expect(flat(identity.getByRole("term").textContent)).toBe(
      "Adresse email pour l’accusé de réception",
    );
    expect(identity.getByRole("definition").textContent).toBe("camille@exemple.test");
    expect(
      screen.getByRole("textbox", { name: "Précisions (facultatif)" }).getAttribute("maxlength"),
    ).toBe("4000");
  });

  it("liste les contrats : libellés, rappel d'un achat ouvert, rétractation déjà envoyée non sélectionnable", async () => {
    await renderForm();
    const group = within(screen.getByRole("group", { name: "Contrat concerné" }));
    const radios = group.getAllByRole("radio") as HTMLInputElement[];
    expect(radios.map((radio) => flat(radio.closest("label")?.textContent))).toEqual([
      flat(
        "Achat d’une vente à l’unité payé le 12 décembre 2026 (19,00 €)Appartement, Marseille 8e · audience du 15 janvier 2027Avant le paiement, vous avez demandé l’accès immédiat à l’analyse de cette vente et reconnu perdre votre droit de rétractation une fois l’accès fourni (article 2 bis des conditions générales). L’analyse de cette vente a été ouverte. Vous pouvez envoyer votre rétractation ; nous vous répondrons par email.",
      ),
      flat("Abonnement AnalyseSouscrit le 9 décembre 2026 · 59 € TTC / mois"),
      flat(
        "Achat d’une vente à l’unité payé le 5 décembre 2026 (19,00 €)Rétractation déjà envoyée le 6 décembre 2026 à 18 h 04 (heure de Paris)",
      ),
    ]);
    // Plusieurs contrats : aucun n'est présélectionné.
    expect(radios.map((radio) => radio.checked)).toEqual([false, false, false]);
    expect(radios.map((radio) => radio.disabled)).toEqual([false, false, true]);
    expect(radios.map((radio) => radio.required)).toEqual([true, true, false]);
  });

  it("chaque bouton radio a pour nom la première ligne du contrat, le reste en description", async () => {
    await renderForm();
    const radioNamed = (name: string) =>
      screen.getByRole("radio", { name: (actual) => flat(actual) === flat(name) });
    const described = (radio: HTMLElement) =>
      (radio.getAttribute("aria-describedby") ?? "")
        .split(" ")
        .map((id) => flat(document.getElementById(id)?.textContent));
    const purchase = radioNamed("Achat d’une vente à l’unité payé le 12 décembre 2026 (19,00 €)");
    expect(described(purchase)).toEqual([
      "Appartement, Marseille 8e · audience du 15 janvier 2027",
      expect.stringMatching(/^Avant le paiement, vous avez demandé l’accès immédiat/),
    ]);
    expect(described(radioNamed("Abonnement Analyse"))).toEqual([
      "Souscrit le 9 décembre 2026 · 59 € TTC / mois",
    ]);
    expect(
      described(radioNamed("Achat d’une vente à l’unité payé le 5 décembre 2026 (19,00 €)")),
    ).toEqual(["Rétractation déjà envoyée le 6 décembre 2026 à 18 h 04 (heure de Paris)"]);
  });

  it("le rappel de la renonciation n'apparaît que pour le contrat qui le porte", async () => {
    await renderForm([{ ...PURCHASE, waiverReminder: false }, SUBSCRIPTION]);
    expect(pageText()).not.toContain("Avant le paiement");
  });

  it("un seul contrat à choisir : il est présélectionné", async () => {
    await renderForm([SUBSCRIPTION, WITHDRAWN]);
    const radios = screen.getAllByRole("radio") as HTMLInputElement[];
    expect(radios.map((radio) => radio.checked)).toEqual([true, false]);
  });

  it("erreurs de saisie : résumé focalisé avec liens, champs marqués, rien n'est envoyé", async () => {
    await renderForm();
    fireEvent.change(screen.getByRole("textbox", { name: "Prénom" }), { target: { value: " " } });
    fireEvent.click(confirmButton());

    const summary = await focusedContaining("Votre rétractation n’est pas encore envoyée.");
    expect(flat(summary.textContent)).toBe(
      "Votre rétractation n’est pas encore envoyée. Corrigez ces points :Indiquez votre prénom.Choisissez le contrat auquel vous renoncez.",
    );
    // Focus, et pas d'annonce en plus : le résumé n'est lu qu'une fois.
    expect(summary.getAttribute("role")).toBe("group");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(
      within(summary).getByRole("link", { name: "Indiquez votre prénom." }).getAttribute("href"),
    ).toBe("#withdrawal-first-name");
    expect(
      within(summary)
        .getByRole("link", { name: "Choisissez le contrat auquel vous renoncez." })
        .getAttribute("href"),
    ).toBe(`#withdrawal-contract-${PURCHASE.id}`);
    const first = screen.getByRole("textbox", { name: "Prénom" });
    expect(first.getAttribute("aria-invalid")).toBe("true");
    expect(first.getAttribute("aria-describedby")).toBe("withdrawal-first-name-error");
    // L'erreur du groupe est reliée au groupe et aux boutons radio encore à choisir.
    const contractError = "Choisissez le contrat auquel vous renoncez.";
    expect(
      flat(document.getElementById("withdrawal-contract-error")?.closest("fieldset")?.textContent),
    ).toContain(contractError);
    expect(
      screen.getByRole("group", { name: "Contrat concerné" }).getAttribute("aria-describedby"),
    ).toBe("withdrawal-contract-help withdrawal-contract-error");
    const radios = screen.getAllByRole("radio");
    expect(radios.map((radio) => radio.getAttribute("aria-invalid"))).toEqual([
      "true",
      "true",
      null,
    ]);
    expect(radios[0].getAttribute("aria-describedby")).toContain("withdrawal-contract-error");
    expect(radios[2].getAttribute("aria-describedby")).not.toContain("withdrawal-contract-error");
    expect(mocks.file).not.toHaveBeenCalled();

    // Un seul point : la phrase au singulier.
    fireEvent.change(first, { target: { value: "Camille" } });
    fireEvent.click(confirmButton());
    await waitFor(() =>
      expect(flat(summary.ownerDocument.activeElement?.textContent)).toBe(
        "Votre rétractation n’est pas encore envoyée. Corrigez ce point :Choisissez le contrat auquel vous renoncez.",
      ),
    );
    fireEvent.change(screen.getByRole("textbox", { name: "Nom" }), { target: { value: "" } });
    fireEvent.click(screen.getAllByRole("radio")[0]);
    fireEvent.click(confirmButton());
    await focusedContaining("Indiquez votre nom.");
    expect(mocks.file).not.toHaveBeenCalled();
  });

  it("envoie le contrat choisi, le prénom, le nom et les précisions, jamais une adresse", async () => {
    let resolve: (value: WithdrawalFilingResult) => void = () => undefined;
    mocks.file.mockReturnValue(new Promise((done) => (resolve = done)));
    await renderForm();
    fireEvent.click(screen.getAllByRole("radio")[1]);
    fireEvent.change(screen.getByRole("textbox", { name: "Précisions (facultatif)" }), {
      target: { value: "Souscrit par erreur." },
    });
    fireEvent.click(confirmButton());

    // Pendant l'envoi : le bouton reste focalisable (aria-disabled), l'attente est annoncée, un second
    // clic n'envoie rien de plus.
    const sending = await screen.findByRole("button", { name: "Envoi en cours…" });
    expect((sending as HTMLButtonElement).disabled).toBe(false);
    expect(sending.getAttribute("aria-disabled")).toBe("true");
    // Apparence désactivée.
    expect(sending.className).toContain("aria-disabled:opacity-60");
    expect(screen.getAllByRole("status").map((region) => flat(region.textContent))).toContain(
      "Envoi en cours…",
    );
    fireEvent.click(sending);
    expect(mocks.file).toHaveBeenCalledTimes(1);
    expect(mocks.file.mock.calls[0][0]).toEqual({
      contractId: "subscription",
      firstName: "Camille",
      lastName: "Martin",
      message: "Souscrit par erreur.",
    });
    resolve(filed("created", "Souscrit par erreur."));
    await screen.findByRole("heading", { name: "Votre rétractation est enregistrée" });
  });

  it("un second envoi pendant l'envoi est ignoré : clic sur le bouton ou touche Entrée dans un champ", async () => {
    let resolve: (value: WithdrawalFilingResult) => void = () => undefined;
    mocks.file.mockReturnValue(new Promise((done) => (resolve = done)));
    await renderForm([PURCHASE]);
    fireEvent.click(confirmButton());
    const sending = await screen.findByRole("button", { name: "Envoi en cours…" });

    fireEvent.click(sending);
    // Entrée dans un champ texte : envoi implicite du formulaire (non simulé par jsdom au clavier).
    fireEvent.submit(screen.getByRole("textbox", { name: "Nom" }).closest("form")!);
    await act(async () => {
      await new Promise((done) => setTimeout(done, 20));
    });
    expect(mocks.file).toHaveBeenCalledTimes(1);

    resolve(filed("created"));
    await screen.findByRole("heading", { name: "Votre rétractation est enregistrée" });
    expect(mocks.file).toHaveBeenCalledTimes(1);
  });

  it("confirmation : récapitulatif, accusé, échéance, titre focalisé et suite possible", async () => {
    mocks.file.mockResolvedValue(filed("created"));
    await renderForm();
    fireEvent.click(screen.getAllByRole("radio")[0]);
    fireEvent.click(confirmButton());

    const title = await screen.findByRole("heading", {
      name: "Votre rétractation est enregistrée",
    });
    await waitFor(() => expect(document.activeElement).toBe(title));
    await waitFor(() => expect(document.title).toBe(`Rétractation enregistrée : ${TITLE}`));
    expectText(
      "Envoyée le 21 décembre 2026 à 14 h 32 (heure de Paris).",
      "Un accusé de réception qui reprend ces informations est envoyé à camille@exemple.test. Nous vous répondrons par email au plus tard le 4 janvier 2027.",
      "Vous ne le trouvez pas ? Regardez dans vos courriers indésirables. Votre rétractation reste visible dans Mes droits.",
    );
    const terms = screen.getAllByRole("term").map((term) => flat(term.textContent));
    const details = screen.getAllByRole("definition").map((item) => flat(item.textContent));
    expect(terms).toEqual([
      "Contrat concerné",
      "Prénom et nom",
      "Adresse de l’accusé de réception",
      "Envoyée le",
      "Vos précisions",
    ]);
    expect(details).toEqual([
      flat(
        "Achat d’une vente à l’unité payé le 12 décembre 2026 (19,00 €)Appartement, Marseille 8e · audience du 15 janvier 2027",
      ),
      "Camille Martin",
      "camille@exemple.test",
      "21 décembre 2026 à 14 h 32 (heure de Paris)",
      "Aucune",
    ]);
    expect(
      screen
        .getByRole("link", { name: "Suivre ma rétractation dans Mes droits" })
        .getAttribute("href"),
    ).toBe("/mes-droits");
    // La liste des contrats est relue après le dépôt.
    await waitFor(() => expect(mocks.fetchContracts).toHaveBeenCalledTimes(2));
    // L'abonnement reste à choisir : « Renoncer à un autre contrat » ramène au formulaire, focus sur
    // le premier champ.
    fireEvent.click(screen.getByRole("button", { name: "Renoncer à un autre contrat" }));
    await screen.findByRole("button", { name: "Confirmer la rétractation" });
    await waitFor(() => expect(document.activeElement?.id).toBe("withdrawal-first-name"));
    await waitFor(() => expect(document.title).toBe(TITLE));
  });

  it("confirmation sans autre contrat à choisir : pas de « Renoncer à un autre contrat »", async () => {
    mocks.file.mockResolvedValue(filed("created", "Ligne 1\nLigne 2"));
    await renderForm([PURCHASE]);
    fireEvent.click(confirmButton());
    await screen.findByRole("heading", { name: "Votre rétractation est enregistrée" });
    expect(screen.getAllByRole("definition").at(-1)?.textContent).toBe("Ligne 1\nLigne 2");
    expect(screen.queryByRole("button", { name: "Renoncer à un autre contrat" })).toBeNull();
  });

  it("rétractation déjà enregistrée pour ce contrat : l'écran le dit, sans nouvel envoi", async () => {
    mocks.file.mockResolvedValue(filed("already_filed"));
    await renderForm([PURCHASE]);
    fireEvent.click(confirmButton());
    await screen.findByRole("heading", { name: "Cette rétractation est déjà enregistrée" });
    await waitFor(() => expect(document.title).toBe(`Rétractation déjà enregistrée : ${TITLE}`));
    expectText(
      "Votre rétractation pour le contrat « Achat d’une vente à l’unité payé le 12 décembre 2026 (19,00 €) » a été envoyée le 21 décembre 2026 à 14 h 32 (heure de Paris). Inutile de l’envoyer de nouveau.",
      "L’accusé de réception est envoyé à camille@exemple.test. Nous vous répondrons par email au plus tard le 4 janvier 2027. Vous pouvez suivre cette rétractation dans Mes droits.",
    );
  });

  it.each([
    [
      "trop d'envois",
      httpError(429),
      `Trop d’envois en peu de temps. Réessayez dans quelques minutes, ou envoyez votre rétractation par email à ${CONTACT}.`,
    ],
    [
      "contrat qui ne peut plus être choisi",
      httpError(409),
      `Ce contrat ne peut plus être choisi sur cette page. Envoyez votre rétractation par email à ${CONTACT}, en indiquant le contrat et sa date.`,
    ],
    [
      "saisie refusée par le serveur",
      httpError(400, "Données invalides."),
      "Votre rétractation n’a pas pu être enregistrée avec ces informations. Vérifiez votre prénom et votre nom, puis cliquez de nouveau sur « Confirmer la rétractation ».",
    ],
    [
      "réseau ou serveur",
      new Error("Connexion impossible. Vérifiez votre réseau."),
      `Votre rétractation n’a pas pu être envoyée. Vérifiez votre connexion, puis cliquez de nouveau sur « Confirmer la rétractation ». Si le problème continue, envoyez votre rétractation par email à ${CONTACT}, avec vos prénom et nom et le contrat concerné.`,
    ],
    [
      "erreur du serveur",
      httpError(500),
      "Votre rétractation n’a pas pu être envoyée. Vérifiez votre connexion",
    ],
  ])("%s : message d'erreur focalisé, saisie gardée", async (_, error, expected) => {
    mocks.file.mockRejectedValue(error);
    await renderForm([PURCHASE]);
    fireEvent.change(screen.getByRole("textbox", { name: "Précisions (facultatif)" }), {
      target: { value: "Mes précisions" },
    });
    fireEvent.click(confirmButton());
    const failure = await focusedContaining(expected);
    expect(flat(failure.textContent)).toContain(flat(expected));
    expect(screen.queryByRole("alert")).toBeNull();
    await waitFor(() => expect(document.title).toBe(`Erreur : ${TITLE}`));
    expect(
      (screen.getByRole("textbox", { name: "Précisions (facultatif)" }) as HTMLTextAreaElement)
        .value,
    ).toBe("Mes précisions");
    expect(pageText()).not.toMatch(/pas rétractable/);
    expect(pageText()).not.toContain("Données invalides.");
  });

  it("contrat refusé : la liste est relue", async () => {
    mocks.file.mockRejectedValue(httpError(409));
    await renderForm([PURCHASE]);
    expect(mocks.fetchContracts).toHaveBeenCalledTimes(1);
    fireEvent.click(confirmButton());
    await focusedContaining("Ce contrat ne peut plus être choisi sur cette page.");
    await waitFor(() => expect(mocks.fetchContracts).toHaveBeenCalledTimes(2));
  });

  it("contrat refusé puis liste relue vide : le message reste au-dessus de « Aucun contrat récent »", async () => {
    mocks.auth.user = { id: "u1" };
    mocks.file.mockRejectedValue(httpError(409));
    mocks.fetchContracts
      .mockResolvedValueOnce(pageData([PURCHASE]))
      .mockResolvedValueOnce(pageData([]));
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Confirmer la rétractation" }));
    await screen.findByRole("heading", { name: "Aucun contrat récent sur votre compte" });
    const notice = await focusedContaining("Ce contrat ne peut plus être choisi sur cette page.");
    expect(flat(notice.textContent)).toBe(
      `Ce contrat ne peut plus être choisi sur cette page. Envoyez votre rétractation par email à ${CONTACT}, en indiquant le contrat et sa date.`,
    );
  });

  it("sans adresse de contact publiée : les erreurs renvoient vers la page Contact", async () => {
    vi.stubEnv("NEXT_PUBLIC_LEGAL_CONTACT_EMAIL", "");
    mocks.file.mockRejectedValue(httpError(429));
    await renderForm([PURCHASE]);
    fireEvent.click(confirmButton());
    expect(flat((await focusedContaining("Trop d’envois")).textContent)).toBe(
      "Trop d’envois en peu de temps. Réessayez dans quelques minutes, ou envoyez votre rétractation depuis la page Contact.",
    );
    expectText(
      "Un contrat manque dans la liste ? Envoyez votre rétractation depuis la page Contact. Indiquez vos prénom et nom",
    );
  });

  it.each([
    ["réponse 401 de l'API", httpError(401, "Votre session a expiré.")],
    ["plus de session dans le navigateur", new SessionRequiredError()],
  ])(
    "session expirée (%s) : bandeau focalisé qui invite à se reconnecter, saisie gardée",
    async (_, error) => {
      mocks.file.mockRejectedValue(error);
      await renderForm([PURCHASE]);
      fireEvent.change(screen.getByRole("textbox", { name: "Nom" }), {
        target: { value: "Martin-Durand" },
      });
      fireEvent.click(confirmButton());
      const notice = await focusedContaining(
        "Votre session a expiré. Reconnectez-vous : votre rétractation n’est pas encore envoyée.",
      );
      expect(within(notice).getByRole("link", { name: "Me connecter" }).getAttribute("href")).toBe(
        "/login?redirect=%2Frenoncer-au-contrat&reason=renoncer",
      );
      expect(pageText()).not.toContain("Connexion requise.");
      expect((screen.getByRole("textbox", { name: "Nom" }) as HTMLInputElement).value).toBe(
        "Martin-Durand",
      );
    },
  );

  it("la session disparaît du navigateur pendant la saisie : l'avis s'affiche dans la vue non connectée", async () => {
    mocks.auth.user = { id: "u1" };
    mocks.fetchContracts.mockResolvedValue(pageData([PURCHASE]));
    const view = renderPage();
    await screen.findByRole("button", { name: "Confirmer la rétractation" });

    mocks.auth.user = null;
    view.rerender();
    const notice = await focusedContaining("Votre session a expiré.");
    expect(within(notice).getByRole("link", { name: "Me connecter" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Confirmer la rétractation" })).toBeNull();
    expectText("Connectez-vous pour renoncer au contrat");
  });

  it("une visite sans connexion n'affiche pas d'avis de session expirée", () => {
    renderPage();
    expect(pageText()).not.toContain("Votre session a expiré");
  });
});

describe("/renoncer-au-contrat : tous les contrats ont déjà une rétractation", () => {
  const SUBSCRIPTION_WITHDRAWN: WithdrawableContract = {
    ...SUBSCRIPTION,
    openWithdrawal: { requestId: "req-3", submittedAt: "2026-12-10T08:15:00.000Z" },
  };

  it("garde la liste et ses badges, sans formulaire, et renvoie vers Mes droits", async () => {
    mocks.auth.user = { id: "u1" };
    mocks.fetchContracts.mockResolvedValue(pageData([SUBSCRIPTION_WITHDRAWN, WITHDRAWN]));
    renderPage();
    await screen.findByText(/Vous avez déjà envoyé une rétractation/);
    expect(screen.queryByRole("button", { name: "Confirmer la rétractation" })).toBeNull();
    expect(screen.queryByRole("radio")).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.getAllByRole("listitem").map((item) => flat(item.textContent))).toEqual([
      flat(
        "Abonnement AnalyseSouscrit le 9 décembre 2026 · 59 € TTC / moisRétractation déjà envoyée le 10 décembre 2026 à 9 h 15 (heure de Paris)",
      ),
      flat(
        "Achat d’une vente à l’unité payé le 5 décembre 2026 (19,00 €)Rétractation déjà envoyée le 6 décembre 2026 à 18 h 04 (heure de Paris)",
      ),
    ]);
    const text = pageText();
    const filed = flat(
      "Vous avez déjà envoyé une rétractation pour chaque contrat de cette liste. Inutile de l’envoyer de nouveau : vous pouvez les suivre dans Mes droits.",
    );
    const missing = flat(
      `Un contrat manque dans la liste ? Envoyez votre rétractation par email à ${CONTACT}, ou depuis la page Contact. Indiquez vos prénom et nom, l’adresse de votre compte et le contrat concerné, avec sa date.`,
    );
    expect(text).toContain(filed);
    expect(text).toContain(missing);
    expect(text.indexOf(filed)).toBeLessThan(text.indexOf(missing));
    expect(screen.getByRole("link", { name: "Mes droits" }).getAttribute("href")).toBe(
      "/mes-droits",
    );
  });
});

describe("/renoncer-au-contrat : aucun contrat listé", () => {
  it("le dit, rappelle la page Contact et propose d'écrire", async () => {
    mocks.auth.user = { id: "u1" };
    mocks.fetchContracts.mockResolvedValue(pageData([]));
    renderPage();
    await screen.findByRole("heading", { name: "Aucun contrat récent sur votre compte" });
    expectText(
      INTRO,
      "Aucun abonnement Analyse ni achat à l’unité récent n’apparaît sur le compte camille@exemple.test. Un paiement fait il y a quelques minutes peut mettre un peu de temps à apparaître : rechargez la page.",
      "Le compte gratuit Découverte n’est pas un contrat payant : cette page ne le concerne pas. Pour fermer votre compte, utilisez Mes droits.",
      `Un contrat manque ? Envoyez votre rétractation par email à ${CONTACT}, ou depuis la page Contact. Indiquez vos prénom et nom, l’adresse de votre compte et le contrat concerné, avec sa date. Vous pouvez utiliser le formulaire type de rétractation (article 6 des conditions générales).`,
    );
    expect(screen.getByRole("link", { name: "Écrire à Immojudis" }).getAttribute("href")).toBe(
      `mailto:${CONTACT}?subject=R%C3%A9tractation`,
    );
    expect(screen.getByRole("link", { name: "Page Contact" }).getAttribute("href")).toBe(
      "/contact",
    );
    expect(screen.queryByRole("button", { name: "Confirmer la rétractation" })).toBeNull();
    expect(pageText()).not.toContain("Ce contrat ne peut plus être choisi");
  });

  it("sans adresse de contact publiée : pas de bouton « Écrire à Immojudis »", async () => {
    vi.stubEnv("NEXT_PUBLIC_LEGAL_CONTACT_EMAIL", "");
    mocks.auth.user = { id: "u1" };
    mocks.fetchContracts.mockResolvedValue(pageData([]));
    renderPage();
    await screen.findByRole("heading", { name: "Aucun contrat récent sur votre compte" });
    expect(screen.queryByRole("link", { name: "Écrire à Immojudis" })).toBeNull();
    expectText("Un contrat manque ? Envoyez votre rétractation depuis la page Contact.");
  });
});

describe("/renoncer-au-contrat : liste qui ne se charge pas", () => {
  it("annonce un message fixe avec le recours par email, jamais le message de l'API", async () => {
    mocks.auth.user = { id: "u1" };
    mocks.fetchContracts.mockRejectedValue(httpError(500, "Contrats indisponibles."));
    renderPage();
    const alert = await screen.findByRole("alert");
    expect(flat(alert.textContent)).toBe(
      flat(
        `Vos contrats ne peuvent pas être affichés pour le moment. Rechargez la page dans quelques minutes. Si le problème continue, envoyez votre rétractation par email à ${CONTACT}, ou depuis la page Contact. Indiquez vos prénom et nom, l’adresse de votre compte et le contrat concerné, avec sa date. Envoyez-la avant la fin du délai de 14 jours.`,
      ),
    );
    expect(pageText()).not.toContain("Contrats indisponibles.");
    expect(pageText()).not.toContain("Un contrat manque");
    expect(within(alert).getByRole("link", { name: CONTACT }).getAttribute("href")).toBe(
      `mailto:${CONTACT}`,
    );
  });

  it("sans adresse de contact publiée : renvoi vers la page Contact seulement", async () => {
    vi.stubEnv("NEXT_PUBLIC_LEGAL_CONTACT_EMAIL", "");
    mocks.auth.user = { id: "u1" };
    mocks.fetchContracts.mockRejectedValue(httpError(500));
    renderPage();
    expect(flat((await screen.findByRole("alert")).textContent)).toContain(
      "Si le problème continue, envoyez votre rétractation depuis la page Contact. Indiquez vos prénom et nom",
    );
    expect(pageText()).not.toContain("@");
  });

  it("session expirée à la lecture de la liste : le bandeau de reconnexion, pas le message d'échec", async () => {
    mocks.auth.user = { id: "u1" };
    mocks.fetchContracts.mockRejectedValue(new SessionRequiredError());
    renderPage();
    await focusedContaining("Votre session a expiré.");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(pageText()).not.toContain("Vos contrats ne peuvent pas être affichés");
  });
});
