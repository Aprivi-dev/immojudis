// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ALERT_EMAIL_RECAP_ENABLED_TEXT } from "@/lib/alert-email-recap-enabled";
import { MARKETING_EMAILS_CONSENT_TEXT } from "@/lib/marketing-emails-consent";
import { unlockHighlightsInlineText } from "@/lib/sale-unlocks";
import { PREVIEW_SEARCH_API_PATH } from "@/lib/search/preview-search-request";
import { InvestorOnboarding, ONBOARDING_PREVIEW_PATH } from "./InvestorOnboarding";

const navigate = vi.hoisted(() => vi.fn());
const alerts = vi.hoisted(() => ({
  create: vi.fn(),
  saving: false,
  analysis: false as boolean | undefined,
  // Les droits du compte, tels que /api/feature-entitlements les rend (`undefined` : pas encore lus).
  plan: undefined as Record<string, unknown> | undefined,
  // Lecture de la route d'aperçu : reçoit l'adresse, rend les ventes (vide : l'accueil mène au catalogue).
  search: vi.fn(),
}));

// Préférences de notification lues par la case « nouveautés et offres » (`undefined` : pas encore lues).
const marketing = vi.hoisted(() => ({
  preferences: undefined as Record<string, unknown> | undefined,
  update: vi.fn(),
  invalidate: vi.fn(),
}));
vi.mock("@/hooks/use-notification-preferences", () => ({
  useNotificationPreferencesQuery: () => ({ data: marketing.preferences }),
}));
vi.mock("@/lib/client-api", () => ({ updateNotificationPreferences: marketing.update }));
vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ invalidateQueries: marketing.invalidate }),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: navigate, replace: vi.fn(), refresh: vi.fn(), back: vi.fn() }),
}));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: { id: "user-1" } }) }));
vi.mock("@/hooks/use-has-analysis-access", () => ({
  useHasAnalysisAccess: () => alerts.analysis,
}));
vi.mock("@/hooks/use-access-plan", () => ({ useAccessPlan: () => alerts.plan }));
vi.mock("@/hooks/use-create-alert", () => ({
  useCreateAlert: () => ({ createAlertFromSearch: alerts.create, saving: alerts.saving }),
}));
beforeEach(() => {
  // Préférences lues, email récapitulatif pas encore accepté, nouveautés et offres fermées.
  marketing.preferences = {
    preferences: { marketingEmailsEnabled: false, alertEmailEnabled: false },
    marketingEmailsAvailable: false,
  };
  marketing.update.mockResolvedValue({});
  alerts.analysis = false;
  alerts.plan = { plan: "decouverte", hasAnalysisAccess: false };
  alerts.saving = false;
  alerts.create.mockResolvedValue({ status: "created", emailConsent: true });
  alerts.search.mockResolvedValue([]);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      const items = await alerts.search(url);
      return { ok: true, json: async () => ({ items, count: items.length, mirrors: [] }) };
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function goToLastStep(area: string, extra: { homeType?: string; maxPrice?: string } = {}) {
  fireEvent.change(screen.getByLabelText("Ville, département ou région"), {
    target: { value: area },
  });
  fireEvent.click(screen.getByRole("button", { name: "Continuer" }));
  if (extra.homeType) {
    fireEvent.change(screen.getByLabelText("Type de bien"), { target: { value: extra.homeType } });
  }
  if (extra.maxPrice) {
    fireEvent.change(screen.getByLabelText("Mise à prix maximale (€)"), {
      target: { value: extra.maxPrice },
    });
  }
  fireEvent.click(screen.getByRole("button", { name: "Continuer" }));
}

const ALERT_LABEL = "Créer ma première alerte avec ces critères";
const EMAIL_LABEL = "Recevoir aussi un email récapitulatif (un par semaine)";
const TRIAL_EMAIL_LABEL =
  "Recevoir aussi un email récapitulatif (un par jour pendant votre essai, puis chaque semaine)";

/** Droits d'un compte dont l'essai de l'offre Analyse est en cours (fin dans 3 jours). */
function runningTrialPlan(): Record<string, unknown> {
  return {
    plan: "analyse",
    hasAnalysisAccess: true,
    launchOffer: true,
    trialEndsAt: new Date(Date.now() + 3 * 86_400_000).toISOString(),
  };
}

describe("investor welcome flow", () => {
  it("keeps criteria when going back, then opens the filtered catalogue", () => {
    render(<InvestorOnboarding />);
    fireEvent.change(screen.getByLabelText("Ville, département ou région"), {
      target: { value: "Bordeaux" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Continuer" }));
    fireEvent.change(screen.getByLabelText("Type de bien"), { target: { value: "apartment" } });
    fireEvent.change(screen.getByLabelText("Mise à prix maximale (€)"), {
      target: { value: "150000" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Retour" }));
    expect((screen.getByLabelText("Ville, département ou région") as HTMLInputElement).value).toBe(
      "Bordeaux",
    );
    fireEvent.click(screen.getByRole("button", { name: "Continuer" }));
    expect((screen.getByLabelText("Mise à prix maximale (€)") as HTMLInputElement).value).toBe(
      "150000",
    );
    fireEvent.click(screen.getByRole("button", { name: "Continuer" }));
    expect(screen.getByRole("heading", { name: "Votre première recherche" })).toBe(
      document.activeElement,
    );
    expect(screen.getByText("Bordeaux")).toBeTruthy();
    expect(screen.getByRole("link", { name: /annonce exemple/ }).getAttribute("href")).toBe(
      "/annonce-exemple",
    );
    fireEvent.click(screen.getByRole("button", { name: "Voir les biens" }));
    expect(navigate).toHaveBeenCalledWith(
      "/sales?query=Bordeaux&maxPrice=150000&homeTypes=apartment",
    );
  });
  it("retient le montant comme on l'écrit, et garde l'étape s'il est illisible ou hors limites", () => {
    render(<InvestorOnboarding />);
    fireEvent.click(screen.getByRole("button", { name: "Continuer" }));
    const price = screen.getByLabelText("Mise à prix maximale (€)");
    const next = (text: string) => {
      fireEvent.input(price, { target: { value: text } });
      // Pendant la frappe, rien n'est encore refusé.
      expect(screen.queryByRole("alert")).toBeNull();
      fireEvent.blur(price);
      fireEvent.click(screen.getByRole("button", { name: "Continuer" }));
    };
    for (const [text, message] of [
      ["34o 000", "Montant illisible : écrivez-le en chiffres, par exemple 150 000."],
      ["0", "1 € au minimum."],
    ]) {
      next(text);
      const alert = screen.getByRole("alert");
      expect(alert.textContent?.replace(/\s/g, " ")).toBe(message);
      expect(price.getAttribute("aria-invalid")).toBe("true");
      expect(price.getAttribute("aria-describedby")).toBe(`starting-price-help ${alert.id}`);
      fireEvent.focus(price);
      fireEvent.input(price, { target: { value: "" } });
    }
    next("340 000 €");
    expect(screen.getByRole("heading", { name: "Votre première recherche" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Voir les biens" }));
    expect(navigate).toHaveBeenCalledWith("/sales?maxPrice=340000");
  });
  it("ne bloque un montant refusé qu'à l'étape de son champ, et y mène", () => {
    render(<InvestorOnboarding />);
    const next = () => fireEvent.click(screen.getByRole("button", { name: "Continuer" }));
    next();
    fireEvent.change(screen.getByLabelText("Mise à prix maximale (€)"), {
      target: { value: "34o 000" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Retour" }));
    next();
    const price = screen.getByLabelText("Mise à prix maximale (€)");
    expect(screen.getByRole("alert").textContent).toMatch(/^Montant illisible/);
    next();
    expect(screen.getByLabelText("Mise à prix maximale (€)")).toBe(price);
    expect(document.activeElement).toBe(price);
  });
  it("prend les briques du site : carte, surtitre, titre de page, bouton principal marine", () => {
    const { container } = render(<InvestorOnboarding />);
    expect(screen.getByRole("button", { name: "Continuer" }).className).toContain("bg-brand-navy");
    expect(screen.getByRole("heading", { level: 1 }).className).toContain("text-[2rem]");
    expect(container.innerHTML).not.toMatch(/liquid-|glass-/);
  });

  it("announces the single unlock of the free account instead of a flat « Analyse only »", () => {
    render(<InvestorOnboarding />);
    fireEvent.click(screen.getByRole("button", { name: "Continuer" }));
    fireEvent.click(screen.getByRole("button", { name: "Continuer" }));
    const text = document.body.textContent ?? "";
    expect(text).toContain(
      "Votre compte gratuit comprend le déblocage d’une vente (l’analyse complète de la vente : enchère plafond ou offre plafond, estimation détaillée et ventes comparables, lecture des pièces, historique, urbanisme et rapport PDF, selon la vente) : utilisez-le dès la première fiche qui vous intéresse. L’offre Analyse les ouvre toutes.",
    );
    expect(text).not.toContain("nécessitent un accès Analyse");
  });

  function lastStepText() {
    render(<InvestorOnboarding />);
    fireEvent.click(screen.getByRole("button", { name: "Continuer" }));
    fireEvent.click(screen.getByRole("button", { name: "Continuer" }));
    return document.body.textContent ?? "";
  }

  it("ne dit « votre compte ouvre les outils de l’offre Analyse » que si l’essai de ce compte est en cours", () => {
    const inFuture = new Date(Date.now() + 3 * 86_400_000).toISOString();
    alerts.plan = {
      plan: "analyse",
      hasAnalysisAccess: true,
      launchOffer: true,
      trialEndsAt: inFuture,
    };
    const text = lastStepText();
    expect(text).toContain("Votre essai gratuit de 7 jours court jusqu’au ");
    expect(text).toContain(
      "votre compte ouvre les outils de l’offre Analyse sur toutes les ventes (contenu selon la vente). Ensuite, votre compte gratuit comprendra le déblocage d’une vente.",
    );
  });

  it("titre l’accueil d’un compte en essai « Votre essai de l’offre Analyse a commencé »", () => {
    alerts.plan = {
      plan: "analyse",
      hasAnalysisAccess: true,
      launchOffer: true,
      trialEndsAt: new Date(Date.now() + 3 * 86_400_000).toISOString(),
    };
    render(<InvestorOnboarding />);
    const text = document.body.textContent ?? "";
    expect(text).toContain("Votre essai de l’offre Analyse a commencé");
    expect(text).not.toContain("Bienvenue dans votre compte Découverte");
  });

  it("garde « Bienvenue dans votre compte Découverte » hors essai et tant que les droits ne sont pas lus", () => {
    for (const plan of [
      undefined,
      { plan: "decouverte", hasAnalysisAccess: false },
      { plan: "decouverte", hasAnalysisAccess: false, trialEndedAt: "2026-10-01T10:00:00Z" },
      // Essai dont la date est passée : il n'est plus en cours, même si le droit n'est pas encore relu.
      {
        plan: "analyse",
        hasAnalysisAccess: true,
        launchOffer: true,
        trialEndsAt: new Date(Date.now() - 86_400_000).toISOString(),
      },
    ]) {
      alerts.plan = plan;
      render(<InvestorOnboarding />);
      const text = document.body.textContent ?? "";
      expect(text).toContain("Bienvenue dans votre compte Découverte");
      expect(text).not.toContain("Votre essai de l’offre Analyse a commencé");
      cleanup();
    }
  });

  it("n’annonce pas les outils Analyse à un compte sans essai, avec un essai terminé ou refusé", () => {
    for (const plan of [
      { plan: "decouverte", hasAnalysisAccess: false },
      { plan: "decouverte", hasAnalysisAccess: false, trialEndedAt: "2026-10-01T10:00:00Z" },
      { plan: "decouverte", hasAnalysisAccess: false, trialDenied: true },
    ]) {
      alerts.plan = plan;
      const text = lastStepText();
      expect(text).not.toContain("votre compte ouvre les outils");
      expect(text).toContain("Votre compte gratuit comprend le déblocage d’une vente");
      cleanup();
    }
  });

  it("dit l’essai terminé et le refus d’essai avec leur texte exact", () => {
    alerts.plan = {
      plan: "decouverte",
      hasAnalysisAccess: false,
      trialEndedAt: "2026-10-01T10:00:00Z",
    };
    expect(lastStepText()).toContain("Votre essai gratuit s’est terminé le 1er octobre 2026");
    cleanup();

    alerts.plan = { plan: "decouverte", hasAnalysisAccess: false, trialDenied: true };
    expect(lastStepText()).toContain("L’essai gratuit n’a pas été accordé à ce compte");
  });

  it("n’annonce rien sur l’accès tant que les droits du compte ne sont pas lus", () => {
    alerts.plan = undefined;
    const text = lastStepText();
    expect(text).not.toContain("votre compte ouvre");
    expect(text).not.toContain("Votre compte gratuit vous permet de débloquer");
    expect(text).not.toContain("Votre essai gratuit");
  });

  it("termine l’étape 3 par une action guidée vers une vente du département", () => {
    render(<InvestorOnboarding />);
    fireEvent.change(screen.getByLabelText("Ville, département ou région"), {
      target: { value: "33" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Continuer" }));
    fireEvent.click(screen.getByRole("button", { name: "Continuer" }));
    expect(screen.getByTestId("onboarding-next-action").textContent).toBe(
      "Pour finir : ouvrez une vente de votre département et voyez le plafond (contenu selon la vente).",
    );
  });

  describe("vente proposée à la dernière étape", () => {
    const sale = {
      id: "0c2f6f0e-7d0b-4f4e-9a55-1f2f3a4b5c6d",
      title: "Appartement de 3 pièces",
      property_type: "apartment",
      city: "Bordeaux",
      starting_price_eur: 85000,
      sale_date: "2027-01-14T13:00:00.000Z",
    };

    it("propose la première vente de la recherche et y mène, sur son plafond", async () => {
      alerts.search.mockResolvedValue([sale, { ...sale, id: "autre" }]);
      render(<InvestorOnboarding />);
      goToLastStep("33", { maxPrice: "150000" });

      const block = await screen.findByTestId("onboarding-suggested-sale");
      // Même recherche que le catalogue d'un visiteur, avec les critères saisis.
      expect(alerts.search).toHaveBeenCalledTimes(1);
      expect(alerts.search).toHaveBeenCalledWith(
        "/api/catalogue/preview?department=33&maxPrice=150000",
      );
      expect(ONBOARDING_PREVIEW_PATH).toBe(PREVIEW_SEARCH_API_PATH);
      const text = (block.textContent ?? "").replace(/[\u00a0\u202f]/g, " ");
      expect(text).toContain("Pour finir : ouvrez cette vente et voyez son plafond");
      expect(text).toContain("Appartement de 3 pièces");
      expect(text).toContain("Bordeaux · Mise à prix : 85 000 € · Vente : 14 janvier 2027");
      expect(screen.queryByTestId("onboarding-next-action")).toBeNull();

      fireEvent.click(screen.getByRole("button", { name: "Ouvrir cette vente" }));
      await waitFor(() => expect(navigate).toHaveBeenCalledWith(`/sales/${sale.id}#calculation`));
      expect(alerts.create).not.toHaveBeenCalled();
    });

    it("dit la clôture d'une vente ouverte aux offres plusieurs jours", async () => {
      const opens_at = sale.sale_date;
      const sale_window = { opens_at, closes_at: "2027-01-20T13:00:00.000Z" };
      alerts.search.mockResolvedValue([{ ...sale, sale_procedure: { sale_window } }]);
      render(<InvestorOnboarding />);
      goToLastStep("33", { maxPrice: "150000" });
      const block = await screen.findByTestId("onboarding-suggested-sale");
      expect(block.textContent).toMatch(/ · Clôture le 20 janvier 2027$/);
    });

    it("ne dit jamais « 0 € » pour une mise à prix absente ou nulle", async () => {
      alerts.search.mockResolvedValue([{ ...sale, starting_price_eur: 0 }]);
      render(<InvestorOnboarding />);
      goToLastStep("33");
      const block = await screen.findByTestId("onboarding-suggested-sale");
      expect(block.textContent).toContain("Mise à prix : Prix non communiqué");
      expect(block.textContent).not.toMatch(/0\s€/);
    });

    it("garde le catalogue filtré à un clic, et crée l'alerte demandée sur les deux chemins", async () => {
      alerts.search.mockResolvedValue([sale]);
      render(<InvestorOnboarding />);
      goToLastStep("33");
      await screen.findByTestId("onboarding-suggested-sale");
      fireEvent.click(screen.getByRole("checkbox", { name: ALERT_LABEL }));
      fireEvent.click(screen.getByRole("button", { name: "Voir toutes les ventes" }));
      await waitFor(() => expect(navigate).toHaveBeenCalledWith("/sales?department=33"));
      expect(alerts.create).toHaveBeenCalledTimes(1);
      // Case de l'email non cochée : l'alerte part sans consentement.
      expect(alerts.create.mock.calls[0][1]).not.toHaveProperty("emailRecap");
    });

    it("mène au catalogue, comme avant, sans résultat ou si la recherche échoue", async () => {
      alerts.search.mockRejectedValue(new Error("catalogue indisponible"));
      render(<InvestorOnboarding />);
      goToLastStep("33");
      await waitFor(() => expect(alerts.search).toHaveBeenCalled());
      expect(screen.queryByTestId("onboarding-suggested-sale")).toBeNull();
      expect(screen.queryByRole("button", { name: "Voir toutes les ventes" })).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Voir les biens" }));
      await waitFor(() => expect(navigate).toHaveBeenCalledWith("/sales?department=33"));
    });

    it("ne cherche aucune vente avant la dernière étape, ni quand l'inscription vient d'une fiche", () => {
      const first = render(<InvestorOnboarding />);
      expect(alerts.search).not.toHaveBeenCalled();
      first.unmount();
      render(<InvestorOnboarding returnTo={`/sales/${sale.id}`} initialArea="33" />);
      fireEvent.click(screen.getByRole("button", { name: "Continuer" }));
      fireEvent.click(screen.getByRole("button", { name: "Continuer" }));
      expect(alerts.search).not.toHaveBeenCalled();
      expect(screen.getByRole("button", { name: "Revenir à cette vente" })).toBeTruthy();
    });
  });

  it("announces what the server read of the fee regime switch", () => {
    render(<InvestorOnboarding unlockHighlights={unlockHighlightsInlineText(["tribunal"])} />);
    fireEvent.click(screen.getByRole("button", { name: "Continuer" }));
    fireEvent.click(screen.getByRole("button", { name: "Continuer" }));
    const text = document.body.textContent ?? "";
    expect(text).toContain(
      "Votre compte gratuit comprend le déblocage d’une vente (l’analyse complète de la vente : enchère plafond, estimation détaillée et ventes comparables, lecture des pièces, historique, urbanisme et rapport PDF, selon la vente) : utilisez-le dès la première fiche qui vous intéresse.",
    );
    expect(text).not.toContain("offre plafond");
  });

  it.each([
    ["33", "Département 33"],
    ["33000", "Département 33"],
    ["Bordeaux", "Bordeaux"],
    ["", "Tous les secteurs couverts"],
  ])("shows what was typed as the sector of the recap (%s)", (area, shown) => {
    render(<InvestorOnboarding />);
    fireEvent.change(screen.getByLabelText("Ville, département ou région"), {
      target: { value: area },
    });
    fireEvent.click(screen.getByRole("button", { name: "Continuer" }));
    fireEvent.click(screen.getByRole("button", { name: "Continuer" }));
    const sector = screen.getByText("Secteur").nextElementSibling;
    expect(sector?.textContent).toBe(shown);
    // A département typed as a number is never reported as « all sectors ».
    if (area) expect(document.body.textContent).not.toContain("Tous les secteurs couverts");
  });

  it("allows all fields to be skipped without payment or a write request", () => {
    render(<InvestorOnboarding />);
    expect(
      screen.getByRole("link", { name: "Passer et explorer le catalogue" }).getAttribute("href"),
    ).toBe("/sales");
    fireEvent.click(screen.getByRole("button", { name: "Continuer" }));
    fireEvent.click(screen.getByRole("button", { name: "Continuer" }));
    fireEvent.click(screen.getByRole("button", { name: "Voir les biens" }));
    expect(navigate).toHaveBeenCalledWith("/sales");
  });

  describe("première alerte à la dernière étape", () => {
    function boxes() {
      return {
        alert: screen.getByRole("checkbox", { name: ALERT_LABEL }) as HTMLInputElement,
        email: screen.getByRole("checkbox", { name: EMAIL_LABEL }) as HTMLInputElement,
      };
    }
    /** Les descriptions reliées à la case (`aria-describedby`), dans l'ordre, séparées par « | ». */
    function helpOf(checkbox: HTMLElement) {
      return checkbox
        .getAttribute("aria-describedby")!
        .split(" ")
        .map((id) => document.getElementById(id)?.textContent)
        .join(" | ");
    }

    it("propose deux cases jamais pré-cochées : l'alerte, puis l'email, inactif sans l'alerte", () => {
      render(<InvestorOnboarding />);
      goToLastStep("33", { maxPrice: "150000" });
      const { alert, email } = boxes();
      expect([alert.checked, alert.disabled]).toEqual([false, false]);
      expect(helpOf(alert)).toBe(
        "Facultatif. Les nouvelles ventes qui correspondent à ces critères apparaîtront dans les alertes de votre compte.",
      );
      expect([email.checked, email.disabled]).toEqual([false, true]);
      // Inactive, la case dit pourquoi, à part du texte de consentement versionné.
      expect(helpOf(email)).toBe(
        "Cochez d’abord la case de l’alerte. | Facultatif. En cochant cette case, vous acceptez de recevoir par email un récapitulatif des nouvelles ventes correspondant à ces critères, seulement s’il y en a : au plus un par semaine, le lundi. Vous pourrez le désactiver à tout moment depuis votre compte ou par le lien de désinscription de chaque email.",
      );
      expect(email.closest("label")?.className).not.toContain("cursor-pointer");
      fireEvent.click(alert);
      expect([email.checked, email.disabled]).toEqual([false, false]);
      expect(helpOf(email)).toBe(
        "Facultatif. En cochant cette case, vous acceptez de recevoir par email un récapitulatif des nouvelles ventes correspondant à ces critères, seulement s’il y en a : au plus un par semaine, le lundi. Vous pourrez le désactiver à tout moment depuis votre compte ou par le lien de désinscription de chaque email.",
      );
      expect(email.closest("label")?.className).toContain("cursor-pointer");
      expect(document.body.textContent).not.toContain("Cochez d’abord la case de l’alerte.");
    });

    it("dit quand arrive le récapitulatif une fois l'email demandé, pas pour l'alerte seule", () => {
      render(<InvestorOnboarding />);
      goToLastStep("33");
      fireEvent.click(boxes().alert);
      expect(screen.queryByTestId("first-alert-timing")).toBeNull();
      fireEvent.click(boxes().email);
      expect(screen.getByTestId("first-alert-timing").textContent).toBe(
        "Le récapitulatif part le lundi, s’il y a de nouvelles ventes qui correspondent à vos critères. En attendant, ouvrez une fiche pour voir son plafond.",
      );
    });

    it("n'écrit rien tant que la case reste décochée", () => {
      render(<InvestorOnboarding />);
      goToLastStep("33");
      fireEvent.click(screen.getByRole("button", { name: "Voir les biens" }));
      expect(alerts.create).not.toHaveBeenCalled();
      expect(navigate).toHaveBeenCalledWith("/sales?department=33");
    });

    it("crée l'alerte seule, sans email récapitulatif, quand seule sa case est cochée", async () => {
      render(<InvestorOnboarding />);
      goToLastStep("33");
      fireEvent.click(boxes().alert);
      fireEvent.click(screen.getByRole("button", { name: "Voir les biens" }));
      await waitFor(() => expect(navigate).toHaveBeenCalled());
      expect(alerts.create).toHaveBeenCalledTimes(1);
      const options = alerts.create.mock.calls[0][1];
      expect(options).toMatchObject({ frequency: "weekly" });
      expect(options).not.toHaveProperty("emailRecap");
    });

    it("crée l'alerte hebdomadaire avec le consentement, puis ouvre le catalogue filtré", async () => {
      render(<InvestorOnboarding />);
      goToLastStep("33", { homeType: "apartment", maxPrice: "150000" });
      fireEvent.click(boxes().alert);
      fireEvent.click(boxes().email);
      fireEvent.click(screen.getByRole("button", { name: "Voir les biens" }));
      await waitFor(() => expect(navigate).toHaveBeenCalled());
      expect(alerts.create).toHaveBeenCalledTimes(1);
      const [search, options] = alerts.create.mock.calls[0];
      expect(search).toMatchObject({
        department: "33",
        maxPrice: 150000,
        homeTypes: ["apartment"],
      });
      // La version envoyée est celle du texte de la case affichée hors essai.
      expect(options).toMatchObject({ frequency: "weekly", emailRecap: "2026-12-15.10" });
      expect(navigate).toHaveBeenCalledWith(
        "/sales?department=33&maxPrice=150000&homeTypes=apartment",
      );
    });

    it("décocher l'alerte décoche et désactive aussi l'email, qui ne revient pas seul", async () => {
      render(<InvestorOnboarding />);
      goToLastStep("33");
      fireEvent.click(boxes().alert);
      fireEvent.click(boxes().email);
      expect(boxes().email.checked).toBe(true);
      fireEvent.click(boxes().alert);
      expect([boxes().email.checked, boxes().email.disabled]).toEqual([false, true]);
      expect(screen.queryByTestId("first-alert-timing")).toBeNull();
      fireEvent.click(boxes().alert);
      expect([boxes().email.checked, boxes().email.disabled]).toEqual([false, false]);
      fireEvent.click(screen.getByRole("button", { name: "Voir les biens" }));
      await waitFor(() => expect(alerts.create).toHaveBeenCalled());
      expect(alerts.create.mock.calls[0][1]).not.toHaveProperty("emailRecap");
    });

    it("crée la première alerte en quotidien pendant l'essai, et le dit dans la case de l'email, le consentement et le délai", async () => {
      alerts.analysis = true;
      alerts.plan = runningTrialPlan();
      render(<InvestorOnboarding />);
      goToLastStep("33");
      expect(screen.queryByRole("checkbox", { name: EMAIL_LABEL })).toBeNull();
      fireEvent.click(screen.getByRole("checkbox", { name: ALERT_LABEL }));
      const email = screen.getByRole("checkbox", { name: TRIAL_EMAIL_LABEL });
      expect(helpOf(email)).toBe(
        "Facultatif. En cochant cette case, vous acceptez de recevoir par email un récapitulatif des nouvelles ventes correspondant à ces critères, seulement s’il y en a : au plus un par jour pendant votre essai, puis au plus un par semaine, le lundi, quand votre compte repasse en Découverte. Vous pourrez le désactiver à tout moment depuis votre compte ou par le lien de désinscription de chaque email.",
      );
      fireEvent.click(email);
      expect(screen.getByTestId("first-alert-timing").textContent).toBe(
        "Pendant votre essai, le récapitulatif part chaque jour, puis chaque lundi après l’essai, s’il y a de nouvelles ventes qui correspondent à vos critères. En attendant, ouvrez une fiche pour voir son plafond.",
      );
      fireEvent.click(screen.getByRole("button", { name: "Voir les biens" }));
      await waitFor(() => expect(navigate).toHaveBeenCalled());
      expect(alerts.create.mock.calls[0][1]).toMatchObject({
        frequency: "daily",
        emailRecap: "2026-12-15.9",
      });
    });

    it("garde l'alerte hebdomadaire hors essai : abonnement Analyse, essai terminé ou date passée", async () => {
      for (const plan of [
        { plan: "analyse", hasAnalysisAccess: true },
        { plan: "decouverte", hasAnalysisAccess: false, trialEndedAt: "2026-10-01T10:00:00Z" },
        { ...runningTrialPlan(), trialEndsAt: new Date(Date.now() - 86_400_000).toISOString() },
      ]) {
        alerts.plan = plan;
        render(<InvestorOnboarding />);
        goToLastStep("33");
        expect(screen.queryByRole("checkbox", { name: TRIAL_EMAIL_LABEL })).toBeNull();
        fireEvent.click(boxes().alert);
        fireEvent.click(boxes().email);
        fireEvent.click(screen.getByRole("button", { name: "Voir les biens" }));
        await waitFor(() => expect(alerts.create).toHaveBeenCalled());
        expect(alerts.create.mock.calls[0][1]).toMatchObject({
          frequency: "weekly",
          emailRecap: "2026-12-15.10",
        });
        alerts.create.mockClear();
        cleanup();
      }
    });

    it("reste sur l'étape quand l'alerte n'a pas pu être créée", async () => {
      alerts.create.mockResolvedValue({ status: "failed" });
      render(<InvestorOnboarding />);
      goToLastStep("33");
      fireEvent.click(screen.getByRole("checkbox", { name: ALERT_LABEL }));
      fireEvent.click(screen.getByRole("button", { name: "Voir les biens" }));
      await waitFor(() => expect(alerts.create).toHaveBeenCalled());
      expect(navigate).not.toHaveBeenCalled();
      expect(screen.getByRole("button", { name: "Voir les biens" })).toBeTruthy();
    });

    it("compte déjà consentant : une phrase remplace la case, l'alerte part sans emailRecap", async () => {
      marketing.preferences = {
        preferences: { marketingEmailsEnabled: false, alertEmailEnabled: true },
        marketingEmailsAvailable: false,
      };
      render(<InvestorOnboarding />);
      goToLastStep("33");
      expect(screen.queryByRole("checkbox", { name: EMAIL_LABEL })).toBeNull();
      expect(screen.getAllByRole("checkbox")).toHaveLength(1);
      expect(document.body.textContent).toContain(ALERT_EMAIL_RECAP_ENABLED_TEXT);
      expect(ALERT_EMAIL_RECAP_ENABLED_TEXT).toBe(
        "L’email récapitulatif est activé. Vous pouvez le désactiver depuis la cloche des notifications.",
      );
      fireEvent.click(screen.getByRole("checkbox", { name: ALERT_LABEL }));
      // L'alerte partira par email : le délai du récapitulatif est dit.
      expect(screen.getByTestId("first-alert-timing")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Voir les biens" }));
      await waitFor(() => expect(alerts.create).toHaveBeenCalled());
      expect(alerts.create.mock.calls[0][1]).not.toHaveProperty("emailRecap");
    });

    it("garde la case de l'email inactive tant que les préférences ne sont pas lues", () => {
      marketing.preferences = undefined;
      render(<InvestorOnboarding />);
      goToLastStep("33");
      fireEvent.click(boxes().alert);
      expect(boxes().email.disabled).toBe(true);
      expect(boxes().email.closest("label")?.className).not.toContain("cursor-pointer");
    });

    it("envoie la version cochée ; une autre variante affichée ensuite repart décochée", async () => {
      const { rerender } = render(<InvestorOnboarding />);
      goToLastStep("33");
      fireEvent.click(boxes().alert);
      fireEvent.click(boxes().email);
      // Les droits lus après coup affichent la variante de l'essai : la case n'est pas cochée pour elle.
      alerts.plan = runningTrialPlan();
      rerender(<InvestorOnboarding />);
      const trialEmail = screen.getByRole("checkbox", {
        name: TRIAL_EMAIL_LABEL,
      }) as HTMLInputElement;
      const alert = screen.getByRole("checkbox", { name: ALERT_LABEL }) as HTMLInputElement;
      expect([alert.checked, trialEmail.checked]).toEqual([true, false]);
      expect(screen.queryByTestId("first-alert-timing")).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Voir les biens" }));
      await waitFor(() => expect(alerts.create).toHaveBeenCalledTimes(1));
      expect(alerts.create.mock.calls[0][1]).not.toHaveProperty("emailRecap");
    });

    it("envoie la version sous laquelle la case a été cochée", async () => {
      alerts.create.mockResolvedValue({ status: "failed" });
      const { rerender } = render(<InvestorOnboarding />);
      goToLastStep("33");
      fireEvent.click(boxes().alert);
      alerts.plan = runningTrialPlan();
      rerender(<InvestorOnboarding />);
      fireEvent.click(screen.getByRole("checkbox", { name: TRIAL_EMAIL_LABEL }));
      fireEvent.click(screen.getByRole("button", { name: "Voir les biens" }));
      await waitFor(() => expect(alerts.create).toHaveBeenCalledTimes(1));
      expect(alerts.create.mock.calls[0][1]).toMatchObject({ emailRecap: "2026-12-15.9" });
    });

    it("décoche les deux cases quand l'alerte devient indisponible : elles ne reviennent pas cochées", () => {
      render(<InvestorOnboarding />);
      goToLastStep("33");
      fireEvent.click(boxes().alert);
      fireEvent.click(boxes().email);
      fireEvent.click(screen.getByRole("button", { name: "Retour" }));
      fireEvent.click(screen.getByRole("button", { name: "Retour" }));
      // Secteur effacé : plus aucun critère, l'alerte est indisponible.
      fireEvent.change(screen.getByLabelText("Ville, département ou région"), {
        target: { value: "" },
      });
      fireEvent.change(screen.getByLabelText("Ville, département ou région"), {
        target: { value: "33" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Continuer" }));
      fireEvent.click(screen.getByRole("button", { name: "Continuer" }));
      expect([boxes().alert.checked, boxes().email.checked]).toEqual([false, false]);
    });

    it("désactive les cases pendant la création de l'alerte", () => {
      marketing.preferences = {
        preferences: { marketingEmailsEnabled: false, alertEmailEnabled: false },
        marketingEmailsAvailable: true,
      };
      const { rerender } = render(<InvestorOnboarding />);
      goToLastStep("33");
      fireEvent.click(boxes().alert);
      alerts.saving = true;
      rerender(<InvestorOnboarding />);
      const all = screen.getAllByRole("checkbox") as HTMLInputElement[];
      expect(all).toHaveLength(3);
      for (const box of all) {
        expect(box.disabled).toBe(true);
        expect(box.closest("label")?.className).not.toContain("cursor-pointer");
      }
    });

    it("ne lance la fin de l'accueil qu'une fois, même soumise deux fois", async () => {
      let created: (value: { status: string; emailConsent: boolean }) => void = () => undefined;
      alerts.create.mockReturnValue(new Promise((resolve) => (created = resolve)));
      const { container } = render(<InvestorOnboarding />);
      goToLastStep("33");
      fireEvent.click(boxes().alert);
      const form = container.querySelector("form")!;
      fireEvent.submit(form);
      fireEvent.submit(form);
      expect(alerts.create).toHaveBeenCalledTimes(1);
      expect(
        (screen.getByRole("button", { name: "Voir les biens" }) as HTMLButtonElement).disabled,
      ).toBe(true);
      created({ status: "created", emailConsent: false });
      await waitFor(() => expect(navigate).toHaveBeenCalledTimes(1));
      expect(alerts.create).toHaveBeenCalledTimes(1);
    });

    it("rouvre les boutons quand l'alerte n'a pas pu être créée", async () => {
      alerts.create.mockResolvedValue({ status: "failed" });
      render(<InvestorOnboarding />);
      goToLastStep("33");
      fireEvent.click(boxes().alert);
      fireEvent.click(screen.getByRole("button", { name: "Voir les biens" }));
      await waitFor(() => expect(alerts.create).toHaveBeenCalledTimes(1));
      await waitFor(() =>
        expect(
          (screen.getByRole("button", { name: "Voir les biens" }) as HTMLButtonElement).disabled,
        ).toBe(false),
      );
    });

    it("grise les deux cases sans aucun critère et dit pourquoi", () => {
      render(<InvestorOnboarding />);
      goToLastStep("");
      const { alert, email } = boxes();
      expect([alert.disabled, email.disabled]).toEqual([true, true]);
      expect(document.body.textContent).toContain("Indiquez un secteur, un type de bien");
    });

    it("propose de revenir à la fiche plutôt qu'au catalogue quand on vient d'une fiche", () => {
      render(<InvestorOnboarding returnTo="/sales/4655881c-249d-4eab-beba-f2624d8a1af0" />);
      expect(
        screen.getByRole("link", { name: "Passer et revenir à la fiche" }).getAttribute("href"),
      ).toBe("/sales/4655881c-249d-4eab-beba-f2624d8a1af0");
      expect(screen.queryByRole("link", { name: "Passer et explorer le catalogue" })).toBeNull();
    });

    it("ramène sur le plafond de la fiche d'origine, avec le secteur de la vente prérempli", async () => {
      const sale = "/sales/4655881c-249d-4eab-beba-f2624d8a1af0";
      render(<InvestorOnboarding returnTo={sale} initialArea="33" />);
      expect(
        (screen.getByLabelText("Ville, département ou région") as HTMLInputElement).value,
      ).toBe("33");
      fireEvent.click(screen.getByRole("button", { name: "Continuer" }));
      fireEvent.click(screen.getByRole("button", { name: "Continuer" }));
      expect(screen.getByText("Secteur").nextElementSibling?.textContent).toBe("Département 33");
      expect(screen.queryByRole("button", { name: "Voir les biens" })).toBeNull();
      // L'alerte reste possible : elle est créée, puis la personne retrouve la vente.
      fireEvent.click(screen.getByRole("checkbox", { name: ALERT_LABEL }));
      fireEvent.click(screen.getByRole("button", { name: "Revenir à cette vente" }));
      await waitFor(() => expect(navigate).toHaveBeenCalled());
      expect(alerts.create.mock.calls[0][0]).toMatchObject({ department: "33" });
      expect(navigate).toHaveBeenCalledWith(`${sale}#calculation`);
    });

    it("laisse le secteur vide et modifiable sans département connu de la vente", () => {
      render(<InvestorOnboarding returnTo="/sales/4655881c-249d-4eab-beba-f2624d8a1af0" />);
      const area = screen.getByLabelText("Ville, département ou région") as HTMLInputElement;
      expect(area.value).toBe("");
      fireEvent.change(area, { target: { value: "Lyon" } });
      expect(area.value).toBe("Lyon");
    });

    it("garde le lien vers le catalogue sans fiche d'origine", () => {
      render(<InvestorOnboarding />);
      expect(
        screen.getByRole("link", { name: "Passer et explorer le catalogue" }).getAttribute("href"),
      ).toBe("/sales");
    });

    it("propose l'alerte gratuite pour une ville", () => {
      render(<InvestorOnboarding />);
      goToLastStep("Bordeaux");
      expect(boxes().alert.disabled).toBe(false);
      expect(screen.getByText("Secteur").nextElementSibling?.textContent).toBe("Bordeaux");
    });

    it("grise la case pour une région avec l'offre gratuite, pas avec Analyse", () => {
      const { unmount } = render(<InvestorOnboarding />);
      goToLastStep("Nouvelle-Aquitaine");
      expect([boxes().alert.disabled, boxes().email.disabled]).toEqual([true, true]);
      expect(document.body.textContent).toContain(
        "L’alerte gratuite suit une ville ou un département : indiquez son nom, le numéro du département (ex. 33) ou un code postal",
      );
      unmount();

      alerts.analysis = true;
      render(<InvestorOnboarding />);
      goToLastStep("Nouvelle-Aquitaine");
      expect(
        (screen.getByRole("checkbox", { name: ALERT_LABEL }) as HTMLInputElement).disabled,
      ).toBe(false);
    });
  });
  describe("nouveautés et offres à la dernière étape", () => {
    function offered(enabled = false) {
      marketing.preferences = {
        preferences: { marketingEmailsEnabled: enabled },
        marketingEmailsAvailable: true,
      };
    }

    it("ne propose rien tant que la case n'est pas ouverte (interrupteur éteint ou préférences non lues)", () => {
      for (const preferences of [
        undefined,
        { preferences: { marketingEmailsEnabled: false }, marketingEmailsAvailable: false },
      ]) {
        marketing.preferences = preferences;
        render(<InvestorOnboarding />);
        goToLastStep("33");
        expect(screen.queryByRole("checkbox", { name: MARKETING_EMAILS_CONSENT_TEXT })).toBeNull();
        expect(screen.getAllByRole("checkbox")).toHaveLength(2);
        cleanup();
      }
    });

    it("propose la case sous celles de la première alerte, jamais pré-cochée, avec le texte exact", () => {
      offered();
      render(<InvestorOnboarding />);
      goToLastStep("33");
      const boxes = screen.getAllByRole("checkbox") as HTMLInputElement[];
      expect(boxes.map((box) => box.checked)).toEqual([false, false, false]);
      expect(boxes[2]).toBe(screen.getByRole("checkbox", { name: MARKETING_EMAILS_CONSENT_TEXT }));
      expect(MARKETING_EMAILS_CONSENT_TEXT).toBe(
        "Recevoir par email les nouveautés et les offres d’Immojudis (au plus deux messages par mois). Vous pouvez vous désinscrire à tout moment depuis votre compte ou par le lien de chaque email.",
      );
    });

    it("ne la propose pas à qui a déjà consenti", () => {
      offered(true);
      render(<InvestorOnboarding />);
      goToLastStep("33");
      expect(screen.queryByRole("checkbox", { name: MARKETING_EMAILS_CONSENT_TEXT })).toBeNull();
    });

    it("n'écrit rien tant que la case reste décochée", async () => {
      offered();
      render(<InvestorOnboarding />);
      goToLastStep("33");
      fireEvent.click(screen.getByRole("button", { name: "Voir les biens" }));
      await waitFor(() => expect(navigate).toHaveBeenCalledWith("/sales?department=33"));
      expect(marketing.update).not.toHaveBeenCalled();
    });

    it("enregistre le consentement à la validation de l'étape, sans toucher à l'alerte", async () => {
      offered();
      render(<InvestorOnboarding />);
      goToLastStep("33");
      fireEvent.click(screen.getByRole("checkbox", { name: MARKETING_EMAILS_CONSENT_TEXT }));
      expect(marketing.update).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole("button", { name: "Voir les biens" }));
      await waitFor(() => expect(navigate).toHaveBeenCalledWith("/sales?department=33"));
      expect(marketing.update).toHaveBeenCalledTimes(1);
      expect(marketing.update).toHaveBeenCalledWith({ marketingEmailsEnabled: true });
      expect(alerts.create).not.toHaveBeenCalled();
      expect(marketing.invalidate).toHaveBeenCalled();
    });

    it("enregistre aussi après la création de l'alerte quand les deux cases sont cochées", async () => {
      offered();
      render(<InvestorOnboarding />);
      goToLastStep("33");
      fireEvent.click(screen.getByRole("checkbox", { name: ALERT_LABEL }));
      fireEvent.click(screen.getByRole("checkbox", { name: MARKETING_EMAILS_CONSENT_TEXT }));
      fireEvent.click(screen.getByRole("button", { name: "Voir les biens" }));
      await waitFor(() => expect(navigate).toHaveBeenCalled());
      expect(alerts.create).toHaveBeenCalledTimes(1);
      expect(marketing.update).toHaveBeenCalledWith({ marketingEmailsEnabled: true });
    });

    it("termine l'accueil même si l'enregistrement échoue", async () => {
      offered();
      marketing.update.mockRejectedValue(new Error("réseau"));
      render(<InvestorOnboarding />);
      goToLastStep("33");
      fireEvent.click(screen.getByRole("checkbox", { name: MARKETING_EMAILS_CONSENT_TEXT }));
      fireEvent.click(screen.getByRole("button", { name: "Voir les biens" }));
      await waitFor(() => expect(navigate).toHaveBeenCalledWith("/sales?department=33"));
      expect(marketing.update).toHaveBeenCalledTimes(1);
      expect(marketing.invalidate).not.toHaveBeenCalled();
    });
  });
});
