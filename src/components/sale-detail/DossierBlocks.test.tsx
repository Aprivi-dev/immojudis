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

/** Un bloc replié de la fiche, par son titre. */
const fold = (name: string) => screen.getByRole("heading", { name }).closest("details")!;
const findFold = async (name: string) =>
  (await screen.findByRole("heading", { name })).closest("details")!;
/** Ce qui se lit sans ouvrir le bloc : son titre et sa conclusion. */
const closedLine = (block: HTMLElement) => block.querySelector("summary")?.textContent;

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

  it("draws the waiting dots only while the documents are being read", async () => {
    mocks.availability.mockResolvedValue({ access: "full", available: true, documentCount: 1 });
    let reply = (_answer: unknown) => {};
    mocks.ask.mockReturnValue(new Promise((resolve) => (reply = resolve)));
    const { container } = renderWithQuery(
      <DossierQuestionSection saleId="sale-1" enabled access="analysis" />,
    );
    const dots = () => container.querySelector('[aria-hidden="true"]');

    fireEvent.change(await screen.findByLabelText("Votre question"), {
      target: { value: "Le bien est-il loué ?" },
    });
    expect(dots()).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Poser la question" }));

    expect((await screen.findByRole("status")).textContent).toContain("jusqu’à une minute");
    expect(dots()).not.toBeNull();

    reply({ status: "answered", answer: "Oui, il est loué.", partial: false, citations: [] });
    await screen.findByText("Oui, il est loué.");
    expect(dots()).toBeNull();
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

    const outlook = await findFold("La vente aura-t-elle vraiment lieu ?");
    expect(outlook.textContent).toContain("Date d’audience modifiée 2 fois");
    expect(outlook.textContent).toContain("force majeure");
    expect(outlook.textContent).toContain("nous ne donnons pas de probabilité");
    expect(outlook.textContent).not.toMatch(/\d\s?%/);
    const fees = fold("Les frais préalables");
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
    const outlook = await findFold("La vente aura-t-elle vraiment lieu ?");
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
    const fees = await findFold("Les frais préalables");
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
    const outlook = await findFold("La vente aura-t-elle vraiment lieu ?");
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
    const fees = await findFold("Les frais préalables");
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
    const fees = await findFold("Les frais préalables");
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
    expect(screen.queryByText("Les frais préalables")).toBeNull();
    expect(document.querySelector("details")).toBeNull();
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
    const section = fold("Le calendrier de libération");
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
    const section = fold("Le calendrier de libération");
    expect(section.textContent).not.toContain("textes en vigueur au");
    expect(section.textContent).toContain(
      "Calcul indicatif à partir de la date d’audience et de l’occupation annoncée, d’après notre lecture des textes, à confirmer avec votre avocat, pour un prix payé à l’échéance.",
    );
    expect(section.textContent).toContain(
      "Information générale : seuls un avocat ou un notaire peuvent vous conseiller.",
    );
    expect(section.textContent).not.toContain("pas un conseil juridique");
  });

  it("explains a rented property without any date", () => {
    render(
      <ReleaseCalendarSection occupancyStatus="rented" saleDate={null} seizure access="analysis" />,
    );
    const section = fold("Le calendrier de libération");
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
    const section = fold("Le calendrier de libération");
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

describe("Blocs de l'audience, repliés", () => {
  type Framework = "judicial_seizure" | "judicial_partition" | "insolvency" | null;
  const FEES = { published: 6480, pendingNote: null, unread: false, observed: null };
  async function outlook(legalFramework: Framework, answer: Record<string, unknown> = {}) {
    mocks.outlook.mockResolvedValue({
      access: "full",
      firstSeenAt: null,
      signals: [],
      sourcesOnline: 1,
      fees: FEES,
      ...answer,
    });
    renderWithQuery(
      <AudienceOutlookSection
        saleId="sale-1"
        enabled
        legalFramework={legalFramework}
        access="analysis"
      />,
    );
    return {
      hold: await findFold("La vente aura-t-elle vraiment lieu ?"),
      fees: fold("Les frais préalables"),
    };
  }

  // Un bloc replié dit sa conclusion : le lecteur qui ne l'ouvre pas ne manque ni un signal, ni un coût,
  // ni une date.
  it("la tenue de la vente : les signaux relevés, ou leur absence sans rien promettre", async () => {
    const signal = (kind: string, title: string) => ({
      kind,
      title,
      detail: "Relevé en novembre.",
    });
    const withSignals = await outlook("judicial_seizure", {
      signals: [
        signal("postponed", "Vente annoncée comme reportée"),
        signal("date_moved", "Date d’audience modifiée 2 fois"),
      ],
    });
    expect(withSignals.hold.open).toBe(false);
    expect(closedLine(withSignals.hold)).toContain(
      "Vente annoncée comme reportée · Date d’audience modifiée 2 fois",
    );
    cleanup();

    const calm = await outlook("judicial_seizure");
    expect(closedLine(calm.hold)).toContain("Aucun signal relevé, sans garantie");
  });

  it("les frais préalables : le montant, la fourchette observée ou son absence", async () => {
    const published = await outlook("judicial_seizure");
    expect(published.fees.open).toBe(false);
    expect(closedLine(published.fees)).toMatch(/6\s480\s€, à faire confirmer avant l’audience/);
    cleanup();

    const observed = await outlook("judicial_seizure", {
      fees: {
        ...FEES,
        published: null,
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
    expect(closedLine(observed.fees)).toMatch(/Pas encore publiés ; 5\s286\s€ à 10\s460\s€/);
    cleanup();

    const unknown = await outlook("judicial_seizure", { fees: { ...FEES, published: null } });
    expect(closedLine(unknown.fees)).toContain("Montant pas encore publié");
  });

  it.each([
    [
      "occupé, saisie",
      "owner_occupied",
      true,
      "Première date possible d’une expulsion forcée : 24 mai 2027",
    ],
    ["occupé, hors saisie", "owner_occupied", false, "Aucune date calculable"],
    ["occupé sans droit ni titre", "squatted", true, "Aucune date calculable"],
    // Un acheteur qui n'ouvre pas le bloc doit savoir que le locataire reste.
    ["loué", "rented", true, "le bail se poursuit avec vous"],
  ])("le calendrier de libération : sa conclusion (%s)", (_, occupancyStatus, seizure, line) => {
    render(
      <ReleaseCalendarSection
        occupancyStatus={occupancyStatus}
        saleDate="2027-01-14"
        seizure={seizure}
        access="unlocked"
      />,
    );
    const calendar = fold("Le calendrier de libération");
    expect(calendar.open).toBe(false);
    expect(closedLine(calendar)).toContain(line);
  });

  // Les textes de loi restent entiers dans la page : un geste les ouvre, et l'impression les sort
  // (`sale-detail-container-layout.test.ts`).
  it.each<[Framework, string[]]>([
    [
      "judicial_seizure",
      [
        "force majeure",
        "le juge peut reporter la vente à la demande du créancier poursuivant",
        "D’autres événements peuvent aussi arrêter la vente",
        "Si personne ne la demande, le juge constate la caducité de la saisie et la vente n’a pas lieu.",
        "le créancier poursuivant est déclaré adjudicataire au montant de la mise à prix",
        "les droits de mutation et les honoraires de votre avocat s’y ajoutent",
        "dans les deux mois de l’adjudication définitive. Passé ce délai",
      ],
    ],
    [
      "judicial_partition",
      [
        "Un accord de tous les copartageants avant l’audience peut donc mettre fin à la vente.",
        "il peut être adjugé à titre provisoire",
        "les droits de mutation et les honoraires de votre avocat s’y ajoutent",
        "Le cahier des conditions de vente dit comment et quand ils se paient",
      ],
    ],
    ["insolvency", ["Demandez à l’avocat poursuivant ce qui peut encore modifier la date."]],
    [null, ["les causes de report ne sont pas les mêmes. Demandez-le à l’avocat poursuivant."]],
  ])("gardent entiers les délais, les coûts et les risques (cadre %s)", async (framework, kept) => {
    const { hold, fees } = await outlook(framework);
    const text = `${hold.textContent} ${fees.textContent}`;
    for (const rule of kept) expect(text).toContain(rule);
  });

  it.each([
    [
      "occupé, saisie",
      "owner_occupied",
      true,
      ["Pendant dix jours après l’audience", "dans les deux mois de l’adjudication définitive"],
    ],
    [
      "occupé, hors saisie",
      "owner_occupied",
      false,
      ["dans les deux mois de l’adjudication définitive. Passé ce délai"],
    ],
    [
      "loué",
      "rented",
      true,
      ["six mois à l’avance", "Il faut une décision de justice", "bail de trois ans au moins"],
    ],
    [
      "occupé sans droit ni titre",
      "squatted",
      true,
      [
        "demande en principe une décision de justice",
        "ce n’est pas automatique",
        "24 heures, ou de",
      ],
    ],
  ])("garde tout le calendrier dans la page (%s)", (_, occupancyStatus, seizure, kept) => {
    render(
      <ReleaseCalendarSection
        occupancyStatus={occupancyStatus}
        saleDate="2027-01-14"
        seizure={seizure}
        access="unlocked"
      />,
    );
    const text = fold("Le calendrier de libération").textContent;
    for (const rule of kept) expect(text).toContain(rule);
  });
});
