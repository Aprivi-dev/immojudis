// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EXAMPLE_SALE } from "@/lib/example-sale";
import type { SaleUnlockStatus } from "@/lib/sale-unlocks";
import type { AuctionSale } from "@/lib/types";

const mocks = vi.hoisted(() => ({ failing: new Set<string>(), fetchDossier: vi.fn() }));

/** Les blocs chargés à la demande, remplacés par un témoin de ce qu'ils reçoivent. */
function stub(name: string) {
  return (props: Record<string, unknown>) => {
    if (mocks.failing.has(name)) throw new Error(`${name} : module introuvable`);
    return <div data-testid={name} data-props={JSON.stringify(props)} />;
  };
}
vi.mock("@/components/sale-detail/TribunalSaleSignedInBlocks", () => ({
  TribunalSaleSignedInBlocks: stub("tribunal-blocks"),
}));
vi.mock("@/components/sale-detail/LawyerQuestions", () => ({
  LawyerQuestions: stub("lawyer-questions"),
}));
vi.mock("@/components/PropertyReportActions", () => ({
  PropertyReportActions: stub("report-actions"),
}));

vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({ user: { id: "user-1" }, loading: false }),
}));
vi.mock("@/lib/client-api", () => ({
  fetchFavoriteDossier: mocks.fetchDossier,
  saveFavoriteDossier: vi.fn(),
}));
vi.mock("@/hooks/use-analysis-checkout-open", () => ({ useAnalysisCheckoutOpen: () => false }));

import { emptyFavoriteDossier } from "@/lib/favorite-dossier-shared";
import { SaleDetailStepsSection } from "./SaleDetailStepsSection";

afterEach(() => {
  cleanup();
  mocks.failing.clear();
  mocks.fetchDossier.mockReset();
  vi.restoreAllMocks();
});

/** L'état du déblocage lu par la fiche d'un compte Découverte. */
const unlockStatus = (unlocked: boolean): SaleUnlockStatus => ({
  saleId: EXAMPLE_SALE.id,
  unlocked,
  unlockable: true,
  analysisAccess: false,
  limit: 1,
  used: unlocked ? 1 : 0,
  remaining: unlocked ? 0 : 1,
});

/** Une vente au tribunal encore à venir, lue par un compte connecté. */
const UPCOMING_SALE: AuctionSale = {
  ...EXAMPLE_SALE,
  status: "upcoming",
  sale_date: "2099-03-15T09:30:00+01:00",
} as AuctionSale;

/** « Ma liste pour la visite », un bloc replié des démarches. */
const visitList = () =>
  screen.getByRole("heading", { name: "Ma liste pour la visite" }).closest("details")!;
/** « Les conditions de la vente », le dernier bloc replié : la section est rendue jusqu'au bout. */
const conditions = () => screen.getByRole("heading", { name: "Les conditions de la vente" });

function renderSection(overrides: Partial<ComponentProps<typeof SaleDetailStepsSection>> = {}) {
  const props: ComponentProps<typeof SaleDetailStepsSection> = {
    saleId: UPCOMING_SALE.id,
    displaySale: UPCOMING_SALE,
    access: "unlocked",
    unlockStatus: unlockStatus(true),
    fullData: true,
    publicDemo: false,
    userId: "user-1",
    isTribunalSale: true,
    dateBlocked: false,
    aiReviewProjections: null,
    aiReviewStatus: "ready",
    ceiling: { href: "#calculation", term: "enchère plafond" },
    fileCard: null,
    reportAvailable: true,
    surfaceEnteredByUser: false,
    reportSimulation: undefined,
    worksBreakdown: undefined,
    onWorksPostAdd: () => undefined,
    ...overrides,
  };
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <SaleDetailStepsSection {...props} />
    </QueryClientProvider>,
  );
}

