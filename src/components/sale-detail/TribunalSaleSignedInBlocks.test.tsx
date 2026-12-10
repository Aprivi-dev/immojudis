// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
    afterEach(() => window.history.replaceState(null, "", "/"));

    // La page et ses ancres d'abord ; les blocs arrivent ensuite, entre la frise et « Mon dossier ».
    function renderThenLoadBlocks() {
      const page = (loaded: boolean) => (
        <QueryClientProvider client={new QueryClient()}>
          <div id="sale-timeline" />
          {loaded ? (
            <TribunalSaleSignedInBlocks
              saleId="sale-1"
              occupancyStatus="owner_occupied"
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
      document.getElementById("mon-dossier")!.scrollIntoView = after;
      view.rerender(page(true));
      return { before, after };
    }

    it("une ancre plus bas (« Mon dossier »), repoussée par les blocs : on y revient", () => {
      window.history.replaceState(null, "", "/sales/sale-1#mon-dossier");
      const { after } = renderThenLoadBlocks();
      expect(after).toHaveBeenCalledWith({ block: "start" });
    });

    it("une ancre au-dessus des blocs, qu'ils ne déplacent pas : rien ne bouge", () => {
      window.history.replaceState(null, "", "/sales/sale-1#sale-timeline");
      const { before, after } = renderThenLoadBlocks();
      expect(before).not.toHaveBeenCalled();
      expect(after).not.toHaveBeenCalled();
    });
  });
});
