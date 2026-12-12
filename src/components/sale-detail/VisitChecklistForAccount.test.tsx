// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EXAMPLE_SALE } from "@/lib/example-sale";
import { emptyFavoriteDossier, type FavoriteDossier } from "@/lib/favorite-dossier-shared";
import type { AuctionSale } from "@/lib/types";
import type { VisitChecks } from "@/lib/visit-checks";
import { VisitChecklistForAccount } from "./VisitChecklistForAccount";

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
  "« Vu » veut dire que vous avez pu regarder ce point ; vos réponses sont enregistrées sur votre compte, visibles de vous seul, et effacées au plus tard 6 mois après l’audience.";
const FOLLOW =
  "Suivez cette vente (le cœur) pour enregistrer vos réponses « Vu » ou « Pas pu voir » sur votre compte.";
const READ_ONLY =
  "Vos réponses enregistrées restent affichées. Pour les modifier, il faut l’offre Analyse ou cette vente débloquée ; vous pouvez les effacer.";
const INVITE =
  "L’offre Analyse permet de marquer chaque point « Vu » ou « Pas pu voir » et de retrouver vos réponses sur votre compte.";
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

function renderList({ entitled = true, sale = SALE }: { entitled?: boolean; sale?: AuctionSale }) {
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
const group = (line: string) => screen.getByRole("group", { name: line });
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
  it("deux boutons par ligne qui porte une clé, groupés et nommés par la ligne, 44 px, hors impression", async () => {
    mocks.fetchDossier.mockResolvedValue(followed({ electricite: "vu" }));
    renderList({});
    await screen.findByRole("group", { name: ELECTRICITY });

    expect(answerGroups().map((node) => node.getAttribute("aria-labelledby"))).toHaveLength(12);
    expect(
      answerGroups().map(
        (node) => document.getElementById(node.getAttribute("aria-labelledby")!)?.textContent,
      ),
    ).toEqual(ANSWERED_LINES);
    for (const node of answerGroups()) {
      expect(node.className).toContain("print:hidden");
      const buttons = within(node).getAllByRole("button");
      expect(buttons.map((button) => button.textContent)).toEqual(["Vu", "Pas pu voir"]);
      for (const button of buttons) {
        expect(button.getAttribute("type")).toBe("button");
        expect(button.className).toContain("min-h-11");
        expect(button.hasAttribute("disabled")).toBe(false);
      }
    }
    // Aucune réponse pour l'occupation, les démarches d'avant et d'après, ni « ce que vous n'avez
    // pas pu voir ».
    for (const line of [
      "Noter ce que vous n’avez pas pu voir.",
      "Prévoir une lampe, un mètre, de quoi noter.",
      "Faire chiffrer les travaux par un professionnel si le bien est à rénover.",
    ]) {
      expect(screen.queryByRole("group", { name: line })).toBeNull();
    }
    expect(
      within(region())
        .queryByText(/Le bien paraît-il habité/)!
        .closest("li")!
        .querySelector("button"),
    ).toBeNull();

    expect(pressed(ELECTRICITY)).toEqual(["Vu"]);
    expect(pressed(SURFACES)).toEqual([]);
    expect(noticeText()).toContain(`Marquez chaque point « Vu » ou « Pas pu voir ». ${NOTICE}`);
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
    await screen.findByRole("group", { name: SURFACES });

    fireEvent.click(answer(SURFACES, "Pas pu voir"));
    await waitFor(() => expect(pressed(SURFACES)).toEqual(["Pas pu voir"]));
    expect(answer(SURFACES, "Vu").getAttribute("aria-busy")).toBe("true");
    expect(mocks.track.mock.calls).toEqual([["visit_check_answered"]]);
    await waitFor(() =>
      expect(mocks.saveDossier).toHaveBeenCalledWith({
        data: { saleId: SALE.id, visitChecks: { electricite: "vu", surfaces: "pas_pu_voir" } },
      }),
    );
    expect(status().textContent).toBe("");
    answers[0](followed({ electricite: "vu", surfaces: "pas_pu_voir" }));
    await waitFor(() => expect(status().textContent).toBe("Réponse « Pas pu voir » enregistrée."));
    expect(answer(SURFACES, "Vu").getAttribute("aria-busy")).toBe("false");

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
    await screen.findByRole("group", { name: SURFACES });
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
    await waitFor(() => expect(target.getAttribute("aria-busy")).toBe("false"));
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
    await screen.findByRole("group", { name: ELECTRICITY });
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
    await screen.findByRole("group", { name: SURFACES });
    fireEvent.click(answer(SURFACES, "Vu"));
    await waitFor(() => expect(pressed(SURFACES)).toEqual(["Vu"]));
    fail(Object.assign(new Error(REFUSED), { status: 403, code: "FORBIDDEN" }));

    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith(REFUSED));
    await waitFor(() => expect(pressed(SURFACES)).toEqual([]));
    expect(status().textContent).toBe("");
  });

  it("terrain : la seule ligne du bien est celle des surfaces ; les abords gardent leurs réponses", async () => {
    mocks.fetchDossier.mockResolvedValue(followed());
    renderList({ sale: LAND });
    await screen.findByRole("group", { name: SURFACES });
    expect(
      answerGroups().map(
        (node) => document.getElementById(node.getAttribute("aria-labelledby")!)?.textContent,
      ),
    ).toEqual([SURFACES, ANSWERED_LINES[10], ANSWERED_LINES[11]]);
  });
});

describe("VisitChecklistForAccount : sans boutons", () => {
  it("vente non suivie, avec le droit : la phrase pour la suivre, aucun bouton", async () => {
    mocks.fetchDossier.mockResolvedValue(notFollowed());
    renderList({});
    expect(await within(region()).findByText(FOLLOW)).toBeTruthy();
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
    expect(shownAnswer(ELECTRICITY)?.textContent).toBe("Votre réponse : Vu");
    expect(shownAnswer(SURFACES)?.textContent).toBe("Votre réponse : Pas pu voir");
    expect(shownAnswer(ANSWERED_LINES[1])).toBeNull();
    // La réponse affichée ne s'imprime pas : la liste imprimée reste à cocher à la main.
    expect(shownAnswer(ELECTRICITY)!.className).toContain("print:hidden");

    const erase = within(region()).getByRole("button", { name: "Effacer mes réponses" });
    fireEvent.click(erase);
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
      expect(await within(region()).findByText(new RegExp(INVITE))).toBeTruthy();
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
    for (const [dossier, entitled] of [
      [followed({ surfaces: "vu" }), true],
      [notFollowed(), true],
      [followed({ surfaces: "vu" }), false],
      [followed(), false],
    ] as const) {
      mocks.fetchDossier.mockResolvedValue(dossier);
      const { unmount } = renderList({ entitled });
      await waitFor(() => expect(noticeText()).toMatch(/Vu/));
      expect(noticeText()).not.toMatch(
        /conseil|recommand|garanti|décote|bonne affaire|consignation/i,
      );
      unmount();
    }
  });
});
