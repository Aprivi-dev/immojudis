// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EXAMPLE_SALE } from "@/lib/example-sale";
import { emptyFavoriteDossier, type FavoriteDossier } from "@/lib/favorite-dossier-shared";
import { featureIncluded, isSaleUnlockFeature } from "@/lib/plans";
import type { SaleUnlockStatus } from "@/lib/sale-unlocks";
import type { AuctionSale } from "@/lib/types";
import type { VisitChecks } from "@/lib/visit-checks";
import { VisitChecklistForAccount, visitChecksEntitled } from "./VisitChecklistForAccount";

const mocks = vi.hoisted(() => ({
  auth: { user: { id: "user-1" } as { id: string } | null, loading: false },
  fetchDossier: vi.fn(),
  saveDossier: vi.fn(),
  toastError: vi.fn(),
  track: vi.fn(),
  checkoutOpen: false as boolean | null,
}));

vi.mock("@/hooks/use-auth", () => ({ useAuth: () => mocks.auth }));
vi.mock("@/lib/client-api", () => ({
  fetchFavoriteDossier: mocks.fetchDossier,
  saveFavoriteDossier: mocks.saveDossier,
}));
vi.mock("@/lib/toast", () => ({ toast: { success: vi.fn(), error: mocks.toastError } }));
vi.mock("@/lib/product-events", () => ({ trackProductEvent: mocks.track }));
vi.mock("@/hooks/use-analysis-checkout-open", () => ({
  useAnalysisCheckoutOpen: () => mocks.checkoutOpen,
}));

const SALE: AuctionSale = {
  ...EXAMPLE_SALE,
  status: "upcoming",
  sale_date: "2099-11-19T09:30:00+01:00",
  visit_dates: ["Le 3 novembre 2099 de 10 h à 11 h"],
};
const LAND: AuctionSale = { ...SALE, property_type: "land" };

const SURFACES =
  "Nombre de pièces et surfaces, à comparer aux documents de la vente (procès-verbal de description s’il y en a un, diagnostics), et pas seulement à l’annonce.";
const ELECTRICITY = "Électricité : tableau, prises, compteur.";
const ANSWERED_LINES = [
  SURFACES,
  "Humidité et infiltrations : murs, plafonds, bas des fenêtres.",
  "Fissures : murs, plafonds, façade.",
  ELECTRICITY,
  "Plomberie et eau chaude.",
  "Chauffage et ventilation.",
  "Fenêtres et portes.",
  "Toiture et façade, quand elles sont visibles.",
  "Cuisine et salle de bains.",
  "Sols et murs.",
  "Parties communes, s’il y en a : entrée, escaliers, caves, compteurs.",
  "Bruit, lumière, accès, stationnement.",
];
const NOTICE =
  "«\u00a0Vu\u00a0» veut dire que vous avez pu regarder ce point ; vos réponses sont enregistrées sur votre compte, visibles de vous seul, et effacées au plus tard 6 mois après l’audience.";
const FOLLOW =
  "Suivez cette vente (le cœur) pour enregistrer vos réponses «\u00a0Vu\u00a0» ou «\u00a0Pas pu voir\u00a0» sur votre compte.";
const READ_ONLY =
  "Vos réponses enregistrées restent affichées. Pour les modifier, il faut l’offre Analyse ou cette vente débloquée ; vous pouvez les effacer.";
const INVITE =
  "L’offre Analyse permet de marquer chaque point «\u00a0Vu\u00a0» ou «\u00a0Pas pu voir\u00a0» et de retrouver vos réponses sur votre compte.";
const QUESTION = "Avez-vous pu regarder ce point ?";
const REFUSED =
  "L’enregistrement des réponses de la liste de visite demande l’offre Analyse ou cette vente débloquée.";

function followed(visitChecks: VisitChecks = {}): { dossier: FavoriteDossier } {
  return {
    dossier: {
      ...emptyFavoriteDossier(SALE.id),
      followed: true,
      preparationSteps: { visite: false, pieces: false, avocat: false, garantie: false },
      visitChecks,
    },
  };
}
const notFollowed = () => ({ dossier: emptyFavoriteDossier(SALE.id) });

