// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PropertyReportShareLink } from "@/lib/property-reports";
import * as queryKeys from "@/lib/query-keys";

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  disable: vi.fn(),
}));
vi.mock("@/lib/client-api", () => ({
  fetchPropertyReportShareLinks: mocks.list,
  disablePropertyReportShare: mocks.disable,
}));

import { AccountShareLinks } from "./AccountShareLinks";

const HOUSE: PropertyReportShareLink = {
  id: "report-house",
  sharedAt: "2026-12-01T10:00:00.000Z",
  expiresAt: "2026-12-31T10:00:00.000Z",
  title: "Maison à Bordeaux – vente du 20 janvier 2027",
};
const WITHDRAWN: PropertyReportShareLink = {
  id: "report-withdrawn",
  sharedAt: "2026-11-02T10:00:00.000Z",
  expiresAt: null,
  title: "Annonce retirée du catalogue",
};

/** La page du compte : la section, puis la suivante, qui reçoit le focus de repli. */
function Page() {
  const next = useRef<HTMLHeadingElement>(null);
  return (
    <>
      <h1>Mon compte</h1>
      <AccountShareLinks userId="u1" fallbackFocus={next} />
      <h2 ref={next} tabIndex={-1}>
        Notifications
      </h2>
    </>
  );
}

function renderSection(client = new QueryClient()) {
  return render(
    <QueryClientProvider client={client}>
      <Page />
    </QueryClientProvider>,
  );
}

/** Erreur d'une réponse de l'API, telle que `readJson` la lève. */
function apiError(status: number, message: string, code: string) {
  return Object.assign(new Error(message), { status, code });
}

beforeEach(() => {
  mocks.list.mockReset();
  mocks.disable.mockReset();
  mocks.disable.mockImplementation(async ({ reportId }: { reportId: string }) => ({
    reportId,
    share: { enabled: false },
  }));
});
afterEach(cleanup);

describe("AccountShareLinks", () => {
  it("lists each active link by the title the server built and its dates, without any link to the report", async () => {
    mocks.list.mockResolvedValue({ links: [HOUSE, WITHDRAWN] });
    renderSection();

    const section = await screen.findByRole("region", { name: "Mes liens de partage" });
    expect(
      within(section).getByText(
        "Ces liens ouvrent un rapport à toute personne qui les reçoit. Vous pouvez les désactiver à tout moment.",
      ),
    ).toBeTruthy();
    const rows = within(section).getAllByRole("listitem");
    expect(rows.map((row) => row.textContent)).toEqual([
      "Maison à Bordeaux – vente du 20 janvier 2027Créé le1er décembre 2026Expire le31 décembre 2026Désactiver le lien",
      "Annonce retirée du catalogueCréé le2 novembre 2026ÉchéanceSans échéanceDésactiver le lien",
    ]);
    expect(within(rows[1]).getByText("Échéance").className).toContain("sr-only");
    expect(section.textContent).not.toContain("Expire le —");
    expect(within(section).queryAllByRole("link")).toEqual([]);
    expect(section.textContent).not.toMatch(/https?:|\/reports\//);
    const [button] = within(rows[0]).getAllByRole("button", { name: "Désactiver le lien" });
    expect(button.getAttribute("aria-describedby")).toBe("share-link-report-house");
    expect(button.className).toContain("min-h-11");
  });

  it("disables a link through the share route, removes its row, announces it and focuses the section title", async () => {
    mocks.list.mockResolvedValue({ links: [HOUSE, WITHDRAWN] });
    renderSection();
    const section = await screen.findByRole("region", { name: "Mes liens de partage" });

    fireEvent.click(within(section).getAllByRole("button", { name: "Désactiver le lien" })[0]);

    await waitFor(() => expect(within(section).getAllByRole("listitem")).toHaveLength(1));
    expect(mocks.disable).toHaveBeenCalledWith({ reportId: "report-house" });
    expect(section.textContent).not.toContain("Bordeaux");
    expect(screen.getByRole("status").textContent).toBe("Lien désactivé.");
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { name: "Mes liens de partage" }),
    );
  });

  it("sends the focus to the next section of the page when the last link goes with its section", async () => {
    mocks.list.mockResolvedValue({ links: [HOUSE] });
    renderSection();
    fireEvent.click(await screen.findByRole("button", { name: "Désactiver le lien" }));

    await waitFor(() => expect(screen.queryByRole("region")).toBeNull());
    expect(screen.getByRole("status").textContent).toBe("Lien désactivé.");
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Notifications" }));
    expect(screen.getByRole("heading", { level: 1 }).hasAttribute("tabindex")).toBe(false);
  });

  it("removes the row when the report was deleted elsewhere (404)", async () => {
    mocks.list.mockResolvedValue({ links: [HOUSE, WITHDRAWN] });
    mocks.disable.mockRejectedValue(apiError(404, "Rapport introuvable.", "NOT_FOUND"));
    renderSection();
    const section = await screen.findByRole("region", { name: "Mes liens de partage" });

    fireEvent.click(within(section).getAllByRole("button", { name: "Désactiver le lien" })[0]);

    await waitFor(() => expect(within(section).getAllByRole("listitem")).toHaveLength(1));
    expect(section.textContent).not.toContain("Bordeaux");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("keeps the row and says why, with the message of the sale page, when the link cannot be disabled", async () => {
    mocks.list.mockResolvedValue({ links: [HOUSE] });
    mocks.disable.mockRejectedValueOnce(new Error("socket hang up"));
    renderSection();
    fireEvent.click(await screen.findByRole("button", { name: "Désactiver le lien" }));

    expect((await screen.findByRole("alert")).textContent).toBe("Désactivation impossible");
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
    expect(screen.getByRole("status").textContent).toBe("");

    mocks.disable.mockRejectedValueOnce(
      apiError(429, "Trop de demandes. Réessayez dans une minute.", "RATE_LIMITED"),
    );
    fireEvent.click(screen.getByRole("button", { name: "Désactiver le lien" }));
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toContain(
        "Trop de demandes. Réessayez dans une minute.",
      ),
    );
  });

  it("says the links could not be read and offers to try again", async () => {
    mocks.list.mockRejectedValueOnce(apiError(500, "Liens indisponibles.", "INTERNAL_ERROR"));
    mocks.list.mockResolvedValueOnce({ links: [HOUSE] });
    renderSection(new QueryClient({ defaultOptions: { queries: { retry: false } } }));

    const section = await screen.findByRole("region", { name: "Mes liens de partage" });
    expect(within(section).getByRole("alert").textContent).toContain(
      "Vos liens de partage n’ont pas pu être chargés.",
    );
    fireEvent.click(within(section).getByRole("button", { name: "Réessayer" }));

    expect(await within(section).findByText(HOUSE.title)).toBeTruthy();
    expect(mocks.list).toHaveBeenCalledTimes(2);
    expect(within(section).queryByRole("alert")).toBeNull();
  });

  it("shows nothing at all without an active link", async () => {
    mocks.list.mockResolvedValue({ links: [] });
    const client = new QueryClient();
    const { container } = renderSection(client);

    await waitFor(() =>
      expect(client.getQueryState(queryKeys.propertyReportShareLinks("u1"))?.status).toBe(
        "success",
      ),
    );
    expect(screen.queryByText("Mes liens de partage")).toBeNull();
    expect(container.textContent).toBe("Mon compteNotifications");
  });
});
