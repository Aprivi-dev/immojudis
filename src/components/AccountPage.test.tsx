// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SETTINGS_ALERT_EMAIL_CONSENT_TEXTS } from "@/lib/alert-email-consent-texts/settings";
import type { SaleUnlockStatus } from "@/lib/sale-unlocks";

const mocks = vi.hoisted(() => ({
  plan: vi.fn(),
  overview: vi.fn(),
  preferences: vi.fn(),
  updatePreferences: vi.fn(),
  shareLinks: vi.fn(),
  disableShare: vi.fn(),
  investorProfile: vi.fn(),
}));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: { id: "u1", email: "a@b.test" } }) }));
vi.mock("@/lib/client-billing", () => ({ fetchAccessPlan: mocks.plan }));
vi.mock("@/lib/client-api", () => ({
  fetchSaleUnlocksOverview: mocks.overview,
  fetchNotificationPreferences: mocks.preferences,
  updateNotificationPreferences: mocks.updatePreferences,
  fetchPropertyReportShareLinks: mocks.shareLinks,
  disablePropertyReportShare: mocks.disableShare,
  fetchInvestorProfile: mocks.investorProfile,
}));
vi.mock("@/components/BillingActions", () => ({ BillingActions: () => <div>Actions</div> }));

import { AccountPage } from "./AccountPage";

const status = (overrides: Partial<SaleUnlockStatus> = {}): SaleUnlockStatus => ({
  saleId: null,
  unlocked: false,
  unlockable: true,
  analysisAccess: false,
  limit: 1,
  used: 1,
  remaining: 0,
  ...overrides,
});

function renderPage() {
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <AccountPage />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  mocks.plan.mockReset();
  mocks.overview.mockReset();
  mocks.preferences.mockReset();
  mocks.updatePreferences.mockReset();
  mocks.preferences.mockResolvedValue({ preferences: { alertEmailEnabled: false } });
  mocks.shareLinks.mockReset();
  mocks.shareLinks.mockResolvedValue({ links: [] });
  mocks.investorProfile.mockReset();
  mocks.investorProfile.mockResolvedValue({ profile: null });
});
afterEach(cleanup);

