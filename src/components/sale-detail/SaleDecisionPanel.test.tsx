// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EXAMPLE_SALE } from "@/lib/example-sale";
import { emptyFavoriteDossier, type FavoriteDossier } from "@/lib/favorite-dossier-shared";
import { FIRST_OPENED_SALE_TEXT } from "@/lib/sale-unlock-visitor-texts";
import { DossierActions, SaleFollowChanges } from "./SaleAnalysisDossier";
import {
  CeilingLead,
  LockedCeilingRow,
  MarketValueRow,
  SaleDecisionPanel,
} from "./SaleDecisionPanel";
import type { PriceSummaryCeiling } from "./use-sale-price-summary";

vi.mock("@/components/sale-detail/PointWave", () => ({
  PointWave: ({ onEnd }: { onEnd: () => void }) => <button onClick={onEnd}>Fin de la vague</button>,
}));

const mocks = vi.hoisted(() => ({
  auth: { user: { id: "user-1" } as { id: string } | null, loading: false },
  fetchDossier: vi.fn(),
  saveDossier: vi.fn(),
  fetchChanges: vi.fn(),
  preferences: vi.fn(),
  updatePreferences: vi.fn(),
}));

vi.mock("@/hooks/use-auth", () => ({ useAuth: () => mocks.auth }));
vi.mock("@/lib/client-api", () => ({
  fetchFavoriteDossier: mocks.fetchDossier,
  saveFavoriteDossier: mocks.saveDossier,
  fetchSaleChangeEvents: mocks.fetchChanges,
  fetchNotificationPreferences: mocks.preferences,
  updateNotificationPreferences: mocks.updatePreferences,
}));
vi.mock("@/lib/toast", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/components/FavoriteButton", () => ({
  FavoriteButton: ({ saleId }: { saleId: string }) => <button>Suivre {saleId}</button>,
}));

const SALE_ID = "sale-1";

