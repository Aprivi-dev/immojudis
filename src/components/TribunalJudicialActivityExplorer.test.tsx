// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildTribunalJudicialActivityDirectory,
  type TribunalJudicialActivityDirectorySale,
} from "@/lib/tribunal-judicial-activity-directory";
import * as queryKeys from "@/lib/query-keys";

const mocks = vi.hoisted(() => ({ useQuery: vi.fn(), useAuth: vi.fn() }));

vi.mock("@tanstack/react-query", () => ({ useQuery: mocks.useQuery }));
vi.mock("@/hooks/use-auth", () => ({ useAuth: mocks.useAuth }));
vi.mock("@/lib/client-billing", () => ({
  fetchAccessPlan: vi.fn(),
  fetchBillingOffer: vi.fn(() => new Promise(() => undefined)),
}));
vi.mock("@/components/PremiumAdjudicationExplorer", () => ({
  PremiumAdjudicationExplorer: () => <section aria-label="Résultats premium Licitor" />,
}));

import { TribunalJudicialActivityExplorer } from "./TribunalJudicialActivityExplorer";

const AS_OF = new Date("2026-08-20T12:00:00.000Z");

/** La requête est-elle celle de `key` (la fabrique des clés, comme le composant) ? */
function isQuery(options: { queryKey?: readonly unknown[] }, key: readonly unknown[]): boolean {
  return JSON.stringify(options.queryKey) === JSON.stringify(key);
}