describe("AccountPage unlocks", () => {
  it("says whether the free unlock is used, and the way to the unlocked sales", async () => {
    mocks.plan.mockResolvedValue({
      plan: { plan: "decouverte", label: "Découverte", hasAnalysisAccess: false },
    });
    mocks.overview.mockResolvedValue({ status: status(), sales: [] });
    renderPage();

    expect(await screen.findByText("Déblocage du compte gratuit : utilisé")).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/ce mois-ci|Remis à/);
    expect(screen.getByRole("link", { name: "Mes ventes débloquées" }).getAttribute("href")).toBe(
      "/compte/ventes-debloquees",
    );
  });

  it("gives the number of unlock credits when there are some, and nothing otherwise", async () => {
    mocks.plan.mockResolvedValue({
      plan: { plan: "decouverte", label: "Découverte", hasAnalysisAccess: false },
    });
    mocks.overview.mockResolvedValue({ status: { ...status(), credits: 2 }, sales: [] });
    renderPage();
    expect((await screen.findByTestId("account-unlock-credits")).textContent).toBe(
      "2 crédits de déblocage disponibles",
    );
    cleanup();

    mocks.overview.mockResolvedValue({ status: status(), sales: [] });
    renderPage();
    await screen.findByText("Déblocage du compte gratuit : utilisé");
    expect(screen.queryByTestId("account-unlock-credits")).toBeNull();
  });

  it("says so, with the link, when the counter cannot be read", async () => {
    mocks.plan.mockResolvedValue({
      plan: { plan: "decouverte", label: "Découverte", hasAnalysisAccess: false },
    });
    mocks.overview.mockRejectedValue(new Error("indisponible"));
    renderPage();

    expect(
      await screen.findByText("Le suivi de votre déblocage est indisponible pour le moment."),
    ).toBeTruthy();
    expect(screen.getByRole("link", { name: "Mes ventes débloquées" })).toBeTruthy();
  });

  it("relit l'abonnement avec « Réessayer » quand sa lecture a échoué", async () => {
    mocks.plan.mockRejectedValueOnce(new Error("indisponible"));
    mocks.plan.mockResolvedValue({
      plan: { plan: "analyse", label: "Analyse", hasAnalysisAccess: true },
    });
    renderPage();

    await screen.findByText(/Impossible de lire votre abonnement/);
    fireEvent.click(screen.getByRole("button", { name: "Réessayer" }));
    expect(await screen.findByText("Analyse")).toBeTruthy();
    expect(screen.queryByText(/Impossible de lire votre abonnement/)).toBeNull();
  });

  it("does not mention unlocks to an Analyse account, which opens every sale", async () => {
    mocks.plan.mockResolvedValue({
      plan: { plan: "analyse", label: "Analyse", hasAnalysisAccess: true },
    });
    renderPage();

    await screen.findByText("Analyse");
    expect(screen.queryByTestId("account-unlocks")).toBeNull();
    expect(mocks.overview).not.toHaveBeenCalled();
  });

  it("dit d'un essai prolongé qu'il est gratuit, sans portail ni résiliation", async () => {
    mocks.plan.mockResolvedValue({
      plan: {
        plan: "analyse",
        label: "Analyse",
        hasAnalysisAccess: true,
        launchOffer: true,
        trialExtension: true,
        trialEndsAt: "2026-12-01T13:05:00.000Z",
        currentPeriodEnd: "2026-12-01T13:05:00.000Z",
        billing: {
          status: "trialing",
          hasStripeCustomer: false,
          hasStripeSubscription: false,
          graceEndsAt: null,
        },
      },
    });
    renderPage();

    const status = await screen.findByTestId("account-launch-offer");
    expect(status.textContent).toBe(
      "Essai gratuit prolongé jusqu’au 1er décembre 2026 à 14 h 05 ; rien ne devient payant automatiquement. À son terme, votre compte revient à l’offre Découverte, gratuite.",
    );
    expect(screen.getByText("Analyse · essai gratuit prolongé")).toBeTruthy();
    expect(screen.queryByText(/portail sécurisé Stripe/)).toBeNull();
    expect(screen.queryByText(/accès jusqu’au/)).toBeNull();
    expect(screen.getByTestId("account-offer-end")).toBeTruthy();
    expect(screen.getByTestId("account-offer-end-date").textContent).toBe(
      "Votre essai gratuit, prolongé, se termine le 1er décembre 2026 à 14 h 05.",
    );
  });

  it("annonce dans l'application la fin de l'essai d'un compte non prolongé, sans email", async () => {
    mocks.plan.mockResolvedValue({
      plan: {
        plan: "analyse",
        label: "Analyse",
        hasAnalysisAccess: true,
        launchOffer: true,
        trialEndsAt: "2026-11-01T13:05:00.000Z",
        currentPeriodEnd: null,
      },
    });
    renderPage();

    expect((await screen.findByTestId("account-offer-end-date")).textContent).toBe(
      "Votre essai gratuit se termine le 1er novembre 2026 à 14 h 05.",
    );
  });

  it("dit la date de fin de la prolongation, et non celle de l'essai d'origine, une fois l'essai fini", async () => {
    mocks.plan.mockResolvedValue({
      plan: {
        plan: "decouverte",
        label: "Découverte",
        hasAnalysisAccess: false,
        trialEndedAt: "2026-11-20T09:00:00.000Z",
      },
    });
    mocks.overview.mockResolvedValue({ status: status(), sales: [] });
    renderPage();

    expect((await screen.findByTestId("account-trial-ended")).textContent).toContain(
      "s’est terminé le 20 novembre 2026",
    );
  });

  it("keeps the subscription actions next to the counter", async () => {
    mocks.plan.mockResolvedValue({
      plan: { plan: "decouverte", label: "Découverte", hasAnalysisAccess: false },
    });
    mocks.overview.mockResolvedValue({ status: status({ used: 0, remaining: 1 }), sales: [] });
    renderPage();
    expect(await screen.findByText("Déblocage du compte gratuit : disponible")).toBeTruthy();
    expect(screen.getByText("Actions")).toBeTruthy();
  });

  it("regroupe l'espace personnel dans « Mon espace », avec les ventes débloquées", async () => {
    mocks.plan.mockResolvedValue({
      plan: { plan: "decouverte", label: "Découverte", hasAnalysisAccess: false },
    });
    mocks.overview.mockResolvedValue({ status: status(), sales: [] });
    renderPage();

    const space = within(await screen.findByRole("region", { name: "Mon espace" }));
    await screen.findByText("Déblocage du compte gratuit : utilisé");
    const hrefs = space.getAllByRole("link").map((link) => link.getAttribute("href"));
    expect(hrefs).toEqual(["/favoris", "/alertes", "/compte/ventes-debloquees", "/comparaisons"]);
    expect(space.getByRole("link", { name: "Mes ventes" })).toBeTruthy();
    expect(space.getByRole("link", { name: "Mes ventes débloquées" })).toBeTruthy();
  });

  it.each([
    [
      "decouverte",
      false,
      "Vos ventes suivies et débloquées, sur tous vos appareils.",
      "Déblocage du compte gratuit : utilisé",
    ],
    ["analyse", true, "Les ventes que vous suivez, sur tous vos appareils.", "Analyse"],
  ])("décrit « Mes ventes » selon l'offre : %s", async (plan, hasAnalysisAccess, text, loaded) => {
    let answer!: (value: unknown) => void;
    mocks.plan.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    mocks.overview.mockResolvedValue({ status: status(), sales: [] });
    renderPage();
    const description = () => {
      const link = screen.getByRole("link", { name: "Mes ventes" });
      return document.getElementById(link.getAttribute("aria-describedby")!)?.textContent;
    };
    // Tant que l'offre n'est pas connue.
    expect(description()).toBe("Les ventes que vous suivez, sur tous vos appareils.");

    answer({ plan: { plan, label: "Analyse", hasAnalysisAccess } });
    await screen.findByText(loaded);
    expect(description()).toBe(text);
  });

  it("n'y met pas « Mes ventes débloquées » pour un compte Analyse", async () => {
    mocks.plan.mockResolvedValue({
      plan: { plan: "analyse", label: "Analyse", hasAnalysisAccess: true },
    });
    renderPage();

    const space = within(await screen.findByRole("region", { name: "Mon espace" }));
    await screen.findByText("Analyse");
    expect(space.getAllByRole("link").map((link) => link.getAttribute("href"))).toEqual([
      "/favoris",
      "/alertes",
      "/comparaisons",
    ]);
  });

  it("propose dans « Notifications » le même interrupteur d'email que la cloche, décoché par défaut", async () => {
    mocks.plan.mockResolvedValue({
      plan: { plan: "decouverte", label: "Découverte", hasAnalysisAccess: false },
    });
    mocks.overview.mockResolvedValue({ status: status(), sales: [] });
    mocks.updatePreferences.mockResolvedValue({ preferences: { alertEmailEnabled: true } });
    renderPage();

    const notifications = within(await screen.findByRole("region", { name: "Notifications" }));
    const checkbox = (await notifications.findByRole("checkbox")) as HTMLInputElement;
    await waitFor(() => expect(checkbox.disabled).toBe(false));
    expect(checkbox.checked).toBe(false);
    expect(
      notifications.getByText("Cochez pour recevoir un email récapitulatif chaque semaine"),
    ).toBeTruthy();

    fireEvent.click(checkbox);
    await waitFor(() => expect(mocks.updatePreferences).toHaveBeenCalled());
    expect(mocks.updatePreferences.mock.calls[0][0]).toEqual({
      alertEmailEnabled: true,
      alertEmailConsentTextVersion: SETTINGS_ALERT_EMAIL_CONSENT_TEXTS.weekly.version,
      consentSource: "settings",
    });
  });

  it("propose les rappels d'audience, décochés et distincts des alertes, quand l'envoi est ouvert", async () => {
    mocks.plan.mockResolvedValue({
      plan: { plan: "decouverte", label: "Découverte", hasAnalysisAccess: false },
    });
    mocks.overview.mockResolvedValue({ status: status(), sales: [] });
    mocks.preferences.mockResolvedValue({
      preferences: { alertEmailEnabled: false, saleRemindersEnabled: false },
      saleRemindersAvailable: true,
    });
    mocks.updatePreferences.mockResolvedValue({});
    renderPage();

    const notifications = within(await screen.findByRole("region", { name: "Notifications" }));
    await waitFor(() => expect(notifications.getAllByRole("checkbox")).toHaveLength(2));
    const boxes = notifications.getAllByRole("checkbox") as HTMLInputElement[];
    expect(boxes.every((box) => !box.checked)).toBe(true);
    await waitFor(() => expect(boxes.every((box) => !box.disabled)).toBe(true));
    fireEvent.click(boxes[1]);
    await waitFor(() => expect(mocks.updatePreferences).toHaveBeenCalled());
    expect(mocks.updatePreferences.mock.calls[0][0]).toEqual({
      saleRemindersEnabled: true,
      consentSource: "settings",
    });
  });

  it("propose le récapitulatif hebdomadaire et l'alerte de résultat, décochés et distincts, quand chaque envoi est ouvert", async () => {
    mocks.plan.mockResolvedValue({
      plan: { plan: "decouverte", label: "Découverte", hasAnalysisAccess: false },
    });
    mocks.overview.mockResolvedValue({ status: status(), sales: [] });
    mocks.preferences.mockResolvedValue({
      preferences: {
        alertEmailEnabled: false,
        saleRemindersEnabled: false,
        weeklyDigestEnabled: false,
        weeklyDigestWeekday: 2,
        saleResultsEnabled: false,
      },
      // Les rappels restent fermés : chaque email a son propre interrupteur.
      saleRemindersAvailable: false,
      weeklyDigestAvailable: true,
      saleResultsAvailable: true,
    });
    mocks.updatePreferences.mockResolvedValue({});
    renderPage();

    const notifications = within(await screen.findByRole("region", { name: "Notifications" }));
    await waitFor(() => expect(notifications.getAllByRole("checkbox")).toHaveLength(3));
    const boxes = notifications.getAllByRole("checkbox") as HTMLInputElement[];
    expect(boxes.every((box) => !box.checked)).toBe(true);
    // Le jour d'envoi n'est proposé qu'une fois le récapitulatif activé.
    expect(notifications.queryByRole("combobox")).toBeNull();
    fireEvent.click(notifications.getByLabelText(/Recevoir « Ma semaine »/));
    await waitFor(() => expect(mocks.updatePreferences).toHaveBeenCalled());
    expect(mocks.updatePreferences.mock.calls[0][0]).toEqual({
      weeklyDigestEnabled: true,
      consentSource: "settings",
    });
  });

  it("propose les nouveautés et offres après « Ma semaine », décochées, seulement quand la case est ouverte", async () => {
    mocks.plan.mockResolvedValue({
      plan: { plan: "decouverte", label: "Découverte", hasAnalysisAccess: false },
    });
    mocks.overview.mockResolvedValue({ status: status(), sales: [] });
    mocks.preferences.mockResolvedValue({
      preferences: {
        alertEmailEnabled: false,
        weeklyDigestEnabled: false,
        weeklyDigestWeekday: 2,
        marketingEmailsEnabled: false,
      },
      weeklyDigestAvailable: true,
      marketingEmailsAvailable: true,
    });
    mocks.updatePreferences.mockResolvedValue({});
    renderPage();

    const notifications = within(await screen.findByRole("region", { name: "Notifications" }));
    await waitFor(() => expect(notifications.getAllByRole("checkbox")).toHaveLength(3));
    const boxes = notifications.getAllByRole("checkbox") as HTMLInputElement[];
    expect(boxes.every((box) => !box.checked)).toBe(true);
    const marketing = notifications.getByLabelText(/Nouveautés et offres/);
    expect(boxes.at(-1)).toBe(marketing);
    fireEvent.click(marketing);
    await waitFor(() => expect(mocks.updatePreferences).toHaveBeenCalled());
    expect(mocks.updatePreferences.mock.calls[0][0]).toEqual({
      marketingEmailsEnabled: true,
      consentSource: "settings",
    });
  });

  it("ne montre que la case des alertes tant que les rappels d'audience ne sont pas ouverts", async () => {
    mocks.plan.mockResolvedValue({
      plan: { plan: "decouverte", label: "Découverte", hasAnalysisAccess: false },
    });
    mocks.overview.mockResolvedValue({ status: status(), sales: [] });
    mocks.preferences.mockResolvedValue({
      preferences: { alertEmailEnabled: false, saleRemindersEnabled: false },
      saleRemindersAvailable: false,
    });
    renderPage();

    const notifications = within(await screen.findByRole("region", { name: "Notifications" }));
    await notifications.findByRole("checkbox");
    await waitFor(() => expect(mocks.preferences).toHaveBeenCalled());
    expect(notifications.getAllByRole("checkbox")).toHaveLength(1);
    expect(screen.queryByText("Rappels d’audience et avertissements")).toBeNull();
  });
});

