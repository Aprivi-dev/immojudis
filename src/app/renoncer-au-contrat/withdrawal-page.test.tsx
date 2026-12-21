// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  WithdrawableContract,
  WithdrawalFilingResult,
  WithdrawalPageData,
} from "@/lib/contract-withdrawal-requests";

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
  accessProvided: true,
  openWithdrawal: null,
};
const SUBSCRIPTION: WithdrawableContract = {
  id: "subscription",
  target: {
    kind: "subscription",
    subscribedAt: "2026-12-09T09:00:00.000Z",
    priceLabel: "59 € TTC / mois",
  },
  accessProvided: false,
  openWithdrawal: null,
};
const WITHDRAWN: WithdrawableContract = {
  id: "44444444-4444-4444-8444-444444444444",
  target: {
    kind: "sale_unlock_purchase",
    purchase: { paidAt: "2026-12-05T10:00:00.000Z", amountCents: 1900 },
    saleLine: null,
  },
  accessProvided: false,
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
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <WithdrawalPage />
    </QueryClientProvider>,
  );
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

const INTRO =
  "Vous pouvez exercer ici votre droit de rétractation, sans avoir à donner de motif. Cette page est gratuite. Le délai est de 14 jours à compter de la conclusion du contrat : la souscription de l’abonnement Analyse, ou le paiement d’un achat à l’unité. Pour un achat à l’unité, l’article 6 des conditions générales précise quand ce droit ne s’applique plus.";