describe("TribunalJudicialActivityExplorer", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.useAuth.mockReturnValue({ session: { user: { id: "premium-user" } }, loading: false });
    mocks.useQuery.mockImplementation((options: { queryKey?: unknown[] }) => {
      if (isQuery(options, queryKeys.featureEntitlementsPlan("premium-user"))) {
        return {
          data: { plan: { hasAnalysisAccess: true } },
          isLoading: false,
          isError: false,
          refetch: vi.fn(),
        };
      }
      return {
        data: fixture(),
        isLoading: false,
        isError: false,
        refetch: vi.fn(),
      };
    });
  });
  afterEach(cleanup);

  it("titre la page « Tribunaux judiciaires » dans le h1", () => {
    render(<TribunalJudicialActivityExplorer />);

    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Tribunaux judiciaires");
    expect(screen.queryByText("Statistiques Tribunaux")).toBeNull();
  });

  it("n'écrit pas « Vérification de votre accès » dans le HTML du serveur", () => {
    // Côté serveur le compte est toujours en cours de vérification : le message n'a pas lieu d'être
    // dans le HTML que les moteurs lisent.
    mocks.useAuth.mockReturnValue({ session: null, loading: true });
    mocks.useQuery.mockReturnValue({ data: undefined, isLoading: false, isError: false });

    const html = renderToString(<TribunalJudicialActivityExplorer />);

    expect(html).not.toContain("Vérification de votre accès");
    expect(html).toContain("Tribunaux judiciaires");
  });

  it("affiche le message de vérification dans le navigateur, une fois hydraté", () => {
    mocks.useAuth.mockReturnValue({ session: null, loading: true });
    mocks.useQuery.mockReturnValue({ data: undefined, isLoading: false, isError: false });

    render(<TribunalJudicialActivityExplorer />);

    expect(screen.getByRole("status").textContent).toBe("Vérification de votre accès Analyse…");
  });

  it("présente le tribunal, puis la comparaison repliée des ressorts, sans jargon interne", () => {
    render(<TribunalJudicialActivityExplorer />);

    const tribunalHeading = screen.getByRole("heading", { name: "TJ Marseille" });
    const comparison = screen.getByText("Comparer les ressorts judiciaires").closest("details")!;
    expect(
      tribunalHeading.compareDocumentPosition(comparison) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(comparison.open).toBe(false);
    expect([...comparison.querySelectorAll("tbody th")].map((cell) => cell.textContent)).toEqual([
      "Toute la France",
      "Aix",
      "Paris",
    ]);
    expect(screen.getByRole("heading", { name: "Audiences à venir" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Audiences des 36 derniers mois" })).toBeTruthy();
    // Les limites des chiffres restent dites, une seule fois.
    expect(screen.getAllByText(/ne prouve pas qu’un bien a été vendu/)).toHaveLength(1);
    expect(document.body.textContent).toContain("ne prédisent pas le résultat d’une vente");
    expect(document.body.textContent).not.toMatch(/Pipeline|Niveau \d|publiables/);
  });

  it("filtre les tribunaux par ressort, puis revient à toute la France", () => {
    render(<TribunalJudicialActivityExplorer />);
    const region = screen.getByRole("combobox", { name: "Ressort judiciaire" });

    fireEvent.change(region, { target: { value: "Paris" } });
    expect(screen.getByRole("heading", { name: "TJ Paris" })).toBeTruthy();
    expect(screen.queryByRole("option", { name: /Marseille/ })).toBeNull();

    fireEvent.change(region, { target: { value: "" } });
    expect(screen.getByRole("option", { name: /Marseille/ })).toBeTruthy();
  });

  it("nomme les types de bien de l’historique comme le reste du site", () => {
    const past = (id: string, propertyType: string, daysAgo: number) => ({
      ...sale("marseille", id, -daysAgo, 60_000),
      status: "past" as const,
      propertyType,
    });
    const data = buildTribunalJudicialActivityDirectory({
      courts: [{ code: "marseille", name: "TJ Marseille", judicialRegion: "Aix" }],
      sales: [
        ...Array.from({ length: 5 }, (_, index) =>
          sale("marseille", `marseille-${index}`, 10 + index, 40_000 + index * 10_000),
        ),
        past("parking-1", "parking", 40),
        past("parking-2", "parking", 50),
        past("other-1", "other", 60),
        past("house-1", "house", 70),
      ],
      asOf: AS_OF,
      historyMonths: 36,
    });
    mocks.useQuery.mockImplementation((options: { queryKey?: unknown[] }) =>
      isQuery(options, queryKeys.featureEntitlementsPlan("premium-user"))
        ? { data: { plan: { hasAnalysisAccess: true } }, isLoading: false, isError: false }
        : { data, isLoading: false, isError: false, refetch: vi.fn() },
    );

    render(<TribunalJudicialActivityExplorer />);

    const typeSelect = screen.getByRole("combobox", { name: "Type de bien" });
    const options = Array.from(typeSelect.querySelectorAll("option"), (option) =>
      option.textContent?.replace(/\s+/g, " "),
    );
    expect(options).toEqual([
      "Tous types de biens",
      "Garage / Parking (2)",
      "Maison (1)",
      "Bien à qualifier (1)",
    ]);
  });

  it("de 5 à 9 audiences passées, donne le minimum et le maximum, jamais une médiane", () => {
    const data = buildTribunalJudicialActivityDirectory({
      courts: [{ code: "marseille", name: "TJ Marseille", judicialRegion: "Aix" }],
      sales: Array.from({ length: 6 }, (_, index) => ({
        ...sale("marseille", `past-${index}`, -40 - index, 40_000 + index * 10_000),
        status: "past" as const,
      })),
      asOf: AS_OF,
      historyMonths: 36,
    });
    mocks.useQuery.mockImplementation((options: { queryKey?: unknown[] }) =>
      isQuery(options, queryKeys.featureEntitlementsPlan("premium-user"))
        ? { data: { plan: { hasAnalysisAccess: true } }, isLoading: false, isError: false }
        : { data, isLoading: false, isError: false, refetch: vi.fn() },
    );

    render(<TribunalJudicialActivityExplorer />);

    const profile = screen.getByRole("heading", { name: "TJ Marseille" }).closest("article")!;
    const text = profile.textContent!.replace(/[\u202f\u00a0]/g, " ");
    expect(text).toContain("40 000 € – 90 000 €Fourchette sur 6 annonces");
    expect(text).toContain("30 jours – 30 jours");
    expect(text).not.toContain("Médiane");
    expect(text).not.toContain("65 000 €");
  });

  it("ne charge pas l’annuaire pour un visiteur", () => {
    mocks.useAuth.mockReturnValue({ session: null, loading: false });
    mocks.useQuery.mockImplementation((options: { queryKey?: unknown[] }) => {
      if (isQuery(options, queryKeys.featureEntitlementsPlan("anonymous"))) {
        return { data: undefined, isLoading: false, isError: false, refetch: vi.fn() };
      }
      return { data: fixture(), isLoading: false, isError: false, refetch: vi.fn() };
    });

    render(<TribunalJudicialActivityExplorer />);

    expect(screen.getByRole("region", { name: "Statistiques par tribunal" })).toBeTruthy();
    const directoryQuery = mocks.useQuery.mock.calls.find(([options]) =>
      isQuery(options, queryKeys.tribunalJudicialActivityDirectory(36)),
    );
    expect(directoryQuery?.[0].enabled).toBe(false);
  });
});

function fixture() {
  return buildTribunalJudicialActivityDirectory({
    courts: [
      { code: "marseille", name: "TJ Marseille", judicialRegion: "Aix" },
      { code: "paris", name: "TJ Paris", judicialRegion: "Paris" },
    ],
    sales: [
      ...Array.from({ length: 5 }, (_, index) =>
        sale("marseille", `marseille-${index}`, 10 + index, 40_000 + index * 10_000),
      ),
      ...Array.from({ length: 5 }, (_, index) =>
        sale("paris", `paris-${index}`, 20 + index, 200_000 + index * 10_000),
      ),
    ],
    asOf: AS_OF,
    historyMonths: 36,
  });
}

function sale(
  tribunalCode: string,
  id: string,
  daysFromNow: number,
  startingPriceEur: number,
): TribunalJudicialActivityDirectorySale {
  const saleDate = new Date(AS_OF.getTime() + daysFromNow * 24 * 60 * 60 * 1_000);
  return {
    tribunalCode,
    id,
    saleDate: saleDate.toISOString(),
    status: "upcoming",
    startingPriceEur,
    propertyType: "apartment",
    visitDates: [],
    firstSeenAt: new Date(saleDate.getTime() - 30 * 24 * 60 * 60 * 1_000).toISOString(),
  };
}
