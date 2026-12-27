// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { responseError } from "@/lib/client-api-core";
import { LAUNCH_OFFER_ACCOUNT_TEXT, LAUNCH_OFFER_VISITOR_TEXT } from "@/lib/launch-offer";
import { BillingActions } from "./BillingActions";

const mocks = vi.hoisted(() => ({
  user: { id: "investor" } as { id: string } | null,
  loading: false,
  navigate: vi.fn(),
  fetchAccessPlan: vi.fn(),
  fetchBillingOffer: vi.fn(),
  fetchOfferOpeningNotification: vi.fn(),
  updateOfferOpeningNotification: vi.fn(),
  updateOfferOpeningSurvey: vi.fn(),
  launch: { active: false, pending: false },
  startAnalyseCheckout: vi.fn(),
  openBillingPortal: vi.fn(),
  openSubscriptionCancellation: vi.fn(),
  legalPublisherConfigurationStatus: vi.fn(),
  toastError: vi.fn(),
  track: vi.fn(),
  publisher: { entityName: null, contactEmail: null } as {
    entityName: string | null;
    contactEmail: string | null;
  },
}));
vi.mock("@/lib/product-events", () => ({ trackProductEvent: mocks.track }));

vi.mock("@/hooks/use-launch-offer", () => ({ useLaunchOffer: () => mocks.launch }));

vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({ user: mocks.user, loading: mocks.loading }),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mocks.navigate, replace: vi.fn(), refresh: vi.fn(), back: vi.fn() }),
}));

vi.mock("@/lib/client-billing", () => ({
  fetchAccessPlan: mocks.fetchAccessPlan,
  fetchBillingOffer: mocks.fetchBillingOffer,
  fetchOfferOpeningNotification: mocks.fetchOfferOpeningNotification,
  updateOfferOpeningNotification: mocks.updateOfferOpeningNotification,
  updateOfferOpeningSurvey: mocks.updateOfferOpeningSurvey,
  startAnalyseCheckout: mocks.startAnalyseCheckout,
  openBillingPortal: mocks.openBillingPortal,
  openSubscriptionCancellation: mocks.openSubscriptionCancellation,
}));

vi.mock("@/lib/legal-documents", () => ({
  LEGAL_DOCUMENTS: {
    terms: { version: "terms-v1" },
    privacy: { version: "privacy-v1" },
  },
  legalPublisherConfigurationStatus: mocks.legalPublisherConfigurationStatus,
  publicLegalPublisher: () => mocks.publisher,
  legalValue: (value: string | null, fallback = "À renseigner avant commercialisation") =>
    value ?? fallback,
}));

vi.mock("@/lib/toast", () => ({ toast: { error: mocks.toastError } }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.useRealTimers();
  window.history.replaceState(null, "", "/");
});

beforeEach(() => {
  mocks.user = { id: "investor" };
  mocks.loading = false;
  mocks.launch = { active: false, pending: false };
  mocks.fetchAccessPlan.mockResolvedValue({
    plan: { plan: "decouverte", currentPeriodEnd: null },
  });
  mocks.fetchBillingOffer.mockResolvedValue({
    configured: true,
    trialDays: 7,
    label: "Tarif récurrent indiqué au paiement",
  });
  mocks.fetchOfferOpeningNotification.mockResolvedValue({
    notification: { requested: false, consentedAt: null },
  });
  mocks.updateOfferOpeningNotification.mockResolvedValue({
    notification: { requested: true, consentedAt: "2026-10-20T10:00:00.000Z" },
  });
  mocks.updateOfferOpeningSurvey.mockResolvedValue({
    notification: { requested: true, consentedAt: "2026-10-20T10:00:00.000Z" },
  });
  mocks.startAnalyseCheckout.mockRejectedValue(new Error("test checkout arrêté"));
  mocks.openBillingPortal.mockRejectedValue(new Error("test portail arrêté"));
  mocks.openSubscriptionCancellation.mockRejectedValue(new Error("test résiliation arrêtée"));
  mocks.legalPublisherConfigurationStatus.mockReturnValue({ ready: false, missing: ["publisher"] });
  mocks.publisher = {
    entityName: "Éditeur de test SAS",
    contactEmail: "contact@editeur-test.example",
  };
});

/** Le prix vient d'`Intl` : l'espace avant « € » est insécable. */
const SUBSCRIBE = /^Souscrire à Analyse, 59\s€\sTTC par mois$/;
const SALE_PATH = "/sales/11111111-1111-4111-8111-111111111111";
const plain = (text: string | null | undefined) => text?.replace(/[\u00a0\u202f]/g, " ");

function renderActions(props: Partial<Parameters<typeof BillingActions>[0]> = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <BillingActions openingSource="offers_page" {...props} />
    </QueryClientProvider>,
  );
}

