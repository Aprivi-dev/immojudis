// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  search: {} as { mode?: "investor" | "professional"; redirect?: string; reason?: string },
  launch: { active: false, pending: false },
  checkoutOpen: false as boolean | null,
  replace: vi.fn(),
  push: vi.fn(),
  user: null as { id: string; app_metadata: object; user_metadata: object } | null,
  auth: {} as { loading?: boolean; authError?: string; authErrorKind?: string },
  retry: vi.fn(),
  signIn: vi.fn(),
  signUp: vi.fn(),
  resend: vi.fn(),
  toastError: vi.fn(),
  track: vi.fn(),
}));
vi.mock("@/lib/product-events", () => ({ trackProductEvent: mocks.track }));

vi.mock("@/hooks/use-launch-offer", () => ({ useLaunchOffer: () => mocks.launch }));
vi.mock("@/hooks/use-analysis-checkout-open", () => ({
  useAnalysisCheckoutOpen: () => mocks.checkoutOpen,
}));
vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({
    user: mocks.user,
    profile: null,
    loading: false,
    retry: mocks.retry,
    ...mocks.auth,
  }),
}));
vi.mock("@/integrations/supabase/client", () => ({
  isSupabaseConfigured: true,
  supabase: {
    auth: { signInWithPassword: mocks.signIn, signUp: mocks.signUp, resend: mocks.resend },
  },
}));
vi.mock("@/lib/toast", () => ({ toast: { success: vi.fn(), error: mocks.toastError } }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/login",
  useRouter: () => ({ push: mocks.push, replace: mocks.replace, refresh: vi.fn(), back: vi.fn() }),
  useSearchParams: () => new URLSearchParams(mocks.search),
}));

import {
  LAUNCH_OFFER_DURATION_TEXT,
  LAUNCH_OFFER_SIGNUP_LINE,
  LAUNCH_OFFER_VISITOR_TEXT,
} from "@/lib/launch-offer";
import { SUPABASE_AUTH_STORAGE_KEY } from "@/integrations/supabase/lazy";
import { loginPathWithRedirect } from "@/lib/navigation";
import { rememberedSaleForSignup, rememberSaleForSignup } from "@/lib/signup-return-sale";
import { HOSTILE_LOCAL_LOOKING_PATHS, VALID_LOCAL_PATHS } from "@/test/open-redirect-cases";
import { LoginPage } from "./login-page";

function fillName(first = "Claire", last = "Martin") {
  fireEvent.change(screen.getByLabelText("Prénom"), { target: { value: first } });
  fireEvent.change(screen.getByLabelText("Nom"), { target: { value: last } });
}

beforeEach(() => {
  mocks.search = {};
  mocks.launch = { active: false, pending: false };
  mocks.checkoutOpen = false;
  mocks.user = null;
  mocks.auth = {};
  window.localStorage.clear();
  vi.clearAllMocks();
  window.sessionStorage.clear();
});
afterEach(cleanup);

