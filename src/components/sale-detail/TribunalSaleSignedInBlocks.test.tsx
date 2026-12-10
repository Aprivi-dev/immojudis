// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { revealAnchor } from "./sale-detail-anchors";
import { TribunalSaleSignedInBlocks } from "./TribunalSaleSignedInBlocks";

const mocks = vi.hoisted(() => ({ outlook: vi.fn() }));
vi.mock("@/lib/client-api/dossier", () => ({ fetchAudienceOutlook: mocks.outlook }));

beforeEach(() => {
  vi.resetAllMocks();
  mocks.outlook.mockResolvedValue({
    access: "full",
    firstSeenAt: "2026-10-01T10:00:00Z",
    signals: [],
    sourcesOnline: 2,
    fees: { published: null, pendingNote: null, unread: false, observed: null },
  });
});
afterEach(cleanup);

function renderWithQuery(element: ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{element}</QueryClientProvider>);
}

// Le module chargé à la demande par la section « Démarches » : il rend les blocs qu'elle rendait.
describe("TribunalSaleSignedInBlocks", () => {
  it("une saisie : calendrier daté, puis tenue de la vente et frais préalables de cette vente", async () => {
    renderWithQuery(
      <TribunalSaleSignedInBlocks
        saleId="sale-1"
        occupancyStatus="owner_occupied"
        saleDate="2027-01-14T08:30:00Z"
        legalFramework="judicial_seizure"
        access="unlocked"
        userId="user-1"
      />,
    );
    const calendar = screen.getByRole("region", { name: "Le calendrier de libération" });
    expect(calendar.textContent).toContain("24 mai 2027");
    const outlook = await screen.findByRole("region", {
      name: "La vente aura-t-elle vraiment lieu ?",
    });
    expect(outlook.textContent).toContain("Aucun signal relevé");
    expect(screen.getByRole("region", { name: "Les frais préalables" })).toBeTruthy();
    expect(mocks.outlook).toHaveBeenCalledWith("sale-1");
    // Le calendrier précède la tenue de la vente, comme dans la section.
    expect(
      calendar.compareDocumentPosition(outlook) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("une vente qui n'est pas une saisie : les étapes du calendrier, sans aucune date", async () => {
    renderWithQuery(
      <TribunalSaleSignedInBlocks
        saleId="sale-2"
        occupancyStatus="owner_occupied"
        saleDate="2027-01-14T08:30:00Z"
        legalFramework="judicial_partition"
        access="unlocked"
        userId="user-1"
      />,
    );
    const calendar = screen.getByRole("region", { name: "Le calendrier de libération" });
    expect(calendar.textContent).toContain("aucune date ne peut être calculée");
    expect(calendar.textContent).not.toContain("2027");
    await screen.findByRole("region", { name: "La vente aura-t-elle vraiment lieu ?" });
    expect(mocks.outlook).toHaveBeenCalledWith("sale-2");
  });

  describe("ancre de l'adresse atteinte avant l'arrivée des blocs", () => {
    afterEach(() => {
      // Un geste du lecteur libère l'ancre laissée en attente par le test.
      fireEvent.pointerDown(window);
      window.history.replaceState(null, "", "/");
      vi.unstubAllGlobals();
    });

    /**
     * La page et ses ancres d'abord, et la fiche arrivée sur l'ancre de l'adresse
     * (`revealAnchor`) ; les blocs arrivent ensuite, entre la frise et « Mon dossier ». La place de
     * « Mon dossier » dans la page suit ce qui est réellement affiché au-dessus de lui (jsdom ne
     * calcule aucune mise en page).
     */
    function renderThenLoadBlocks({
      anchor,
      occupancyStatus = "owner_occupied",
      beforeBlocks,
    }: {
      anchor: string;
      occupancyStatus?: string;
      beforeBlocks?: () => void;
    }) {
      window.history.replaceState(null, "", `/sales/sale-1#${anchor}`);
      const client = new QueryClient();
      const page = (loaded: boolean) => (
        <QueryClientProvider client={client}>
          <div id="sale-timeline" />
          {loaded ? (
            <TribunalSaleSignedInBlocks
              saleId="sale-1"
              occupancyStatus={occupancyStatus}
              saleDate="2027-01-14T08:30:00Z"
              legalFramework="judicial_seizure"
              access="unlocked"
              userId="user-1"
            />
          ) : null}
          <div id="mon-dossier" />
        </QueryClientProvider>
      );
      const view = render(page(false));
      const before = vi.fn();
      const after = vi.fn();
      document.getElementById("sale-timeline")!.scrollIntoView = before;
      const fileCard = document.getElementById("mon-dossier")!;
      fileCard.scrollIntoView = after;
      fileCard.getBoundingClientRect = () => {
        const inserted = document.querySelectorAll("#sale-timeline ~ div section").length;
        return { top: 400 + inserted * 300 } as DOMRect;
      };
      revealAnchor(anchor, "summary");
      before.mockClear();
      after.mockClear();
      beforeBlocks?.();
      view.rerender(page(true));
      return { before, after };
    }

    it("une ancre plus bas (« Mon dossier »), repoussée par les blocs : on y revient", () => {
      const { after } = renderThenLoadBlocks({ anchor: "mon-dossier" });
      expect(after).toHaveBeenCalledWith({ block: "start" });
    });

    it("une ancre au-dessus des blocs, qu'ils ne déplacent pas : rien ne bouge", () => {
      const { before, after } = renderThenLoadBlocks({ anchor: "sale-timeline" });
      expect(before).not.toHaveBeenCalled();
      expect(after).not.toHaveBeenCalled();
    });

    it("bien libre, tenue de la vente pas encore reçue : rien n'est inséré, rien ne bouge", () => {
      mocks.outlook.mockReturnValue(new Promise(() => {}));
      const { after } = renderThenLoadBlocks({ anchor: "mon-dossier", occupancyStatus: "free" });
      expect(screen.queryByRole("region")).toBeNull();
      expect(after).not.toHaveBeenCalled();
    });

    it("le lecteur a bougé avant l'arrivée des blocs : on ne lui reprend pas le défilement", () => {
      const { after } = renderThenLoadBlocks({
        anchor: "mon-dossier",
        beforeBlocks: () => fireEvent.wheel(window),
      });
      expect(screen.getByRole("region", { name: "Le calendrier de libération" })).toBeTruthy();
      expect(after).not.toHaveBeenCalled();
    });

    describe("la tenue de la vente, reçue après les blocs", () => {
      /** Les zones observées : le navigateur appelle leur rappel quand leur taille change. */
      let resized: Array<() => void>;
      beforeEach(() => {
        resized = [];
        vi.stubGlobal(
          "ResizeObserver",
          class {
            constructor(private readonly callback: () => void) {}
            observe() {
              resized.push(this.callback);
            }
            disconnect() {}
          },
        );
      });

      it("elle repousse « Mon dossier » : on y revient", async () => {
        const { after } = renderThenLoadBlocks({ anchor: "mon-dossier", occupancyStatus: "free" });
        expect(after).not.toHaveBeenCalled();
        await screen.findByRole("region", { name: "La vente aura-t-elle vraiment lieu ?" });
        act(() => resized.forEach((callback) => callback()));
        expect(after).toHaveBeenCalledWith({ block: "start" });
      });

      it("le lecteur a fait défiler la page entre-temps : rien ne bouge", async () => {
        const { after } = renderThenLoadBlocks({ anchor: "mon-dossier", occupancyStatus: "free" });
        fireEvent.keyDown(window, { key: "PageDown" });
        await screen.findByRole("region", { name: "La vente aura-t-elle vraiment lieu ?" });
        act(() => resized.forEach((callback) => callback()));
        expect(after).not.toHaveBeenCalled();
      });
    });
  });
});