function renderList({
  entitled = true,
  sale = SALE,
}: {
  entitled?: boolean | null;
  sale?: AuctionSale;
}) {
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <VisitChecklistForAccount
        saleId={SALE.id}
        entitled={entitled}
        sale={sale}
        ceiling={{ href: "#calculation", term: "enchère plafond" }}
        typeToConfirm={false}
        worksPanel
        worksBreakdown={undefined}
        onWorksPostAdd={() => undefined}
      />
    </QueryClientProvider>,
  );
}

const region = () => screen.getByRole("region", { name: "Ma liste pour la visite" });
/** Les groupes de réponses (les rubriques `<details>` sont aussi des groupes, sans nom). */
const answerGroups = () =>
  within(region())
    .queryAllByRole("group")
    .filter((group) => group.tagName !== "DETAILS");
/** Un groupe est nommé par le texte de sa ligne, puis la question (pour les lecteurs d'écran). */
const groupName = (line: string) => `${line} ${QUESTION}`;
const group = (line: string) => screen.getByRole("group", { name: groupName(line) });
const findGroup = (line: string) => screen.findByRole("group", { name: groupName(line) });
/** Les textes qui nomment chaque groupe de réponses, dans l'ordre de la liste. */
const groupLabels = () =>
  answerGroups().map((node) =>
    node
      .getAttribute("aria-labelledby")!
      .split(" ")
      .map((id) => document.getElementById(id)?.textContent),
  );
const answer = (line: string, label: "Vu" | "Pas pu voir") =>
  within(group(line)).getByRole("button", { name: label });
const pressed = (line: string) =>
  within(group(line))
    .getAllByRole("button")
    .filter((button) => button.getAttribute("aria-pressed") === "true")
    .map((button) => button.textContent);
const status = () => {
  const regions = within(region())
    .getAllByRole("status")
    .filter((node) => !node.closest("li"));
  expect(regions).toHaveLength(1);
  return regions[0];
};
/** Le texte posé entre la date de visite et les rubriques : ce que le compte peut faire. */
const noticeText = () => {
  const children = [...region().children];
  const date = children.findIndex((element) =>
    element.textContent?.startsWith("Prochaine visite publiée"),
  );
  const rubrics = children.findIndex((element) => element.querySelector("details"));
  return children
    .slice(date + 1, rubrics)
    .map((element) => element.textContent)
    .join(" ");
};
/** La réponse enregistrée affichée sous une ligne, en lecture seule. */
const shownAnswer = (line: string) =>
  within(region()).getByText(line).closest("li")!.querySelector("p:not([role=status])");

