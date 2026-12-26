// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  unavailablePilotage,
  type AdminPilotage,
  type PilotageEventCounts,
  type PilotagePeriod,
  type PilotageWindow,
  type SaleReminderAccuracy,
} from "@/lib/admin-pilotage";
import { DOSSIER_AI_PRICES_READ_ON } from "@/lib/dossier-ai-prices";
import { formatDate } from "@/lib/format";
import { MASKED_COUNT } from "@/lib/pilotage-masking";
import { unavailableSaleSignalFeedback } from "@/lib/admin-sale-signal-feedback";
import {
  unavailableBillingPilotage,
  type AdminBillingPilotage,
} from "@/lib/admin-billing-pilotage";
import {
  unavailableDossierAiPilotage,
  type AdminDossierAiPilotage,
} from "@/lib/admin-dossier-ai-pilotage";
import {
  AdminPilotagePage,
  SERVER_MASKED,
  formatShare,
  formatUsefulShare,
  MASKED,
  NOT_MEASURED,
  REMINDER_VERDICT_LABELS,
} from "./admin-pilotage-page";

const mocks = vi.hoisted(() => ({ fetchPilotage: vi.fn(), fetchInterviewees: vi.fn() }));
vi.mock("@/lib/client-api/admin", () => ({
  fetchAdminPilotage: mocks.fetchPilotage,
  fetchAdminOfferOpeningInterviewees: mocks.fetchInterviewees,
}));
vi.mock("@/components/admin/AdminShell", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/admin/AdminShell")>()),
  AdminShell: ({ children, title }: { children: ReactNode; title: string }) => (
    <main>
      <h1>{title}</h1>
      {children}
    </main>
  ),
}));

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

function renderPage() {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })}
    >
      <AdminPilotagePage />
    </QueryClientProvider>,
  );
}

const counts = (scale: number): PilotageEventCounts => ({
  unlocks: 3 * scale,
  quotaReached: {
    total: 5 * scale,
    unlocks: 1 * scale,
    favorites: 2 * scale,
    daily: 4 * scale,
    dailyAccount: 2 * scale,
    dailyShared: 1 * scale,
  },
  bidCeilings: 7 * scale,
  calendarExports: 0,
  emailClicks: { total: 9 * scale, alert: 6 * scale, reminder: 3 * scale },
});

const period = (scale: number, signups: number): PilotagePeriod => ({
  since: "2026-10-27T06:00:00Z",
  until: "2026-11-03T06:00:00Z",
  signups,
  signupsConfirmed: signups - 2,
  activeAccounts: 25,
  activeNew: 9,
  activeReturning: 16,
  alertsCreated: 8,
  waitlistRequests: 4,
  dossiers: 12,
  dossierAccounts: 6,
  remindersSent: 20,
  reminderAccounts: 7,
  eventsComplete: true,
  events: { ...counts(scale), accounts: counts(scale + 1) },
});

const window7: PilotageWindow = { ...period(2, 10), days: 7, previous: period(4, 15) };
const window30: PilotageWindow = {
  ...period(2, 40),
  days: 30,
  eventsComplete: false,
  events: { ...period(2, 40).events, unlocks: 12 },
  previous: null,
};
const data: AdminPilotage = {
  generatedAt: "2026-11-03T06:00:00Z",
  eventsMeasuredSince: "2026-10-25T08:00:00Z",
  waitlistActive: 12,
  snapshot: {
    accountsTotal: 45,
    accountsConfirmed: 40,
    launchOfferAccounts: 33,
    reminderConsentsActive: 14,
    dossiersTotal: 40,
    dossierAccountsTotal: 18,
  },
  windows: [window30, window7],
};

/** Cellules (7 jours, 7 jours précédents, 30 jours) de la ligne dont l'en-tête est ce libellé. */
function cells(label: string) {
  const row = screen.getByRole("rowheader", { name: label }).closest("tr")!;
  return within(row)
    .getAllByRole("cell")
    .map((cell) => cell.textContent);
}