describe("AccountPage : mise en page et couleurs de la charte (repasse design n° 12 et 15)", () => {
  it("suit la mise en page des pages de compte : surtitre « Mon espace », titre de page, sans décalage codé en dur", async () => {
    mocks.plan.mockResolvedValue({
      plan: { plan: "analyse", label: "Analyse", hasAnalysisAccess: true },
    });
    renderPage();

    const title = await screen.findByRole("heading", { level: 1, name: "Mon compte" });
    const main = title.closest("main")!;
    expect(main.id).toBe("contenu");
    expect(main.className).not.toMatch(/pt-28/);
    expect(title.previousElementSibling?.textContent).toBe("Mon espace");
  });

  it("dit un paiement échoué en jeton « warning » et la suppression du compte en variante danger", async () => {
    mocks.plan.mockResolvedValue({
      plan: {
        plan: "analyse",
        label: "Analyse",
        hasAnalysisAccess: true,
        billing: {
          status: "past_due",
          hasStripeCustomer: true,
          hasStripeSubscription: true,
          graceEndsAt: null,
        },
      },
    });
    const { container } = renderPage();

    const pastDue = await screen.findByText(/Votre dernier paiement a échoué/);
    expect(pastDue.className).toContain("bg-warning-tint");
    const removal = screen.getByRole("link", { name: "Demander la suppression de mon compte" });
    expect(removal.className).toContain("text-danger");
    expect(removal.className).toContain("min-h-11");
    expect(container.innerHTML).not.toMatch(/\b(?:text|bg|border)-(?:red|amber|emerald)-\d/);
  });

  const pausedPlan = (suspendedByDispute: boolean) => ({
    plan: {
      plan: "decouverte",
      label: "Découverte",
      hasAnalysisAccess: false,
      currentPeriodEnd: "2026-12-20T12:00:00.000Z",
      // Comme la réponse réelle : l'essai à l'inscription d'un abonné est terminé depuis longtemps.
      trialEndedAt: "2026-10-01T12:00:00.000Z",
      billing: {
        status: "paused",
        hasStripeCustomer: true,
        hasStripeSubscription: true,
        graceEndsAt: null,
        suspendedByDispute,
      },
    },
  });

  it("dit la suspension pendant une contestation en jeton « warning », à la place de l'impayé", async () => {
    mocks.plan.mockResolvedValue(pausedPlan(true));
    mocks.overview.mockResolvedValue(status());
    renderPage();

    const notice = await screen.findByTestId("account-dispute-suspension");
    expect(notice.textContent).toBe(
      "Abonnement suspendu Votre banque nous a informés de la contestation d’un paiement de votre abonnement. Votre accès Analyse est suspendu jusqu’à la fin de la contestation, et aucun prélèvement n’est effectué pendant cette suspension. Vous pouvez résilier à tout moment avec le bouton « Résilier mon abonnement » ci-dessous ; votre compte Découverte et vos données restent accessibles.",
    );
    // Titre sur sa propre ligne, annoncé sans interrompre la lecture.
    const title = notice.querySelector("strong");
    expect(title?.textContent).toBe("Abonnement suspendu");
    expect(title?.className).toContain("block");
    expect(notice.getAttribute("role")).toBe("status");
    expect(notice.className).toContain("bg-warning-tint");
    // La fin de l'essai (« il faudra y souscrire ») ne concerne pas un abonné suspendu.
    expect(screen.queryByTestId("account-trial-ended")).toBeNull();
    expect(screen.queryByText(/il faudra y souscrire/)).toBeNull();
    // Période en cours peut-être impayée : la résiliation se dit sans « période payée ».
    expect(screen.getByText(/portail sécurisé Stripe/).textContent).toContain(
      "La résiliation prend effet à la fin de la période mensuelle en cours.",
    );
    expect(screen.queryByText(/Votre dernier paiement a échoué/)).toBeNull();
    expect(screen.queryByText(/prochaine échéance/)).toBeNull();
  });

  it.each([
    [{ kind: "renews", amountCents: 5_900 }, "Prochain prélèvement : 59 € TTC le 23 janvier 2027."],
    [
      { kind: "ends" },
      "Résiliation enregistrée. Accès ouvert jusqu’au 23 janvier 2027, aucun autre prélèvement.",
    ],
  ])("dit ce qui arrive à la fin de la période : %o", async (renewal, text) => {
    const plan = pausedPlan(false).plan;
    mocks.plan.mockResolvedValue({
      plan: {
        ...plan,
        plan: "analyse",
        hasAnalysisAccess: true,
        currentPeriodEnd: "2027-01-23T10:00:00.000Z",
        billing: { ...plan.billing, status: "active", renewal },
      },
    });
    mocks.overview.mockResolvedValue(status());
    renderPage();

    const line = await screen.findByTestId("account-renewal");
    expect(line.textContent?.replace(/[\u00a0\u202f]/g, " ")).toBe(text);
    expect(screen.queryByText(/prochaine échéance/)).toBeNull();
    // Déjà résilié : l'aide ne cite plus le bouton de résiliation, absent.
    expect(screen.getByText(/portail sécurisé Stripe/)).toBeTruthy();
    expect(screen.queryAllByText(/Résilier/).length === 0).toBe(renewal.kind === "ends");
    expect(screen.getByRole("link", { name: "Renoncer au contrat ici" })).toBeTruthy();
  });

  it("échéance incertaine : la date neutre, sans prélèvement ni résiliation annoncés", async () => {
    const plan = pausedPlan(false).plan;
    mocks.plan.mockResolvedValue({
      plan: {
        ...plan,
        plan: "analyse",
        hasAnalysisAccess: true,
        currentPeriodEnd: "2027-01-23T10:00:00.000Z",
        billing: { ...plan.billing, status: "active" },
      },
    });
    mocks.overview.mockResolvedValue(status());
    renderPage();

    expect(await screen.findByText(/prochaine échéance/)).toBeTruthy();
    expect(screen.queryByTestId("account-renewal")).toBeNull();
  });

  it("n'affiche jamais les deux avertissements ensemble", async () => {
    const plan = pausedPlan(true);
    mocks.plan.mockResolvedValue({
      plan: { ...plan.plan, billing: { ...plan.plan.billing, status: "past_due" } },
    });
    mocks.overview.mockResolvedValue(status());
    renderPage();

    await screen.findByTestId("account-dispute-suspension");
    expect(screen.queryByText(/Votre dernier paiement a échoué/)).toBeNull();
  });

  it("explique une suspension sans litige, sans parler de contestation ni d'essai", async () => {
    mocks.plan.mockResolvedValue(pausedPlan(false));
    mocks.overview.mockResolvedValue(status());
    renderPage();

    const notice = await screen.findByTestId("account-suspension");
    expect(notice.textContent).toBe(
      "Abonnement suspendu Votre accès aux outils Analyse est suspendu : un paiement n’a pas abouti, ou l’abonnement a été mis en pause. Vérifiez votre moyen de paiement avec « Gérer mon abonnement » ci-dessous. Si tout est en ordre, écrivez-nous depuis la page Contact.",
    );
    expect(within(notice).getByRole("link", { name: "la page Contact" }).getAttribute("href")).toBe(
      "/contact",
    );
    expect(screen.queryByTestId("account-dispute-suspension")).toBeNull();
    expect(screen.queryByText(/contestation/)).toBeNull();
    // Un seul message : l'abonnement existe, il n'y a pas à « y souscrire ».
    expect(screen.queryByTestId("account-trial-ended")).toBeNull();
  });

  const pastDuePlan = (hasAnalysisAccess: boolean) => ({
    plan: {
      plan: hasAnalysisAccess ? "analyse" : "decouverte",
      label: hasAnalysisAccess ? "Analyse" : "Découverte",
      hasAnalysisAccess,
      currentPeriodEnd: "2026-12-15T12:00:00.000Z",
      trialEndedAt: "2026-10-01T12:00:00.000Z",
      billing: {
        status: "past_due",
        hasStripeCustomer: true,
        hasStripeSubscription: true,
        graceEndsAt: "2026-12-22T12:00:00.000Z",
      },
    },
  });

  it("impayé pendant le délai : une seule date, celle de la fermeture de l'accès", async () => {
    mocks.plan.mockResolvedValue(pastDuePlan(true));
    renderPage();

    const notice = await screen.findByText(/Votre dernier paiement a échoué/);
    expect(notice.textContent).toBe(
      "Votre dernier paiement a échoué. Mettez à jour votre moyen de paiement avant le 22 décembre 2026 pour conserver l’accès aux outils Analyse.",
    );
    expect(document.body.textContent).not.toContain("15 décembre 2026");
  });

  it("impayé après le délai : dit que l'accès est fermé, et depuis quand", async () => {
    mocks.plan.mockResolvedValue(pastDuePlan(false));
    mocks.overview.mockResolvedValue(status());
    renderPage();

    const notice = await screen.findByText(/Votre dernier paiement a échoué/);
    expect(notice.textContent).toBe(
      "Votre dernier paiement a échoué et votre accès aux outils Analyse est fermé depuis le 22 décembre 2026. Pour le retrouver, mettez à jour votre moyen de paiement avec « Gérer mon abonnement » ci-dessous.",
    );
    expect(document.body.textContent).not.toMatch(/avant le|conserver l’accès/);
    expect(screen.queryByTestId("account-trial-ended")).toBeNull();
  });

  it.each([
    [
      "suspension",
      pausedPlan(false),
      "Abonnement suspendu Votre accès aux outils Analyse est suspendu : un paiement n’a pas abouti, ou l’abonnement a été mis en pause. Écrivez-nous depuis la page Contact.",
    ],
    [
      "impayé",
      pastDuePlan(false),
      "Votre dernier paiement a échoué et votre accès aux outils Analyse est fermé. Pour le retrouver, écrivez-nous depuis la page Contact.",
    ],
    [
      "contestation",
      pausedPlan(true),
      "Abonnement suspendu Votre banque nous a informés de la contestation d’un paiement de votre abonnement. Votre accès Analyse est suspendu jusqu’à la fin de la contestation, et aucun prélèvement n’est effectué pendant cette suspension. Votre compte Découverte et vos données restent accessibles.",
    ],
  ])("%s sans bouton affiché : le message n'en cite aucun", async (_label, { plan }, text) => {
    // Sans fin de période enregistrée, `BillingActions` n'a ni « Gérer » ni « Résilier ».
    mocks.plan.mockResolvedValue({
      plan: { ...plan, currentPeriodEnd: null, billing: { ...plan.billing, graceEndsAt: null } },
    });
    mocks.overview.mockResolvedValue(status());
    renderPage();

    const start = await screen.findByText(/Votre (?:dernier paiement|accès|banque)/);
    expect(start.closest("[role=status]")?.textContent).toBe(text);
    expect(document.body.textContent).not.toMatch(/Gérer mon abonnement|Résilier mon abonnement/);
  });

  it("n'explique le portail qu'à qui a le bouton, avec le bon nom", async () => {
    const free = { plan: "decouverte", label: "Découverte", hasAnalysisAccess: false };
    mocks.overview.mockResolvedValue(status());

    // Compte sans abonnement : ni bouton, ni aide.
    mocks.plan.mockResolvedValue({ plan: free });
    const { unmount } = renderPage();
    await screen.findByText("Découverte");
    expect(screen.queryByText(/portail sécurisé Stripe/)).toBeNull();
    unmount();

    // Ancien abonné : ses factures, rien à résilier.
    mocks.plan.mockResolvedValue({
      plan: {
        ...free,
        currentPeriodEnd: "2026-09-01T00:00:00.000Z",
        billing: {
          status: "cancelled",
          hasStripeCustomer: true,
          hasStripeSubscription: true,
          graceEndsAt: null,
        },
      },
    });
    renderPage();
    expect((await screen.findByText(/portail sécurisé Stripe/)).textContent).toBe(
      "« Voir mes factures » ouvre le portail sécurisé Stripe, où vous téléchargez les factures de votre ancien abonnement.",
    );
    expect(screen.queryByText(/Gérer mon abonnement|Résilier/)).toBeNull();
  });

  it("renvoie à la politique de confidentialité depuis « Mes données » et le profil d’investisseur", async () => {
    mocks.plan.mockResolvedValue({
      plan: { plan: "decouverte", label: "Découverte", hasAnalysisAccess: false },
    });
    mocks.overview.mockResolvedValue(status());
    renderPage();

    for (const heading of ["Mes données", "Mon profil d’investisseur"]) {
      const card = within(
        (await screen.findByRole("heading", { name: heading })).closest("section")!,
      );
      expect(
        card.getByRole("link", { name: "politique de confidentialité" }).getAttribute("href"),
      ).toBe("/privacy");
    }
    expect(screen.getByText(/seul notre hébergeur, Supabase, la stocke/)).toBeTruthy();
  });

  it.each(["active", "trialing", "past_due", "paused"])(
    "propose de renoncer au contrat depuis la carte Abonnement d'un abonnement Analyse (%s)",
    async (billingStatus) => {
      mocks.plan.mockResolvedValue({
        plan: {
          plan: "analyse",
          label: "Analyse",
          hasAnalysisAccess: true,
          currentPeriodEnd: "2027-01-09T09:00:00.000Z",
          billing: {
            status: billingStatus,
            hasStripeCustomer: true,
            hasStripeSubscription: true,
            graceEndsAt: null,
          },
        },
      });
      mocks.overview.mockResolvedValue(status());
      renderPage();

      const block = within(await screen.findByTestId("account-withdrawal"));
      expect(
        (await screen.findByRole("heading", { name: "Abonnement" }))
          .closest("section")
          ?.contains(screen.getByTestId("account-withdrawal")),
      ).toBe(true);
      expect(
        block.getByRole("heading", { name: "Arrêter l’abonnement ou y renoncer" }),
      ).toBeTruthy();
      expect(screen.getByTestId("account-withdrawal").textContent).toContain(
        "Résilier : vous arrêtez les prochains prélèvements. La résiliation prend effet à la fin de la période mensuelle en cours.",
      );
      expect(screen.getByTestId("account-withdrawal").textContent).toContain(
        "Renoncer au contrat : vous exercez votre droit de rétractation, dans le délai de 14 jours prévu à l’article 6 des conditions générales.",
      );
      expect(
        block.getByRole("link", { name: "Renoncer au contrat ici" }).getAttribute("href"),
      ).toBe("/renoncer-au-contrat");
      // La carte Mes données ne parle plus de rétractation.
      const data = (await screen.findByRole("heading", { name: "Mes données" })).closest(
        "section",
      )!;
      expect(data.textContent).toContain(
        "Demandez l’accès, la rectification ou l’effacement de vos données.",
      );
      expect(data.textContent).not.toMatch(/rétractation/);
    },
  );

  it("sans abonnement Analyse (compte Découverte, essai prolongé), pas de bloc « Arrêter l’abonnement ou y renoncer »", async () => {
    mocks.plan.mockResolvedValue({
      plan: { plan: "decouverte", label: "Découverte", hasAnalysisAccess: false },
    });
    mocks.overview.mockResolvedValue(status());
    const { unmount } = renderPage();
    await screen.findByRole("heading", { name: "Abonnement" });
    expect(screen.queryByTestId("account-withdrawal")).toBeNull();
    expect(screen.queryByRole("link", { name: "Renoncer au contrat ici" })).toBeNull();
    unmount();

    mocks.plan.mockResolvedValue({
      plan: {
        plan: "analyse",
        label: "Analyse",
        hasAnalysisAccess: true,
        launchOffer: true,
        trialExtension: true,
        trialEndsAt: "2026-12-01T13:05:00.000Z",
        currentPeriodEnd: "2026-12-01T13:05:00.000Z",
        billing: {
          status: "trialing",
          hasStripeCustomer: false,
          hasStripeSubscription: false,
          graceEndsAt: null,
        },
      },
    });
    renderPage();
    await screen.findByTestId("account-launch-offer");
    expect(screen.queryByTestId("account-withdrawal")).toBeNull();
  });

  it("place « Mes points à écarter » juste après le profil d’investisseur, grisé sans l’offre Analyse", async () => {
    mocks.plan.mockResolvedValue({
      plan: { plan: "decouverte", label: "Découverte", hasAnalysisAccess: false },
    });
    mocks.overview.mockResolvedValue(status());
    renderPage();

    expect(await screen.findByText("Réservé à l’offre Analyse.")).toBeTruthy();
    const headings = screen.getAllByRole("heading", { level: 2 }).map((item) => item.textContent);
    expect(headings[headings.indexOf("Mon profil d’investisseur") + 1]).toBe(
      "Mes points à écarter",
    );
    const fieldset = screen.getByRole("group", { name: "Mes points à écarter" });
    expect((fieldset as HTMLFieldSetElement).disabled).toBe(true);
  });
});