beforeEach(() => {
  mocks.auth.user = { id: "user-1" };
  mocks.checkoutOpen = false;
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("VisitChecklistForAccount : droit et vente suivie", () => {
  it("deux puces à bascule par ligne qui porte une clé, groupées et nommées par la ligne, hors impression", async () => {
    mocks.fetchDossier.mockResolvedValue(followed({ electricite: "vu" }));
    renderList({});
    await findGroup(ELECTRICITY);
    // Le texte de la ligne, puis la question, écrite une seule fois et cachée à l'écran.
    expect(groupLabels()).toEqual(ANSWERED_LINES.map((line) => [line, QUESTION]));
    const questions = within(region()).getAllByText(QUESTION);
    expect(questions).toHaveLength(1);
    expect(questions[0].hidden).toBe(true);
    for (const node of answerGroups()) {
      expect(node.className).toContain("print:hidden");
      const buttons = within(node).getAllByRole("button");
      expect(buttons.map((button) => button.textContent)).toEqual(["Vu", "Pas pu voir"]);
      for (const button of buttons) {
        expect(button.getAttribute("type")).toBe("button");
        // Le bouton porte la zone de frappe de 44 px, la puce visible est son seul enfant.
        expect(button.className).toMatch(/checklistAnswer/);
        expect(button.children).toHaveLength(1);
        expect(button.firstElementChild!.getAttribute("data-label")).toBe(button.textContent);
        expect(button.hasAttribute("disabled")).toBe(false);
        // Rien en cours : aucun bouton n'est occupé.
        expect(button.hasAttribute("aria-busy")).toBe(false);
      }
    }
    // Aucune réponse pour l'occupation, les démarches d'avant et d'après, ni « ce que vous n'avez
    // pas pu voir ».
    for (const line of [
      "Noter ce que vous n’avez pas pu voir.",
      "Prévoir une lampe, un mètre, de quoi noter.",
      "Faire chiffrer les travaux par un professionnel si le bien est à rénover.",
    ]) {
      expect(screen.queryByRole("group", { name: groupName(line) })).toBeNull();
    }
    expect(
      within(region())
        .queryByText(/Le bien paraît-il habité/)!
        .closest("li")!
        .querySelector("button"),
    ).toBeNull();

    // Une seule rangée sous le texte : les deux puces, puis « Ajouter au détail des travaux ».
    const row = group(ELECTRICITY).parentElement!;
    expect(row.className).toMatch(/checklistAnswerLine/);
    expect([...row.children].map((child) => child.textContent)).toEqual([
      ELECTRICITY,
      "VuPas pu voir",
      "Ajouter au détail des travaux",
    ]);

    expect(pressed(ELECTRICITY)).toEqual(["Vu"]);
    expect(pressed(SURFACES)).toEqual([]);
    expect(noticeText()).toContain(
      `Marquez chaque point «\u00a0Vu\u00a0» ou «\u00a0Pas pu voir\u00a0». ${NOTICE}`,
    );
    expect(
      within(region()).getByRole("link", { name: "Confidentialité" }).getAttribute("href"),
    ).toBe("/privacy");
    expect(status().textContent).toBe("");
    expect(status().className).toContain("sr-only");
  });

  it("enregistre au clic, lit la réponse tout de suite, l'annonce une fois enregistrée ; re-cliquer la retire", async () => {
    mocks.fetchDossier.mockResolvedValue(followed({ electricite: "vu" }));
    const answers: Array<(value: unknown) => void> = [];
    mocks.saveDossier.mockImplementation(() => new Promise((done) => answers.push(done)));
    renderList({});
    await findGroup(SURFACES);

    fireEvent.click(answer(SURFACES, "Pas pu voir"));
    await waitFor(() => expect(pressed(SURFACES)).toEqual(["Pas pu voir"]));
    // Seul le bouton cliqué est occupé.
    expect(answer(SURFACES, "Pas pu voir").getAttribute("aria-busy")).toBe("true");
    expect(
      within(region())
        .getAllByRole("button")
        .filter((button) => button.getAttribute("aria-busy") === "true"),
    ).toHaveLength(1);
    expect(mocks.track.mock.calls).toEqual([["visit_check_answered"]]);
    await waitFor(() =>
      expect(mocks.saveDossier).toHaveBeenCalledWith({
        data: { saleId: SALE.id, visitChecks: { electricite: "vu", surfaces: "pas_pu_voir" } },
      }),
    );
    expect(status().textContent).toBe("");
    answers[0](followed({ electricite: "vu", surfaces: "pas_pu_voir" }));
    await waitFor(() => expect(status().textContent).toBe("Réponse « Pas pu voir » enregistrée."));
    expect(answer(SURFACES, "Pas pu voir").hasAttribute("aria-busy")).toBe(false);

    // L'autre réponse remplace la première.
    fireEvent.click(answer(SURFACES, "Vu"));
    await waitFor(() => expect(pressed(SURFACES)).toEqual(["Vu"]));
    await waitFor(() => expect(mocks.saveDossier).toHaveBeenCalledTimes(2));
    expect(mocks.saveDossier).toHaveBeenLastCalledWith({
      data: { saleId: SALE.id, visitChecks: { electricite: "vu", surfaces: "vu" } },
    });
    answers[1](followed({ electricite: "vu", surfaces: "vu" }));
    await waitFor(() => expect(status().textContent).toBe("Réponse « Vu » enregistrée."));

    // Re-cliquer la réponse active la retire, sans compter de réponse.
    fireEvent.click(answer(ELECTRICITY, "Vu"));
    await waitFor(() => expect(pressed(ELECTRICITY)).toEqual([]));
    await waitFor(() => expect(mocks.saveDossier).toHaveBeenCalledTimes(3));
    expect(mocks.saveDossier).toHaveBeenLastCalledWith({
      data: { saleId: SALE.id, visitChecks: { surfaces: "vu" } },
    });
    answers[2](followed({ surfaces: "vu" }));
    await waitFor(() => expect(status().textContent).toBe("Réponse retirée."));
    expect(mocks.track).toHaveBeenCalledTimes(2);
    expect(mocks.track.mock.calls.every((call) => call.length === 1)).toBe(true);
    expect(mocks.toastError).not.toHaveBeenCalled();
  });

  it("au clavier : des boutons natifs, qui gardent le focus pendant et après l'enregistrement", async () => {
    mocks.fetchDossier.mockResolvedValue(followed());
    let done: (value: unknown) => void = () => undefined;
    mocks.saveDossier.mockImplementation(() => new Promise((resolve) => (done = resolve)));
    renderList({});
    await findGroup(SURFACES);
    const target = answer(SURFACES, "Vu");
    expect(target.tagName).toBe("BUTTON");
    expect(target.tabIndex).toBe(0);
    target.focus();
    // Entrée et Espace d'un `<button>` natif déclenchent son clic.
    fireEvent.click(target);
    expect(document.activeElement).toBe(target);
    await waitFor(() => expect(target.getAttribute("aria-busy")).toBe("true"));
    expect(target.hasAttribute("disabled")).toBe(false);
    done(followed({ surfaces: "vu" }));
    await waitFor(() => expect(target.hasAttribute("aria-busy")).toBe(false));
    // Le même élément, toujours là : le focus n'a pas bougé.
    expect(answer(SURFACES, "Vu")).toBe(target);
    expect(document.activeElement).toBe(target);
    expect(target.getAttribute("aria-pressed")).toBe("true");
  });

  it("un échec remet la réponse d'avant et le dit, sans rien annoncer d'enregistré", async () => {
    mocks.fetchDossier.mockResolvedValue(followed({ electricite: "vu" }));
    let fail: (error: unknown) => void = () => undefined;
    mocks.saveDossier.mockImplementation(() => new Promise((_, reject) => (fail = reject)));
    renderList({});
    await findGroup(ELECTRICITY);
    fireEvent.click(answer(ELECTRICITY, "Pas pu voir"));
    await waitFor(() => expect(pressed(ELECTRICITY)).toEqual(["Pas pu voir"]));
    fail(new Error("Enregistrement du dossier impossible"));

    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledTimes(1));
    expect(mocks.toastError).toHaveBeenCalledWith("Enregistrement du dossier impossible");
    await waitFor(() => expect(pressed(ELECTRICITY)).toEqual(["Vu"]));
    expect(status().textContent).toBe("");
  });

  it("refus du serveur (403, droit perdu) : la réponse revient en arrière, avec le message du serveur", async () => {
    mocks.fetchDossier.mockResolvedValue(followed());
    let fail: (error: unknown) => void = () => undefined;
    mocks.saveDossier.mockImplementation(() => new Promise((_, reject) => (fail = reject)));
    renderList({});
    await findGroup(SURFACES);
    fireEvent.click(answer(SURFACES, "Vu"));
    await waitFor(() => expect(pressed(SURFACES)).toEqual(["Vu"]));
    fail(Object.assign(new Error(REFUSED), { status: 403, code: "FORBIDDEN" }));

    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith(REFUSED));
    await waitFor(() => expect(pressed(SURFACES)).toEqual([]));
    expect(status().textContent).toBe("");
  });

  it("le dossier qui arrive ne démonte pas « Ajouter au détail des travaux » (le focus y reste)", async () => {
    let read: (value: unknown) => void = () => undefined;
    mocks.fetchDossier.mockReturnValue(new Promise((resolve) => (read = resolve)));
    renderList({});
    const works = () =>
      within(within(region()).getByText(ELECTRICITY).closest("li")!).getByRole("button", {
        name: /^Ajouter au détail des travaux/,
      });
    const before = works();
    before.focus();
    await waitFor(() => expect(mocks.fetchDossier).toHaveBeenCalled());
    read(followed({ electricite: "vu" }));
    await findGroup(ELECTRICITY);
    expect(works()).toBe(before);
    expect(document.activeElement).toBe(before);
  });

  it("terrain : la seule ligne du bien est celle des surfaces ; les abords gardent leurs réponses", async () => {
    mocks.fetchDossier.mockResolvedValue(followed());
    renderList({ sale: LAND });
    await findGroup(SURFACES);
    expect(groupLabels().map(([line]) => line)).toEqual([
      SURFACES,
      ANSWERED_LINES[10],
      ANSWERED_LINES[11],
    ]);
  });

  it("deux clics sur deux lignes dans le même cycle : l'envoi porte les deux réponses", async () => {
    mocks.fetchDossier.mockResolvedValue(followed({ electricite: "vu" }));
    mocks.saveDossier.mockImplementation(() => new Promise(() => undefined));
    renderList({});
    await findGroup(SURFACES);
    const surfaces = answer(SURFACES, "Vu");
    const humidity = answer(ANSWERED_LINES[1], "Pas pu voir");
    // Aucun rendu entre les deux clics : le second part du même état affiché que le premier.
    act(() => {
      surfaces.click();
      humidity.click();
    });
    await waitFor(() => expect(mocks.saveDossier).toHaveBeenCalledTimes(1));
    // Les envois passent un par un : le second attend la réponse du premier, qui ne vient pas ici.
    const visitChecks = { electricite: "vu", surfaces: "vu", humidite: "pas_pu_voir" };
    expect(mocks.saveDossier).toHaveBeenLastCalledWith({ data: { saleId: SALE.id, visitChecks } });
    expect(pressed(SURFACES)).toEqual(["Vu"]);
    expect(pressed(ANSWERED_LINES[1])).toEqual(["Pas pu voir"]);
  });

  it("deux clics rapides, réponses du serveur à la suite : le second envoi porte les deux réponses", async () => {
    mocks.fetchDossier.mockResolvedValue(followed());
    const answers: Array<(value: unknown) => void> = [];
    mocks.saveDossier.mockImplementation(() => new Promise((done) => answers.push(done)));
    renderList({});
    await findGroup(SURFACES);
    const surfaces = answer(SURFACES, "Vu");
    const humidity = answer(ANSWERED_LINES[1], "Pas pu voir");
    act(() => {
      surfaces.click();
      humidity.click();
    });
    await waitFor(() => expect(mocks.saveDossier).toHaveBeenCalledTimes(1));
    answers[0](followed({ surfaces: "vu" }));
    await waitFor(() => expect(mocks.saveDossier).toHaveBeenCalledTimes(2));
    expect(mocks.saveDossier).toHaveBeenLastCalledWith({
      data: { saleId: SALE.id, visitChecks: { surfaces: "vu", humidite: "pas_pu_voir" } },
    });
    answers[1](followed({ surfaces: "vu", humidite: "pas_pu_voir" }));
    await waitFor(() => expect(status().textContent).toBe("Réponse « Pas pu voir » enregistrée."));
    expect(pressed(SURFACES)).toEqual(["Vu"]);
    expect(pressed(ANSWERED_LINES[1])).toEqual(["Pas pu voir"]);
  });
});

