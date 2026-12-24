// @vitest-environment jsdom

import {
  QueryClient,
  QueryClientProvider,
  focusManager,
  onlineManager,
} from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AudienceOutlookSection } from "./AudienceOutlookSection";
import { DossierQuestionSection } from "./DossierQuestionSection";
import { ListingGapsSection } from "./ListingGapsSection";
import { ReleaseCalendarSection } from "./ReleaseCalendarSection";
import { revealAnchor } from "./sale-detail-anchors";

const mocks = vi.hoisted(() => ({
  availability: vi.fn(),
  ask: vi.fn(),
  gaps: vi.fn(),
  outlook: vi.fn(),
}));
vi.mock("@/lib/client-api/dossier", () => ({
  fetchDossierQuestionAvailability: mocks.availability,
  askDossierQuestion: mocks.ask,
  fetchListingGaps: mocks.gaps,
  fetchAudienceOutlook: mocks.outlook,
}));

const UNAVAILABLE =
  "Cette analyse automatique est momentanément indisponible. Les informations de l’annonce et les pièces restent consultables.";

/** L'erreur que lève `apiRequest` pour une réponse en échec (`responseError`). */
const httpError = (status: number, message: string) =>
  Object.assign(new Error(message), {
    status,
    code: status === 429 ? "RATE_LIMITED" : status === 503 ? "INTERNAL_ERROR" : undefined,
  });

beforeEach(() => vi.resetAllMocks());
afterEach(cleanup);

function renderWithQuery(element: ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(<QueryClientProvider client={client}>{element}</QueryClientProvider>);
}