function wrap(node: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

function dossier(overrides: Partial<FavoriteDossier> = {}): { dossier: FavoriteDossier } {
  return { dossier: { ...emptyFavoriteDossier(SALE_ID), followed: true, ...overrides } };
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

/** L'invitation d'un visiteur : aucun geste après l'inscription (`VisitorSignupInvite`). */
const SIGNUP_INVITE = `Créez un compte gratuit : il débloque ${FIRST_OPENED_SALE_TEXT}`;

const plain = (text: string | null | undefined) => text?.replace(/\s+/g, " ") ?? "";
const panel = () => screen.getByRole("region", { name: "Synthèse de la vente" });
/** La ligne du panneau qui porte ce libellé. */
const row = (label: string | RegExp) => within(panel()).getByText(label).closest("div")!;

describe("CeilingLead", () => {
  const HYPOTHESES = "Habiter · Équilibré · sans travaux";
  const lead = (values: Partial<Extract<PriceSummaryCeiling, { kind: "amount" }>> = {}) =>
    render(
      <CeilingLead
        label="Enchère plafond (simulation)"
        ceiling={{
          kind: "amount",
          amount: 462_500,
          reliability: "À consolider",
          reminder: null,
          startGap: 12_500,
          ...values,
        }}
        hypotheses={HYPOTHESES}
      />,
    );

  it("met le plafond en grand, son écart avec la mise à prix, ses hypothèses et leur fiabilité", () => {
    const { container } = lead();
    expect(screen.getByText("Enchère plafond (simulation)")).toBeTruthy();
    expect(screen.getByText(/^462.500\s€$/)).toBeTruthy();
    expect(screen.getByText(/^12.500\s€ au-dessus de la mise à prix$/)).toBeTruthy();
    expect(container.textContent).toContain(`${HYPOTHESES}. Fiabilité : à consolider.`);
    expect(screen.getByRole("link", { name: "Modifier les hypothèses" }).getAttribute("href")).toBe(
      "#calculation",
    );
  });

  it("dit l'écart sous la mise à prix sans conseiller de ne pas enchérir", () => {
    const { container } = lead({ startGap: -8_000 });
    expect(screen.getByText(/^8.000\s€ sous la mise à prix, à ces hypothèses$/)).toBeTruthy();
    expect(container.textContent).not.toMatch(/ne pas enchérir/i);
  });

  it("compare une offre plafond à la première offre possible", () => {
    lead({ startTerm: "première offre possible" });
    expect(screen.getByText(/^12.500\s€ au-dessus de la première offre possible$/)).toBeTruthy();
  });

  it("rappelle ce que l'état de la vente change au plafond", () => {
    lead({ reminder: "Vente reportée : à revoir." });
    expect(screen.getByText("Vente reportée : à revoir.")).toBeTruthy();
  });

  it("dit ce qui manque au plafond, sans montant ni hypothèses", () => {
    const missing = render(
      <CeilingLead
        label="Enchère plafond (simulation)"
        ceiling={{ kind: "note", note: "À compléter : surface manquante" }}
        hypotheses={null}
      />,
    );
    expect(screen.getByText("À compléter : surface manquante")).toBeTruthy();
    expect(missing.container.textContent).not.toMatch(/€|Fiabilité/);
    expect(screen.queryByRole("link")).toBeNull();
    missing.unmount();

    render(<CeilingLead label="Enchère plafond" ceiling={null} hypotheses={null} />);
    expect(screen.getByText("Non disponible pour cette vente")).toBeTruthy();
  });

  it("découvre le plafond d'une vente qui vient d'être débloquée, une seule fois", () => {
    const amount: PriceSummaryCeiling = {
      kind: "amount",
      amount: 462_500,
      reliability: "À consolider",
      reminder: null,
      startGap: null,
    };
    const shown = (ceiling: PriceSummaryCeiling) => (
      <CeilingLead label="Enchère plafond" ceiling={ceiling} hypotheses={null} justUnlocked />
    );
    const wave = () => screen.queryByRole("button", { name: "Fin de la vague" });

    const { rerender } = render(shown({ kind: "note", note: "Calcul…" }));
    expect(wave()).toBeNull();
    rerender(shown(amount));
    fireEvent.click(wave()!);
    expect(wave()).toBeNull();

    rerender(shown({ kind: "note", note: "Calcul…" }));
    rerender(shown(amount));
    expect(wave()).toBeNull();
  });
});

describe("SaleDecisionPanel : les montants", () => {
  const sale = { ...EXAMPLE_SALE, starting_price_eur: 95_000 };

  it("montre le plafond, la mise à prix et la valeur estimée, avec le lien vers le calcul", () => {
    render(
      <SaleDecisionPanel
        sale={sale}
        lead={
          <CeilingLead
            label="Enchère plafond (simulation)"
            ceiling={{
              kind: "amount",
              amount: 135_000,
              reliability: "À consolider",
              reminder: null,
              startGap: 40_000,
            }}
            hypotheses="Habiter · Équilibré · sans travaux"
          />
        }
        amounts={
          <MarketValueRow
            value={{
              kind: "amount",
              amount: 230_000,
              note: "d’après 12 ventes comparables",
              range: { low: 215_000, high: 247_000 },
            }}
            withheld={null}
          />
        }
      />,
    );

    expect(panel().textContent).toMatch(/135.000\s€.*95.000\s€.*230.000\s€/);
    expect(row("Mise à prix").textContent).toMatch(/95.000\s€/);
    expect(plain(row("Valeur estimée").textContent)).toBe(
      "Valeur estimée230 000 €215 000 € – 247 000 €, d’après 12 ventes comparables.",
    );
    expect(panel().textContent).toContain("Fiabilité : à consolider");
    expect(screen.getByRole("link", { name: "Modifier les hypothèses" }).getAttribute("href")).toBe(
      "#calculation",
    );
  });

  it("annonce la fourchette de valeur comme indicative (n° 21)", () => {
    render(
      <SaleDecisionPanel
        sale={sale}
        amounts={
          <MarketValueRow value={{ kind: "range", low: 215_000, high: 247_000 }} withheld={null} />
        }
      />,
    );
    expect(plain(row("Valeur estimée").textContent)).toBe(
      "Valeur estimée215 000 € – 247 000 €Fourchette indicative, ventes comparables.",
    );
  });

  it.each([
    ["occupied", "Bien occupé."],
    ["occupancy_unknown", "Occupation non précisée."],
  ] as const)(
    "dit que la valeur d'un bien occupé ou inconnu ne tient pas compte de l'occupation (%s)",
    (withheld, reason) => {
      render(
        <SaleDecisionPanel
          sale={sale}
          amounts={
            <MarketValueRow
              value={{ kind: "range", low: 215_000, high: 247_000 }}
              withheld={withheld}
            />
          }
        />,
      );
      expect(row("Valeur estimée, sans tenir compte de l’occupation").textContent).toContain(
        reason,
      );
    },
  );

  it("donne au compte gratuit le niveau d'écart à la place de la fourchette, sans montant", () => {
    render(
      <SaleDecisionPanel
        sale={sale}
        amounts={<MarketValueRow value={{ kind: "band", band: "near" }} withheld={null} />}
      />,
    );
    const value = row("Repère marché");
    expect(value.textContent).toContain("Mise à prix dans la fourchette des ventes comparables");
    expect(value.textContent).not.toMatch(/€/);
    expect(panel().textContent).not.toContain("Valeur estimée");
  });

  it("garde le plafond fermé et la valeur du visiteur derrière leurs offres", () => {
    render(
      <SaleDecisionPanel
        sale={sale}
        amounts={
          <>
            <MarketValueRow
              value={{ kind: "signup", href: "/login?reason=fiche" }}
              withheld={null}
            />
            <LockedCeilingRow
              label="Enchère plafond (simulation)"
              action={<span>Avec l’offre Analyse</span>}
            />
          </>
        }
      />,
    );
    const link = screen.getByRole("link", { name: "Créez un compte gratuit" });
    expect(link.getAttribute("href")).toBe("/login?reason=fiche");
    expect(plain(link.parentElement?.textContent)).toBe(SIGNUP_INVITE);
    expect(row("Valeur estimée").textContent).not.toMatch(/€/);
    const ceiling = row("Enchère plafond (simulation)");
    expect(ceiling.textContent).toBe("Enchère plafond (simulation)Avec l’offre Analyse");
  });
});

describe("DossierActions", () => {
  it("enregistre le statut du dossier et ouvre le dossier de travail", async () => {
    mocks.fetchDossier.mockResolvedValue(dossier({ bidCeilingEur: 150_000 }));
    mocks.saveDossier.mockResolvedValue(dossier({ personalStatus: "reviewing" }));
    mocks.preferences.mockResolvedValue({
      preferences: { saleRemindersEnabled: false },
      saleRemindersAvailable: true,
    });
    const open = vi.fn();
    wrap(
      <DossierActions
        saleId={SALE_ID}
        onOpenWorkspace={open}
        reportHref="#rapport"
        calendarHref="#rendez-vous"
      />,
    );

    const status = await screen.findByLabelText("Mon statut");
    expect(screen.getByTestId("panel-saved-ceiling").textContent).toMatch(/150.000/);
    fireEvent.change(status, { target: { value: (status as HTMLSelectElement).options[1].value } });
    await waitFor(() => expect(mocks.saveDossier).toHaveBeenCalled());

    fireEvent.click(screen.getByRole("button", { name: "Ouvrir le dossier de travail" }));
    expect(open).toHaveBeenCalled();
    expect(screen.getByRole("link", { name: "Rapport PDF" }).getAttribute("href")).toBe("#rapport");
    expect(screen.getByRole("link", { name: "Agenda" }).getAttribute("href")).toBe("#rendez-vous");
    // Les rappels non activés mènent à « Mon dossier », où la case présente le texte de consentement.
    expect((await screen.findByRole("link", { name: "Rappels" })).getAttribute("href")).toBe(
      "#mon-dossier",
    );
  });

  it("propose de suivre la vente avant tout enregistrement", async () => {
    mocks.fetchDossier.mockResolvedValue({
      dossier: { ...emptyFavoriteDossier(SALE_ID), followed: false },
    });
    mocks.preferences.mockResolvedValue({
      preferences: { saleRemindersEnabled: true },
      saleRemindersAvailable: true,
    });
    wrap(<DossierActions saleId={SALE_ID} />);

    expect(await screen.findByRole("button", { name: `Suivre ${SALE_ID}` })).toBeTruthy();
    expect(screen.queryByLabelText("Mon statut")).toBeNull();
    expect(screen.queryByRole("button", { name: "Ouvrir le dossier de travail" })).toBeNull();
    expect(
      (await screen.findByRole("link", { name: "Rappels activés" })).getAttribute("href"),
    ).toBe("#mon-dossier");
  });
});

describe("SaleFollowChanges", () => {
  it("liste les changements détectés sur la vente", async () => {
    mocks.fetchChanges.mockResolvedValue({
      events: [
        {
          id: "e1",
          saleId: SALE_ID,
          eventKind: "price_changed",
          summaryLabel: "",
          detectedAt: new Date().toISOString(),
          changeSummary: { previousValue: 120_000, currentValue: 100_000 },
        },
      ],
    });
    wrap(
      <SaleFollowChanges
        saleId={SALE_ID}
        userId="user-1"
        postponedDay={null}
        hiddenTopics={new Set()}
      />,
    );

    expect(await screen.findByRole("heading", { name: "Changements de cette vente" })).toBeTruthy();
    expect(screen.getByText(/Mise à prix abaissée/)).toBeTruthy();
    expect(mocks.fetchChanges).toHaveBeenCalledWith({
      saleId: SALE_ID,
      includeDismissed: true,
      limit: 50,
    });
  });

  it("donne la nouvelle date connue d'une vente reportée", async () => {
    mocks.fetchChanges.mockResolvedValue({
      events: [
        {
          id: "e1",
          saleId: SALE_ID,
          eventKind: "status_changed",
          summaryLabel: "",
          detectedAt: new Date().toISOString(),
          changeSummary: { previousValue: "upcoming", currentValue: "postponed" },
        },
      ],
    });
    wrap(
      <SaleFollowChanges
        saleId={SALE_ID}
        userId="user-1"
        postponedDay="12 mars 2027"
        hiddenTopics={new Set()}
      />,
    );
    expect(await screen.findByText(/Nouvelle date : 12 mars 2027\./)).toBeTruthy();
  });

  it("ne prend aucune place quand rien n'a changé", async () => {
    mocks.fetchChanges.mockResolvedValue({ events: [] });
    const { container } = wrap(
      <SaleFollowChanges
        saleId={SALE_ID}
        userId="user-1"
        postponedDay={null}
        hiddenTopics={new Set()}
      />,
    );
    await waitFor(() => expect(mocks.fetchChanges).toHaveBeenCalled());
    // La réponse est arrivée et rendue : l'attente ne peut pas passer pour l'absence de changement.
    await act(async () => {
      await mocks.fetchChanges.mock.results[0].value;
    });
    expect(container.innerHTML).toBe("");
  });
});