describe("VisitChecklistForAccount : sans boutons", () => {
  it("vente non suivie, avec le droit : la phrase pour la suivre, aucun bouton", async () => {
    mocks.fetchDossier.mockResolvedValue(notFollowed());
    renderList({});
    // Le texte tel qu'écrit, espaces insécables comprises (`findByText` les remplace par des espaces).
    await waitFor(() => expect(noticeText()).toContain(FOLLOW));
    expect(answerGroups()).toHaveLength(0);
    expect(within(region()).queryByRole("button", { name: "Vu" })).toBeNull();
    expect(noticeText()).not.toContain(NOTICE);
  });

  it("dossier pas encore lu : ni bouton ni phrase, la région des annonces déjà montée", () => {
    mocks.fetchDossier.mockReturnValue(new Promise(() => undefined));
    renderList({});
    expect(answerGroups()).toHaveLength(0);
    expect(noticeText()).not.toMatch(/Vu|Suivez/);
    expect(status().textContent).toBe("");
  });

  it("droit perdu, réponses gardées : lecture seule, et « Effacer mes réponses » les efface toutes", async () => {
    mocks.fetchDossier.mockResolvedValue(followed({ electricite: "vu", surfaces: "pas_pu_voir" }));
    let done: (value: unknown) => void = () => undefined;
    mocks.saveDossier.mockImplementation(() => new Promise((resolve) => (done = resolve)));
    renderList({ entitled: false });
    expect(await within(region()).findByText(new RegExp(READ_ONLY))).toBeTruthy();
    expect(noticeText()).toContain(`${READ_ONLY} ${NOTICE}`);
    expect(answerGroups()).toHaveLength(0);
    expect(within(region()).queryByRole("button", { name: "Vu" })).toBeNull();
    expect(shownAnswer(ELECTRICITY)?.textContent).toBe(
      "Votre réponse : Vu (vous avez pu regarder ce point)",
    );
    expect(shownAnswer(SURFACES)?.textContent).toBe(
      "Votre réponse : Pas pu voir (vous n’avez pas pu regarder ce point)",
    );
    expect(shownAnswer(ANSWERED_LINES[1])).toBeNull();
    // La réponse affichée ne s'imprime pas : la liste imprimée reste à cocher à la main.
    expect(shownAnswer(ELECTRICITY)!.className).toContain("print:hidden");
    // À l'écran, seul le libellé de la réponse : le reste est pour les lecteurs d'écran.
    const onScreen = shownAnswer(ELECTRICITY)!.cloneNode(true) as Element;
    for (const hidden of onScreen.querySelectorAll(".sr-only")) hidden.remove();
    expect(onScreen.textContent).toBe("Vu");

    fireEvent.click(within(region()).getByRole("button", { name: "Effacer mes réponses" }));
    fireEvent.click(within(region()).getByRole("button", { name: "Confirmer l’effacement" }));
    await waitFor(() =>
      expect(mocks.saveDossier).toHaveBeenCalledWith({
        data: { saleId: SALE.id, visitChecks: {} },
      }),
    );
    expect(mocks.track).not.toHaveBeenCalled();
    done(followed());
    await waitFor(() => expect(status().textContent).toBe("Vos réponses sont effacées."));
    expect(within(region()).queryByText(new RegExp(READ_ONLY))).toBeNull();
    expect(shownAnswer(ELECTRICITY)).toBeNull();
  });

  it("« Effacer mes réponses » se confirme sur place ; « Annuler » et Échap reviennent au bouton", async () => {
    mocks.fetchDossier.mockResolvedValue(followed({ electricite: "vu" }));
    renderList({ entitled: false });
    const eraseButton = () =>
      within(region()).queryByRole("button", { name: "Effacer mes réponses" });
    const confirmButton = () =>
      within(region()).queryByRole("button", { name: "Confirmer l’effacement" });
    await waitFor(() => expect(eraseButton()).not.toBeNull());
    expect(confirmButton()).toBeNull();

    for (const leave of [
      () => fireEvent.click(within(region()).getByRole("button", { name: "Annuler" })),
      () => fireEvent.keyDown(confirmButton()!, { key: "Escape" }),
    ]) {
      fireEvent.click(eraseButton()!);
      // Le bouton est remplacé par l'avertissement et deux boutons ; le focus va sur la confirmation.
      expect(eraseButton()).toBeNull();
      expect(document.activeElement).toBe(confirmButton());
      const warning = within(region()).getByText("Vos réponses seront effacées définitivement.");
      expect(confirmButton()!.getAttribute("aria-describedby")).toBe(warning.id);
      expect(warning.closest(".print\\:hidden")).toBeTruthy();
      expect(within(region()).queryByRole("dialog")).toBeNull();

      leave();
      expect(confirmButton()).toBeNull();
      expect(
        within(region()).queryByText("Vos réponses seront effacées définitivement."),
      ).toBeNull();
      expect(document.activeElement).toBe(eraseButton());
    }
    expect(mocks.saveDossier).not.toHaveBeenCalled();
    expect(shownAnswer(ELECTRICITY)).not.toBeNull();
  });

  it("effacement confirmé : le focus va au titre de la liste", async () => {
    mocks.fetchDossier.mockResolvedValue(followed({ electricite: "vu" }));
    let done: (value: unknown) => void = () => undefined;
    mocks.saveDossier.mockImplementation(() => new Promise((resolve) => (done = resolve)));
    renderList({ entitled: false });
    fireEvent.click(await within(region()).findByRole("button", { name: "Effacer mes réponses" }));
    fireEvent.click(within(region()).getByRole("button", { name: "Confirmer l’effacement" }));
    const title = within(region()).getByRole("heading", { name: "Ma liste pour la visite" });
    expect(document.activeElement).toBe(title);
    expect(title.tabIndex).toBe(-1);
    await waitFor(() => expect(mocks.saveDossier).toHaveBeenCalledTimes(1));
    done(followed());
    await waitFor(() => expect(status().textContent).toBe("Vos réponses sont effacées."));
    expect(document.activeElement).toBe(title);
  });

  it("effacement en échec : les réponses reviennent, et le focus sur « Effacer mes réponses »", async () => {
    mocks.fetchDossier.mockResolvedValue(followed({ electricite: "vu" }));
    let fail: (error: unknown) => void = () => undefined;
    mocks.saveDossier.mockImplementation(() => new Promise((_, reject) => (fail = reject)));
    renderList({ entitled: false });
    fireEvent.click(await within(region()).findByRole("button", { name: "Effacer mes réponses" }));
    fireEvent.click(within(region()).getByRole("button", { name: "Confirmer l’effacement" }));
    await waitFor(() => expect(shownAnswer(ELECTRICITY)).toBeNull());
    fail(new Error("Enregistrement du dossier impossible"));

    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledTimes(1));
    const erase = await within(region()).findByRole("button", { name: "Effacer mes réponses" });
    await waitFor(() => expect(document.activeElement).toBe(erase));
    expect(shownAnswer(ELECTRICITY)).not.toBeNull();
    expect(status().textContent).toBe("");
  });

  it("droit pas connu (état du déblocage non lu) : réponses en lecture seule, sans rien d'autre", async () => {
    mocks.checkoutOpen = true;
    mocks.fetchDossier.mockResolvedValue(followed({ electricite: "vu" }));
    const answered = renderList({ entitled: null });
    await waitFor(() =>
      expect(shownAnswer(ELECTRICITY)?.textContent).toMatch(/^Votre réponse : Vu/),
    );
    expect(within(region()).queryByRole("button", { name: "Effacer mes réponses" })).toBeNull();
    expect(answerGroups()).toHaveLength(0);
    expect(noticeText()).toContain(NOTICE);
    expect(noticeText()).not.toContain(READ_ONLY);
    expect(noticeText()).not.toMatch(/Analyse|Suivez/);
    answered.unmount();

    // Sans réponse enregistrée, suivie ou non : ni phrase, ni invitation, ni bouton.
    for (const dossier of [followed(), notFollowed()]) {
      mocks.fetchDossier.mockResolvedValue(dossier);
      const { unmount } = renderList({ entitled: null });
      await waitFor(() => expect(mocks.fetchDossier).toHaveBeenCalled());
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(noticeText()).not.toMatch(/Vu|Suivez|Analyse/);
      expect(within(region()).queryByRole("button", { name: /Vu|Effacer/ })).toBeNull();
      unmount();
    }
  });

  it.each([
    ["vente suivie", followed],
    ["vente non suivie", notFollowed],
  ])(
    "sans droit ni réponse (%s) : rien quand le paiement est fermé, l'invitation quand il est ouvert",
    async (_, dossier) => {
      mocks.fetchDossier.mockResolvedValue(dossier());
      mocks.checkoutOpen = false;
      const closed = renderList({ entitled: false });
      await waitFor(() => expect(mocks.fetchDossier).toHaveBeenCalled());
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(noticeText()).not.toMatch(/Vu|Suivez|Analyse/);
      expect(answerGroups()).toHaveLength(0);
      closed.unmount();

      mocks.checkoutOpen = true;
      renderList({ entitled: false });
      await waitFor(() => expect(noticeText()).toContain(INVITE));
      expect(
        within(region())
          .getByRole("link", { name: "Découvrir l’offre Analyse" })
          .getAttribute("href"),
      ).toBe("/offres");
      expect(answerGroups()).toHaveLength(0);
    },
  );

  it("aucun mot interdit dans les textes des réponses, quel que soit l'état", async () => {
    mocks.checkoutOpen = true;
    const forbidden = /conseil|recommand|garanti|décote|bonne affaire|consignation/i;
    for (const [dossier, entitled] of [
      [followed({ surfaces: "vu" }), true],
      [notFollowed(), true],
      [followed({ surfaces: "vu" }), false],
      [followed(), false],
      [followed({ surfaces: "vu" }), null],
    ] as const) {
      mocks.fetchDossier.mockResolvedValue(dossier);
      const { unmount } = renderList({ entitled });
      await waitFor(() => expect(noticeText()).toMatch(/Vu/));
      expect(noticeText()).not.toMatch(forbidden);
      // Les textes pour les lecteurs d'écran, et la confirmation de l'effacement.
      const screenReaderTexts = [...region().querySelectorAll(".sr-only, [hidden]")];
      expect(screenReaderTexts.map((node) => node.textContent).join(" ")).not.toMatch(forbidden);
      const erase = within(region()).queryByRole("button", { name: "Effacer mes réponses" });
      if (erase) {
        fireEvent.click(erase);
        const confirmation = within(region()).getByText(
          "Vos réponses seront effacées définitivement.",
        ).parentElement!;
        expect(confirmation.textContent).not.toMatch(forbidden);
      }
      unmount();
    }
  });
});