describe("AccountPage share links", () => {
  it("lets an account without the offer cut a link it shared when it had one", async () => {
    mocks.plan.mockResolvedValue({
      plan: { plan: "decouverte", label: "Découverte", hasAnalysisAccess: false },
    });
    mocks.overview.mockResolvedValue({ status: status(), sales: [] });
    mocks.shareLinks.mockResolvedValue({
      links: [
        {
          id: "report-1",
          sharedAt: "2026-12-01T10:00:00.000Z",
          expiresAt: "2026-12-31T10:00:00.000Z",
          title: "Maison à Bordeaux",
        },
      ],
    });
    renderPage();

    const section = await screen.findByRole("region", { name: "Mes liens de partage" });
    expect(within(section).getByText("Maison à Bordeaux")).toBeTruthy();
    expect(within(section).getByRole("button", { name: "Désactiver le lien" })).toBeTruthy();
  });

  it("sends the focus to the Notifications section when its last link is disabled", async () => {
    mocks.plan.mockResolvedValue({
      plan: { plan: "analyse", label: "Analyse", hasAnalysisAccess: true },
    });
    mocks.shareLinks.mockResolvedValue({
      links: [{ id: "report-1", sharedAt: null, expiresAt: null, title: "Maison à Bordeaux" }],
    });
    mocks.disableShare.mockResolvedValue({ reportId: "report-1", share: { enabled: false } });
    renderPage();

    fireEvent.click(await screen.findByRole("button", { name: "Désactiver le lien" }));

    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Notifications" })),
    );
    expect(screen.queryByRole("region", { name: "Mes liens de partage" })).toBeNull();
  });

  it("has no share links section without an active link", async () => {
    mocks.plan.mockResolvedValue({
      plan: { plan: "analyse", label: "Analyse", hasAnalysisAccess: true },
    });
    renderPage();

    await screen.findByText("Analyse");
    await waitFor(() => expect(mocks.shareLinks).toHaveBeenCalled());
    expect(screen.queryByText("Mes liens de partage")).toBeNull();
  });
});