beforeEach(() => {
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
  it("préremplit les informations, montre l'adresse du compte non modifiable et tous les textes", async () => {
    await renderForm();
    expectText(
      INTRO,
      "Vérifiez vos informations, choisissez le contrat, puis confirmez. Un accusé de réception vous est envoyé par email.",
      "C’est l’adresse de votre compte. Pour en changer, modifiez-la d’abord dans Mon compte.",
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
    const email = identity.getByRole("textbox", {
      name: "Adresse email pour l’accusé de réception",
    }) as HTMLInputElement;
    expect(email.value).toBe("camille@exemple.test");
    expect(email.readOnly).toBe(true);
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
  });

  it("un seul contrat à choisir : il est présélectionné", async () => {
    await renderForm([SUBSCRIPTION, WITHDRAWN]);
    const radios = screen.getAllByRole("radio") as HTMLInputElement[];
    expect(radios.map((radio) => radio.checked)).toEqual([true, false]);
  });

  it("erreurs de saisie : résumé focalisé avec liens, champs marqués, rien n'est envoyé", async () => {
    await renderForm();
    fireEvent.change(screen.getByRole("textbox", { name: "Prénom" }), { target: { value: " " } });
    fireEvent.click(screen.getByRole("button", { name: "Confirmer la rétractation" }));

    const summary = await screen.findByRole("alert");
    expect(flat(summary.textContent)).toBe(
      "Votre rétractation n’est pas encore envoyée. Corrigez ces points :Indiquez votre prénom.Choisissez le contrat auquel vous renoncez.",
    );
    await waitFor(() => expect(document.activeElement).toBe(summary));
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
    expect(screen.getAllByRole("radio")[0].getAttribute("aria-invalid")).toBe("true");
    expect(mocks.file).not.toHaveBeenCalled();

    // Un seul point : la phrase au singulier.
    fireEvent.change(first, { target: { value: "Camille" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirmer la rétractation" }));
    await waitFor(() =>
      expect(flat(screen.getByRole("alert").textContent)).toBe(
        "Votre rétractation n’est pas encore envoyée. Corrigez ce point :Choisissez le contrat auquel vous renoncez.",
      ),
    );
    fireEvent.change(screen.getByRole("textbox", { name: "Nom" }), { target: { value: "" } });
    fireEvent.click(screen.getAllByRole("radio")[0]);
    fireEvent.click(screen.getByRole("button", { name: "Confirmer la rétractation" }));
    await waitFor(() =>
      expect(flat(screen.getByRole("alert").textContent)).toContain("Indiquez votre nom."),
    );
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
    fireEvent.click(screen.getByRole("button", { name: "Confirmer la rétractation" }));

    // Pendant l'envoi : bouton désactivé, libellé d'attente.
    const sending = await screen.findByRole("button", { name: "Envoi en cours…" });
    expect((sending as HTMLButtonElement).disabled).toBe(true);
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

  it("confirmation : récapitulatif, accusé, échéance, titre focalisé et suite possible", async () => {
    mocks.file.mockResolvedValue(filed("created"));
    await renderForm();
    fireEvent.click(screen.getAllByRole("radio")[0]);
    fireEvent.click(screen.getByRole("button", { name: "Confirmer la rétractation" }));

    const title = await screen.findByRole("heading", {
      name: "Votre rétractation est enregistrée",
    });
    await waitFor(() => expect(document.activeElement).toBe(title));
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
    // L'abonnement reste à choisir : « Renoncer à un autre contrat » ramène au formulaire.
    fireEvent.click(screen.getByRole("button", { name: "Renoncer à un autre contrat" }));
    await screen.findByRole("button", { name: "Confirmer la rétractation" });
  });

  it("confirmation sans autre contrat à choisir : pas de « Renoncer à un autre contrat »", async () => {
    mocks.file.mockResolvedValue(filed("created", "Ligne 1\nLigne 2"));
    await renderForm([PURCHASE]);
    fireEvent.click(screen.getByRole("button", { name: "Confirmer la rétractation" }));
    await screen.findByRole("heading", { name: "Votre rétractation est enregistrée" });
    expect(screen.getAllByRole("definition").at(-1)?.textContent).toBe("Ligne 1\nLigne 2");
    expect(screen.queryByRole("button", { name: "Renoncer à un autre contrat" })).toBeNull();
  });

  it("rétractation déjà enregistrée pour ce contrat : l'écran le dit, sans nouvel envoi", async () => {
    mocks.file.mockResolvedValue(filed("already_filed"));
    await renderForm([PURCHASE]);
    fireEvent.click(screen.getByRole("button", { name: "Confirmer la rétractation" }));
    await screen.findByRole("heading", { name: "Cette rétractation est déjà enregistrée" });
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
    fireEvent.click(screen.getByRole("button", { name: "Confirmer la rétractation" }));
    const alert = await screen.findByRole("alert");
    expect(flat(alert.textContent)).toContain(flat(expected));
    await waitFor(() => expect(document.activeElement).toBe(alert));
    expect(
      (screen.getByRole("textbox", { name: "Précisions (facultatif)" }) as HTMLTextAreaElement)
        .value,
    ).toBe("Mes précisions");
    expect(pageText()).not.toMatch(/pas rétractable/);
  });

  it("contrat refusé : la liste est relue", async () => {
    mocks.file.mockRejectedValue(httpError(409));
    await renderForm([PURCHASE]);
    expect(mocks.fetchContracts).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Confirmer la rétractation" }));
    await screen.findByRole("alert");
    await waitFor(() => expect(mocks.fetchContracts).toHaveBeenCalledTimes(2));
  });

  it("sans adresse de contact publiée : les erreurs renvoient vers la page Contact", async () => {
    vi.stubEnv("NEXT_PUBLIC_LEGAL_CONTACT_EMAIL", "");
    mocks.file.mockRejectedValue(httpError(429));
    await renderForm([PURCHASE]);
    fireEvent.click(screen.getByRole("button", { name: "Confirmer la rétractation" }));
    expect(flat((await screen.findByRole("alert")).textContent)).toBe(
      "Trop d’envois en peu de temps. Réessayez dans quelques minutes, ou envoyez votre rétractation depuis la page Contact.",
    );
    expectText(
      "Un contrat manque dans la liste ? Envoyez votre rétractation depuis la page Contact. Indiquez vos prénom et nom",
    );
  });

  it("session expirée : le message invite à se reconnecter, la saisie reste à l'écran", async () => {
    mocks.file.mockRejectedValue(httpError(401, "Votre session a expiré."));
    await renderForm([PURCHASE]);
    fireEvent.change(screen.getByRole("textbox", { name: "Nom" }), {
      target: { value: "Martin-Durand" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Confirmer la rétractation" }));
    const alert = await screen.findByRole("alert");
    expect(flat(alert.textContent)).toContain(
      "Votre session a expiré. Reconnectez-vous : votre rétractation n’est pas encore envoyée.",
    );
    expect(within(alert).getByRole("link", { name: "Me connecter" }).getAttribute("href")).toBe(
      "/login?redirect=%2Frenoncer-au-contrat&reason=renoncer",
    );
    expect((screen.getByRole("textbox", { name: "Nom" }) as HTMLInputElement).value).toBe(
      "Martin-Durand",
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

  it("liste illisible : l'erreur est annoncée avec le recours par email", async () => {
    mocks.auth.user = { id: "u1" };
    mocks.fetchContracts.mockRejectedValue(httpError(500, "Contrats indisponibles."));
    renderPage();
    const alert = await screen.findByRole("alert");
    expect(flat(alert.textContent)).toContain("Contrats indisponibles.");
    expect(flat(alert.textContent)).toContain(
      `Un contrat manque dans la liste ? Envoyez votre rétractation par email à ${CONTACT}`,
    );
  });
});