describe("visitChecksEntitled : le droit d'enregistrer des réponses", () => {
  const unlockStatus = (unlocked: boolean): SaleUnlockStatus => ({
    saleId: SALE.id,
    unlocked,
    unlockable: true,
    analysisAccess: false,
    limit: 1,
    used: unlocked ? 1 : 0,
    remaining: unlocked ? 0 : 1,
  });

  it("offre Analyse et vente débloquée : oui ; fiche gratuite : non, ou pas connu", () => {
    expect(visitChecksEntitled("analysis", null)).toBe(true);
    expect(visitChecksEntitled("unlocked", unlockStatus(true))).toBe(true);
    expect(visitChecksEntitled("discovery", unlockStatus(false))).toBe(false);
    // État du déblocage en erreur.
    expect(visitChecksEntitled("discovery", null)).toBeNull();
    // Vente débloquée à l'instant, la fiche débloquée pas encore là (`freeViewBeforeUnlock`).
    expect(visitChecksEntitled("discovery", unlockStatus(true))).toBeNull();
  });

  it("suit le droit `workspace.visitChecks` des offres et du déblocage (`plans.ts`)", () => {
    expect(featureIncluded("analyse", "workspace.visitChecks")).toBe(true);
    expect(isSaleUnlockFeature("workspace.visitChecks")).toBe(true);
    expect(featureIncluded("decouverte", "workspace.visitChecks")).toBe(false);
  });
});