describe("SaleDetailStepsSection : liste des étapes", () => {
  it.each(["discovery", "unlocked", "analysis"] as const)(
    "accès %s : la section s'ouvre par une seule liste, avant les rendez-vous de la vente",
    (access) => {
      const { container } = renderSection({ access });
      const list = screen.getByRole("region", { name: "Préparer mon audience" });
      expect(list.contains(screen.getAllByRole("heading", { level: 3 })[0])).toBe(true);
      expect(
        list.compareDocumentPosition(container.querySelector("#rendez-vous")!) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      expect(screen.queryByText("Vos prochaines étapes")).toBeNull();
      expect(screen.queryByText("Le déroulé de la vente")).toBeNull();
      expect(screen.queryByText("Première vente aux enchères ?")).toBeNull();
      expect(
        screen.getByRole("link", { name: "Fixer votre enchère plafond" }).getAttribute("href"),
      ).toBe("#calculation");
    },
  );

  // Règle produit : la liste est vue de quiconque voit la fiche complète (compte connecté, annonce
  // exemple). Sans session, la vraie fiche est l'aperçu public (`SalePublicPreview`), sans la liste.
  it.each([
    [
      "sans identifiant de compte ni accès complet (la section ne lit pas le compte)",
      { userId: undefined, fullData: false, access: "discovery" },
    ],
    ["compte connecté, vente fermée", { fullData: false, access: "discovery" }],
    ["compte connecté, vente débloquée", {}],
    ["démonstration publique", { publicDemo: true, userId: undefined }],
  ] as const)(
    "%s : « Ma liste pour la visite » suit les rendez-vous de la vente",
    (_, overrides) => {
      const { container } = renderSection(overrides);
      const checklist = visitList();
      expect(
        container.querySelector("#rendez-vous")!.compareDocumentPosition(checklist) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      expect(
        screen.getByRole("link", { name: "Ma liste pour la visite" }).getAttribute("href"),
      ).toBe("#liste-visite");
    },
  );

  it("le détail des travaux n'est lié que s'il existe (données ouvertes)", () => {
    const works = () => screen.queryByRole("link", { name: /Reporter vos montants/ });
    const open = renderSection();
    expect(works()?.getAttribute("href")).toBe("#works");
    open.unmount();

    renderSection({ fullData: false, access: "discovery" });
    expect(works()).toBeNull();
    expect(screen.getByText("Reporter vos montants dans « Détail de vos travaux ».")).toBeTruthy();
  });

  it("type de bien en cours de relecture : la liste garde les constats d'un bien bâti", () => {
    const land = { ...UPCOMING_SALE, property_type: "land" } as AuctionSale;
    const bien = () =>
      screen.getByText("Sur place : le bien").closest("details")!.querySelectorAll("li").length;
    const reviewed = renderSection({ displaySale: land });
    expect(bien()).toBe(1);
    reviewed.unmount();

    renderSection({
      displaySale: land,
      aiReviewProjections: [
        {
          auction_sale_id: UPCOMING_SALE.id,
          field_key: "property.property_type",
          review_state: "unresolved",
          citation_status: "unverified",
          is_publishable: false,
          source_name: null,
          source_url: null,
        },
      ],
    });
    expect(bien()).toBe(10);
  });

  it("vente passée : aucune liste d'étapes", () => {
    renderSection({
      displaySale: { ...UPCOMING_SALE, sale_date: "2020-01-14T08:30:00Z" } as AuctionSale,
    });
    expect(conditions()).toBeTruthy();
    expect(document.getElementById("sale-timeline")).toBeNull();
    expect(document.getElementById("liste-visite")).toBeNull();
    expect(screen.queryByText("Préparer mon audience")).toBeNull();
    expect(screen.queryByText("Vos prochaines étapes")).toBeNull();
  });
});

async function tribunalBlocksProps() {
  const blocks = await screen.findByTestId("tribunal-blocks");
  return JSON.parse(blocks.getAttribute("data-props") ?? "{}") as Record<string, unknown>;
}

describe("SaleDetailStepsSection : blocs des comptes connectés", () => {
  it("vente au tribunal à venir, compte connecté : les blocs reçoivent la vente", async () => {
    renderSection();
    expect(await tribunalBlocksProps()).toEqual({
      saleId: UPCOMING_SALE.id,
      occupancyStatus: UPCOMING_SALE.occupancy_status,
      saleDate: UPCOMING_SALE.sale_date,
      legalFramework: "judicial_seizure",
      access: "unlocked",
      userId: "user-1",
    });
  });

  it("date de la vente masquée par la relecture : les blocs ne la reçoivent pas", async () => {
    renderSection({ dateBlocked: true });
    expect((await tribunalBlocksProps()).saleDate).toBeNull();
  });

  it.each([
    ["sans compte connecté", { userId: undefined }],
    ["en démonstration publique", { publicDemo: true }],
    ["hors tribunal", { isTribunalSale: false }],
    [
      "vente passée",
      { displaySale: { ...UPCOMING_SALE, sale_date: "2020-01-14T08:30:00Z" } as AuctionSale },
    ],
  ] as const)("%s : aucun bloc n'est chargé", async (_, overrides) => {
    renderSection(overrides);
    // La section est rendue ; les questions pour l'avocat (mêmes conditions) n'y sont pas non plus.
    expect(conditions()).toBeTruthy();
    await screen.findByTestId("report-actions");
    expect(screen.queryByTestId("tribunal-blocks")).toBeNull();
    expect(screen.queryByTestId("lawyer-questions")).toBeNull();
  });

  it.each([
    [
      "tribunal-blocks",
      "Les blocs « Le calendrier de libération », « La vente aura-t-elle vraiment lieu ? » et « Les frais préalables » n’ont pas pu être chargés.",
    ],
    ["lawyer-questions", "Le bloc « Mes questions pour l’avocat » n’a pas pu être chargé."],
    ["report-actions", "Le bloc « Conserver votre analyse » n’a pas pu être chargé."],
  ])(
    "%s qui ne se charge pas : une ligne qui le nomme à sa place, le reste de la fiche demeure",
    async (failing, message) => {
      // React signale l'erreur rattrapée dans la console.
      vi.spyOn(console, "error").mockImplementation(() => undefined);
      mocks.failing.add(failing);
      renderSection();

      const line = await screen.findByText(message);
      expect(line.closest("[role=status]")).toBeTruthy();
      // Les régions de « Ma liste pour la visite » (retour de « Ajouter au détail des travaux »)
      // restent vides : la ligne du bloc en échec est le seul retour affiché.
      const statuses = screen.getAllByRole("status");
      expect(statuses.map((node) => node.textContent).filter(Boolean)).toEqual([message]);
      // Un seul bouton pour recharger la page, celui du bloc en échec.
      expect(screen.getAllByRole("button", { name: "Recharger la page" })).toHaveLength(1);
      expect(screen.getByRole("heading", { name: "Préparer mon audience" })).toBeTruthy();
      expect(conditions()).toBeTruthy();
      for (const other of ["tribunal-blocks", "lawyer-questions", "report-actions"]) {
        if (other !== failing) expect(await screen.findByTestId(other)).toBeTruthy();
      }
    },
  );
});

describe("SaleDetailStepsSection : réponses « Vu » / « Pas pu voir »", () => {
  const SURFACES = /^Nombre de pièces et surfaces/;
  const followed = {
    dossier: {
      ...emptyFavoriteDossier(UPCOMING_SALE.id),
      followed: true,
      preparationSteps: { visite: false, pieces: false, avocat: false, garantie: false },
      visitChecks: {},
    },
  };

  it.each(["analysis", "unlocked"] as const)(
    "compte connecté, accès %s, vente suivie : les boutons de réponse",
    async (access) => {
      mocks.fetchDossier.mockResolvedValue(followed);
      renderSection({ access, fileCard: <div id="mon-dossier" /> });
      expect(await screen.findByRole("group", { name: SURFACES })).toBeTruthy();
    },
  );

  it("compte connecté sans le droit (accès discovery) : aucun bouton de réponse", async () => {
    mocks.fetchDossier.mockResolvedValue(followed);
    renderSection({
      access: "discovery",
      unlockStatus: unlockStatus(false),
      fullData: false,
      fileCard: <div id="mon-dossier" />,
    });
    await waitFor(() => expect(mocks.fetchDossier).toHaveBeenCalled());
    await screen.findAllByRole("checkbox");
    expect(screen.queryByRole("group", { name: SURFACES })).toBeNull();
    expect(screen.queryByRole("button", { name: "Vu" })).toBeNull();
  });

  // Fiche gratuite affichée faute d'avoir pu lire l'état du déblocage (`unlockStatus` absent), ou juste
  // après le déblocage, avant la fiche débloquée : un compte qui a débloqué la vente ne se voit pas
  // retirer ses réponses, ni proposer de les effacer ou d'acheter l'offre.
  it.each([
    ["état du déblocage en erreur", null],
    ["vente débloquée, fiche gratuite encore affichée", unlockStatus(true)],
  ])("%s : les réponses en lecture seule, sans « Effacer » ni invitation", async (_, status) => {
    mocks.fetchDossier.mockResolvedValue({
      dossier: { ...followed.dossier, visitChecks: { surfaces: "vu" } },
    });
    renderSection({
      access: "discovery",
      unlockStatus: status,
      fullData: false,
      fileCard: <div id="mon-dossier" />,
    });
    expect(await screen.findByText("Votre réponse :")).toBeTruthy();
    expect(screen.queryByRole("group", { name: SURFACES })).toBeNull();
    expect(screen.queryByRole("button", { name: "Effacer mes réponses" })).toBeNull();
    expect(screen.queryByText(/il faut l’offre Analyse/)).toBeNull();
    expect(screen.queryByText(/L’offre Analyse permet/)).toBeNull();
  });

  // La fiche ne passe « Mon dossier » qu'à un compte connecté hors démonstration : sans lui, ni
  // bouton ni lecture du dossier, même en accès `analysis` (celui d'un visiteur).
  it("sans « Mon dossier » (visiteur, démonstration), accès analysis : aucun bouton, rien n'est lu", () => {
    renderSection({ access: "analysis", fileCard: null, userId: undefined });
    expect(visitList()).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Vu" })).toBeNull();
    expect(mocks.fetchDossier).not.toHaveBeenCalled();
  });
});