describe("BillingActions", () => {
  it("keeps the Analyse portal available even when the purchase is not open", async () => {
    mocks.fetchAccessPlan.mockResolvedValue({
      plan: { plan: "analyse", currentPeriodEnd: "2026-12-01T00:00:00.000Z" },
    });
    renderActions();

    const manage = await screen.findByRole("button", { name: "Gérer mon abonnement Analyse" });
    expect((manage as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByRole("button", { name: "Ouverture prochaine" })).toBeNull();

    const portal = await screen.findByRole("button", { name: /Actif jusqu/ });
    expect((portal as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(portal);

    await waitFor(() => expect(mocks.openBillingPortal).toHaveBeenCalledTimes(1));
    expect(mocks.startAnalyseCheckout).not.toHaveBeenCalled();
  });

  it.each(["trialing", "active", "past_due"] as const)(
    "shows « Résilier mon abonnement » next to the portal for a %s subscriber and opens the cancellation flow",
    async (status) => {
      mocks.fetchAccessPlan.mockResolvedValue({
        plan: {
          plan: "analyse",
          currentPeriodEnd: "2026-12-01T00:00:00.000Z",
          billing: {
            status,
            hasStripeCustomer: true,
            hasStripeSubscription: true,
            graceEndsAt: null,
          },
        },
      });
      renderActions();

      expect(
        await screen.findByRole("button", { name: "Gérer mon abonnement Analyse" }),
      ).toBeTruthy();
      const cancel = await screen.findByRole("button", { name: "Résilier mon abonnement" });
      expect((cancel as HTMLButtonElement).disabled).toBe(false);

      fireEvent.click(cancel);
      await waitFor(() => expect(mocks.openSubscriptionCancellation).toHaveBeenCalledTimes(1));
      expect(mocks.openBillingPortal).not.toHaveBeenCalled();
      await waitFor(() => expect(mocks.toastError).toHaveBeenCalled());
    },
  );

  it("hides « Résilier mon abonnement » without a live Stripe subscription", async () => {
    mocks.fetchAccessPlan.mockResolvedValue({
      plan: { plan: "analyse", currentPeriodEnd: "2026-12-01T00:00:00.000Z" },
    });
    renderActions();
    await screen.findByRole("button", { name: "Gérer mon abonnement Analyse" });
    expect(screen.queryByRole("button", { name: "Résilier mon abonnement" })).toBeNull();
  });

  it("keeps « Résilier mon abonnement » while the subscription is paused and opens the cancellation flow", async () => {
    // Accès suspendu (litige, impayé) : le plan lu est Découverte, l'abonnement Stripe vit encore.
    mocks.fetchAccessPlan.mockResolvedValue({
      plan: {
        plan: "decouverte",
        currentPeriodEnd: "2026-12-01T00:00:00.000Z",
        billing: {
          status: "paused",
          hasStripeCustomer: true,
          hasStripeSubscription: true,
          graceEndsAt: null,
        },
      },
    });
    renderActions();
    await screen.findByRole("button", { name: "Gérer mon abonnement" });
    const cancel = await screen.findByRole("button", { name: "Résilier mon abonnement" });

    fireEvent.click(cancel);
    await waitFor(() => expect(mocks.openSubscriptionCancellation).toHaveBeenCalledTimes(1));
    expect(mocks.openBillingPortal).not.toHaveBeenCalled();
  });

  it("hides « Résilier mon abonnement » for a subscription without a period end", async () => {
    mocks.fetchAccessPlan.mockResolvedValue({
      plan: {
        plan: "analyse",
        currentPeriodEnd: null,
        billing: {
          status: "active",
          hasStripeCustomer: true,
          hasStripeSubscription: true,
          graceEndsAt: null,
        },
      },
    });
    renderActions();
    await screen.findByRole("button", { name: "Gérer mon abonnement Analyse" });
    expect(screen.queryByRole("button", { name: "Résilier mon abonnement" })).toBeNull();
  });

  it("hides « Résilier mon abonnement » for a paused row without a Stripe subscription", async () => {
    // Ancien paiement unique en litige ou attribution manuelle : client Stripe, aucun abonnement.
    mocks.fetchAccessPlan.mockResolvedValue({
      plan: {
        plan: "decouverte",
        currentPeriodEnd: "2026-12-01T00:00:00.000Z",
        billing: {
          status: "paused",
          hasStripeCustomer: true,
          hasStripeSubscription: false,
          graceEndsAt: null,
        },
      },
    });
    renderActions();
    await screen.findByRole("button", { name: "Gérer mon abonnement" });
    expect(screen.queryByRole("button", { name: "Résilier mon abonnement" })).toBeNull();
  });

  it("shows the end of the grace period, not the start of the unpaid period, when a renewal failed", async () => {
    mocks.fetchAccessPlan.mockResolvedValue({
      plan: {
        plan: "analyse",
        // Start of the unpaid period, already past: this is what is stored for past_due.
        currentPeriodEnd: "2026-10-01T12:00:00.000Z",
        billing: {
          status: "past_due",
          hasStripeCustomer: true,
          hasStripeSubscription: true,
          graceEndsAt: "2026-10-08T12:00:00.000Z",
        },
      },
    });
    renderActions();

    const access = await screen.findByRole("button", { name: /Actif jusqu/ });
    expect(access.textContent).toContain("8 oct. 2026");
    expect(access.textContent).not.toContain("1 oct.");
  });

  it("computes the grace end like plans.ts when the response carries no graceEndsAt", async () => {
    mocks.fetchAccessPlan.mockResolvedValue({
      plan: {
        plan: "analyse",
        currentPeriodEnd: "2026-10-01T12:00:00.000Z",
        billing: {
          status: "past_due",
          hasStripeCustomer: true,
          hasStripeSubscription: true,
          graceEndsAt: null,
        },
      },
    });
    renderActions();

    const access = await screen.findByRole("button", { name: /Actif jusqu/ });
    expect(access.textContent).toContain("8 oct. 2026");
  });

  it("lets a subscriber whose renewal failed update the card instead of re-subscribing", async () => {
    mocks.legalPublisherConfigurationStatus.mockReturnValue({ ready: true, missing: [] });
    mocks.fetchAccessPlan.mockResolvedValue({
      plan: {
        plan: "decouverte",
        currentPeriodEnd: "2026-10-01T00:00:00.000Z",
        billing: {
          status: "past_due",
          hasStripeCustomer: true,
          hasStripeSubscription: true,
          graceEndsAt: null,
        },
      },
    });
    renderActions();

    const manage = await screen.findByRole("button", { name: "Gérer mon abonnement" });
    expect((manage as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByRole("button", { name: /Démarrer l’essai|Souscrire/ })).toBeNull();

    fireEvent.click(manage);
    await waitFor(() => expect(mocks.openBillingPortal).toHaveBeenCalledTimes(1));
    expect(mocks.startAnalyseCheckout).not.toHaveBeenCalled();
  });

  it("offers the subscription again after an abandoned checkout left a Stripe customer", async () => {
    mocks.legalPublisherConfigurationStatus.mockReturnValue({ ready: true, missing: [] });
    // Reservation row written when the payment page opens: customer, no subscription.
    mocks.fetchAccessPlan.mockResolvedValue({
      plan: {
        plan: "decouverte",
        currentPeriodEnd: null,
        billing: {
          status: "active",
          hasStripeCustomer: true,
          hasStripeSubscription: false,
          graceEndsAt: null,
        },
      },
    });
    renderActions();

    const subscribe = await screen.findByRole("button", { name: "Démarrer l’essai Analyse" });
    expect((subscribe as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByRole("button", { name: "Voir mes factures" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Gérer mon abonnement/ })).toBeNull();
  });

  it("offers the subscription again once the previous Stripe subscription is cancelled", async () => {
    mocks.legalPublisherConfigurationStatus.mockReturnValue({ ready: true, missing: [] });
    mocks.fetchAccessPlan.mockResolvedValue({
      plan: {
        plan: "decouverte",
        currentPeriodEnd: "2026-09-01T00:00:00.000Z",
        billing: {
          status: "cancelled",
          hasStripeCustomer: true,
          hasStripeSubscription: true,
          graceEndsAt: null,
        },
      },
    });
    renderActions();

    expect(await screen.findByRole("button", { name: "Démarrer l’essai Analyse" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Gérer mon abonnement/ })).toBeNull();

    // Ses factures restent accessibles par le portail existant ; il n'y a plus rien à résilier.
    expect(screen.queryByRole("button", { name: /Résilier/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Voir mes factures" }));
    await waitFor(() => expect(mocks.openBillingPortal).toHaveBeenCalledTimes(1));
  });

  it("shows the refusal of the server as is when a payment dispute is still open", async () => {
    const refusal =
      "Un paiement de votre compte est en cours de contestation auprès de votre banque. Un nouvel abonnement sera possible à la fin de la contestation.";
    mocks.legalPublisherConfigurationStatus.mockReturnValue({ ready: true, missing: [] });
    mocks.startAnalyseCheckout.mockRejectedValue(
      responseError(409, { error: refusal, code: "CONFLICT" }),
    );
    renderActions();

    fireEvent.click(await screen.findByRole("button", { name: "Démarrer l’essai Analyse" }));
    await screen.findByRole("dialog");
    for (const consent of screen.getAllByRole("checkbox")) fireEvent.click(consent);
    fireEvent.click(screen.getByRole("button", { name: "Commander avec obligation de paiement" }));

    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith(refusal));
    // La page reste en place : le récapitulatif est toujours ouvert et la commande réessayable.
    const confirm = screen.getByRole("button", { name: "Commander avec obligation de paiement" });
    expect((confirm as HTMLButtonElement).disabled).toBe(false);
  });

  it("opens the configured offer recap and requires both consents before checkout", async () => {
    mocks.legalPublisherConfigurationStatus.mockReturnValue({ ready: true, missing: [] });
    renderActions();

    fireEvent.click(await screen.findByRole("button", { name: "Démarrer l’essai Analyse" }));
    expect(await screen.findByRole("dialog")).toBeTruthy();
    expect(screen.getByText("Récapitulatif avant paiement")).toBeTruthy();

    const confirm = screen.getByRole("button", {
      name: "Commander avec obligation de paiement",
    }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    expect(mocks.startAnalyseCheckout).not.toHaveBeenCalled();

    const consents = screen.getAllByRole("checkbox");
    fireEvent.click(consents[0]);
    expect(confirm.disabled).toBe(true);
    expect(mocks.startAnalyseCheckout).not.toHaveBeenCalled();

    fireEvent.click(consents[1]);
    expect(confirm.disabled).toBe(false);
    fireEvent.click(confirm);

    await waitFor(() =>
      expect(mocks.startAnalyseCheckout).toHaveBeenCalledWith({
        consent: {
          termsAccepted: true,
          termsVersion: "terms-v1",
          privacyVersion: "privacy-v1",
          paymentObligationAcknowledged: true,
          immediatePerformanceRequested: true,
          withdrawalInformationAcknowledged: true,
        },
        announcedDeductionCents: null,
        returnTo: undefined,
      }),
    );
    // Le paiement n'a pas démarré (le mock refuse) : rien n'est mesuré.
    await waitFor(() => expect(mocks.toastError).toHaveBeenCalled());
    expect(mocks.track).not.toHaveBeenCalled();
  });

  it("dit dans le récapitulatif quand la résiliation prend effet et comment exercer la rétractation", async () => {
    mocks.legalPublisherConfigurationStatus.mockReturnValue({ ready: true, missing: [] });
    renderActions();

    fireEvent.click(await screen.findByRole("button", { name: "Démarrer l’essai Analyse" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain(
      "Résiliable à tout moment depuis Mon compte : la résiliation empêche le prélèvement suivant et prend effet à la fin de la période mensuelle en cours.",
    );
    expect(dialog.textContent).not.toContain("période payée");
    expect(screen.getByTestId("checkout-withdrawal").textContent).toBe(
      "Droit de rétractation : 14 jours à compter de la souscription. Pour l’exercer, utilisez le lien « Renoncer au contrat ici », en bas de chaque page du site et dans Mon compte, après connexion. Vous pouvez aussi écrire à contact@editeur-test.example.",
    );
  });

  it("sans adresse de contact publiée, le récapitulatif renvoie à la page Contact", async () => {
    mocks.legalPublisherConfigurationStatus.mockReturnValue({ ready: true, missing: [] });
    mocks.publisher = { entityName: null, contactEmail: null };
    renderActions();

    fireEvent.click(await screen.findByRole("button", { name: "Démarrer l’essai Analyse" }));
    await screen.findByRole("dialog");
    expect(screen.getByTestId("checkout-withdrawal").textContent).toBe(
      "Droit de rétractation : 14 jours à compter de la souscription. Pour l’exercer, utilisez le lien « Renoncer au contrat ici », en bas de chaque page du site et dans Mon compte, après connexion. Vous pouvez aussi nous écrire depuis la page Contact.",
    );
  });

  it("measures the start of a checkout once the payment address is returned", async () => {
    mocks.legalPublisherConfigurationStatus.mockReturnValue({ ready: true, missing: [] });
    // Une ancre du document : jsdom l'accepte sans quitter la page.
    mocks.startAnalyseCheckout.mockResolvedValue({ url: "#paiement" });
    renderActions();

    fireEvent.click(await screen.findByRole("button", { name: "Démarrer l’essai Analyse" }));
    await screen.findByRole("dialog");
    for (const consent of screen.getAllByRole("checkbox")) fireEvent.click(consent);
    fireEvent.click(screen.getByRole("button", { name: "Commander avec obligation de paiement" }));

    await waitFor(() =>
      expect(mocks.track).toHaveBeenCalledWith("checkout_started", { product: "subscription" }),
    );
    expect(mocks.track).toHaveBeenCalledTimes(1);
  });

  it("offers a recurring subscription without a second trial after trial history", async () => {
    mocks.legalPublisherConfigurationStatus.mockReturnValue({ ready: true, missing: [] });
    mocks.fetchBillingOffer.mockResolvedValue({
      configured: true,
      trialDays: 7,
      trialAvailable: false,
      label: "Tarif récurrent indiqué au paiement",
    });
    renderActions();

    fireEvent.click(await screen.findByRole("button", { name: SUBSCRIBE }));
    expect(await screen.findByRole("dialog")).toBeTruthy();
    expect(screen.getByText("Abonnement mensuel, sans engagement de durée")).toBeTruthy();
    expect(screen.getByText(/Carte bancaire requise\./)).toBeTruthy();
  });

  it("loads the public offer for visitors and redirects them to login", async () => {
    mocks.user = null;
    mocks.legalPublisherConfigurationStatus.mockReturnValue({ ready: true, missing: [] });
    renderActions();

    const purchase = await screen.findByRole("button", { name: "Démarrer l’essai Analyse" });
    expect((purchase as HTMLButtonElement).disabled).toBe(false);
    expect(mocks.fetchBillingOffer).toHaveBeenCalledTimes(1);
    expect(mocks.fetchAccessPlan).not.toHaveBeenCalled();

    fireEvent.click(purchase);

    // Motif « offre » : le bandeau de la page de connexion explique le détour.
    await waitFor(() =>
      expect(mocks.navigate).toHaveBeenCalledWith(
        expect.stringMatching(/^\/login\?redirect=%2F.*&mode=investor&reason=offre$/),
      ),
    );
  });

  it("uses the offer read by the page instead of requesting it again", async () => {
    const reload = vi.fn();
    renderActions({
      offerSource: {
        offer: {
          status: "ready",
          configured: true,
          open: true,
          trialAvailable: true,
          label: null,
          saleUnlock: null,
          firstMonthDeductionCents: 0,
        },
        reload,
      },
    });

    expect(await screen.findByRole("button", { name: "Démarrer l’essai Analyse" })).toBeTruthy();
    expect(mocks.fetchBillingOffer).not.toHaveBeenCalled();
  });
});

describe("BillingActions : échéance de l'abonnement", () => {
  it.each([
    [{ kind: "renews", amountCents: 5_900 }, /Mon abonnement · prochain prélèvement le/],
    [{ kind: "ends" }, /Mon abonnement · accès jusqu’au/],
    [undefined, /Mon abonnement · échéance le/],
  ])("%o", async (renewal, name) => {
    mocks.fetchAccessPlan.mockResolvedValue({
      plan: {
        plan: "analyse",
        currentPeriodEnd: "2027-01-23T10:00:00.000Z",
        billing: {
          status: "active",
          hasStripeCustomer: true,
          hasStripeSubscription: true,
          graceEndsAt: null,
          suspendedByDispute: false,
          renewal,
        },
      },
    });
    renderActions();
    expect(await screen.findByRole("button", { name })).toBeTruthy();
    // Déjà résilié, et seulement alors : plus rien à résilier, le portail reste.
    const cancel = screen.queryByRole("button", { name: "Résilier mon abonnement" });
    expect(cancel === null).toBe(renewal?.kind === "ends");
    expect(screen.getByRole("button", { name: "Gérer mon abonnement Analyse" })).toBeTruthy();
  });
});

describe("BillingActions : récapitulatif avant paiement", () => {
  const subscription = (firstMonthDeductionCents?: number | null) => ({
    configured: true,
    trialDays: 7,
    trialAvailable: false,
    label: "59 € TTC / mois",
    firstMonthDeductionCents,
  });
  const openReview = async () => {
    fireEvent.click(await screen.findByRole("button", { name: SUBSCRIBE }));
    const lines = within(await screen.findByTestId("checkout-schedule")).getAllByRole("listitem");
    return lines.map((line) => plain(line.textContent));
  };
  const order = () => {
    for (const consent of screen.getAllByRole("checkbox")) fireEvent.click(consent);
    fireEvent.click(screen.getByRole("button", { name: "Commander avec obligation de paiement" }));
  };

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-23T10:00:00.000Z") });
    mocks.legalPublisherConfigurationStatus.mockReturnValue({ ready: true, missing: [] });
  });

  it("dit le montant du jour, la déduction, le prélèvement suivant et comment arrêter", async () => {
    mocks.fetchBillingOffer.mockResolvedValue(subscription(1_900));
    renderActions();

    expect(await openReview()).toEqual([
      "Aujourd’hui, 23 décembre 2026 : 40 € TTC (59 € moins 19 € d’achats déjà payés)",
      "Le 23 janvier 2027, puis chaque mois : 59 € TTC, jusqu’à résiliation",
      "Pour arrêter : Mon compte, « Résilier mon abonnement ». Vous gardez l’accès jusqu’à la fin de la période mensuelle en cours.",
    ]);
    expect(screen.getByRole("dialog").textContent).toContain(
      "Stripe affiche le montant et la périodicité avant confirmation.",
    );
  });

  it("premier mois entièrement déduit : 0 € aujourd'hui, la suite inchangée", async () => {
    mocks.fetchBillingOffer.mockResolvedValue(subscription(5_900));
    renderActions();

    expect((await openReview()).slice(0, 2)).toEqual([
      "Aujourd’hui, 23 décembre 2026 : 0 € TTC (59 € moins 59 € d’achats déjà payés)",
      "Le 23 janvier 2027, puis chaque mois : 59 € TTC, jusqu’à résiliation",
    ]);
  });

  it("sans achat à déduire : 59 € aujourd'hui, sans parenthèse", async () => {
    mocks.fetchBillingOffer.mockResolvedValue(subscription(0));
    renderActions();
    expect((await openReview())[0]).toBe("Aujourd’hui, 23 décembre 2026 : 59 € TTC");
  });

  it("déduction inconnue : aucun montant du jour, et rien d'annoncé au serveur", async () => {
    mocks.fetchBillingOffer.mockResolvedValue(subscription(null));
    renderActions();
    const [today, next] = await openReview();
    expect(today).toBe(
      "Aujourd’hui, 23 décembre 2026 : premier mois. Vos achats à l’unité récents peuvent en être déduits : Stripe affiche le montant exact avant confirmation.",
    );
    expect(next).toContain("59 € TTC");
    order();
    await waitFor(() =>
      expect(mocks.startAnalyseCheckout).toHaveBeenCalledWith(
        expect.objectContaining({ announcedDeductionCents: null }),
      ),
    );
  });

  it("montant changé entre l'affichage et la commande : relu, et les deux accords redemandés", async () => {
    mocks.fetchBillingOffer
      .mockResolvedValueOnce(subscription(1_900))
      .mockResolvedValue(subscription(0));
    mocks.startAnalyseCheckout.mockRejectedValue(
      Object.assign(new Error("Le montant a changé."), { code: "FIRST_MONTH_AMOUNT_CHANGED" }),
    );
    renderActions();
    await openReview();
    order();

    await waitFor(() => expect(mocks.fetchBillingOffer).toHaveBeenCalledTimes(2));
    expect(mocks.startAnalyseCheckout).toHaveBeenCalledWith(
      expect.objectContaining({ announcedDeductionCents: 1_900 }),
    );
    await waitFor(() =>
      expect(plain(screen.getByTestId("checkout-schedule").textContent)).toContain(
        "Aujourd’hui, 23 décembre 2026 : 59 € TTC",
      ),
    );
    for (const box of screen.getAllByRole("checkbox")) {
      expect((box as HTMLInputElement).checked).toBe(false);
    }
    expect(screen.getByRole("alert").textContent).toBe("Le montant a changé.");
  });

  it("montant relu identique au montant refusé : le dit et arrête là, sans redemander d'accord", async () => {
    mocks.fetchBillingOffer.mockResolvedValue(subscription(1_900));
    mocks.startAnalyseCheckout.mockRejectedValue(
      Object.assign(new Error("Le montant a changé."), { code: "FIRST_MONTH_AMOUNT_CHANGED" }),
    );
    renderActions();
    await openReview();
    order();

    const notice = await screen.findByText(
      "Le montant ne peut pas être confirmé pour le moment. Réessayez dans 30 minutes. Rien n’a été prélevé.",
    );
    expect(notice.getAttribute("role")).toBe("alert");
    expect(screen.queryByText("Le montant a changé.")).toBeNull();
    order();
    expect(mocks.startAnalyseCheckout).toHaveBeenCalledTimes(1);

    // Plus tard : rouvrir le récapitulatif permet de réessayer.
    fireEvent.click(screen.getByRole("button", { name: "Annuler" }));
    await openReview();
    order();
    await waitFor(() => expect(mocks.startAnalyseCheckout).toHaveBeenCalledTimes(2));
  });

  it("récapitulatif resté ouvert après minuit : ses dates sont refaites avant de commander", async () => {
    mocks.fetchBillingOffer.mockResolvedValue(subscription(0));
    renderActions();
    await openReview();
    vi.setSystemTime(new Date("2026-12-23T23:30:00.000Z"));
    order();

    expect(mocks.startAnalyseCheckout).not.toHaveBeenCalled();
    expect(screen.getByTestId("checkout-schedule").textContent).toContain("24 décembre 2026");
  });

  it("garde la fiche d'où l'on vient pour le retour du paiement, jamais une autre adresse", async () => {
    mocks.fetchBillingOffer.mockResolvedValue(subscription(0));
    for (const [value, returnTo] of [
      [SALE_PATH, SALE_PATH],
      [`${SALE_PATH}?from=%2Fsales%3Fq%3DLyon`, SALE_PATH],
      ["https://autre-site.example/sales/1", undefined],
    ] as const) {
      window.history.replaceState(null, "", `/offres?retour=${encodeURIComponent(value)}`);
      const { unmount } = renderActions();
      await openReview();
      order();
      await waitFor(() =>
        expect(mocks.startAnalyseCheckout).toHaveBeenLastCalledWith(
          expect.objectContaining({ returnTo }),
        ),
      );
      unmount();
    }
  });
});

describe("BillingActions : offre en chargement, en erreur ou fermée", () => {
  it("never says the offer is closed while it is loading", async () => {
    mocks.fetchBillingOffer.mockReturnValue(new Promise(() => undefined));
    renderActions();

    expect(await screen.findByRole("status", { name: "Chargement de l’offre" })).toBeTruthy();
    expect(screen.queryByText(/Ouverture prochaine|temporairement indisponible/)).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("separates a loading error from a closed offer and retries", async () => {
    mocks.legalPublisherConfigurationStatus.mockReturnValue({ ready: true, missing: [] });
    mocks.fetchBillingOffer.mockRejectedValueOnce(new Error("réseau"));
    renderActions();

    expect(await screen.findByText(/L’offre n’a pas pu être chargée/)).toBeTruthy();
    expect(screen.queryByText(/Ouverture prochaine/)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Réessayer" }));
    expect(await screen.findByRole("button", { name: "Démarrer l’essai Analyse" })).toBeTruthy();
    expect(mocks.fetchBillingOffer).toHaveBeenCalledTimes(2);
  });

  it("offre fermée : le bouton principal est « Me prévenir de l’ouverture » et le tarif est prévu, pas à payer", async () => {
    mocks.legalPublisherConfigurationStatus.mockReturnValue({ ready: true, missing: [] });
    mocks.fetchBillingOffer.mockResolvedValue({
      configured: false,
      trialDays: 7,
      label: "59 € TTC / mois",
    });
    renderActions();

    expect(await screen.findByRole("button", { name: "Me prévenir de l’ouverture" })).toBeTruthy();
    expect(
      screen.getByText("Tarif prévu : 59 € TTC / mois. Pas encore souscriptible."),
    ).toBeTruthy();
    // Plus de bouton grisé « Ouverture prochaine » : aucun achat n'est proposé.
    expect(screen.queryByRole("button", { name: "Ouverture prochaine" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Démarrer l’essai|Souscrire/ })).toBeNull();
    expect(screen.queryByText(/temporairement indisponible/)).toBeNull();
    expect(screen.getByRole("link", { name: "Voir les mentions légales" })).toBeTruthy();
  });

  it("offre fermée aussi tant que l'identité légale est incomplète", async () => {
    renderActions();
    expect(await screen.findByRole("button", { name: "Me prévenir de l’ouverture" })).toBeTruthy();
    expect(screen.getByText(/Pas encore souscriptible\./)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Démarrer l’essai/ })).toBeNull();
  });

  it("records an explicit opening request for a signed-in account and lets them withdraw it", async () => {
    renderActions();

    const requestButton = await screen.findByRole("button", { name: "Me prévenir de l’ouverture" });
    // Avant le clic, on décrit la demande ; on n'annonce pas qu'elle est enregistrée.
    expect(screen.getByText(/En cliquant, vous demandez à recevoir un seul email/)).toBeTruthy();
    expect(screen.queryByText(/Votre demande est enregistrée/)).toBeNull();
    fireEvent.click(requestButton);
    await waitFor(() =>
      expect(mocks.updateOfferOpeningNotification).toHaveBeenCalledWith("offers_page"),
    );
    expect(await screen.findByText(/Votre demande est enregistrée/)).toBeTruthy();
    expect(
      screen.getByText(/nous vous écrirons une seule fois à l’ouverture de l’offre Analyse/),
    ).toBeTruthy();
    expect(screen.queryByText(/un email vous préviendra/)).toBeNull();
    expect(mocks.track).toHaveBeenCalledWith("opening_notification_requested");

    mocks.updateOfferOpeningNotification.mockResolvedValue({
      notification: { requested: false, consentedAt: null },
    });
    fireEvent.click(screen.getByRole("button", { name: "Retirer ma demande" }));
    await waitFor(() =>
      expect(mocks.updateOfferOpeningNotification).toHaveBeenLastCalledWith(null),
    );
    expect(await screen.findByRole("button", { name: "Me prévenir de l’ouverture" })).toBeTruthy();
    // Retirer sa demande n'est pas une demande d'ouverture.
    expect(mocks.track).toHaveBeenCalledTimes(1);
  });

  it("keeps a request made before the initial status arrives, even if that status says otherwise", async () => {
    let answerInitialStatus!: (value: { notification: { requested: boolean } }) => void;
    mocks.fetchOfferOpeningNotification.mockReturnValue(
      new Promise((resolve) => {
        answerInitialStatus = resolve;
      }),
    );
    renderActions();

    // Le bouton est là avant la réponse sur l'état de la demande : la personne clique aussitôt.
    fireEvent.click(await screen.findByRole("button", { name: "Me prévenir de l’ouverture" }));
    expect(await screen.findByText(/Votre demande est enregistrée/)).toBeTruthy();

    // La lecture de l'état initial répond ensuite, avec l'état d'avant le clic : elle est ignorée.
    await act(async () => answerInitialStatus({ notification: { requested: false } }));
    expect(screen.getByText(/Votre demande est enregistrée/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Me prévenir de l’ouverture" })).toBeNull();
  });

  it("shows the request as recorded when the account already asked", async () => {
    mocks.fetchOfferOpeningNotification.mockResolvedValue({
      notification: { requested: true, consentedAt: "2026-10-20T10:00:00.000Z" },
    });
    renderActions();

    expect(await screen.findByText(/Votre demande est enregistrée/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Me prévenir de l’ouverture" })).toBeNull();
  });

  it("sends a visitor to account creation instead of recording anything", async () => {
    mocks.user = null;
    renderActions();

    fireEvent.click(await screen.findByRole("button", { name: "Me prévenir de l’ouverture" }));
    // Motif « ouverture » : la demande est enregistrée au retour, une fois le compte créé.
    await waitFor(() =>
      expect(mocks.navigate).toHaveBeenCalledWith(
        "/login?redirect=%2Foffres%3Fdemande%3Douverture%26origine%3Doffers_page&mode=investor&reason=ouverture",
      ),
    );
    expect(mocks.updateOfferOpeningNotification).not.toHaveBeenCalled();
    expect(mocks.fetchOfferOpeningNotification).not.toHaveBeenCalled();
  });

  it("explique au visiteur ce qu'il demande avant le détour par la création du compte", async () => {
    mocks.user = null;
    renderActions();
    await screen.findByRole("button", { name: "Me prévenir de l’ouverture" });
    expect(screen.getByText(/En cliquant, vous demandez à recevoir un seul email/)).toBeTruthy();
    expect(screen.getByText(/Un compte gratuit est nécessaire/)).toBeTruthy();
  });

  it("enregistre la demande au retour de la connexion, puis retire le paramètre de l'adresse", async () => {
    window.history.replaceState(null, "", "/offres?demande=ouverture");
    renderActions();

    await waitFor(() =>
      expect(mocks.updateOfferOpeningNotification).toHaveBeenCalledWith("offers_page"),
    );
    expect(await screen.findByText(/Votre demande est enregistrée/)).toBeTruthy();
    expect(window.location.search).toBe("");
    expect(mocks.track).toHaveBeenCalledWith("opening_notification_requested");
  });

  it.each([
    ["sale_page", "sale_page"],
    ["autre-chose", "offers_page"],
  ])("garde la page du clic au retour (%s → %s)", async (origine, enregistree) => {
    window.history.replaceState(null, "", `/offres?demande=ouverture&origine=${origine}`);
    renderActions();

    await waitFor(() =>
      expect(mocks.updateOfferOpeningNotification).toHaveBeenCalledWith(enregistree),
    );
    expect(window.location.search).toBe("");
  });

  it("n'enregistre rien au retour si le compte avait déjà demandé", async () => {
    mocks.fetchOfferOpeningNotification.mockResolvedValue({
      notification: { requested: true, consentedAt: "2026-10-20T10:00:00.000Z" },
    });
    window.history.replaceState(null, "", "/offres?demande=ouverture");
    renderActions();

    expect(await screen.findByText(/Votre demande est enregistrée/)).toBeTruthy();
    expect(mocks.updateOfferOpeningNotification).not.toHaveBeenCalled();
    expect(window.location.search).toBe("");
  });

  it("n'enregistre rien sans le paramètre de retour", async () => {
    window.history.replaceState(null, "", "/offres");
    renderActions();
    await screen.findByRole("button", { name: "Me prévenir de l’ouverture" });
    expect(mocks.updateOfferOpeningNotification).not.toHaveBeenCalled();
  });

  it("propose les questions facultatives une fois la demande enregistrée, case d'entretien décochée", async () => {
    mocks.fetchOfferOpeningNotification.mockResolvedValue({
      notification: { requested: true, consentedAt: "2026-10-20T10:00:00.000Z", survey: null },
    });
    renderActions();

    const form = await screen.findByTestId("offer-opening-survey");
    expect(form.textContent).toContain("toutes facultatives");
    const interview = screen.getByRole("checkbox", {
      name: /J’accepte d’être contacté une fois par email pour un entretien d’environ 45 minutes/,
    }) as HTMLInputElement;
    expect(interview.checked).toBe(false);
    expect(screen.getByRole("combobox")).toBeTruthy();

    // L'information donnée avec la case : finalité, responsable, enregistrement, durée, retrait.
    const notice = screen.getByTestId("offer-opening-interview-notice");
    expect(notice.textContent).toContain("Objectif : comprendre comment vous choisissez");
    expect(notice.textContent).toContain("Responsable du traitement : Éditeur de test SAS");
    expect(notice.textContent).toContain("aucun sans votre accord exprès");
    expect(notice.textContent).toContain("supprimé au plus tard 30 jours après l’entretien");
    expect(notice.textContent).toContain("Refuser l’enregistrement n’a aucune conséquence.");
    expect(notice.textContent).toContain("Retrait : à tout moment");
    expect(notice.textContent).toContain(
      "le retrait prend effet après un clic sur « Enregistrer mes réponses »",
    );
    expect(notice.textContent).toContain(
      "Vos droits (accès, rectification, effacement, retrait) et la possibilité de saisir la CNIL sont détaillés dans la politique de confidentialité.",
    );
    expect(notice.textContent).toContain("contact@editeur-test.example");
    expect(interview.getAttribute("aria-describedby")).toBe("offer-opening-interview-notice");
    expect(
      within(notice)
        .getByRole("link", { name: "Politique de confidentialité" })
        .getAttribute("href"),
    ).toBe("/privacy");

    // Tout peut rester vide : l'envoi ne bloque sur rien.
    fireEvent.click(screen.getByRole("button", { name: "Enregistrer mes réponses" }));
    await waitFor(() =>
      expect(mocks.updateOfferOpeningSurvey).toHaveBeenCalledWith({
        profile: null,
        salesPerMonth: null,
        priceTooExpensiveEur: null,
        priceCheapEur: null,
        interviewAccepted: false,
      }),
    );
  });

  it("envoie les réponses saisies et l'accord à l'entretien", async () => {
    mocks.fetchOfferOpeningNotification.mockResolvedValue({
      notification: { requested: true, consentedAt: "2026-10-20T10:00:00.000Z", survey: null },
    });
    renderActions();
    await screen.findByTestId("offer-opening-survey");

    fireEvent.change(screen.getByRole("combobox"), { target: { value: "avocat" } });
    fireEvent.change(screen.getByLabelText(/Combien de ventes étudiez-vous par mois/), {
      target: { value: "12" },
    });
    fireEvent.change(screen.getByLabelText(/trop chère/), { target: { value: "60" } });
    fireEvent.change(screen.getByLabelText(/bon marché/), { target: { value: "15" } });
    fireEvent.click(screen.getByRole("checkbox", { name: /entretien d’environ 45 minutes/ }));
    fireEvent.click(screen.getByRole("button", { name: "Enregistrer mes réponses" }));

    await waitFor(() =>
      expect(mocks.updateOfferOpeningSurvey).toHaveBeenCalledWith({
        profile: "avocat",
        salesPerMonth: 12,
        priceTooExpensiveEur: 60,
        priceCheapEur: 15,
        interviewAccepted: true,
      }),
    );
    expect(await screen.findByText("Réponses enregistrées.")).toBeTruthy();
  });

  it.each([
    ["le nom de l'éditeur", { entityName: null, contactEmail: "contact@editeur-test.example" }],
    ["l'email de contact", { entityName: "Éditeur de test SAS", contactEmail: null }],
    ["les deux", { entityName: null, contactEmail: null }],
    ["des valeurs vides", { entityName: "  ", contactEmail: "" }],
  ])(
    "sans %s renseigné, le questionnaire s'affiche sans la case d'entretien et n'envoie aucun accord",
    async (_label, publisher) => {
      mocks.publisher = publisher;
      // Un accord enregistré avant que la case ne soit retirée n'est pas renvoyé.
      mocks.fetchOfferOpeningNotification.mockResolvedValue({
        notification: {
          requested: true,
          consentedAt: "2026-10-20T10:00:00.000Z",
          survey: {
            profile: "avocat",
            salesPerMonth: null,
            priceTooExpensiveEur: null,
            priceCheapEur: null,
            interviewAccepted: true,
            answeredAt: "2026-10-21T10:00:00.000Z",
          },
        },
      });
      renderActions();

      const form = await screen.findByTestId("offer-opening-survey");
      expect(form.textContent).toContain("toutes facultatives");
      expect(screen.getByRole("combobox")).toBeTruthy();
      expect(screen.queryByRole("checkbox")).toBeNull();
      expect(screen.queryByTestId("offer-opening-interview-notice")).toBeNull();
      expect(form.textContent).not.toContain("entretien");
      expect(form.textContent).not.toContain("À renseigner avant commercialisation");

      fireEvent.click(screen.getByRole("button", { name: "Enregistrer mes réponses" }));
      await waitFor(() =>
        expect(mocks.updateOfferOpeningSurvey).toHaveBeenCalledWith({
          profile: "avocat",
          salesPerMonth: null,
          priceTooExpensiveEur: null,
          priceCheapEur: null,
          interviewAccepted: false,
        }),
      );
    },
  );

  it("ne montre pas les questions à qui n'a pas encore demandé à être prévenu", async () => {
    renderActions();
    await screen.findByRole("button", { name: "Me prévenir de l’ouverture" });
    expect(screen.queryByTestId("offer-opening-survey")).toBeNull();
  });

  it("does not offer the opening request once the subscription is open", async () => {
    mocks.legalPublisherConfigurationStatus.mockReturnValue({ ready: true, missing: [] });
    renderActions();
    await screen.findByRole("button", { name: "Démarrer l’essai Analyse" });
    expect(screen.queryByRole("button", { name: "Me prévenir de l’ouverture" })).toBeNull();
  });
});

describe("BillingActions : offre de lancement", () => {
  it("ne propose ni achat ni portail à un compte gratuit surclassé, et rappelle la mention", async () => {
    mocks.launch = { active: true, pending: false };
    mocks.legalPublisherConfigurationStatus.mockReturnValue({ ready: true, missing: [] });
    mocks.fetchAccessPlan.mockResolvedValue({
      plan: { plan: "analyse", currentPeriodEnd: null, launchOffer: true },
    });
    renderActions();

    const notice = await screen.findByTestId("launch-offer-notice");
    expect(notice.textContent).toBe(LAUNCH_OFFER_ACCOUNT_TEXT);
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByText(/Gérer mon abonnement|Résilier/)).toBeNull();
    expect(mocks.startAnalyseCheckout).not.toHaveBeenCalled();
    expect(mocks.openBillingPortal).not.toHaveBeenCalled();
  });

  it("propose « Me prévenir de l'ouverture » pendant l'essai tant que la souscription est fermée, sans achat", async () => {
    mocks.launch = { active: true, pending: false };
    mocks.fetchBillingOffer.mockResolvedValue({
      configured: false,
      trialDays: 7,
      label: "59 € TTC / mois",
    });
    mocks.fetchAccessPlan.mockResolvedValue({
      plan: { plan: "analyse", currentPeriodEnd: null, launchOffer: true },
    });
    renderActions();

    expect(await screen.findByRole("button", { name: "Me prévenir de l’ouverture" })).toBeTruthy();
    expect(screen.getByTestId("launch-offer-notice")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Démarrer l’essai|Souscrire/ })).toBeNull();
    expect(screen.queryByText(/Gérer mon abonnement|Résilier/)).toBeNull();
  });

  it("ne propose pas la demande d'ouverture à un compte en essai une fois la souscription ouverte", async () => {
    mocks.launch = { active: true, pending: false };
    mocks.legalPublisherConfigurationStatus.mockReturnValue({ ready: true, missing: [] });
    mocks.fetchAccessPlan.mockResolvedValue({
      plan: { plan: "analyse", currentPeriodEnd: null, launchOffer: true },
    });
    renderActions();

    await screen.findByTestId("launch-offer-notice");
    expect(screen.queryByRole("button", { name: "Me prévenir de l’ouverture" })).toBeNull();
  });

  it("ne propose ni portail ni résiliation à un essai prolongé par l'administrateur", async () => {
    mocks.launch = { active: true, pending: false };
    mocks.legalPublisherConfigurationStatus.mockReturnValue({ ready: true, missing: [] });
    mocks.fetchAccessPlan.mockResolvedValue({
      plan: {
        plan: "analyse",
        currentPeriodEnd: "2026-12-01T13:05:00.000Z",
        launchOffer: true,
        trialExtension: true,
        trialEndsAt: "2026-12-01T13:05:00.000Z",
        billing: {
          status: "trialing",
          hasStripeCustomer: false,
          hasStripeSubscription: false,
          graceEndsAt: null,
        },
      },
    });
    renderActions();

    expect(await screen.findByTestId("launch-offer-notice")).toBeTruthy();
    expect(screen.queryByText(/Gérer mon abonnement|Résilier|Voir mes paiements/)).toBeNull();
    expect(mocks.openBillingPortal).not.toHaveBeenCalled();
    expect(mocks.openSubscriptionCancellation).not.toHaveBeenCalled();
  });

  it("laisse le portail à un ancien abonné dont le paiement a échoué, même pendant l'offre", async () => {
    mocks.fetchAccessPlan.mockResolvedValue({
      plan: {
        plan: "analyse",
        currentPeriodEnd: "2026-08-01T00:00:00.000Z",
        launchOffer: true,
        billing: {
          status: "past_due",
          hasStripeCustomer: true,
          hasStripeSubscription: true,
          graceEndsAt: null,
        },
      },
    });
    renderActions();
    expect(await screen.findByRole("button", { name: "Gérer mon abonnement" })).toBeTruthy();
    expect(screen.queryByTestId("launch-offer-notice")).toBeNull();
  });

  it("montre au visiteur la mention de l'offre avec un lien de création de compte, sans achat", async () => {
    mocks.user = null;
    mocks.launch = { active: true, pending: false };
    mocks.legalPublisherConfigurationStatus.mockReturnValue({ ready: true, missing: [] });
    renderActions();

    const notice = await screen.findByTestId("launch-offer-notice");
    expect(notice.textContent).toContain(LAUNCH_OFFER_VISITOR_TEXT);
    expect(
      screen.getByRole("link", { name: "Créer mon compte gratuit" }).getAttribute("href"),
    ).toMatch(/^\/login\?redirect=%2Fsales&mode=investor&reason=offre$/);
    expect(screen.queryByRole("button", { name: /Démarrer l’essai|Souscrire/ })).toBeNull();
  });

  it("attend l'état de l'offre avant de montrer le moindre bouton à un visiteur", async () => {
    mocks.user = null;
    mocks.launch = { active: false, pending: true };
    renderActions();
    expect(await screen.findByRole("status", { name: "Chargement de l’offre" })).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByText(/Pas encore souscriptible/)).toBeNull();
  });
});

describe("BillingActions : retour de Stripe", () => {
  async function flush(ms = 0) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  }

  beforeEach(() => {
    mocks.legalPublisherConfigurationStatus.mockReturnValue({ ready: true, missing: [] });
  });

  it("announces the payment, polls the plan every 2 s and confirms once it is Analyse", async () => {
    vi.useFakeTimers();
    window.history.replaceState(null, "", "/offres?checkout=success&session_id=cs_test_1&x=1");
    mocks.fetchAccessPlan
      .mockResolvedValueOnce({ plan: { plan: "decouverte", currentPeriodEnd: null } })
      .mockResolvedValueOnce({ plan: { plan: "decouverte", currentPeriodEnd: null } })
      .mockResolvedValue({
        plan: { plan: "analyse", currentPeriodEnd: "2026-11-20T00:00:00.000Z" },
      });
    renderActions({ handleCheckoutReturn: true });
    await flush();

    expect(screen.getByText(/Abonnement confirmé, activation en cours/)).toBeTruthy();
    expect(window.location.search).toBe("?x=1");
    expect(mocks.fetchAccessPlan).toHaveBeenCalledTimes(1);

    await flush(1_999);
    expect(mocks.fetchAccessPlan).toHaveBeenCalledTimes(1);
    await flush(1);
    expect(mocks.fetchAccessPlan).toHaveBeenCalledTimes(2);
    expect(screen.getByText(/activation en cours/)).toBeTruthy();

    await flush(2_000);
    expect(mocks.fetchAccessPlan).toHaveBeenCalledTimes(3);
    // React Query hands the new plan to the page on the next timer tick.
    await flush(10);
    expect(screen.getByText(/Votre accès Analyse est activé/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Gérer mon abonnement Analyse" })).toBeTruthy();

    await flush(10_000);
    expect(mocks.fetchAccessPlan).toHaveBeenCalledTimes(3);
  });

  it.each([
    [
      `&retour=${encodeURIComponent(SALE_PATH)}`,
      "Revenir à la vente que vous consultiez",
      SALE_PATH,
    ],
    ["", "Voir les ventes", "/sales"],
    ["&retour=//autre-site.example", "Voir les ventes", "/sales"],
  ])("accès activé : lien de retour (%s)", async (search, label, href) => {
    window.history.replaceState(null, "", `/offres?checkout=success&session_id=cs_1${search}`);
    mocks.fetchAccessPlan.mockResolvedValue({
      plan: { plan: "analyse", currentPeriodEnd: "2027-01-23T10:00:00.000Z" },
    });
    renderActions({ handleCheckoutReturn: true });

    const link = await screen.findByRole("link", { name: label });
    expect(link.getAttribute("href")).toBe(href);
    expect(link.closest("[role=status]")?.textContent).toBe(
      `Abonnement confirmé. Votre accès Analyse est activé : toutes les ventes sont ouvertes. ${label}`,
    );
  });

  it("amène au message de confirmation, puis attend l'activation", async () => {
    vi.useFakeTimers();
    const scroll = vi.fn();
    window.HTMLElement.prototype.scrollIntoView = scroll;
    window.history.replaceState(null, "", "/offres?checkout=success&session_id=cs_1");
    mocks.fetchAccessPlan
      .mockResolvedValueOnce({ plan: { plan: "decouverte", currentPeriodEnd: null } })
      .mockResolvedValue({
        plan: { plan: "analyse", currentPeriodEnd: "2027-01-23T10:00:00.000Z" },
      });
    renderActions({ handleCheckoutReturn: true });
    await flush();

    expect(screen.getByText(/Abonnement confirmé, activation en cours/)).toBeTruthy();
    expect(scroll).toHaveBeenCalled();

    await flush(2_000);
    await flush(10);
    expect(screen.getByText(/Votre accès Analyse est activé/)).toBeTruthy();
  });

  it("n'annonce pas l'accès activé sur la seule foi de l'essai de lancement", async () => {
    window.history.replaceState(null, "", "/offres?checkout=success&session_id=cs_1");
    mocks.fetchAccessPlan.mockResolvedValue({
      plan: { plan: "analyse", launchOffer: true, currentPeriodEnd: null },
    });
    renderActions({ handleCheckoutReturn: true });

    expect(await screen.findByText(/activation en cours/)).toBeTruthy();
    expect(screen.queryByText(/est activé/)).toBeNull();
    expect(screen.queryByRole("link", { name: /Voir les ventes|Revenir/ })).toBeNull();
  });

  it("stops polling after 30 s and says the activation takes longer than expected", async () => {
    vi.useFakeTimers();
    window.history.replaceState(null, "", "/offres?checkout=success&session_id=cs_test_1");
    renderActions({ handleCheckoutReturn: true });
    await flush();
    expect(window.location.search).toBe("");

    await flush(30_000);
    expect(screen.getByText(/L’activation prend plus de temps que prévu/)).toBeTruthy();
    const calls = mocks.fetchAccessPlan.mock.calls.length;
    expect(calls).toBeGreaterThan(10);
    expect(calls).toBeLessThanOrEqual(17);

    await flush(20_000);
    expect(mocks.fetchAccessPlan).toHaveBeenCalledTimes(calls);
  });

  it("ne propose plus de souscrire après un paiement : ni pendant l'attente, ni après le délai", async () => {
    vi.useFakeTimers();
    window.history.replaceState(null, "", "/offres?checkout=success&session_id=cs_test_1");
    renderActions({ handleCheckoutReturn: true });
    await flush();
    const purchase = () => screen.queryByRole("button", { name: /Souscrire|Démarrer l’essai/ });
    expect(screen.getByText(/activation en cours/)).toBeTruthy();
    expect(purchase()).toBeNull();
    expect(screen.queryByRole("button", { name: "Actualiser" })).toBeNull();

    await flush(30_000);
    expect(screen.getByRole("status").textContent).toBe(
      "Abonnement confirmé. L’activation prend plus de temps que prévu. Actualisez dans quelques minutes. Si votre accès n’apparaît toujours pas, écrivez-nous depuis la page Contact.",
    );
    expect(purchase()).toBeNull();
    expect(screen.getByRole("link", { name: "Écrire au support" }).getAttribute("href")).toBe(
      "/contact",
    );

    // « Actualiser » relit l'accès sans quitter la page.
    mocks.fetchAccessPlan.mockResolvedValue({
      plan: { plan: "analyse", currentPeriodEnd: "2027-01-23T10:00:00.000Z" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Actualiser" }));
    await flush(10);
    expect(screen.getByText(/Votre accès Analyse est activé/)).toBeTruthy();
  });

  it("ancien abonné qui vient de payer : pas de « Voir mes factures » avant l'activation", async () => {
    window.history.replaceState(null, "", "/offres?checkout=success&session_id=cs_test_1");
    mocks.fetchAccessPlan.mockResolvedValue({
      plan: {
        plan: "decouverte",
        currentPeriodEnd: "2026-09-01T00:00:00.000Z",
        billing: {
          status: "cancelled",
          hasStripeCustomer: true,
          hasStripeSubscription: true,
          graceEndsAt: null,
        },
      },
    });
    renderActions({ handleCheckoutReturn: true });
    expect(await screen.findByText(/activation en cours/)).toBeTruthy();
    await waitFor(() => expect(mocks.fetchAccessPlan).toHaveBeenCalled());
    await act(async () => {});
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("« Actualiser » reprend l'attente quand l'accès n'est pas encore ouvert", async () => {
    vi.useFakeTimers();
    window.history.replaceState(null, "", "/offres?checkout=success&session_id=cs_test_1");
    renderActions({ handleCheckoutReturn: true });
    await flush();
    await flush(30_000);
    fireEvent.click(screen.getByRole("button", { name: "Actualiser" }));
    await flush(10);
    expect(screen.getByText(/activation en cours/)).toBeTruthy();
    await flush(32_000);
    expect(screen.getByRole("button", { name: "Actualiser" })).toBeTruthy();
  });

  it("keeps a neutral message when the payment was cancelled and cleans the address", async () => {
    window.history.replaceState(null, "", "/offres?checkout=cancelled");
    renderActions({ handleCheckoutReturn: true });

    expect(await screen.findByText(/Paiement annulé/)).toBeTruthy();
    expect(screen.queryByText(/Abonnement confirmé/)).toBeNull();
    expect(window.location.search).toBe("");
    await screen.findByRole("button", { name: "Démarrer l’essai Analyse" });
    expect(mocks.fetchAccessPlan).toHaveBeenCalledTimes(1);
    expect(mocks.track).toHaveBeenCalledWith("checkout_returned", {
      status: "cancelled",
      product: "subscription",
    });
  });

  it("ignores the return parameters when the page does not ask for them", async () => {
    window.history.replaceState(null, "", "/offres?checkout=success");
    renderActions();

    await screen.findByRole("button", { name: "Démarrer l’essai Analyse" });
    expect(screen.queryByText(/Abonnement confirmé/)).toBeNull();
    expect(window.location.search).toBe("?checkout=success");
  });
});