describe("login page", () => {
  it("has a single page heading and no administration entry point", () => {
    render(<LoginPage />);
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(screen.queryByText(/Piloter les annonces, scans et accès/)).toBeNull();
    expect(screen.getByRole("button", { name: "Créer un compte" })).toBeTruthy();
  });

  it("mentions the terms and the privacy policy when creating an account", () => {
    mocks.search = { mode: "investor" };
    render(<LoginPage />);
    // The sentence quotes the exact label of the button that triggers the sign-up.
    const submit = screen.getByRole("button", { name: /Créer mon compte gratuit/ });
    expect(
      screen
        .getByText(/vous acceptez les/)
        .textContent?.startsWith(
          `En cliquant sur « ${submit.textContent?.trim()} », vous acceptez les`,
        ),
    ).toBe(true);
    expect(screen.queryByText(/En créant un compte/)).toBeNull();
    expect(
      screen.getByText(/vous reconnaissez avoir pris connaissance de la/).textContent,
    ).toContain("les conditions générales et vous reconnaissez avoir pris connaissance de la");
    expect(screen.getByRole("link", { name: "conditions générales" }).getAttribute("href")).toBe(
      "/conditions-generales",
    );
    expect(
      screen.getByRole("link", { name: "politique de confidentialité" }).getAttribute("href"),
    ).toBe("/privacy");
  });

  it("records the accepted document versions with the sign-up", async () => {
    mocks.search = { mode: "investor" };
    mocks.signUp.mockResolvedValue({ error: null });
    render(<LoginPage />);
    fireEvent.change(screen.getByPlaceholderText("vous@exemple.fr"), {
      target: { value: "nouvel.utilisateur@example.test" },
    });
    fireEvent.change(screen.getByPlaceholderText("12 caractères minimum"), {
      target: { value: "un-mot-de-passe-solide" },
    });
    fillName();
    fireEvent.click(screen.getByRole("button", { name: /Créer mon compte gratuit/ }));
    await waitFor(() => expect(mocks.signUp).toHaveBeenCalledTimes(1));
    const options = mocks.signUp.mock.calls[0][0].options.data;
    expect(options.terms_version).toMatch(/^\d{4}-\d{2}-\d{2}\.\d+$/);
    expect(options.privacy_version).toMatch(/^\d{4}-\d{2}-\d{2}\.\d+$/);
    expect(typeof options.terms_accepted_at).toBe("string");
    expect(mocks.track).toHaveBeenCalledTimes(1);
    expect(mocks.track).toHaveBeenCalledWith("signup_submitted", { entry: "direct" });
  });

  it("counts the sign-up with the reason of the detour, and not an address that already exists", async () => {
    mocks.search = { mode: "investor", reason: "exemple" };
    mocks.signUp.mockResolvedValueOnce({
      data: { session: null, user: { identities: [] } },
      error: null,
    });
    render(<LoginPage />);
    fireEvent.change(screen.getByPlaceholderText("vous@exemple.fr"), {
      target: { value: "deja.inscrit@example.test" },
    });
    fireEvent.change(screen.getByPlaceholderText("12 caractères minimum"), {
      target: { value: "un-mot-de-passe-solide" },
    });
    fillName();
    fireEvent.click(screen.getByRole("button", { name: /Créer mon compte gratuit/ }));
    await waitFor(() => expect(mocks.signUp).toHaveBeenCalledTimes(1));
    await screen.findByText(/Un compte existe déjà avec cette adresse/);
    expect(mocks.track).not.toHaveBeenCalled();
  });

  function fillCredentials() {
    fireEvent.change(screen.getByPlaceholderText("vous@exemple.fr"), {
      target: { value: "nouvel.utilisateur@example.test" },
    });
    fireEvent.change(screen.getByPlaceholderText("12 caractères minimum"), {
      target: { value: "un-mot-de-passe-solide" },
    });
  }

  it("demande un prénom et un nom, tous deux obligatoires, et les enregistre", async () => {
    mocks.search = { mode: "investor" };
    mocks.signUp.mockResolvedValue({ error: null });
    render(<LoginPage />);
    const first = screen.getByLabelText("Prénom") as HTMLInputElement;
    const last = screen.getByLabelText("Nom") as HTMLInputElement;
    expect(first.required).toBe(true);
    expect(last.required).toBe(true);
    fillCredentials();
    fillName("  Claire ", " Martin  ");
    fireEvent.click(screen.getByRole("button", { name: /Créer mon compte gratuit/ }));
    await waitFor(() => expect(mocks.signUp).toHaveBeenCalledTimes(1));
    const data = mocks.signUp.mock.calls[0][0].options.data;
    expect(data.full_name).toBe("Claire Martin");
    expect(data.first_name).toBe("Claire");
    expect(data.last_name).toBe("Martin");
  });

  it("refuse une inscription sans prénom ou sans nom, et le dit sur le champ", async () => {
    mocks.search = { mode: "investor" };
    render(<LoginPage />);
    fillCredentials();
    const first = screen.getByLabelText("Prénom");
    const last = screen.getByLabelText("Nom");

    fillName("   ", "Martin");
    fireEvent.click(screen.getByRole("button", { name: /Créer mon compte gratuit/ }));
    let alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("Renseignez votre prénom.");
    expect(first.getAttribute("aria-invalid")).toBe("true");
    expect(first.getAttribute("aria-describedby")).toBe(alert.id);
    expect(document.activeElement).toBe(first);

    // Un champ vide est déjà arrêté par la validation du navigateur (`required`) ; seul un nom fait
    // d'espaces arrive jusqu'au contrôle du formulaire.
    fillName("Claire", "  ");
    fireEvent.click(screen.getByRole("button", { name: /Créer mon compte gratuit/ }));
    await waitFor(() => expect(last.getAttribute("aria-invalid")).toBe("true"));
    alert = screen.getByRole("alert");
    expect(alert.textContent).toBe("Renseignez votre nom.");
    expect(first.getAttribute("aria-invalid")).toBeNull();
    expect(mocks.signUp).not.toHaveBeenCalled();
  });

  it("signale l'organisation manquante sur le champ, sans notification", async () => {
    mocks.search = { mode: "professional" };
    render(<LoginPage />);
    fillCredentials();
    fillName();
    const organization = screen.getByPlaceholderText("Cabinet, étude, office, tribunal...");
    fireEvent.change(organization, { target: { value: " A " } });
    fireEvent.click(screen.getByRole("button", { name: "Demander mon accès pro" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("Renseignez votre cabinet, étude, office ou tribunal.");
    expect(organization.getAttribute("aria-invalid")).toBe("true");
    expect(organization.getAttribute("aria-describedby")).toBe(alert.id);
    expect(mocks.toastError).not.toHaveBeenCalled();
    expect(mocks.signUp).not.toHaveBeenCalled();
  });

  describe("valeurs présentes dans les champs sans événement onChange", () => {
    // Saisie avant l'hydratation ou autoremplissage Safari : le champ est rempli, sans événement.
    function typeWithoutEvent(field: HTMLElement, value: string) {
      (field as HTMLInputElement).value = value;
    }

    it("connexion : envoie l'adresse nettoyée et le mot de passe tel quel, même après un rendu", async () => {
      mocks.signIn.mockResolvedValue({ error: null });
      render(<LoginPage />);
      const email = screen.getByPlaceholderText("vous@exemple.fr") as HTMLInputElement;
      const password = screen.getByPlaceholderText("Votre mot de passe") as HTMLInputElement;
      typeWithoutEvent(email, "  avant.hydratation@example.test ");
      typeWithoutEvent(password, " mot de passe ");
      // Un rendu de la page (ici, afficher le mot de passe) ne vide pas les champs.
      fireEvent.click(screen.getByRole("button", { name: "Afficher le mot de passe" }));
      expect(email.value.trim()).toBe("avant.hydratation@example.test");
      expect(password.value).toBe(" mot de passe ");
      fireEvent.click(
        screen
          .getAllByRole("button", { name: "Se connecter" })
          .find((button) => button.getAttribute("type") === "submit")!,
      );
      await waitFor(() =>
        expect(mocks.signIn).toHaveBeenCalledWith({
          email: "avant.hydratation@example.test",
          password: " mot de passe ",
        }),
      );
    });

    it("inscription : envoie le nom, l'organisation, l'adresse et le mot de passe des champs", async () => {
      mocks.search = { mode: "professional" };
      mocks.signUp.mockResolvedValue({ data: { user: { id: "u1" }, session: null }, error: null });
      render(<LoginPage />);
      typeWithoutEvent(screen.getByLabelText("Prénom"), " Claire ");
      typeWithoutEvent(screen.getByLabelText("Nom"), "Martin");
      typeWithoutEvent(
        screen.getByPlaceholderText("Cabinet, étude, office, tribunal..."),
        "Cabinet Martin",
      );
      typeWithoutEvent(screen.getByPlaceholderText("vous@exemple.fr"), " claire@example.test ");
      typeWithoutEvent(
        screen.getByPlaceholderText("12 caractères minimum"),
        "un-mot-de-passe-solide",
      );
      fireEvent.click(screen.getByRole("button", { name: "Demander mon accès pro" }));
      await waitFor(() => expect(mocks.signUp).toHaveBeenCalledTimes(1));
      const { email, password, options } = mocks.signUp.mock.calls[0][0];
      expect(email).toBe("claire@example.test");
      expect(password).toBe("un-mot-de-passe-solide");
      expect(options.data).toMatchObject({
        first_name: "Claire",
        last_name: "Martin",
        full_name: "Claire Martin",
        organization_name: "Cabinet Martin",
      });

      // Retour au formulaire : l'adresse envoyée revient dans le champ, le mot de passe non.
      expect((await screen.findByRole("status")).textContent).toContain("claire@example.test");
      fireEvent.click(screen.getByRole("button", { name: "Changer d'adresse" }));
      expect((screen.getByPlaceholderText("vous@exemple.fr") as HTMLInputElement).value).toBe(
        "claire@example.test",
      );
      expect((screen.getByLabelText("Prénom") as HTMLInputElement).value).toBe(" Claire ");
      expect((screen.getByPlaceholderText("12 caractères minimum") as HTMLInputElement).value).toBe(
        "",
      );
    });

    it("refuse une adresse ou un mot de passe vide et le dit sur le champ", async () => {
      render(<LoginPage />);
      const email = screen.getByPlaceholderText("vous@exemple.fr");
      const password = screen.getByPlaceholderText("Votre mot de passe");
      const form = email.closest("form")!;
      // `submit` direct : dans un navigateur, la validation native `required` bloque déjà ce cas.
      typeWithoutEvent(email, "   ");
      fireEvent.submit(form);
      let alert = await screen.findByRole("alert");
      expect(alert.textContent).toBe("Saisissez votre adresse email.");
      expect(email.getAttribute("aria-invalid")).toBe("true");
      expect(email.getAttribute("aria-describedby")).toBe(alert.id);
      expect(password.getAttribute("aria-invalid")).toBeNull();
      expect(document.activeElement).toBe(email);

      typeWithoutEvent(email, "quelquun@example.test");
      fireEvent.submit(form);
      await waitFor(() => expect(password.getAttribute("aria-invalid")).toBe("true"));
      alert = screen.getByRole("alert");
      expect(alert.textContent).toBe("Saisissez votre mot de passe.");
      expect(password.getAttribute("aria-describedby")).toBe(alert.id);
      expect(email.getAttribute("aria-invalid")).toBeNull();
      expect(document.activeElement).toBe(password);
      expect(mocks.signIn).not.toHaveBeenCalled();

      // Le champ désigné est corrigé : son erreur disparaît.
      fireEvent.change(password, { target: { value: "mot-de-passe" } });
      expect(screen.queryByRole("alert")).toBeNull();
    });
  });

  it("garde le libellé « Professionnel » sur une ligne, dans une colonne plus large", () => {
    render(<LoginPage />);
    const professional = screen.getByRole("button", { name: "Professionnel" });
    expect(professional.className).toContain("whitespace-nowrap");
    expect(professional.className).toContain("px-2");
    expect(professional.parentElement?.className).toContain("grid-cols-[1fr_1fr_1.3fr]");
  });

  it("dit une seule fois « sans carte bancaire » et fusionne le repère dans le chapô", () => {
    mocks.search = { mode: "investor" };
    render(<LoginPage />);
    expect(screen.queryByText("Compte Découverte")).toBeNull();
    const heading = screen.getByRole("heading", { level: 1 });
    expect(heading.textContent).toBe("Explorer gratuitement");
    const description = heading.nextElementSibling as HTMLElement;
    expect(description.textContent).toContain("Compte Découverte : consultez les fiches");
    const promise = screen.getByTestId("login-free-promise");
    const formText = document.querySelector("main")?.textContent ?? "";
    // Mobile (promesse) et bureau (chapô) : un seul des deux est lu à une largeur donnée.
    expect(promise.className).toContain("lg:hidden");
    expect(description.querySelector("span")?.className).toContain("hidden lg:inline");
    expect(formText).toContain("sans carte bancaire");
  });

  it("dit ce qui reste après les 7 jours d'essai : le déblocage de la première fiche ouverte, 1 alerte, 10 favoris", () => {
    mocks.search = { mode: "investor" };
    mocks.launch = { active: true, pending: false };
    render(<LoginPage />);
    expect(screen.getByTestId("login-after-trial").textContent).toBe(
      "Après les 7 jours, votre compte reste gratuit en Découverte : le déblocage de la première fiche que vous ouvrez une fois connecté, 1 alerte et 10 favoris.",
    );
  });

  it("n'ajoute pas de ligne sur l'après-essai quand l'essai est fermé", () => {
    mocks.search = { mode: "investor" };
    render(<LoginPage />);
    expect(screen.queryByTestId("login-after-trial")).toBeNull();
    expect(screen.queryByTestId("login-trial-conditions")).toBeNull();
  });

  it("informe de l'usage du prénom et du nom à l'inscription seulement", () => {
    mocks.search = { mode: "investor" };
    const signup = render(<LoginPage />);
    expect(signup.container.textContent).toContain(
      "Votre prénom et votre nom servent à personnaliser votre compte",
    );
    signup.unmount();
    mocks.search = {};
    const login = render(<LoginPage />);
    expect(login.container.textContent).not.toContain("Votre prénom et votre nom");
    expect(screen.queryByLabelText("Prénom")).toBeNull();
  });

  it("sends the reason of the detour as the origin of a new sign-up", async () => {
    mocks.search = { mode: "investor", reason: "exemple" };
    mocks.signUp.mockResolvedValue({ error: null });
    render(<LoginPage />);
    fireEvent.change(screen.getByPlaceholderText("vous@exemple.fr"), {
      target: { value: "nouvel.utilisateur@example.test" },
    });
    fireEvent.change(screen.getByPlaceholderText("12 caractères minimum"), {
      target: { value: "un-mot-de-passe-solide" },
    });
    fillName();
    fireEvent.click(screen.getByRole("button", { name: /Créer mon compte gratuit/ }));
    await waitFor(() => expect(mocks.track).toHaveBeenCalledTimes(1));
    expect(mocks.track).toHaveBeenCalledWith("signup_submitted", { entry: "exemple" });
  });

  it("explains the detour from the fees simulator and counts it as the origin of the sign-up", async () => {
    mocks.search = { mode: "investor", reason: "simulateur" };
    mocks.signUp.mockResolvedValue({ error: null });
    render(<LoginPage />);
    expect(screen.getByText(/pour appliquer ce calcul de frais à une vente réelle/)).toBeTruthy();
    fireEvent.change(screen.getByPlaceholderText("vous@exemple.fr"), {
      target: { value: "nouvel.utilisateur@example.test" },
    });
    fireEvent.change(screen.getByPlaceholderText("12 caractères minimum"), {
      target: { value: "un-mot-de-passe-solide" },
    });
    fillName();
    fireEvent.click(screen.getByRole("button", { name: /Créer mon compte gratuit/ }));
    await waitFor(() => expect(mocks.track).toHaveBeenCalledTimes(1));
    expect(mocks.track).toHaveBeenCalledWith("signup_submitted", { entry: "simulateur" });
  });

  describe("« S'inscrire » de l'en-tête : la fiche consultée dans l'onglet (sessionStorage)", () => {
    const SALE = "/sales/0f8c3b9e-6a1d-4c2e-9b7a-2d5e8f1a3c4b";

    async function signUpRedirectTo(): Promise<string> {
      mocks.signUp.mockResolvedValue({ error: null });
      render(<LoginPage />);
      fireEvent.change(screen.getByPlaceholderText("vous@exemple.fr"), {
        target: { value: "nouvel.utilisateur@example.test" },
      });
      fireEvent.change(screen.getByPlaceholderText("12 caractères minimum"), {
        target: { value: "un-mot-de-passe-solide" },
      });
      fillName();
      fireEvent.click(screen.getByRole("button", { name: /Créer mon compte gratuit/ }));
      await waitFor(() => expect(mocks.signUp).toHaveBeenCalledTimes(1));
      const target = new URL(mocks.signUp.mock.calls[0][0].options.emailRedirectTo);
      return `${target.pathname}${target.search}`;
    }

    it("sans `redirect`, ramène à la fiche notée, par la première recherche ; l'entrée reste « direct »", async () => {
      rememberSaleForSignup(SALE);
      mocks.search = { mode: "investor" };
      expect(await signUpRedirectTo()).toBe(`/bienvenue?retour=${encodeURIComponent(SALE)}`);
      expect(mocks.track).toHaveBeenCalledWith("signup_submitted", { entry: "direct" });
      // Elle est partie dans le lien de confirmation : l'onglet l'oublie.
      expect(rememberedSaleForSignup()).toBeUndefined();
    });

    it("efface la fiche notée après une connexion réussie, pas après un échec", async () => {
      rememberSaleForSignup(SALE);
      const login = async () => {
        fireEvent.change(screen.getByPlaceholderText("vous@exemple.fr"), {
          target: { value: "quelquun@example.test" },
        });
        fireEvent.change(screen.getByPlaceholderText("Votre mot de passe"), {
          target: { value: "un-mot-de-passe-solide" },
        });
        const submit = screen
          .getAllByRole("button", { name: "Se connecter" })
          .find((button) => button.getAttribute("type") === "submit");
        fireEvent.click(submit!);
        await waitFor(() => expect(mocks.signIn).toHaveBeenCalled());
      };
      mocks.signIn.mockResolvedValueOnce({ error: new Error("Invalid login credentials") });
      render(<LoginPage />);
      await login();
      await screen.findByRole("alert");
      expect(rememberedSaleForSignup()).toBe(SALE);
      mocks.signIn.mockResolvedValueOnce({ error: null });
      await login();
      await waitFor(() => expect(rememberedSaleForSignup()).toBeUndefined());
    });

    it("un `redirect` dans l'adresse l'emporte sur la fiche notée", async () => {
      rememberSaleForSignup(SALE);
      mocks.search = { mode: "investor", redirect: "/alertes" };
      expect(await signUpRedirectTo()).toBe("/alertes");
    });

    it.each([
      "https://evil.example/phish",
      "//evil.example/phish",
      "/\\evil.example/phish",
      "javascript:alert(1)",
      "/login?redirect=%2Fcompte",
    ])("refuse une adresse notée qui n'est pas une page du site : %s", async (stored) => {
      rememberSaleForSignup(stored);
      mocks.search = { mode: "investor" };
      expect(await signUpRedirectTo()).toBe("/bienvenue");
    });

    it("un paramètre `redirect` présent mais refusé ne fait pas reprendre la fiche notée", async () => {
      rememberSaleForSignup(SALE);
      mocks.search = { mode: "investor", redirect: "https://evil.example/phish" };
      expect(await signUpRedirectTo()).toBe("/bienvenue");
    });

    it("le changement de mode ne recopie pas la fiche notée dans l'adresse", () => {
      rememberSaleForSignup(SALE);
      render(<LoginPage />);
      fireEvent.click(screen.getByRole("button", { name: "Créer un compte" }));
      expect(mocks.replace).toHaveBeenLastCalledWith("/login?mode=investor");
    });

    it("sans fiche notée, l'inscription mène où elle menait", async () => {
      mocks.search = { mode: "investor" };
      expect(await signUpRedirectTo()).toBe("/bienvenue");
    });
  });

  it("shows a French error inside the form instead of the raw Supabase message", async () => {
    mocks.signIn.mockResolvedValue({ error: new Error("Invalid login credentials") });
    render(<LoginPage />);
    fireEvent.change(screen.getByPlaceholderText("vous@exemple.fr"), {
      target: { value: "quelquun@example.test" },
    });
    fireEvent.change(screen.getByPlaceholderText("Votre mot de passe"), {
      target: { value: "mauvais-mot-de-passe" },
    });
    const submit = screen
      .getAllByRole("button", { name: "Se connecter" })
      .find((button) => button.getAttribute("type") === "submit");
    fireEvent.click(submit!);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("Email ou mot de passe incorrect.");
    // Une seule annonce : l'alerte du formulaire, pas l'alerte et un toast.
    expect(mocks.toastError).not.toHaveBeenCalled();
    // Repasse n° 12 et 19 : erreur aux jetons « danger », bouton principal marine.
    expect(alert.className).toContain("text-danger");
    expect(alert.className).not.toMatch(/red-\d/);
    expect(submit!.className).toContain("bg-brand-navy");
    expect(document.body.innerHTML).not.toMatch(/liquid-|glass-shell|cinematic-grid/);
  });

  it("parle à l'avocat dans la colonne de gauche du mode professionnel (repasse n° 35)", () => {
    mocks.search = { mode: "professional" };
    render(<LoginPage />);
    const column = screen.getByTestId("login-professional-column");
    expect(column.textContent).toContain("Déposez et suivez vos ventes.");
    expect(column.textContent).toContain("Déposer une vente");
    expect(column.textContent).toContain("Suivre vos demandes");
    expect(column.textContent).not.toContain("Préparez votre achat aux enchères.");
    expect(screen.getByRole("link", { name: "Présenter mon cabinet" }).getAttribute("href")).toBe(
      "/contact?sujet=avocat",
    );
  });

  it("garde la colonne de l'acquéreur hors du mode professionnel", () => {
    mocks.search = { mode: "investor" };
    render(<LoginPage />);
    expect(screen.queryByTestId("login-professional-column")).toBeNull();
    expect(screen.getByText("Préparez votre achat aux enchères.")).toBeTruthy();
  });

  it("relie l'erreur aux champs email et mot de passe (aria-invalid, aria-describedby)", async () => {
    mocks.signIn.mockResolvedValue({ error: new Error("Invalid login credentials") });
    render(<LoginPage />);
    const email = screen.getByPlaceholderText("vous@exemple.fr");
    const password = screen.getByPlaceholderText("Votre mot de passe");
    expect(email.getAttribute("aria-invalid")).toBeNull();
    expect(password.getAttribute("aria-describedby")).toBeNull();
    fireEvent.change(email, { target: { value: "quelquun@example.test" } });
    fireEvent.change(password, { target: { value: "mauvais-mot-de-passe" } });
    const submit = screen
      .getAllByRole("button", { name: "Se connecter" })
      .find((button) => button.getAttribute("type") === "submit");
    fireEvent.click(submit!);
    const alert = await screen.findByRole("alert");
    for (const field of [email, password]) {
      expect(field.getAttribute("aria-invalid")).toBe("true");
      expect(field.getAttribute("aria-describedby")).toContain(alert.id);
    }
  });

  it("garde la règle des 12 caractères ET l'erreur dans la description du mot de passe", async () => {
    mocks.search = { mode: "investor" };
    mocks.signUp.mockResolvedValue({ data: null, error: new Error("Password is too short") });
    render(<LoginPage />);
    fireEvent.change(screen.getByPlaceholderText("vous@exemple.fr"), {
      target: { value: "a@example.test" },
    });
    fireEvent.change(screen.getByPlaceholderText("12 caractères minimum"), {
      target: { value: "123456789012" },
    });
    fillName();
    fireEvent.click(screen.getByRole("button", { name: /Créer mon compte gratuit/ }));
    const alert = await screen.findByRole("alert");
    const description = screen
      .getByPlaceholderText("12 caractères minimum")
      .getAttribute("aria-describedby");
    expect(description).toContain("login-password-rule");
    expect(description).toContain(alert.id);
  });

  it("affiche le refus de la base quand l'inscription est rejetée faute de prénom ou de nom", async () => {
    mocks.search = { mode: "investor" };
    const refusal = Object.assign(new Error("Database error saving new user"), {
      status: 500,
      code: "unexpected_failure",
    });
    mocks.signUp.mockResolvedValue({ data: null, error: refusal });
    render(<LoginPage />);
    fireEvent.change(screen.getByPlaceholderText("vous@exemple.fr"), {
      target: { value: "a@example.test" },
    });
    fireEvent.change(screen.getByPlaceholderText("12 caractères minimum"), {
      target: { value: "un-mot-de-passe-solide" },
    });
    fillName();
    fireEvent.click(screen.getByRole("button", { name: /Créer mon compte gratuit/ }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Vérifiez votre prénom et votre nom");
    expect(alert.textContent).not.toContain("Database error");
  });

  it("affiche tel quel le message détaillé du déclencheur quand l'API le renvoie", async () => {
    mocks.search = { mode: "investor" };
    const detailed = "Le prénom et le nom sont obligatoires pour créer un compte.";
    mocks.signUp.mockResolvedValue({
      data: null,
      error: Object.assign(new Error(detailed), { status: 500 }),
    });
    render(<LoginPage />);
    fireEvent.change(screen.getByPlaceholderText("vous@exemple.fr"), {
      target: { value: "a@example.test" },
    });
    fireEvent.change(screen.getByPlaceholderText("12 caractères minimum"), {
      target: { value: "un-mot-de-passe-solide" },
    });
    fillName();
    fireEvent.click(screen.getByRole("button", { name: /Créer mon compte gratuit/ }));
    expect((await screen.findByRole("alert")).textContent).toContain(detailed);
  });

  it("propose l'autocomplétion du nom et de l'organisation à l'inscription", () => {
    mocks.search = { mode: "professional" };
    render(<LoginPage />);
    expect(screen.getByLabelText("Prénom").getAttribute("autocomplete")).toBe("given-name");
    expect(screen.getByLabelText("Nom").getAttribute("autocomplete")).toBe("family-name");
    expect(
      screen
        .getByPlaceholderText("Cabinet, étude, office, tribunal...")
        .getAttribute("autocomplete"),
    ).toBe("organization");
    expect(screen.getByPlaceholderText("vous@exemple.fr").getAttribute("autocomplete")).toBe(
      "email",
    );
  });

  it("lets visitors reveal the password they typed", () => {
    render(<LoginPage />);
    const field = screen.getByPlaceholderText("Votre mot de passe") as HTMLInputElement;
    expect(field.type).toBe("password");
    const toggle = screen.getByRole("button", { name: "Afficher le mot de passe" });
    // Le libellé change avec l'état : pas d'aria-pressed en plus (double signal).
    expect(toggle.hasAttribute("aria-pressed")).toBe(false);
    fireEvent.click(toggle);
    expect(field.type).toBe("text");
    const hide = screen.getByRole("button", { name: "Masquer le mot de passe" });
    expect(hide.hasAttribute("aria-pressed")).toBe(false);
  });

  it("change de mode en gardant l'adresse de retour dans la requête", () => {
    mocks.search = { redirect: "/sales?city=Bordeaux" };
    render(<LoginPage />);
    fireEvent.click(screen.getByRole("button", { name: "Créer un compte" }));
    expect(mocks.replace).toHaveBeenLastCalledWith(
      "/login?redirect=%2Fsales%3Fcity%3DBordeaux&mode=investor",
    );
    fireEvent.click(screen.getByRole("button", { name: "Professionnel" }));
    expect(mocks.replace).toHaveBeenLastCalledWith(
      "/login?redirect=%2Fsales%3Fcity%3DBordeaux&mode=professional",
    );
  });

  it("revient au mode connexion en retirant seulement le paramètre mode", () => {
    mocks.search = { mode: "investor", redirect: "/sales" };
    render(<LoginPage />);
    fireEvent.click(screen.getAllByRole("button", { name: "Se connecter" })[0]);
    expect(mocks.replace).toHaveBeenLastCalledWith("/login?redirect=%2Fsales");
  });

  describe("de bout en bout : `loginPathWithRedirect`, puis lecture du `redirect` par /login", () => {
    const CONNECTED = { id: "user-1", app_metadata: {}, user_metadata: {} };
    /** Adresses que /login doit ignorer : piégées, extérieures, ou /login elle-même. */
    const DETOURED = [
      ...HOSTILE_LOCAL_LOOKING_PATHS,
      "https://exemple.test/sales",
      "//exemple.test",
      "/login?redirect=%2Fsales",
      "https://exemple.test",
    ];

    /** La requête de l'adresse de connexion construite, telle que /login la lit. */
    function searchOf(loginPath: string): typeof mocks.search {
      const url = new URL(loginPath, "https://immojudis.test");
      expect(url.pathname).toBe("/login");
      return Object.fromEntries(url.searchParams) as typeof mocks.search;
    }

    function expectOnlyCatalogue() {
      const targets = mocks.push.mock.calls.map(([target]) => String(target));
      expect(targets.length).toBeGreaterThan(0);
      for (const target of targets) {
        expect(target).not.toMatch(/evil|exemple/);
        expect(target).toBe("/sales");
      }
    }

    it.each(DETOURED)(
      "une personne déjà connectée finit sur le catalogue, pas vers %j",
      async (address) => {
        mocks.user = CONNECTED;
        mocks.search = searchOf(loginPathWithRedirect(address, { mode: "login" }));
        render(<LoginPage />);
        await waitFor(() => expect(mocks.push).toHaveBeenCalled());
        expectOnlyCatalogue();
      },
    );

    it("une fiche notée piégée (sessionStorage) mène aussi au catalogue", async () => {
      rememberSaleForSignup("/.//evil.example");
      mocks.user = CONNECTED;
      render(<LoginPage />);
      await waitFor(() => expect(mocks.push).toHaveBeenCalled());
      expectOnlyCatalogue();
    });

    it.each(DETOURED)(
      "garde le mode et le motif ; le lien de confirmation ne mène pas vers %j",
      async (address) => {
        const search = searchOf(loginPathWithRedirect(address, { reason: "export" }));
        expect(search.mode).toBe("investor");
        expect(search.reason).toBe("export");
        mocks.search = search;
        mocks.signUp.mockResolvedValue({ error: null });
        render(<LoginPage />);
        fireEvent.change(screen.getByPlaceholderText("vous@exemple.fr"), {
          target: { value: "nouvel.utilisateur@example.test" },
        });
        fireEvent.change(screen.getByPlaceholderText("12 caractères minimum"), {
          target: { value: "un-mot-de-passe-solide" },
        });
        fillName();
        fireEvent.click(screen.getByRole("button", { name: /Créer mon compte gratuit/ }));
        await waitFor(() => expect(mocks.signUp).toHaveBeenCalledTimes(1));
        const target: string = mocks.signUp.mock.calls[0][0].options.emailRedirectTo;
        expect(target).toBe(`${window.location.origin}/bienvenue`);
      },
    );

    it.each(VALID_LOCAL_PATHS)("garde la page du site %j", async (address) => {
      mocks.user = CONNECTED;
      mocks.search = searchOf(loginPathWithRedirect(address, { mode: "login" }));
      render(<LoginPage />);
      await waitFor(() => expect(mocks.push).toHaveBeenCalled());
      expect(mocks.push).toHaveBeenLastCalledWith(address);
    });
  });

  it("ignore une adresse de retour extérieure au site", () => {
    mocks.search = { redirect: "https://evil.example/phish" };
    render(<LoginPage />);
    fireEvent.click(screen.getByRole("button", { name: "Créer un compte" }));
    // La requête brute est conservée telle quelle ; seule la destination après connexion est filtrée.
    expect(mocks.replace).toHaveBeenLastCalledWith(
      "/login?redirect=https%3A%2F%2Fevil.example%2Fphish&mode=investor",
    );
  });

  it("explique pourquoi on arrive ici : bandeau du motif, en création de compte et en connexion", () => {
    mocks.search = { mode: "investor", reason: "alerte" };
    const { unmount } = render(<LoginPage />);
    expect(screen.getByTestId("login-reason").textContent).toBe(
      "Créez votre compte gratuit pour enregistrer cette alerte, sans carte bancaire.",
    );
    unmount();

    mocks.search = { reason: "favori" };
    render(<LoginPage />);
    expect(screen.getByTestId("login-reason").textContent).toBe(
      "Connectez-vous pour garder cette vente en favori.",
    );
  });

  it("explique le détour depuis une fiche : ce que le compte gratuit ouvre, ou la simple connexion", () => {
    mocks.search = { mode: "investor", reason: "fiche" };
    const { unmount } = render(<LoginPage />);
    expect(screen.getByTestId("login-reason").textContent).toBe(
      "Créez votre compte gratuit pour voir l'adresse et les photos de cette vente. Il comprend le déblocage d’une vente, qui ouvre son analyse complète : votre plafond pour cette vente (enchère ou offre), frais estimés compris, l’estimation détaillée et les ventes comparables (contenu selon la vente).",
    );
    // Formule sobre du plafond, en attendant l'arbitrage sur « l'enchère à ne pas dépasser ».
    expect(screen.getByTestId("login-reason").textContent).not.toContain("ne pas dépasser");
    unmount();

    mocks.search = { reason: "fiche" };
    render(<LoginPage />);
    expect(screen.getByTestId("login-reason").textContent).toBe(
      "Connectez-vous pour consulter cette vente.",
    );
  });

  it("explique le détour depuis « Renoncer au contrat » : contrats après connexion, recours par email", () => {
    vi.stubEnv("NEXT_PUBLIC_LEGAL_CONTACT_EMAIL", "contact@immojudis.example");
    mocks.search = { reason: "renoncer" };
    const { unmount } = render(<LoginPage />);
    const reason = screen.getByTestId("login-reason");
    expect(reason.textContent).toBe(
      "Connectez-vous pour renoncer au contrat : vos contrats s’affichent ensuite, avec vos informations déjà remplies. Vous ne pouvez pas vous connecter ? Envoyez votre rétractation par email à contact@immojudis.example, avant la fin du délai de 14 jours.",
    );
    expect(
      within(reason).getByRole("link", { name: "contact@immojudis.example" }).getAttribute("href"),
    ).toBe("mailto:contact@immojudis.example");
    unmount();

    // Sans adresse de contact publiée : aucune adresse inventée, lien vers la page Contact.
    vi.stubEnv("NEXT_PUBLIC_LEGAL_CONTACT_EMAIL", "");
    render(<LoginPage />);
    const fallback = screen.getByTestId("login-reason");
    expect(fallback.textContent).toBe(
      "Connectez-vous pour renoncer au contrat : vos contrats s’affichent ensuite, avec vos informations déjà remplies. Vous ne pouvez pas vous connecter ? Envoyez votre rétractation depuis la page Contact, avant la fin du délai de 14 jours.",
    );
    expect(within(fallback).getByRole("link", { name: "page Contact" }).getAttribute("href")).toBe(
      "/contact",
    );
    vi.unstubAllEnvs();
  });

  it("répète la promesse du compte gratuit là où la colonne d'explication est masquée (mobile)", () => {
    mocks.search = { mode: "investor" };
    const { unmount } = render(<LoginPage />);
    const promise = screen.getByTestId("login-free-promise");
    expect(promise.textContent).toBe(
      "Gratuit : le déblocage de la première fiche que vous ouvrez une fois connecté (l’analyse complète de la vente : enchère plafond ou offre plafond, estimation détaillée et ventes comparables, lecture des pièces, historique, urbanisme et rapport PDF, selon la vente), sans carte bancaire",
    );
    // Visible sous le point de rupture « lg », où la colonne d'explication prend le relais.
    expect(promise.className).toContain("lg:hidden");
    unmount();

    mocks.search = {};
    render(<LoginPage />);
    expect(screen.queryByTestId("login-free-promise")).toBeNull();
  });

  it("explique le détour depuis l'espace personnel : favoris et alertes", () => {
    mocks.search = { reason: "mes-favoris" };
    const { unmount } = render(<LoginPage />);
    expect(screen.getByTestId("login-reason").textContent).toBe(
      "Connectez-vous pour retrouver vos favoris.",
    );
    unmount();

    mocks.search = { reason: "mes-alertes" };
    render(<LoginPage />);
    expect(screen.getByTestId("login-reason").textContent).toBe(
      "Connectez-vous pour retrouver vos alertes.",
    );
  });

  it("explique le détour depuis le simulateur de frais, sans promettre l'essai quand il est fermé", () => {
    mocks.search = { mode: "investor", reason: "simulateur" };
    const { unmount } = render(<LoginPage />);
    expect(screen.getByTestId("login-reason").textContent).toBe(
      "Créez votre compte gratuit, sans carte bancaire, pour appliquer ce calcul de frais à une vente réelle.",
    );
    unmount();

    mocks.search = { reason: "simulateur" };
    render(<LoginPage />);
    expect(screen.getByTestId("login-reason").textContent).toBe(
      "Connectez-vous pour appliquer ce calcul de frais à une vente réelle.",
    );
  });

  it("l'export n'est promis au compte gratuit que si c'est vrai : exact dans les deux états", () => {
    mocks.search = { mode: "investor", reason: "export" };
    const { unmount } = render(<LoginPage />);
    // Offre de lancement coupée : l'export est réservé à Analyse.
    expect(screen.getByTestId("login-reason").textContent).toBe(
      "Créez votre compte gratuit, sans carte bancaire. L’export des résultats est réservé à l’offre Analyse.",
    );
    unmount();

    mocks.launch = { active: true, pending: false };
    const active = render(<LoginPage />);
    expect(screen.getByTestId("login-reason").textContent).toContain(
      "Créez votre compte gratuit pour exporter ces résultats",
    );
    expect(screen.getByTestId("login-reason").textContent).toContain(
      "offerte pendant 7 jours à l’inscription",
    );
    active.unmount();

    mocks.search = { reason: "export" };
    render(<LoginPage />);
    expect(screen.getByTestId("login-reason").textContent).toBe(
      "Connectez-vous pour exporter ces résultats.",
    );
  });

  it("annonce 10 favoris offerts et le motif « ouverture » de la liste d'attente", () => {
    mocks.search = { mode: "investor", reason: "favori" };
    const { unmount } = render(<LoginPage />);
    expect(screen.getByTestId("login-reason").textContent).toContain("(10 favoris offerts)");
    unmount();

    mocks.search = { mode: "investor", reason: "ouverture" };
    const signup = render(<LoginPage />);
    expect(screen.getByTestId("login-reason").textContent).toBe(
      "Créez votre compte gratuit pour être prévenu de l’ouverture de l’offre Analyse.",
    );
    signup.unmount();

    mocks.search = { reason: "ouverture" };
    render(<LoginPage />);
    expect(screen.getByTestId("login-reason").textContent).toBe(
      "Connectez-vous pour être prévenu de l’ouverture de l’offre Analyse.",
    );
  });

  it("essai gratuit : la mention du visiteur remplace la promesse des 3 ventes", () => {
    mocks.search = { mode: "investor" };
    mocks.launch = { active: true, pending: false };
    render(<LoginPage />);

    // Mobile : une ligne visible, les conditions dans un repli (le texte complet précédait le champ).
    const promise = screen.getByTestId("login-free-promise");
    expect(LAUNCH_OFFER_SIGNUP_LINE).toBe(
      "Inscription gratuite : 7 jours d’accès à l’offre Analyse, sans carte bancaire ni prélèvement ensuite.",
    );
    expect(promise.querySelector("p")?.textContent).toBe(LAUNCH_OFFER_SIGNUP_LINE);
    const conditions = screen.getByTestId("login-trial-conditions") as HTMLDetailsElement;
    expect(conditions?.open).toBe(false);
    expect(conditions?.querySelector("summary")?.textContent).toBe("Conditions de l’essai gratuit");
    expect(conditions?.textContent).toContain(LAUNCH_OFFER_DURATION_TEXT);
    expect(promise.textContent).not.toBe(LAUNCH_OFFER_VISITOR_TEXT);
    // Bureau : le texte complet reste inchangé.
    expect(screen.getByTestId("login-launch-offer").textContent).toBe(LAUNCH_OFFER_VISITOR_TEXT);
    expect(screen.getByTestId("login-launch-offer-column").textContent).toBe(
      LAUNCH_OFFER_VISITOR_TEXT,
    );
  });

  it("essai gratuit : motifs « offre » et « fiche » sans promesse de quota", () => {
    mocks.launch = { active: true, pending: false };
    mocks.search = { mode: "investor", reason: "fiche" };
    const { unmount } = render(<LoginPage />);
    expect(screen.getByTestId("login-reason").textContent).toContain("pendant les 7 jours d’essai");
    expect(screen.getByTestId("login-reason").textContent).toContain(
      "votre plafond pour cette vente (enchère ou offre), frais estimés compris",
    );
    expect(screen.getByTestId("login-reason").textContent).not.toContain("3 en détail");
    unmount();

    mocks.search = { mode: "investor", reason: "offre" };
    render(<LoginPage />);
    expect(screen.getByTestId("login-reason").textContent).toBe(
      "Créez votre compte gratuit : il bénéficie de l’offre Analyse pendant 7 jours, sans carte bancaire.",
    );
    // La connexion ne promet rien : l'essai d'un compte existant peut être fini.
    cleanup();
    mocks.search = { reason: "offre" };
    render(<LoginPage />);
    expect(screen.getByTestId("login-reason").textContent).toBe(
      "Connectez-vous pour voir votre offre.",
    );
  });

  it("motif « offre » : n'annonce pas une souscription possible quand l'offre n'est pas ouverte", () => {
    mocks.search = { mode: "investor", reason: "offre" };
    render(<LoginPage />);
    expect(screen.getByTestId("login-reason").textContent).toBe(
      "Créez votre compte gratuit. L’offre Analyse n’est pas encore ouverte à la souscription : vous pourrez demander à être prévenu de son ouverture.",
    );
    expect(screen.getByTestId("login-reason").textContent).not.toContain("quand vous le souhaitez");
  });

  it("motif « offre » : invite à souscrire quand la garde d'ouverture du paiement est ouverte", () => {
    mocks.search = { mode: "investor", reason: "offre" };
    mocks.checkoutOpen = true;
    const open = render(<LoginPage />);
    expect(screen.getByTestId("login-reason").textContent).toBe(
      "Créez votre compte gratuit, puis souscrivez à l’offre Analyse depuis la page Offres (abonnement à 59\u00a0€\u00a0TTC / mois, prélevé automatiquement chaque mois jusqu’à résiliation, résiliable à tout moment).",
    );
    expect(open.container.textContent).toContain(
      "(abonnement à 59\u00a0€\u00a0TTC / mois, prélevé automatiquement chaque mois jusqu’à résiliation, résiliable à tout moment).",
    );
    expect(open.container.textContent).not.toContain("pas encore");
    open.unmount();

    // Garde encore inconnue : ni « pas encore ouverte », ni invitation à acheter.
    mocks.checkoutOpen = null;
    const unknown = render(<LoginPage />);
    expect(screen.getByTestId("login-reason").textContent).toBe(
      "Créez votre compte gratuit, sans carte bancaire, pour découvrir l’offre Analyse.",
    );
    expect(unknown.container.textContent).not.toContain("pas encore");
    expect(unknown.container.textContent).not.toContain("souscrivez");
  });

  it("colonne d'accueil : le tarif prévu remplace « sur abonnement résiliable »", () => {
    mocks.search = { mode: "investor" };
    const closed = render(<LoginPage />);
    expect(closed.container.textContent).toContain(
      "tarif prévu : 59\u00a0€\u00a0TTC / mois, pas encore souscriptible",
    );
    expect(closed.container.textContent).not.toContain("sur abonnement résiliable");
    closed.unmount();

    mocks.launch = { active: true, pending: false };
    const active = render(<LoginPage />);
    expect(active.container.textContent).toContain(
      "À l’inscription, l’offre Analyse est offerte pendant 7 jours",
    );
    // Pendant l'essai à l'inscription, la page d'inscription ne met pas le tarif en avant.
    expect(active.container.textContent).not.toMatch(/59[ \u00a0]€/);
    expect(active.container.textContent).not.toContain("sur abonnement résiliable");
  });

  it("sans offre de lancement, aucune mention de l'offre n'apparaît", () => {
    mocks.search = { mode: "investor" };
    render(<LoginPage />);
    expect(screen.queryByTestId("login-launch-offer")).toBeNull();
    expect(screen.queryByTestId("login-launch-offer-column")).toBeNull();
  });

  it("n'affiche aucun bandeau pour un motif inconnu", () => {
    mocks.search = { mode: "investor", reason: "inconnu" };
    render(<LoginPage />);
    expect(screen.queryByTestId("login-reason")).toBeNull();
  });

  it("signale le mode actif aux lecteurs d'écran et affiche la règle des 12 caractères", () => {
    mocks.search = { mode: "investor" };
    render(<LoginPage />);
    expect(
      screen.getByRole("button", { name: "Créer un compte" }).getAttribute("aria-pressed"),
    ).toBe("true");
    expect(
      screen.getAllByRole("button", { name: "Se connecter" })[0].getAttribute("aria-pressed"),
    ).toBe("false");
    const field = screen.getByPlaceholderText("12 caractères minimum");
    const rule = document.getElementById(field.getAttribute("aria-describedby")!);
    expect(rule?.textContent).toMatch(/Au moins 12 caractères/);
  });

  it("n'affiche pas la règle des 12 caractères en connexion", () => {
    render(<LoginPage />);
    expect(
      screen.getByPlaceholderText("Votre mot de passe").getAttribute("aria-describedby"),
    ).toBeNull();
  });

  it("emploie « enchère plafond » et « offre plafond » au singulier", () => {
    render(<LoginPage />);
    expect(document.body.textContent).not.toMatch(/enchères plafonds|offres plafonds/);
  });

  describe("arrivée avec une session enregistrée", () => {
    const signupButton = () => screen.queryByRole("button", { name: /Créer mon compte gratuit/ });
    beforeEach(() => {
      mocks.search = { mode: "investor" };
      window.localStorage.setItem(SUPABASE_AUTH_STORAGE_KEY, "{}");
    });

    it("attend la vérification du compte sans montrer l'inscription", () => {
      mocks.auth = { loading: true };
      render(<LoginPage />);
      expect(screen.getByRole("status").textContent).toBe("Connexion en cours…");
      expect(signupButton()).toBeNull();
    });

    it("garde ce message pour un compte connecté, le temps de changer de page", () => {
      window.localStorage.clear();
      mocks.user = { id: "u1", app_metadata: {}, user_metadata: {} };
      render(<LoginPage />);
      expect(screen.getByRole("status").textContent).toBe("Connexion en cours…");
    });

    it("rend le formulaire côté serveur, quelle que soit la session", () => {
      mocks.auth = { loading: true };
      expect(renderToString(<LoginPage />)).toContain("Créer mon compte gratuit");
    });

    it("ne fait pas attendre un visiteur sans session", () => {
      window.localStorage.clear();
      mocks.auth = { loading: true };
      render(<LoginPage />);
      expect(signupButton()).toBeTruthy();
    });

    it("vérification sans réponse : un message et « Réessayer », pas l'inscription", () => {
      mocks.auth = { authError: "erreur", authErrorKind: "unavailable" };
      render(<LoginPage />);
      expect(screen.getByRole("alert").textContent).toContain(
        "Nous n’avons pas pu vérifier votre connexion.",
      );
      expect(signupButton()).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Réessayer" }));
      expect(mocks.retry).toHaveBeenCalledTimes(1);
    });

    it("session expirée : « Se reconnecter » rend le formulaire, l'inscription reste possible", () => {
      mocks.auth = { authError: "erreur", authErrorKind: "expired" };
      render(<LoginPage />);
      expect(signupButton()).toBeNull();
      expect(screen.queryByRole("button", { name: "Réessayer" })).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Se reconnecter" }));
      expect(mocks.replace).toHaveBeenCalledWith("/login");
      expect(signupButton()).toBeTruthy();
    });
  });

  describe("connexion d'un compte non confirmé", () => {
    beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
    afterEach(() => vi.useRealTimers());

    async function signIn(message: string, redirect?: string) {
      mocks.search = redirect ? { redirect } : {};
      mocks.signIn.mockResolvedValue({ data: {}, error: new Error(message) });
      render(<LoginPage />);
      fireEvent.change(screen.getByPlaceholderText("vous@exemple.fr"), {
        target: { value: "claire@example.test" },
      });
      fireEvent.change(screen.getByPlaceholderText("Votre mot de passe"), {
        target: { value: "un-mot-de-passe-solide" },
      });
      fireEvent.click(document.querySelector("button[type=submit]")!);
      return screen.findByRole("alert");
    }

    it("propose de renvoyer l'email de confirmation, puis bloque 30 secondes", async () => {
      mocks.resend.mockResolvedValue({ error: null });
      const alert = await signIn("Email not confirmed");
      expect(alert.textContent).toBe("Confirmez votre adresse email avant de vous connecter.");
      fireEvent.click(screen.getByRole("button", { name: "Renvoyer l'email de confirmation" }));
      await waitFor(() =>
        expect(mocks.resend).toHaveBeenCalledWith({
          type: "signup",
          email: "claire@example.test",
          options: { emailRedirectTo: `${window.location.origin}/login?mode=investor` },
        }),
      );
      expect((await screen.findByRole("status")).textContent).toContain(
        "Email renvoyé à claire@example.test",
      );
      const button = screen.getByRole("button", {
        name: /Renvoyer l'email de confirmation \(\d+ s\)/,
      });
      expect((button as HTMLButtonElement).disabled).toBe(true);
    });

    it("garde la page demandée dans le retour de l'email", async () => {
      mocks.resend.mockResolvedValue({ error: null });
      await signIn("Email not confirmed", "/sales?city=Lyon");
      fireEvent.click(screen.getByRole("button", { name: "Renvoyer l'email de confirmation" }));
      await waitFor(() => expect(mocks.resend).toHaveBeenCalled());
      expect(mocks.resend.mock.calls[0][0].options.emailRedirectTo).toBe(
        `${window.location.origin}/login?redirect=%2Fsales%3Fcity%3DLyon&mode=investor`,
      );
    });

    it.each([
      ["b2c", "/bienvenue"],
      ["b2b", "/espace-pro"],
    ])("arrivée de l'email, compte %s : %s", async (accountType, destination) => {
      mocks.search = { mode: "investor" };
      mocks.user = { id: "u1", app_metadata: {}, user_metadata: { account_type: accountType } };
      render(<LoginPage />);
      await waitFor(() => expect(mocks.push).toHaveBeenCalledWith(destination));
    });

    it("ne propose rien pour des identifiants refusés, et ne dit pas si le compte existe", async () => {
      const alert = await signIn("Invalid login credentials");
      expect(alert.textContent).toBe("Email ou mot de passe incorrect.");
      expect(screen.queryByRole("button", { name: /Renvoyer/ })).toBeNull();
    });
  });

  describe("confirmation de l'adresse après l'inscription", () => {
    // Le temps avance aussi tout seul : `waitFor` et `findBy` continuent de fonctionner.
    beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
    afterEach(() => vi.useRealTimers());

    async function signUpWithoutSession(user: Record<string, unknown> = { id: "u1" }) {
      mocks.search = { mode: "investor", redirect: "/sales?city=Lyon" };
      mocks.signUp.mockResolvedValue({ data: { user, session: null }, error: null });
      render(<LoginPage />);
      fireEvent.change(screen.getByPlaceholderText("vous@exemple.fr"), {
        target: { value: "nouvelle@example.test" },
      });
      fireEvent.change(screen.getByPlaceholderText("12 caractères minimum"), {
        target: { value: "un-mot-de-passe-solide" },
      });
      fillName();
      fireEvent.click(screen.getByRole("button", { name: /Créer mon compte gratuit/ }));
      return screen.findByRole("status");
    }

    /** Fait passer du temps (le minuteur du compte à rebours démarre dans un effet). */
    async function elapse(milliseconds: number) {
      await act(async () => {});
      act(() => {
        vi.advanceTimersByTime(milliseconds);
      });
    }

    it("remplace le formulaire par un panneau de statut quand il n'y a pas de session", async () => {
      const panel = await signUpWithoutSession();
      expect(panel.textContent).toContain(
        "Un email de confirmation a été envoyé à nouvelle@example.test, cliquez sur le lien pour continuer.",
      );
      expect(screen.queryByPlaceholderText("vous@exemple.fr")).toBeNull();
      expect(screen.getByRole("button", { name: /Renvoyer l'email/ })).toBeTruthy();
      expect(screen.getByRole("button", { name: "Changer d'adresse" })).toBeTruthy();
    });

    it("déplace le focus sur le titre du panneau qui remplace le formulaire, puis au retour", async () => {
      await signUpWithoutSession();
      const title = screen.getByRole("heading", { level: 1 });
      expect(title.textContent).toBe("Confirmez votre adresse email");
      expect(title.getAttribute("tabindex")).toBe("-1");
      await waitFor(() => expect(document.activeElement).toBe(title));

      fireEvent.click(screen.getByRole("button", { name: "Changer d'adresse" }));
      const formTitle = screen.getByRole("heading", { level: 1 });
      expect(formTitle.getAttribute("tabindex")).toBe("-1");
      await waitFor(() => expect(document.activeElement).toBe(formTitle));
    });

    it("aide à retrouver l'email ou le compte existant sous le message", async () => {
      await signUpWithoutSession();
      const help = screen.getByTestId("signup-help");
      expect(help.textContent).toBe(
        "Vous ne recevez rien ? Vérifiez vos courriers indésirables. Si vous avez déjà un compte avec cette adresse, connectez-vous ou réinitialisez votre mot de passe.",
      );
      expect(
        screen.getByRole("link", { name: "réinitialisez votre mot de passe" }).getAttribute("href"),
      ).toBe("/mot-de-passe-oublie");
    });

    it("« connectez-vous » ramène au formulaire de connexion avec l'adresse saisie", async () => {
      await signUpWithoutSession();
      fireEvent.click(screen.getByRole("button", { name: "connectez-vous" }));
      expect(mocks.replace).toHaveBeenLastCalledWith("/login?redirect=%2Fsales%3Fcity%3DLyon");
      expect(screen.queryByRole("status")).toBeNull();
      expect((screen.getByPlaceholderText("vous@exemple.fr") as HTMLInputElement).value).toBe(
        "nouvelle@example.test",
      );
    });

    it("signale un compte existant quand la réponse ne crée aucune identité", async () => {
      const panel = await signUpWithoutSession({ id: "u1", identities: [] });
      expect(panel.textContent).toContain("Un compte existe déjà avec cette adresse.");
      expect(panel.textContent).not.toContain("Un email de confirmation a été envoyé");
      // Aucun email n'est parti : renvoyer n'aurait aucun effet.
      expect(screen.queryByRole("button", { name: /Renvoyer l'email/ })).toBeNull();
      expect(screen.getByTestId("signup-help")).toBeTruthy();
    });

    it("garde le panneau de confirmation quand l'utilisateur a bien une identité", async () => {
      const panel = await signUpWithoutSession({ id: "u1", identities: [{ id: "i1" }] });
      expect(panel.textContent).toContain("Un email de confirmation a été envoyé");
      expect(panel.textContent).not.toContain("Un compte existe déjà");
    });

    it("bloque « Renvoyer l'email » 30 secondes avec un compte à rebours", async () => {
      await signUpWithoutSession();
      const resend = screen.getByRole("button", { name: /Renvoyer l'email/ }) as HTMLButtonElement;
      expect(resend.disabled).toBe(true);
      expect(resend.textContent).toBe("Renvoyer l'email (30 s)");
      await elapse(10_000);
      expect(resend.textContent).toBe("Renvoyer l'email (20 s)");
      fireEvent.click(resend);
      expect(mocks.resend).not.toHaveBeenCalled();
      await elapse(20_000);
      expect(resend.disabled).toBe(false);
      expect(resend.textContent).toBe("Renvoyer l'email");
    });

    it("renvoie l'email de confirmation vers la même adresse, puis bloque à nouveau 30 secondes", async () => {
      mocks.resend.mockResolvedValue({ error: null });
      const panel = await signUpWithoutSession();
      await elapse(30_000);
      fireEvent.click(screen.getByRole("button", { name: "Renvoyer l'email" }));
      await waitFor(() => expect(mocks.resend).toHaveBeenCalledTimes(1));
      expect(mocks.resend.mock.calls[0][0]).toMatchObject({
        type: "signup",
        email: "nouvelle@example.test",
      });
      await waitFor(() =>
        expect(panel.textContent).toContain("Email renvoyé à nouvelle@example.test"),
      );
      expect(
        (screen.getByRole("button", { name: /Renvoyer l'email/ }) as HTMLButtonElement).disabled,
      ).toBe(true);
    });

    it("affiche une erreur en français quand le renvoi échoue", async () => {
      mocks.resend.mockResolvedValue({ error: new Error("rate limit") });
      await signUpWithoutSession();
      await elapse(30_000);
      fireEvent.click(screen.getByRole("button", { name: "Renvoyer l'email" }));
      expect((await screen.findByRole("alert")).textContent).toBeTruthy();
    });

    it("revient au formulaire avec l'adresse saisie quand on change d'adresse", async () => {
      await signUpWithoutSession();
      fireEvent.click(screen.getByRole("button", { name: "Changer d'adresse" }));
      const email = screen.getByPlaceholderText("vous@exemple.fr") as HTMLInputElement;
      expect(email.value).toBe("nouvelle@example.test");
      expect(screen.queryByRole("status")).toBeNull();
    });

    it("ne montre pas le panneau quand une session est ouverte tout de suite", async () => {
      mocks.search = { mode: "investor" };
      mocks.signUp.mockResolvedValue({
        data: { user: { id: "u1" }, session: { access_token: "t" } },
        error: null,
      });
      render(<LoginPage />);
      fireEvent.change(screen.getByPlaceholderText("vous@exemple.fr"), {
        target: { value: "nouvelle@example.test" },
      });
      fireEvent.change(screen.getByPlaceholderText("12 caractères minimum"), {
        target: { value: "un-mot-de-passe-solide" },
      });
      fillName();
      fireEvent.click(screen.getByRole("button", { name: /Créer mon compte gratuit/ }));
      await waitFor(() => expect(mocks.signUp).toHaveBeenCalled());
      expect(screen.queryByRole("status")).toBeNull();
    });
  });
});