describe("DossierQuestionSection", () => {
  it("asks a question and shows the answer with its passage linked to the page", async () => {
    mocks.availability.mockResolvedValue({ access: "full", available: true, documentCount: 3 });
    mocks.ask.mockResolvedValue({
      status: "answered",
      answer: "Oui, un bail du 1er juin 2021 est cité.",
      partial: false,
      citations: [
        {
          quote: "loué selon bail du 1er juin 2021",
          page: 4,
          document: {
            label: "Procès-verbal descriptif",
            url: "https://example.test/pv.pdf",
            documentType: "pv_huissier",
          },
        },
      ],
    });
    renderWithQuery(<DossierQuestionSection saleId="sale-1" enabled access="unlocked" />);

    const field = await screen.findByLabelText("Votre question");
    fireEvent.change(field, { target: { value: "Le bien est-il loué ?" } });
    fireEvent.click(screen.getByRole("button", { name: "Poser la question" }));

    await screen.findByText("Oui, un bail du 1er juin 2021 est cité.");
    expect(mocks.ask).toHaveBeenCalledWith("sale-1", "Le bien est-il loué ?");
    const link = screen.getByRole("link", { name: /Procès-verbal descriptif, page 4/ });
    expect(link.getAttribute("href")).toContain("https://example.test/pv.pdf");
    expect(link.getAttribute("href")).toContain("page=4");
    expect(screen.getByRole("region").textContent).toContain("loué selon bail du 1er juin 2021");
  });

  it("says so when no passage could be checked", async () => {
    mocks.availability.mockResolvedValue({ access: "full", available: true, documentCount: 1 });
    mocks.ask.mockResolvedValue({
      status: "unverified",
      answer: "Le bien serait loué.",
      partial: true,
      citations: [],
    });
    renderWithQuery(<DossierQuestionSection saleId="sale-1" enabled access="analysis" />);

    fireEvent.change(await screen.findByLabelText("Votre question"), {
      target: { value: "Le bien est-il loué ?" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Poser la question" }));

    await screen.findByText("Le bien serait loué.");
    expect(screen.getByRole("region").textContent).toMatch(/aucun passage/i);
  });

  it("shows the error of the server and keeps the question", async () => {
    mocks.availability.mockResolvedValue({ access: "full", available: true, documentCount: 1 });
    mocks.ask.mockRejectedValue(new Error("Limite quotidienne atteinte, réessayez demain."));
    renderWithQuery(<DossierQuestionSection saleId="sale-1" enabled access="analysis" />);

    const field = (await screen.findByLabelText("Votre question")) as HTMLTextAreaElement;
    fireEvent.change(field, { target: { value: "Le bien est-il loué ?" } });
    fireEvent.click(screen.getByRole("button", { name: "Poser la question" }));

    await screen.findByText(/Limite quotidienne atteinte/);
    expect(field.value).toBe("Le bien est-il loué ?");
  });

  it("tells a free account the block is closed, without a question box nor an offer", async () => {
    mocks.availability.mockResolvedValue({ access: "teaser" });
    renderWithQuery(<DossierQuestionSection saleId="sale-1" enabled />);

    const region = await screen.findByRole("region", { name: "Interroger le dossier" });
    expect(screen.queryByLabelText("Votre question")).toBeNull();
    expect(region.textContent).toBe("Interroger le dossierFermé pour cette vente.");
    expect(screen.queryByRole("link", { name: /offre Analyse/ })).toBeNull();
  });

  it("shows nothing when the sale has no readable document or the reading is off", async () => {
    mocks.availability.mockResolvedValue({ access: "full", available: false, documentCount: 0 });
    const { container } = renderWithQuery(
      <DossierQuestionSection saleId="sale-1" enabled access="analysis" />,
    );
    await waitFor(() => expect(mocks.availability).toHaveBeenCalled());
    await waitFor(() => expect(container.querySelector("section")).toBeNull());
  });

  it("shows nothing when the availability cannot be loaded: it never calls the model", async () => {
    mocks.availability.mockRejectedValue(httpError(503, "Questions sur le dossier indisponibles."));
    const { container } = renderWithQuery(
      <DossierQuestionSection saleId="sale-1" enabled access="analysis" />,
    );
    await waitFor(() => expect(mocks.availability).toHaveBeenCalled());
    await waitFor(() => expect(container.querySelector("section")).toBeNull());
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("does not call the server while disabled", () => {
    const { container } = renderWithQuery(
      <DossierQuestionSection saleId="sale-1" enabled={false} />,
    );
    expect(container.innerHTML).toBe("");
    expect(mocks.availability).not.toHaveBeenCalled();
  });
});

describe("ListingGapsSection", () => {
  const gap = {
    kind: "contradiction",
    title: "Annoncé libre, un bail est cité",
    explanation: "Le bail se poursuivrait avec l’acheteur.",
    listingQuote: "libre de toute occupation",
    quote: "loué selon bail du 1er juin 2021",
    page: 4,
    document: {
      label: "Procès-verbal descriptif",
      url: "https://example.test/pv.pdf",
      documentType: "pv_huissier",
    },
  };

  it("lists the gaps with the sentence of the listing and the passage of the document", async () => {
    mocks.gaps.mockResolvedValue({
      access: "full",
      status: "ready",
      gaps: [
        gap,
        { ...gap, kind: "omission", title: "Ravalement voté", listingQuote: null, page: 9 },
      ],
    });
    renderWithQuery(<ListingGapsSection saleId="sale-1" enabled access="unlocked" />);

    await screen.findByText("Annoncé libre, un bail est cité");
    const text = screen.getByRole("region").textContent ?? "";
    expect(text).toContain(
      "2 écarts relevés entre l’annonce et les pièces, dont 1 où l’annonce dit autre chose",
    );
    expect(text).toContain("L’annonce : « libre de toute occupation »");
    expect(text).toContain("Absent de l’annonce");
    expect(
      screen.getByRole("link", { name: "Procès-verbal descriptif, page 9" }).getAttribute("href"),
    ).toContain("page=9");
  });

  it("says when nothing was found, without calling it a guarantee", async () => {
    mocks.gaps.mockResolvedValue({ access: "full", status: "ready", gaps: [] });
    renderWithQuery(<ListingGapsSection saleId="sale-1" enabled access="analysis" />);
    await screen.findByText(/Aucun écart relevé/);
    expect(screen.getByRole("region").textContent).toContain("ne remplace pas");
  });

  it("shows nothing while the documents are not read, or when there is nothing to compare", async () => {
    for (const status of ["pending", "unavailable"]) {
      mocks.gaps.mockResolvedValue({ access: "full", status, gaps: [] });
      const { container } = renderWithQuery(
        <ListingGapsSection saleId={`sale-${status}`} enabled access="analysis" />,
      );
      await waitFor(() => expect(mocks.gaps).toHaveBeenCalled());
      await waitFor(() => expect(container.querySelector("section")).toBeNull());
      cleanup();
      mocks.gaps.mockReset();
    }
  });

  it("says the analysis is unavailable on a 503, retries once on demand, then focuses the title", async () => {
    mocks.gaps.mockRejectedValue(
      httpError(503, "Comparaison de l’annonce et des pièces indisponible."),
    );
    renderWithQuery(<ListingGapsSection saleId="sale-2" enabled access="analysis" />);

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe(`${UNAVAILABLE} Réessayez dans quelques minutes.`);
    expect(screen.getByRole("region", { name: "Ce que l’annonce ne dit pas" })).toBeTruthy();

    // Nouvel essai en cours : il se dit, le message est retiré, le bouton reste inactif.
    let answer: (value: unknown) => void = () => undefined;
    let fail: (error: unknown) => void = () => undefined;
    mocks.gaps.mockImplementation(
      () =>
        new Promise((resolve, reject) => {
          answer = resolve;
          fail = reject;
        }),
    );
    const retry = screen.getByRole("button", { name: "Réessayer" });
    fireEvent.click(retry);
    await screen.findByText("Nouvel essai…");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(retry.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(retry);
    expect(mocks.gaps).toHaveBeenCalledTimes(2);

    // Nouvel échec : le message revient, donc il est annoncé de nouveau.
    fail(httpError(503, "Comparaison de l’annonce et des pièces indisponible."));
    expect((await screen.findByRole("alert")).textContent).toBe(
      `${UNAVAILABLE} Réessayez dans quelques minutes.`,
    );
    expect(screen.getByRole("status").textContent).toBe("");
    expect(retry.getAttribute("aria-disabled")).toBeNull();

    // Un essai qui aboutit : le focus va au titre du bloc.
    fireEvent.click(retry);
    answer({ access: "full", status: "ready", gaps: [] });
    await screen.findByText(/Aucun écart relevé/);
    expect(mocks.gaps).toHaveBeenCalledTimes(3);
    expect(screen.queryByRole("alert")).toBeNull();
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("heading", { name: "Ce que l’annonce ne dit pas" }),
      ),
    );
  });

  it("says the analysis is unavailable when the answer never came (network, delay)", async () => {
    mocks.gaps.mockRejectedValue(
      new Error("Connexion impossible. Vérifiez votre réseau puis réessayez."),
    );
    renderWithQuery(<ListingGapsSection saleId="sale-3" enabled access="analysis" />);
    expect((await screen.findByRole("alert")).textContent).toBe(UNAVAILABLE);
    expect(screen.getByRole("button", { name: "Réessayer" })).toBeTruthy();
  });

  it("gives the server's message on the daily cap, without a retry button", async () => {
    mocks.gaps.mockRejectedValue(httpError(429, "Limite quotidienne atteinte, réessayez demain."));
    renderWithQuery(<ListingGapsSection saleId="sale-4" enabled access="analysis" />);
    await screen.findByText("Limite quotidienne atteinte, réessayez demain.");
    expect(screen.queryByRole("button", { name: "Réessayer" })).toBeNull();
    expect(screen.queryByText(UNAVAILABLE)).toBeNull();
  });

  it("shows nothing on a missing session, a missing right, an unknown sale or a server bug", async () => {
    for (const status of [401, 403, 404, 500]) {
      mocks.gaps.mockRejectedValue(httpError(status, "Refus."));
      const { container } = renderWithQuery(
        <ListingGapsSection saleId={`sale-${status}`} enabled access="analysis" />,
      );
      await waitFor(() => expect(mocks.gaps).toHaveBeenCalled());
      await waitFor(() => expect(container.querySelector("section")).toBeNull());
      cleanup();
      mocks.gaps.mockReset();
    }
  });

  it("does not call again on its own after a failure: tab focus, reconnection, remount", async () => {
    mocks.gaps.mockRejectedValue(
      httpError(503, "Comparaison de l’annonce et des pièces indisponible."),
    );
    const client = new QueryClient();
    const mount = () =>
      render(
        <QueryClientProvider client={client}>
          <ListingGapsSection saleId="sale-5" enabled access="analysis" />
        </QueryClientProvider>,
      );
    const view = mount();
    await screen.findByRole("alert");
    for (let turn = 0; turn < 3; turn += 1) {
      await act(async () => {
        focusManager.setFocused(false);
        focusManager.setFocused(true);
        onlineManager.setOnline(false);
        onlineManager.setOnline(true);
      });
    }
    view.unmount();
    mount();
    await screen.findByRole("alert");
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(mocks.gaps).toHaveBeenCalledTimes(1);
    focusManager.setFocused(undefined);
  });

  it("tells a free account the block is closed, in one line", async () => {
    mocks.gaps.mockResolvedValue({ access: "teaser" });
    renderWithQuery(<ListingGapsSection saleId="sale-1" enabled />);
    await screen.findByText("Fermé pour cette vente.");
    const region = screen.getByRole("region", { name: "Ce que l’annonce ne dit pas" });
    expect(region.textContent).toBe("Ce que l’annonce ne dit pasFermé pour cette vente.");
    expect(screen.queryByRole("link", { name: /offre Analyse/ })).toBeNull();
  });
});

describe("AudienceOutlookSection", () => {
  const full = {
    access: "full",
    firstSeenAt: "2026-10-01T10:00:00Z",
    signals: [],
    sourcesOnline: 2,
    fees: { published: null, pendingNote: null, unread: false, observed: null },
  };

  it("shows the signals, the rules of the seizure and the published fees", async () => {
    mocks.outlook.mockResolvedValue({
      ...full,
      signals: [
        {
          kind: "date_moved",
          title: "Date d’audience modifiée 2 fois depuis la première publication",
          detail: "Dernier changement relevé le 12 novembre 2026.",
        },
      ],
      fees: { published: 8405, pendingNote: null, unread: false, observed: null },
    });
    renderWithQuery(
      <AudienceOutlookSection
        saleId="sale-1"
        enabled
        legalFramework="judicial_seizure"
        access="unlocked"
      />,
    );

    const outlook = await screen.findByRole("region", {
      name: "La vente aura-t-elle vraiment lieu ?",
    });
    expect(outlook.textContent).toContain("Date d’audience modifiée 2 fois");
    expect(outlook.textContent).toContain("force majeure");
    expect(outlook.textContent).toContain("nous ne donnons pas de probabilité");
    expect(outlook.textContent).not.toMatch(/\d\s?%/);
    const fees = screen.getByRole("region", { name: "Les frais préalables" });
    expect(fees.textContent).toMatch(/Montant publié pour cette vente8\s405\s€/);
    expect(fees.textContent).toContain("R. 322-58");
  });

  it("says that nothing was observed, without promising the sale", async () => {
    mocks.outlook.mockResolvedValue(full);
    renderWithQuery(
      <AudienceOutlookSection
        saleId="sale-1"
        enabled
        legalFramework="judicial_partition"
        access="analysis"
      />,
    );
    const outlook = await screen.findByRole("region", {
      name: "La vente aura-t-elle vraiment lieu ?",
    });
    expect(outlook.textContent).toContain("Aucun signal relevé");
    expect(outlook.textContent).toContain("1er octobre 2026");
    expect(outlook.textContent).toContain("reste en ligne sur les 2 sources vérifiées");
    expect(outlook.textContent).toContain("Cela ne garantit pas la tenue de la vente");
    expect(outlook.textContent).toContain("licitation");
    expect(outlook.textContent).not.toContain("force majeure");
  });

  it("gives the observed range with its sample when the amount is not published", async () => {
    mocks.outlook.mockResolvedValue({
      ...full,
      fees: {
        published: null,
        pendingNote: "Ces frais seront connus une semaine avant la vente",
        unread: false,
        observed: {
          count: 12,
          low: 5286,
          median: 8405,
          high: 10460,
          min: 3945,
          max: 13169,
          scope: "national",
        },
      },
    });
    renderWithQuery(
      <AudienceOutlookSection
        saleId="sale-1"
        enabled
        legalFramework="judicial_seizure"
        access="analysis"
      />,
    );
    const fees = await screen.findByRole("region", { name: "Les frais préalables" });
    expect(fees.textContent).toContain("« Ces frais seront connus une semaine avant la vente »");
    expect(fees.textContent).toMatch(/5\s286\s€ à 10\s460\s€/);
    expect(fees.textContent).toContain("sur 12 ventes");
    expect(fees.textContent).toContain("tous tribunaux confondus");
    expect(fees.textContent).toContain("pas une estimation");
  });

  it("does not say the listing is still online when no source was read in full", async () => {
    mocks.outlook.mockResolvedValue({ ...full, sourcesOnline: 0 });
    renderWithQuery(
      <AudienceOutlookSection
        saleId="sale-1"
        enabled
        legalFramework="judicial_seizure"
        access="analysis"
      />,
    );
    const outlook = await screen.findByRole("region", {
      name: "La vente aura-t-elle vraiment lieu ?",
    });
    expect(outlook.textContent).toContain("Aucun signal relevé");
    expect(outlook.textContent).not.toContain("reste en ligne");
  });

  it("says a published amount could not be read, instead of calling it unpublished", async () => {
    mocks.outlook.mockResolvedValue({
      ...full,
      fees: { published: null, pendingNote: null, unread: true, observed: null },
    });
    renderWithQuery(
      <AudienceOutlookSection
        saleId="sale-1"
        enabled
        legalFramework="judicial_seizure"
        access="analysis"
      />,
    );
    const fees = await screen.findByRole("region", { name: "Les frais préalables" });
    expect(fees.textContent).toContain("n’a pas su isoler");
    expect(fees.textContent).not.toContain("pas encore publié");
  });

  it("gives no figure when too few amounts were published", async () => {
    mocks.outlook.mockResolvedValue(full);
    renderWithQuery(
      <AudienceOutlookSection
        saleId="sale-1"
        enabled
        legalFramework="judicial_seizure"
        access="analysis"
      />,
    );
    const fees = await screen.findByRole("region", { name: "Les frais préalables" });
    expect(fees.textContent).toContain("Trop peu de montants publiés");
    expect(fees.textContent).not.toContain("€");
  });

  it("tells a free account the block is closed, without the number of signals", async () => {
    mocks.outlook.mockResolvedValue({ access: "teaser", signalCount: 2, feesPublished: false });
    renderWithQuery(
      <AudienceOutlookSection saleId="sale-1" enabled legalFramework="judicial_seizure" />,
    );
    const outlook = await screen.findByRole("region", {
      name: "La vente aura-t-elle vraiment lieu ?",
    });
    expect(outlook.textContent).toBe("La vente aura-t-elle vraiment lieu ?Fermé pour cette vente.");
    expect(outlook.textContent).not.toMatch(/\d|signa/);
    expect(screen.queryByRole("region", { name: "Les frais préalables" })).toBeNull();
    expect(screen.queryByRole("link", { name: /offre Analyse/ })).toBeNull();
  });
});

describe("ReleaseCalendarSection", () => {
  it("shows nothing for a vacant property", () => {
    const { container } = render(
      <ReleaseCalendarSection
        occupancyStatus="vacant"
        saleDate="2027-01-14"
        seizure
        access="analysis"
      />,
    );
    expect(container.innerHTML).toBe("");
  });

  it("gives the earliest dates and prices the wait with the amount typed by the account", () => {
    render(
      <ReleaseCalendarSection
        occupancyStatus="owner_occupied"
        saleDate="2027-01-14T08:30:00Z"
        seizure
        access="unlocked"
      />,
    );
    const section = screen.getByRole("region", { name: "Le calendrier de libération" });
    expect(section.textContent).toContain("24 mai 2027");
    expect(section.textContent).toContain("5 mois après l’audience");
    expect(section.textContent).toContain(
      "réponse du préfet attendue au plus tard le24 juillet 2027",
    );
    expect(section.textContent).toContain("Date indicative, au plus tard le 24 mars 2027");
    expect(section.textContent).toContain(
      "Date indicative, hors report éventuel : le 24 janvier 2027",
    );
    expect(section.textContent).not.toMatch(/au plus tôt le 24 mars/i);
    expect(section.textContent).toContain("Aucune de ces dates n’est une date de libération");
    expect(section.textContent).not.toContain("2028");
    expect(section.textContent).toContain("trêve hivernale");
    expect(section.textContent).not.toMatch(/\d\s€/);

    const cost = screen.getByLabelText(/Votre coût mensuel/);
    // Champ visible du design system (bordure, fond, hauteur, focus) : `Input`, classe `form-input`.
    expect(cost.className).toContain("form-input");
    fireEvent.change(cost, { target: { value: "900" } });
    expect(section.textContent).toMatch(/5 mois après l’audience · 4\s500\s€/);
  });

  it("presents the calendar as our reading of the texts, without a review date", () => {
    render(
      <ReleaseCalendarSection
        occupancyStatus="owner_occupied"
        saleDate="2027-01-14"
        seizure
        access="unlocked"
      />,
    );
    const section = screen.getByRole("region", { name: "Le calendrier de libération" });
    expect(section.textContent).not.toContain("textes en vigueur au");
    expect(section.textContent).toContain(
      "Calcul indicatif à partir de la date d’audience et de l’occupation annoncée, d’après notre lecture des textes, à confirmer avec votre avocat, pour un prix payé à l’échéance.",
    );
    expect(section.textContent).toContain(
      "Information générale : seul un avocat peut vous conseiller.",
    );
    expect(section.textContent).not.toContain("pas un conseil juridique");
  });

  it("explains a rented property without any date", () => {
    render(
      <ReleaseCalendarSection occupancyStatus="rented" saleDate={null} seizure access="analysis" />,
    );
    const section = screen.getByRole("region", { name: "Le calendrier de libération" });
    expect(section.textContent).toContain("en principe, le bail se poursuit avec vous");
    expect(section.textContent).not.toMatch(/Au plus t[ôa][tr]d? le/);
    expect(screen.queryByLabelText(/Votre coût mensuel/)).toBeNull();
  });

  it("gives the steps without any date when the sale is not a seizure", () => {
    render(
      <ReleaseCalendarSection
        occupancyStatus="owner_occupied"
        saleDate="2027-01-14"
        seizure={false}
        access="analysis"
      />,
    );
    const section = screen.getByRole("region", { name: "Le calendrier de libération" });
    expect(section.textContent).toContain("ne vaut pas titre d’expulsion");
    expect(section.textContent).not.toMatch(/(Le|Au plus tôt le|Au plus tard le) \d/i);
    expect(section.textContent).not.toContain("2027");
    expect(screen.queryByLabelText(/Votre coût mensuel/)).toBeNull();
  });

  it("only says to a free account that the block is closed", () => {
    render(
      <ReleaseCalendarSection
        occupancyStatus="owner_occupied"
        saleDate="2027-01-14"
        seizure
        access="discovery"
      />,
    );
    const section = screen.getByRole("region", { name: "Le calendrier de libération" });
    expect(section.textContent).not.toContain("2027");
    expect(section.textContent).toBe("Le calendrier de libérationFermé pour cette vente.");
    expect(screen.queryByRole("link", { name: /offre Analyse/ })).toBeNull();
  });
});

describe("Règles de la loi sur téléphone", () => {
  const PHONE = "screen and (max-width: 767px)";

  /** Un téléphone : la requête du repli est vérifiée, les autres non. */
  function onPhone() {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query === PHONE,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }));
  }
  afterEach(() => {
    vi.unstubAllGlobals();
    window.location.hash = "";
  });

  const calendar = () =>
    render(
      <ReleaseCalendarSection
        occupancyStatus="owner_occupied"
        saleDate="2027-01-14"
        seizure
        access="unlocked"
      />,
    );
  async function outlook(legalFramework: "judicial_seizure" | "insolvency") {
    mocks.outlook.mockResolvedValue({
      access: "full",
      firstSeenAt: null,
      signals: [],
      sourcesOnline: 1,
      fees: { published: 6480, pendingNote: null, unread: false, observed: null },
    });
    renderWithQuery(
      <AudienceOutlookSection
        saleId="sale-1"
        enabled
        legalFramework={legalFramework}
        access="analysis"
      />,
    );
    await screen.findByRole("region", { name: "Les frais préalables" });
  }

  const folds = () => [...document.querySelectorAll("details")];
  /** Ce qui se lit sans rien ouvrir : tout, sauf le contenu des blocs repliés (hors leur titre). */
  function readWithoutOpening() {
    const page = document.body.cloneNode(true) as HTMLElement;
    for (const hidden of page.querySelectorAll("details:not([open]) > :not(summary)")) {
      hidden.remove();
    }
    return page.textContent ?? "";
  }

  it("replie le texte de loi des étapes, jamais leurs dates ni les avertissements", () => {
    onPhone();
    calendar();
    const visible = readWithoutOpening();
    // Repliée, mais dans la page : la recherche du navigateur et les lecteurs d'écran l'atteignent.
    const rule = "Un commissaire de justice signifie le jugement";
    expect(visible).not.toContain(rule);
    expect(document.body.textContent).toContain(rule);

    for (const kept of [
      "Commandement de quitter les lieux, puis deux mois",
      "Date indicative, hors report éventuel : le 24 janvier 2027",
      "Date indicative, au plus tard le 24 mars 2027",
      "Au plus tôt le 24 mai 2027",
      "24 juillet 2027",
      "ce report n’est pas calculé ici",
      "Passé ce délai, le prix porte intérêts",
      "aucune date de libération ne peut alors être calculée",
      "Le juge peut accorder à l’occupant des délais",
      "Aucune de ces dates n’est une date de libération",
      "Calcul indicatif",
    ]) {
      expect(visible).toContain(kept);
    }
  });

  it("garde lisible l'effet de la trêve hivernale sur les dates de la vente", () => {
    onPhone();
    render(
      <ReleaseCalendarSection
        occupancyStatus="owner_occupied"
        saleDate="2026-09-10"
        seizure
        access="unlocked"
      />,
    );
    expect(readWithoutOpening()).toContain("la date précédente tombe dans la trêve");
  });

  it("replie les règles générales de report et de frais, pas l'échéance de paiement", async () => {
    onPhone();
    await outlook("judicial_seizure");
    const visible = readWithoutOpening();
    expect(visible).not.toContain("force majeure");
    expect(visible).toContain("D’autres événements peuvent aussi arrêter la vente");
    expect(visible).toContain("dans les deux mois de l’adjudication définitive");
    expect(visible).toContain("Passé ce délai, le prix porte intérêts");
    expect(visible).toContain("Seul l’avocat poursuivant ou le greffe confirme");
    expect(visible).toMatch(/6\s480\s€/);
  });

  it("ne replie pas ce qu'il faut demander à l'avocat pour cette vente", async () => {
    onPhone();
    await outlook("insolvency");
    expect(readWithoutOpening()).toContain(
      "Demandez à l’avocat poursuivant ce qui peut encore modifier la date.",
    );
  });

  it("ne replie rien sur ordinateur", async () => {
    calendar();
    await outlook("judicial_seizure");
    expect(folds()).toEqual([]);
  });

  it("ouvre tout pour l'impression, puis rend la page comme elle était", () => {
    onPhone();
    calendar();
    const [first, second] = folds();
    first.open = true;
    fireEvent(window, new Event("beforeprint"));
    expect(folds().every((fold) => fold.open)).toBe(true);
    fireEvent(window, new Event("afterprint"));
    expect(first.open).toBe(true);
    expect(second.open).toBe(false);
  });

  it("ouvre le bloc replié que vise une ancre", () => {
    onPhone();
    calendar();
    const fold = folds()[1];
    // « rapport » : une ancre connue de la fiche, posée ici dans un bloc replié.
    fold.querySelector("p")!.id = "rapport";
    window.location.hash = "#rapport";
    revealAnchor("rapport", "calculation");
    expect(fold.open).toBe(true);
  });
});
