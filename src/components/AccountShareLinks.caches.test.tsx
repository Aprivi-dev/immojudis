// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PropertyReportShareLink } from "@/lib/property-reports";

/**
 * « Mes liens de partage » (Mon compte) et les actions du rapport (fiche de la vente) gardent chacun
 * l'état du même lien en cache : un seul `QueryClient`, comme dans l'application, pour les deux.
 */

const mocks = vi.hoisted(() => ({
  fetchReports: vi.fn(),
  fetchLinks: vi.fn(),
  share: vi.fn(),
  unshare: vi.fn(),
}));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: { id: "u1" }, loading: false }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/lib/toast", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/client-api", () => ({
  fetchPropertyReports: mocks.fetchReports,
  fetchPropertyReportShareLinks: mocks.fetchLinks,
  savePropertyReport: vi.fn(),
  exportPropertyReportPdf: vi.fn(),
  enablePropertyReportShare: mocks.share,
  disablePropertyReportShare: mocks.unshare,
}));

import { AccountShareLinks } from "./AccountShareLinks";
import { PropertyReportActions } from "./PropertyReportActions";

const OPEN_REPORT = {
  id: "report-1",
  share_enabled: true,
  share_expires_at: "2999-01-01T00:00:00Z",
};
const CLOSED_REPORT = { ...OPEN_REPORT, share_enabled: false, share_expires_at: null };
const LINK: PropertyReportShareLink = {
  id: "report-1",
  sharedAt: "2026-12-01T10:00:00.000Z",
  expiresAt: "2999-01-01T00:00:00.000Z",
  title: "Maison à Bordeaux",
};
const CLOSED_SHARE = {
  enabled: false,
  token: null,
  url: null,
  sharedAt: null,
  expiresAt: null,
  viewCount: 0,
};

function AccountSection() {
  const next = useRef<HTMLHeadingElement>(null);
  return (
    <>
      <AccountShareLinks userId="u1" fallbackFocus={next} />
      <h2 ref={next} tabIndex={-1}>
        Notifications
      </h2>
    </>
  );
}

function renderBoth() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <div data-testid="sale">
        <PropertyReportActions saleId="sale-1" />
      </div>
      <div data-testid="account">
        <AccountSection />
      </div>
    </QueryClientProvider>,
  );
  return { sale: screen.getByTestId("sale"), account: screen.getByTestId("account") };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("navigator", { clipboard: { writeText: vi.fn(async () => undefined) } });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("share link caches of the account page and of the sale page", () => {
  it("a link disabled from the account no longer shows as active on the sale page", async () => {
    mocks.fetchReports.mockResolvedValueOnce({ reports: [OPEN_REPORT], plan: null });
    mocks.fetchReports.mockResolvedValue({ reports: [CLOSED_REPORT], plan: null });
    mocks.fetchLinks.mockResolvedValue({ links: [LINK] });
    mocks.unshare.mockResolvedValue({ reportId: "report-1", share: CLOSED_SHARE });
    const { sale, account } = renderBoth();
    await within(sale).findByRole("button", { name: "Désactiver le lien du rapport" });

    fireEvent.click(await within(account).findByRole("button", { name: "Désactiver le lien" }));

    expect(await within(sale).findByRole("button", { name: "Partager le rapport" })).toBeTruthy();
    expect(
      within(sale).queryByRole("button", { name: "Désactiver le lien du rapport" }),
    ).toBeNull();
    expect(mocks.fetchReports).toHaveBeenCalledTimes(2);
  });

  it("a link created on the sale page shows in the account list", async () => {
    mocks.fetchReports.mockResolvedValue({ reports: [CLOSED_REPORT], plan: null });
    mocks.fetchLinks.mockResolvedValueOnce({ links: [] });
    mocks.fetchLinks.mockResolvedValue({ links: [LINK] });
    mocks.share.mockResolvedValue({
      report: OPEN_REPORT,
      plan: null,
      share: { url: "https://immojudis.test/reports/shared/t", expiresAt: LINK.expiresAt },
    });
    const { sale, account } = renderBoth();
    await waitFor(() => expect(mocks.fetchLinks).toHaveBeenCalledOnce());

    fireEvent.click(await within(sale).findByRole("button", { name: "Partager le rapport" }));

    expect(await within(account).findByText("Maison à Bordeaux")).toBeTruthy();
    expect(mocks.fetchLinks).toHaveBeenCalledTimes(2);
  });

  it("a link disabled on the sale page leaves the account list", async () => {
    mocks.fetchReports.mockResolvedValue({ reports: [OPEN_REPORT], plan: null });
    mocks.fetchLinks.mockResolvedValueOnce({ links: [LINK] });
    mocks.fetchLinks.mockResolvedValue({ links: [] });
    mocks.unshare.mockResolvedValue({ reportId: "report-1", share: CLOSED_SHARE });
    const { sale, account } = renderBoth();
    await within(account).findByText("Maison à Bordeaux");

    fireEvent.click(
      await within(sale).findByRole("button", { name: "Désactiver le lien du rapport" }),
    );

    await waitFor(() => expect(within(account).queryByText("Maison à Bordeaux")).toBeNull());
    expect(mocks.fetchLinks).toHaveBeenCalledTimes(2);
  });
});