describe("page admin Pilotage", () => {
  it("shows the week, the previous week and 30 days, columns in that order", async () => {
    mocks.fetchPilotage.mockResolvedValue(data);
    renderPage();

    await screen.findByRole("rowheader", { name: "Inscriptions (comptes créés)" });
    expect(screen.getByRole("heading", { name: "Pilotage" })).toBeTruthy();
    const heads = screen.getAllByRole("columnheader").map((head) => head.textContent);
    expect(heads).toEqual(["Mesure", "7 jours", "7 jours précédents", "30 jours"]);

    expect(cells("Inscriptions (comptes créés)")).toEqual(["10", "15", "40"]);
    expect(cells("dont adresse email confirmée")).toEqual(["8", "13", "38"]);
    expect(cells("Comptes actifs (au moins une connexion)")).toEqual(["25", "25", "25"]);
    expect(cells("dont nouveaux (créés dans la période)")).toEqual(["9", "9", "9"]);
    expect(cells("dont revenus (créés avant la période)")).toEqual(["16", "16", "16"]);
    expect(cells("Alertes créées")).toEqual(["8", "8", "8"]);
    // La semaine précédente est calculée pour la semaine seulement.
    expect(cells("Demandes « Me prévenir de l’ouverture »")).toEqual([MASKED, MASKED, MASKED]);
    expect(cells("Dossiers enregistrés (statut ou enchère plafond sur un favori)")[0]).toContain(
      "12",
    );
    expect(cells("Rappels d’audience envoyés")[0]).toContain("20");
  });

  it("shows occurrences and distinct accounts side by side", async () => {
    mocks.fetchPilotage.mockResolvedValue(data);
    renderPage();

    await screen.findByRole("rowheader", {
      name: "Déblocages gratuits ou par crédit (hors achats)",
    });
    const [week, previous] = cells("Déblocages gratuits ou par crédit (hors achats)");
    expect(week).toBe("69 comptes");
    expect(previous).toBe("1215 comptes");
    expect(cells("Quotas atteints")[0]).toBe("1015 comptes");
  });

  it("splits the daily cap between the account limit and the address or site limit", async () => {
    mocks.fetchPilotage.mockResolvedValue(data);
    renderPage();

    await screen.findByRole("rowheader", { name: "dont plafonds quotidiens" });
    // Occurrences puis comptes : 8 plafonds par 12 comptes, dont 4 / 6 pour le compte et 2 / 3 partagés.
    expect(cells("dont plafonds quotidiens")[0]).toBe("812 comptes");
    expect(cells("plafond quotidien du compte (limite par compte)")[0]).toBe(`${MASKED}6 comptes`);
    expect(cells("plafond quotidien de l’adresse ou du site (limite partagée)")[0]).toBe(
      `${MASKED}${MASKED} comptes`,
    );
    // 8 - 4 - 2 = 2 plafonds d'avant la distinction : sous 5, masqués.
    expect(cells("plafond quotidien, avant la distinction compte / adresse")[0]).toBe(MASKED);
  });

  it("masks every value under 5 as « moins de 5 », a zero included, and keeps the others exact", async () => {
    mocks.fetchPilotage.mockResolvedValue(data);
    renderPage();

    await screen.findByRole("rowheader", { name: "Exports agenda (.ics)" });
    // calendarExports vaut 0 : masqué comme les autres valeurs inférieures à 5.
    expect(cells("Exports agenda (.ics)")[0]).toBe(`${MASKED}${MASKED} comptes`);
    expect(cells("dont déblocage gratuit déjà utilisé")[0]).toBe(`${MASKED}${MASKED} comptes`);
    expect(cells("Fiches avec valeur de référence servie")[0]).toBe("1421 comptes");
    expect(screen.queryByText(/^[0-4]$/)).toBeNull();
  });

  it("shows the bid ceilings calculated, with accounts and sales, masked under 5", async () => {
    mocks.fetchPilotage.mockResolvedValue({
      ...data,
      bidCeilings: {
        generatedAt: "2026-11-10T12:00:00Z",
        windows: [
          { days: 7, accounts: 12, sales: 3, occurrences: 40 },
          { days: 30, accounts: 31, sales: 22, occurrences: 140 },
        ],
      },
    });
    renderPage();

    await screen.findByRole("heading", { name: "Estimations servies" });
    const line = (days: string, label: string) =>
      within(document.querySelector(`[data-window="${days}"]`) as HTMLElement).getByText(label)
        .nextSibling?.textContent;
    expect(line("7", "Comptes ayant reçu au moins une estimation")).toBe("12");
    expect(line("7", "Ventes concernées")).toBe(MASKED);
    expect(line("30", "Ventes concernées")).toBe("22");
  });

  it("says « non mesuré » for the bid ceilings when the indicator is unavailable", async () => {
    mocks.fetchPilotage.mockResolvedValue(data);
    renderPage();

    await screen.findByRole("heading", { name: "Estimations servies" });
    const values = Array.from(document.querySelectorAll("[data-window] dd")).map(
      (value) => value.textContent,
    );
    expect(values).toEqual(Array(6).fill(NOT_MEASURED));
  });

  it("warns that under about 30 accounts the figures cannot support a conclusion", async () => {
    mocks.fetchPilotage.mockResolvedValue({
      ...data,
      snapshot: { ...data.snapshot, accountsTotal: 12 },
    });
    renderPage();

    const note = await screen.findByRole("note");
    expect(note.textContent).toContain(
      "Sous environ 30 comptes, ces chiffres ne permettent pas de conclure",
    );
  });

  it("does not warn from 30 accounts", async () => {
    mocks.fetchPilotage.mockResolvedValue({
      ...data,
      snapshot: { ...data.snapshot, accountsTotal: 30 },
    });
    renderPage();

    await screen.findByRole("rowheader", { name: "Alertes créées" });
    expect(screen.queryByRole("note")).toBeNull();
  });

  it("shows the snapshot: consents, dossiers, and no longer the closed launch offer", async () => {
    mocks.fetchPilotage.mockResolvedValue(data);
    renderPage();

    await screen.findByText("État à cet instant");
    const term = (label: string) => screen.getByText(label).nextElementSibling?.textContent;
    expect(term("Consentements actifs aux rappels d’audience")).toBe("14");
    expect(term("Dossiers enregistrés en tout")).toBe("40");
    expect(screen.queryByText(/Comptes en essai gratuit/)).toBeNull();
    expect(term("Demandes de liste d’attente actives")).toBe("12");
  });

  it("says when the 30-day window is only partly measured, with the start date", async () => {
    mocks.fetchPilotage.mockResolvedValue(data);
    renderPage();

    await screen.findByRole("rowheader", {
      name: "Déblocages gratuits ou par crédit (hors achats)",
    });
    const [week, , month] = cells("Déblocages gratuits ou par crédit (hors achats)");
    expect(month).toMatch(/depuis le 25 octobre 2026/);
    expect(week).not.toMatch(/depuis le/);
    expect(cells("Inscriptions (comptes créés)")[2]).toBe("40");
  });

  it("keeps the secondary text at /70 contrast or more", async () => {
    mocks.fetchPilotage.mockResolvedValue(data);
    renderPage();

    await screen.findByRole("rowheader", { name: "Alertes créées" });
    const html = document.body.innerHTML;
    expect(html).not.toMatch(/text-brand-navy\/(?:[1-6]\d|[1-9])(?!\d)/);
    expect(html).toContain("text-brand-navy/70");
  });

  it("shows « non mesuré » for every absent figure, never a zero", async () => {
    mocks.fetchPilotage.mockResolvedValue(unavailablePilotage());
    renderPage();

    await screen.findByRole("rowheader", { name: "Inscriptions (comptes créés)" });
    for (const label of [
      "Inscriptions (comptes créés)",
      "Comptes actifs (au moins une connexion)",
      "Déblocages gratuits ou par crédit (hors achats)",
      "Quotas atteints",
      "Fiches avec valeur de référence servie",
      "Exports agenda (.ics)",
      "Clics d’email",
      "Alertes créées",
      "Demandes « Me prévenir de l’ouverture »",
    ]) {
      expect(cells(label), label).toEqual([NOT_MEASURED, NOT_MEASURED, NOT_MEASURED]);
    }
    expect(screen.queryByText("0")).toBeNull();
    // Sans nombre de comptes, l'avertissement s'affiche.
    expect(screen.getByRole("note")).toBeTruthy();
  });

  it("lists aggregates only: no person, no email address", async () => {
    mocks.fetchPilotage.mockResolvedValue(data);
    renderPage();

    await screen.findByRole("rowheader", { name: "Alertes créées" });
    expect(screen.queryAllByRole("link")).toHaveLength(0);
    expect(document.body.textContent).not.toMatch(/@/);
  });

  describe("carte « Fausses alertes des rappels »", () => {
    const accuracy = (overrides: Partial<SaleReminderAccuracy> = {}): SaleReminderAccuracy => ({
      windowDays: 30,
      since: "2026-10-04T06:00:00Z",
      generatedAt: "2026-11-03T06:00:00Z",
      measuredReminders: 240,
      contradictedReminders: 3,
      contradictionRate: 0.0125,
      minimumSample: 100,
      maxRate: 0.02,
      verdict: "met",
      ...overrides,
    });
    const term = (label: string) => screen.getByText(label).nextElementSibling?.textContent;

    it("shows the rate, the measured reminders, the verdict and the written criterion", async () => {
      mocks.fetchPilotage.mockResolvedValue({ ...data, saleReminders: accuracy() });
      renderPage();

      await screen.findByRole("heading", { name: "Fausses alertes des rappels" });
      expect(term("Taux de fausses alertes")).toBe("1,3 %");
      expect(term("Rappels mesurés")).toBe("240");
      expect(term("Verdict")).toBe(REMINDER_VERDICT_LABELS.met);
      expect(document.body.textContent).toContain(
        "Critère de passage à « on » : moins de 2 % de fausses alertes sur au moins 100 rappels mesurés.",
      );
    });

    it.each([
      ["not_met", 0.05],
      ["insufficient_sample", 0.01],
      ["unavailable", null],
    ] as const)("shows the %s verdict", async (verdict, rate) => {
      mocks.fetchPilotage.mockResolvedValue({
        ...data,
        saleReminders: accuracy({ verdict, contradictionRate: rate }),
      });
      renderPage();

      await screen.findByRole("heading", { name: "Fausses alertes des rappels" });
      expect(term("Verdict")).toBe(REMINDER_VERDICT_LABELS[verdict]);
    });

    it("says « non mesuré » when the rate is null, never a zero", async () => {
      mocks.fetchPilotage.mockResolvedValue({
        ...data,
        saleReminders: accuracy({
          measuredReminders: null,
          contradictedReminders: null,
          contradictionRate: null,
          verdict: "unavailable",
        }),
      });
      renderPage();

      await screen.findByRole("heading", { name: "Fausses alertes des rappels" });
      expect(term("Taux de fausses alertes")).toBe(NOT_MEASURED);
      expect(term("Rappels mesurés")).toBe(NOT_MEASURED);
    });

    it("masks a rate computed on fewer than 5 reminders", async () => {
      mocks.fetchPilotage.mockResolvedValue({
        ...data,
        saleReminders: accuracy({
          measuredReminders: 3,
          contradictedReminders: 1,
          contradictionRate: 1 / 3,
          verdict: "insufficient_sample",
        }),
      });
      renderPage();

      await screen.findByRole("heading", { name: "Fausses alertes des rappels" });
      expect(term("Taux de fausses alertes")).toBe(MASKED);
      expect(term("Rappels mesurés")).toBe(MASKED);
    });

    it("shows the card as not measured when the response carries no reminder figure", async () => {
      mocks.fetchPilotage.mockResolvedValue(data);
      renderPage();

      await screen.findByRole("heading", { name: "Fausses alertes des rappels" });
      expect(term("Taux de fausses alertes")).toBe(NOT_MEASURED);
      expect(term("Verdict")).toBe(REMINDER_VERDICT_LABELS.unavailable);
      expect(document.body.textContent).toContain(
        "moins de 2 % de fausses alertes sur au moins 100",
      );
    });
  });

  describe("carte « Retours sur les signaux d’une vente »", () => {
    const feedback = (overrides: Record<string, unknown> = {}) => ({
      generatedAt: "2026-11-10T12:00:00Z",
      windowDays: 90,
      signals: {
        market_gap_band: {
          total: 20,
          useful: 15,
          notRelevant: 5,
          accounts: 7,
          reasons: { estimate_too_high: 2, estimate_too_low: 1 },
        },
        points_to_verify: {
          total: 8,
          useful: 4,
          notRelevant: 4,
          accounts: 5,
          reasons: { point_wrong: 3, point_missing: 1 },
        },
        pepite: {
          total: 10,
          useful: 4,
          notRelevant: 6,
          accounts: 6,
          reasons: { amount_too_high: 4, criterion_wrong: 3, not_interesting: 2 },
        },
      },
      ...overrides,
    });
    /** Lignes (libellé, valeur) du bloc d'un signal. */
    const lines = (label: string) => {
      const block = screen.getByRole("heading", { name: label }).parentElement as HTMLElement;
      return Object.fromEntries(
        [...block.querySelectorAll("dt")].map((term) => [
          term.textContent,
          term.nextElementSibling?.textContent,
        ]),
      );
    };

    it("shows, per signal, the feedbacks, the share of « Utile » and the distinct accounts", async () => {
      mocks.fetchPilotage.mockResolvedValue({ ...data, signalFeedback: feedback() });
      renderPage();

      await screen.findByRole("heading", { name: "Retours sur les signaux d’une vente" });
      expect(lines("Écart au marché (bande)")).toMatchObject({
        Retours: "20",
        "Part d’« Utile »": "75 %",
        "Comptes distincts": "7",
      });
      expect(lines("Points à vérifier")).toMatchObject({
        Retours: "8",
        // 4 « Utile » sur 8 : la part redonnerait le 4 masqué.
        "Part d’« Utile »": MASKED,
        "Comptes distincts": "5",
      });
    });

    it("shows the Pépite signal with its three reasons, masking what is under 5", async () => {
      mocks.fetchPilotage.mockResolvedValue({ ...data, signalFeedback: feedback() });
      renderPage();

      await screen.findByRole("heading", { name: "Retours sur les signaux d’une vente" });
      expect(lines("Repère Pépite")).toMatchObject({
        Retours: "10",
        "Part d’« Utile »": MASKED,
        "Comptes distincts": "6",
        "Montant trop haut": MASKED,
        "Un critère est faux": MASKED,
        "Peu intéressant": MASKED,
      });
    });

    it("lists the reasons, the wrong points included, masking what is under 5", async () => {
      mocks.fetchPilotage.mockResolvedValue({ ...data, signalFeedback: feedback() });
      renderPage();

      await screen.findByRole("heading", { name: "Retours sur les signaux d’une vente" });
      expect(lines("Points à vérifier")).toMatchObject({
        "Un point est faux": MASKED,
        "Un point manque": MASKED,
      });
      expect(lines("Écart au marché (bande)")).toMatchObject({
        "Estimation trop haute": MASKED,
        "Estimation trop basse": MASKED,
      });
    });

    it("shows a reason count of 5 or more exactly", async () => {
      mocks.fetchPilotage.mockResolvedValue({
        ...data,
        signalFeedback: feedback({
          signals: {
            ...feedback().signals,
            points_to_verify: {
              total: 20,
              useful: 8,
              notRelevant: 12,
              accounts: 9,
              reasons: { point_wrong: 7, point_missing: 5 },
            },
          },
        }),
      });
      renderPage();

      await screen.findByRole("heading", { name: "Retours sur les signaux d’une vente" });
      expect(lines("Points à vérifier")).toMatchObject({
        "Un point est faux": "7",
        "Un point manque": "5",
      });
    });

    it("masks the share when there are fewer than 5 feedbacks", async () => {
      mocks.fetchPilotage.mockResolvedValue({
        ...data,
        signalFeedback: feedback({
          signals: {
            ...feedback().signals,
            market_gap_band: {
              total: 3,
              useful: 3,
              notRelevant: 0,
              accounts: 2,
              reasons: { estimate_too_high: 0, estimate_too_low: 0 },
            },
          },
        }),
      });
      renderPage();

      await screen.findByRole("heading", { name: "Retours sur les signaux d’une vente" });
      expect(lines("Écart au marché (bande)")).toMatchObject({
        Retours: MASKED,
        "Part d’« Utile »": MASKED,
        "Comptes distincts": MASKED,
      });
    });

    it("says « non mesuré » when nothing could be measured, never a zero", async () => {
      mocks.fetchPilotage.mockResolvedValue({
        ...data,
        signalFeedback: unavailableSaleSignalFeedback(),
      });
      renderPage();

      await screen.findByRole("heading", { name: "Retours sur les signaux d’une vente" });
      for (const label of ["Écart au marché (bande)", "Points à vérifier"]) {
        expect(new Set(Object.values(lines(label)))).toEqual(new Set([NOT_MEASURED]));
      }
    });

    it("says « non mesuré » when the response carries no feedback figure", async () => {
      mocks.fetchPilotage.mockResolvedValue(data);
      renderPage();

      await screen.findByRole("heading", { name: "Retours sur les signaux d’une vente" });
      expect(new Set(Object.values(lines("Points à vérifier")))).toEqual(new Set([NOT_MEASURED]));
    });
  });

  describe("rule versions of the pepite feedback", () => {
    it("writes the feedbacks per rule version under the pepite block, masked under 5", async () => {
      const base = {
        total: 10,
        useful: 4,
        notRelevant: 6,
        accounts: 6,
        reasons: { amount_too_high: 4, criterion_wrong: 3, not_interesting: 2 },
      };
      const empty = {
        total: 0,
        useful: 0,
        notRelevant: 0,
        accounts: 0,
        reasons: {},
        ruleVersions: {},
      };
      mocks.fetchPilotage.mockResolvedValue({
        ...data,
        signalFeedback: {
          generatedAt: "2026-11-10T12:00:00Z",
          windowDays: 90,
          signals: {
            market_gap_band: empty,
            points_to_verify: empty,
            pepite: { ...base, ruleVersions: { "pepite-v1": 8, "pepite-v2": 2 } },
          },
        },
      });
      renderPage();

      const line = await screen.findByTestId("pepite-rule-versions");
      expect(line.textContent).toBe(`Par version de la règle : pepite-v1 8 · pepite-v2 ${MASKED}`);
    });

    it("shows no version line when none is reported", async () => {
      mocks.fetchPilotage.mockResolvedValue({
        ...data,
        signalFeedback: unavailableSaleSignalFeedback(),
      });
      renderPage();

      await screen.findByRole("heading", { name: "Retours sur les signaux d’une vente" });
      expect(screen.queryByTestId("pepite-rule-versions")).toBeNull();
    });
  });

  describe("carte « Questionnaire de la liste d’attente »", () => {
    const survey = (overrides: Record<string, unknown> = {}) => ({
      generatedAt: "2026-11-10T12:00:00Z",
      answered: 14,
      profiles: { particulier: 8, marchand_de_biens: 3, avocat: 1, autre: 0, unanswered: 2 },
      priceTooExpensive: { answers: 12, medianEur: 120 },
      priceCheap: { answers: 6, medianEur: null },
      interviewAccepted: 4,
      minMedianAnswers: 10,
      ...overrides,
    });
    const line = (label: string) => screen.getByText(label).nextElementSibling?.textContent;

    it("shows the profiles, the medians (withheld under 10 answers) and the interviews accepted", async () => {
      mocks.fetchPilotage.mockResolvedValue({ ...data, offerOpeningSurvey: survey() });
      renderPage();

      await screen.findByRole("heading", { name: "Questionnaire de la liste d’attente" });
      expect(line("Réponses au questionnaire")).toBe("14");
      expect(line("Particulier")).toBe("8");
      expect(line("Marchand de biens")).toBe(MASKED);
      expect(line("Médiane du prix jugé trop cher")).toBe("120\u00a0€");
      expect(line("Médiane du prix jugé bon marché")).toBe("moins de 10 réponses");
      expect(line("Ont accepté un entretien")).toBe(MASKED);
    });

    it("says « non mesuré » without the aggregate, and warns that the prices are declarative", async () => {
      mocks.fetchPilotage.mockResolvedValue(data);
      renderPage();

      await screen.findByRole("heading", { name: "Questionnaire de la liste d’attente" });
      expect(line("Réponses au questionnaire")).toBe(NOT_MEASURED);
      expect(line("Médiane du prix jugé trop cher")).toBe(NOT_MEASURED);
      expect(document.body.textContent).toContain("ne mesurent pas une intention d’achat");
    });
  });

  describe("activation, Discovery unlocks and purchases, and interviews", () => {
    const activation = {
      generatedAt: "2026-11-10T12:00:00Z",
      windows: [
        {
          days: 7 as const,
          signups: 20,
          confirmed: 16,
          activated: 8,
          openedDetail: 6,
          addedFavorite: 4,
          createdAlert: 3,
        },
        {
          days: 30 as const,
          signups: 80,
          confirmed: 60,
          activated: 33,
          openedDetail: 25,
          addedFavorite: 14,
          createdAlert: 10,
        },
      ],
      discoveryUnlocks: {
        discoveryAccounts: 120,
        months: [
          {
            monthStart: "2026-10-31T23:00:00Z",
            partial: true,
            unlockedFree: 18,
            purchasedOne: 6,
            purchases: 9,
          },
          {
            monthStart: "2026-09-30T22:00:00Z",
            partial: false,
            unlockedFree: 30,
            purchasedOne: 3,
            purchases: 3,
          },
        ],
      },
    };
    const inside = (selector: string, label: string) =>
      within(document.querySelector(selector) as HTMLElement).getByText(label).nextElementSibling
        ?.textContent;

    it("shows the activation, defined without the unlock quota, with the share of confirmed accounts", async () => {
      mocks.fetchPilotage.mockResolvedValue({ ...data, activation });
      renderPage();

      await screen.findByRole("heading", { name: "Activation des nouveaux comptes" });
      expect(document.body.textContent).toContain("ne dépend pas du quota de déblocages");
      const week = '[data-activation-window="7"]';
      expect(inside(week, "Comptes créés")).toBe("20");
      expect(inside(week, "Comptes activés")).toBe("8");
      expect(inside(week, "Part des comptes confirmés qui sont activés")).toBe("50 %");
      expect(inside(week, "ont créé une alerte")).toBe(MASKED);
      expect(inside('[data-activation-window="30"]', "ont ouvert une fiche en détail")).toBe("25");
    });

    it("says « non mesuré » for the activation without the aggregate", async () => {
      mocks.fetchPilotage.mockResolvedValue(data);
      renderPage();

      await screen.findByRole("heading", { name: "Activation des nouveaux comptes" });
      const values = Array.from(document.querySelectorAll("[data-activation-window] dd")).map(
        (value) => value.textContent,
      );
      expect(values).toEqual(Array(14).fill(NOT_MEASURED));
    });

    it("shows the free unlock and the unit purchases of Discovery accounts, month by month", async () => {
      mocks.fetchPilotage.mockResolvedValue({ ...data, activation });
      renderPage();

      await screen.findByRole("heading", {
        name: "Comptes Découverte : déblocage gratuit et achats à l’unité",
      });
      expect(document.body.textContent).not.toContain("3 déblocages");
      const current = '[data-discovery-month="current"]';
      expect(inside(current, "ont pris leur déblocage gratuit")).toBe("18");
      expect(inside(current, "Part des comptes Découverte ayant pris leur déblocage gratuit")).toBe(
        "15 %",
      );
      expect(inside(current, "ont acheté au moins une vente")).toBe("6");
      expect(inside(current, "Part des comptes Découverte ayant acheté")).toBe("5 %");
      expect(inside(current, "Achats payés (comptes encore Découverte aujourd’hui)")).toBe("9");
      const previous = '[data-discovery-month="previous"]';
      expect(inside(previous, "ont pris leur déblocage gratuit")).toBe("30");
      expect(inside(previous, "ont acheté au moins une vente")).toBe(MASKED);
      expect(inside(previous, "Achats payés (comptes encore Découverte aujourd’hui)")).toBe(MASKED);
    });

    it("says « non mesuré » for the Discovery unlocks and purchases without the aggregate", async () => {
      mocks.fetchPilotage.mockResolvedValue(data);
      renderPage();

      await screen.findByRole("heading", {
        name: "Comptes Découverte : déblocage gratuit et achats à l’unité",
      });
      const values = Array.from(document.querySelectorAll("[data-discovery-month] dd")).map(
        (value) => value.textContent,
      );
      expect(values).toEqual(Array(10).fill(NOT_MEASURED));
    });

    it("computes shares without ever turning a missing figure into 0 %", () => {
      expect(formatShare(6, 120)).toBe("5 %");
      expect(formatShare(5, 120)).toBe("4 %");
      expect(formatShare(null, 20)).toBe(NOT_MEASURED);
      expect(formatShare(3, null)).toBe(NOT_MEASURED);
      expect(formatShare(3, 0)).toBe(NOT_MEASURED);
      expect(formatShare(2, 4)).toBe(MASKED);
    });

    it("never shows a share whose complement is under 5: it would come back by difference", () => {
      expect(formatShare(116, 120)).toBe(MASKED);
      expect(formatShare(120, 120)).toBe(MASKED);
      expect(formatShare(115, 120)).toBe("96 %");
      const feedback = { notRelevant: 0, accounts: 9, reasons: {}, ruleVersions: {} };
      expect(formatUsefulShare({ ...feedback, total: 12, useful: 9 })).toBe(MASKED);
      expect(formatUsefulShare({ ...feedback, total: 14, useful: 9 })).toBe("64 %");
    });

    it("never shows a share whose numerator is under 5, zero included", () => {
      expect(formatShare(0, 20)).toBe(MASKED);
      expect(formatShare(4, 120)).toBe(MASKED);
      const feedback = { notRelevant: 0, accounts: 9, reasons: {}, ruleVersions: {} };
      expect(formatUsefulShare({ ...feedback, total: 40, useful: 4 })).toBe(MASKED);
      expect(formatUsefulShare({ ...feedback, total: 40, useful: 0 })).toBe(MASKED);
      expect(formatUsefulShare({ ...feedback, total: 40, useful: 5 })).toBe("13 %");
      expect(formatUsefulShare({ ...feedback, total: 3, useful: 3 })).toBe(MASKED);
      expect(formatUsefulShare(null)).toBe(NOT_MEASURED);
    });

    it("loads the people who accepted an interview only when the administrator asks", async () => {
      mocks.fetchPilotage.mockResolvedValue({ ...data, offerOpeningSurvey: undefined });
      mocks.fetchInterviewees.mockResolvedValue({
        total: 2,
        interviewees: [
          {
            consentedAt: "2026-11-07T09:00:00Z",
            profile: "marchand_de_biens",
            email: "m@example.test",
          },
          { consentedAt: "2026-11-05T09:00:00Z", profile: null, email: "a@example.test" },
        ],
      });
      renderPage();

      await screen.findByRole("heading", { name: "Questionnaire de la liste d’attente" });
      expect(mocks.fetchInterviewees).not.toHaveBeenCalled();
      expect(document.body.textContent).not.toContain("m@example.test");

      fireEvent.click(screen.getByRole("button", { name: "Afficher la liste" }));
      const table = await screen.findByTestId("interviewees");
      expect(mocks.fetchInterviewees).toHaveBeenCalledTimes(1);
      const rows = within(table)
        .getAllByRole("row")
        .slice(1)
        .map((row) =>
          within(row)
            .getAllByRole("cell")
            .map((cell) => cell.textContent),
        );
      expect(rows[0][1]).toBe("Marchand de biens");
      expect(rows[0][2]).toBe("m@example.test");
      expect(rows[1].slice(1)).toEqual(["Profil non renseigné", "a@example.test"]);
    });

    it("says so when nobody accepted an interview, and when the list cannot be loaded", async () => {
      mocks.fetchPilotage.mockResolvedValue(data);
      mocks.fetchInterviewees.mockResolvedValueOnce({ total: 0, interviewees: [] });
      renderPage();
      await screen.findByRole("heading", { name: "Questionnaire de la liste d’attente" });
      fireEvent.click(screen.getByRole("button", { name: "Afficher la liste" }));
      expect(await screen.findByText("Personne n’a encore accepté d’entretien.")).toBeTruthy();
      cleanup();

      mocks.fetchInterviewees.mockRejectedValue(new Error("Liste indisponible"));
      renderPage();
      await screen.findByRole("heading", { name: "Questionnaire de la liste d’attente" });
      fireEvent.click(screen.getByRole("button", { name: "Afficher la liste" }));
      expect((await screen.findByRole("alert")).textContent).toContain("Liste indisponible");
    });
  });

  describe("carte « Paiements et accès payants »", () => {
    const counts = {
      purchasesStarted: "masked" as const,
      purchasesPaid: 11,
      purchasesPaidUnlocked: "masked" as const,
      purchasesPaidCredit: "masked" as const,
      purchasesRefunded: "masked" as const,
      purchasesDisputed: "masked" as const,
      purchasesDisputeLost: "masked" as const,
      unlocksFree: 6,
      unlocksCredit: 7,
      subscriptionsStarted: "masked" as const,
      cancellationsRequested: 5,
    };
    const billing: AdminBillingPilotage = {
      last30Days: counts,
      subscriptions: {
        active: 12,
        cancelScheduled: "masked",
        pastDue: "masked",
        paused: "masked",
        trialing: "masked",
        manualGrants: 6,
      },
    };
    const lines = (selector: string) =>
      Object.fromEntries(
        [...(document.querySelector(selector) as HTMLElement).querySelectorAll("dt")].map(
          (term) => [term.textContent, term.nextElementSibling?.textContent],
        ),
      );

    it("shows the purchases, unlocks and subscription flows of the last 30 days, masked by the server", async () => {
      mocks.fetchPilotage.mockResolvedValue({ ...data, billing });
      renderPage();

      await screen.findByRole("heading", { name: "Paiements et accès payants" });
      expect(lines("[data-billing-last-30-days]")).toEqual({
        "Achats à l’unité payés": "11",
        "dont vente débloquée": SERVER_MASKED,
        "dont crédit pour une autre vente": SERVER_MASKED,
        "Payés puis remboursés": SERVER_MASKED,
        "Payés puis contestés (litige en cours)": SERVER_MASKED,
        "Payés puis litige perdu": SERVER_MASKED,
        "Paiements démarrés (tous états)": SERVER_MASKED,
        "Déblocages gratuits": "6",
        "Déblocages par crédit": "7",
        "Nouveaux abonnements Analyse": SERVER_MASKED,
        "Résiliations demandées": "5",
      });
      // Une seule fenêtre, de jours complets : rien sur 7 jours, que l'on pourrait confronter aux 30 jours.
      expect(document.querySelectorAll("[data-billing-last-30-days] h3")).toHaveLength(1);
      expect(document.querySelector("[data-billing-last-30-days] h3")?.textContent).toBe(
        "30 derniers jours complets, hors aujourd’hui (jours civils de Paris)",
      );
      const cells = [...document.querySelectorAll("[data-billing-last-30-days] dd")];
      expect(cells.every((value) => value.classList.contains("font-semibold"))).toBe(true);
    });

    it("shows the Analyse subscriptions now, the hand-granted accesses apart", async () => {
      mocks.fetchPilotage.mockResolvedValue({ ...data, billing });
      renderPage();

      await screen.findByRole("heading", { name: "Paiements et accès payants" });
      expect(lines("[data-billing-subscriptions]")).toEqual({
        "Abonnements Stripe avec accès ouvert": "12",
        "dont résiliation programmée": SERVER_MASKED,
        "En impayé": SERVER_MASKED,
        Suspendus: SERVER_MASKED,
        "En essai": SERVER_MASKED,
        "Accès accordés à la main (hors Stripe)": "6",
      });
    });

    it("computes no share and names no amount", async () => {
      mocks.fetchPilotage.mockResolvedValue({ ...data, billing });
      renderPage();

      const heading = await screen.findByRole("heading", { name: "Paiements et accès payants" });
      let card: HTMLElement = heading;
      while (!card.querySelector("[data-billing-subscriptions]")) card = card.parentElement!;
      expect(card.textContent).not.toMatch(/%|€|7 jours/);
      expect(card.textContent).toContain("aucun montant");
    });

    it("says « non mesuré » without the aggregate or when it could not be read", async () => {
      for (const response of [data, { ...data, billing: unavailableBillingPilotage() }]) {
        mocks.fetchPilotage.mockResolvedValue(response);
        renderPage();

        await screen.findByRole("heading", { name: "Paiements et accès payants" });
        const cells = Array.from(
          document.querySelectorAll(
            "[data-billing-last-30-days] dd, [data-billing-subscriptions] dd",
          ),
        );
        expect(cells.map((value) => value.textContent)).toEqual(Array(17).fill(NOT_MEASURED));
        // Une donnée absente s'affiche en petit et plus pâle, d'après la donnée et non son libellé.
        expect(cells.every((value) => value.classList.contains("text-xs"))).toBe(true);
        cleanup();
      }
    });

    it("uses none of the words the site never displays", async () => {
      mocks.fetchPilotage.mockResolvedValue({ ...data, billing });
      renderPage();

      await screen.findByRole("heading", { name: "Paiements et accès payants" });
      expect(document.body.textContent).not.toMatch(
        /conseil|recommand|garanti|décote|bonne affaire/i,
      );
    });
  });

  describe("carte « Lecture par IA des dossiers »", () => {
    const dossierAi: AdminDossierAiPilotage = {
      last30Days: {
        dossier_question: {
          total: 41,
          served: 30,
          no_documents: "masked",
          invalid_question: "masked",
          no_access: 6,
          quota_reached: "masked",
          not_configured: "masked",
          failed: "masked",
        },
        listing_gaps: {
          total: "masked",
          served: 9,
          served_cached: 120,
          withheld: "masked",
          pending: 5,
          excluded: "masked",
          no_documents: 7,
          quota_reached: "masked",
          not_configured: "masked",
          failed: "masked",
        },
      },
    };
    const lines = (selector: string) =>
      Object.fromEntries(
        [...(document.querySelector(selector) as HTMLElement).querySelectorAll("dt")].map(
          (term) => [term.textContent, term.nextElementSibling?.textContent],
        ),
      );
    const card = async () => {
      const heading = await screen.findByRole("heading", { name: "Lecture par IA des dossiers" });
      let element: HTMLElement = heading;
      while (!element.querySelector("[data-dossier-ai]")) element = element.parentElement!;
      return element;
    };

    it("shows, for each operation, the requests of the last 30 days by outcome, masked by the server", async () => {
      mocks.fetchPilotage.mockResolvedValue({ ...data, dossierAi });
      renderPage();

      await card();
      expect(lines('[data-dossier-ai="dossier_question"]')).toEqual({
        "Questions envoyées": "41",
        "dont réponse rendue": "30",
        "dont aucune pièce lisible": SERVER_MASKED,
        "dont question vide, trop courte ou trop longue": SERVER_MASKED,
        "dont compte sans accès à la vente": "6",
        "dont plafond du jour atteint": SERVER_MASKED,
        "dont fonction coupée (pas de clé)": SERVER_MASKED,
        "dont échec (panne du modèle ou du site)": SERVER_MASKED,
      });
      expect(lines('[data-dossier-ai="listing_gaps"]')).toEqual({
        "Comparaisons demandées": SERVER_MASKED,
        "dont calculée et rendue": "9",
        "dont rendue depuis le résultat gardé": "120",
        "dont retenue par nos contrôles": SERVER_MASKED,
        "dont lecture des pièces pas encore faite": "5",
        "dont vente exclue de la lecture automatique": SERVER_MASKED,
        "dont aucune pièce lue ou aucun point relevé": "7",
        "dont plafond du jour atteint": SERVER_MASKED,
        "dont fonction coupée (pas de clé)": SERVER_MASKED,
        "dont échec (panne du modèle ou du site)": SERVER_MASKED,
      });
    });

    it("computes no share, shows one window of full days only and says the count has no identifier", async () => {
      mocks.fetchPilotage.mockResolvedValue({ ...data, dossierAi });
      renderPage();

      const element = await card();
      expect(element.textContent).not.toMatch(/%|7 jours/);
      expect(element.textContent).toContain("30 derniers jours complets, hors aujourd’hui");
      expect(element.textContent).not.toContain("aujourd’hui compris");
      expect(element.textContent).toContain("sans identifiant : ni compte, ni vente, ni texte");
      expect(element.textContent).not.toMatch(/anonyme/);
      expect(element.textContent).toContain("Une question illisible est comptée avant la lecture");
      expect(element.textContent).toContain(`s’affichent « ${SERVER_MASKED} »`);
      expect(element.textContent).not.toMatch(/conseil|recommand|garanti|décote|bonne affaire/i);
    });

    it("says « non mesuré » without the aggregate or when it could not be read", async () => {
      for (const response of [data, { ...data, dossierAi: unavailableDossierAiPilotage() }]) {
        mocks.fetchPilotage.mockResolvedValue(response);
        renderPage();

        await card();
        const cells = Array.from(document.querySelectorAll("[data-dossier-ai] dd"));
        expect(cells.map((value) => value.textContent)).toEqual(Array(18).fill(NOT_MEASURED));
        expect(cells.every((value) => value.classList.contains("text-xs"))).toBe(true);
        cleanup();
      }
    });
  });

  it("lists the tokens of the AI readings by operation and model, « masqué » or « non mesuré » without them", async () => {
    mocks.fetchPilotage.mockResolvedValue({
      ...data,
      dossierAiTokens: {
        dossier_question: MASKED_COUNT,
        listing_gaps: [
          {
            model: "model-a",
            input: 1200,
            output: 340,
            cacheRead: 0,
            cacheWrite: 56_000,
            costUsd: 1.234,
          },
          { model: "model-b", input: 7, output: 8, cacheRead: 9, cacheWrite: 10, costUsd: null },
        ],
      },
    });
    renderPage();
    const table = await screen.findByTestId("dossier-ai-tokens");
    const rows = [...table.querySelectorAll("tbody tr")].map((row) =>
      [...row.querySelectorAll("td")].map((cell) => cell.textContent?.replace(/\s/g, " ")),
    );
    // Trois lignes et rien d'autre : un total redonnerait une ligne masquée par différence.
    expect(rows).toEqual([
      ["« Interroger le dossier »", SERVER_MASKED],
      ["« Ce que l’annonce ne dit pas »", "model-a", "1 200", "340", "0", "56 000", "1,23 $US"],
      ["« Ce que l’annonce ne dit pas »", "model-b", "7", "8", "9", "10", "tarif inconnu"],
    ]);
    expect(table.querySelector("tfoot")).toBeNull();
    expect(screen.getByText(/L’estimation est basse/).textContent).toContain(
      `relevé à la main le ${formatDate(DOSSIER_AI_PRICES_READ_ON)}`,
    );
    cleanup();

    mocks.fetchPilotage.mockResolvedValue({ ...data, dossierAiTokens: null });
    renderPage();
    expect((await screen.findByTestId("dossier-ai-tokens-empty")).textContent).toBe(NOT_MEASURED);
  });

  it("reports a loading failure and lets the administrator retry", async () => {
    mocks.fetchPilotage.mockRejectedValue(new Error("Pilotage indisponible"));
    renderPage();

    expect((await screen.findByRole("alert")).textContent).toContain("Pilotage indisponible");
    expect(screen.getByRole("button", { name: "Réessayer" })).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });
});
