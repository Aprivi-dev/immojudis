// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  pathname: "/publish",
  replace: vi.fn(),
  push: vi.fn(),
  retry: vi.fn(),
  auth: { user: null, profile: null, loading: false } as {
    user: { id: string } | null;
    profile: null;
    loading: boolean;
    authError?: string | null;
    authErrorKind?: "expired" | "unavailable" | null;
    retry?: () => void;
  },
}));

vi.mock("next/navigation", () => ({
  usePathname: () => mocks.pathname,
  useRouter: () => ({
    push: mocks.push,
    replace: mocks.replace,
    refresh: vi.fn(),
    back: vi.fn(),
  }),
  // The gate must not subscribe to the query string while rendering.
  useSearchParams: () => {
    throw new Error("AuthGate must read the query string only when it redirects");
  },
}));
// Vitest résout `next/dynamic` vers la version du Pages Router, qui garde un échec de chargement pour
// elle ; celle de l'App Router, employée par le site, le fait remonter à la page d'erreur.
vi.mock("next/dynamic", async () => await import("next/dist/api/app-dynamic"));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => mocks.auth }));

import { LoadBoundary } from "@/components/ui/load-boundary";
import { AuthGate } from "./AuthGate";

beforeEach(() => {
  mocks.pathname = "/publish";
  mocks.auth = { user: null, profile: null, loading: false };
  window.history.replaceState(null, "", "/publish?brouillon=1");
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  window.history.replaceState(null, "", "/");
});

describe("AuthGate", () => {
  it("renvoie un visiteur non connecté vers /login en gardant la page et sa requête", () => {
    render(
      <AuthGate>
        <p>Contenu protégé</p>
      </AuthGate>,
    );
    expect(mocks.replace).toHaveBeenCalledWith("/login?redirect=%2Fpublish%3Fbrouillon%3D1");
    expect(screen.queryByText("Contenu protégé")).toBeNull();
  });

  it("explique la connexion demandée par les favoris et par les alertes", () => {
    for (const [pathname, reason] of [
      ["/favoris", "mes-favoris"],
      ["/alertes", "mes-alertes"],
    ] as const) {
      mocks.pathname = pathname;
      window.history.replaceState(null, "", pathname);
      mocks.replace.mockClear();
      const { unmount } = render(
        <AuthGate>
          <p>Contenu protégé</p>
        </AuthGate>,
      );
      expect(mocks.replace).toHaveBeenCalledWith(
        `/login?redirect=${encodeURIComponent(pathname)}&reason=${reason}`,
      );
      unmount();
    }
  });

  it("ne donne pas de motif aux autres pages protégées", () => {
    mocks.pathname = "/comparaisons";
    window.history.replaceState(null, "", "/comparaisons");
    render(
      <AuthGate>
        <p>Contenu protégé</p>
      </AuthGate>,
    );
    expect(mocks.replace).toHaveBeenCalledWith("/login?redirect=%2Fcomparaisons");
  });

  it("ne redirige pas tant que la session est en cours de chargement", () => {
    mocks.auth = { user: null, profile: null, loading: true };
    render(
      <AuthGate>
        <p>Contenu protégé</p>
      </AuthGate>,
    );
    expect(mocks.replace).not.toHaveBeenCalled();
    expect(screen.getByText("Vérification de l'accès")).toBeTruthy();
  });

  describe("identité impossible à vérifier", () => {
    const unverified = (kind: "expired" | "unavailable") => ({
      user: null,
      profile: null,
      loading: false,
      authError: "Votre session n’a pas pu être vérifiée.",
      authErrorKind: kind,
      retry: mocks.retry,
    });

    it("affiche le bandeau au lieu de renvoyer vers /login, avec « Réessayer » et « Se reconnecter »", () => {
      mocks.pathname = "/favoris";
      mocks.auth = unverified("unavailable");
      window.history.replaceState(null, "", "/favoris");
      render(
        <AuthGate>
          <p>Contenu protégé</p>
        </AuthGate>,
      );
      expect(mocks.replace).not.toHaveBeenCalled();
      expect(screen.queryByText("Contenu protégé")).toBeNull();
      expect(screen.getByText("Nous n’avons pas pu vérifier votre connexion.")).toBeTruthy();
      expect(screen.getByRole("link", { name: "Se reconnecter" }).getAttribute("href")).toBe(
        "/login?redirect=%2Ffavoris",
      );
      fireEvent.click(screen.getByRole("button", { name: "Réessayer" }));
      expect(mocks.retry).toHaveBeenCalledTimes(1);
    });

    it.each(["/favoris", "/alertes", "/compte"])("couvre %s", (path) => {
      mocks.pathname = path;
      mocks.auth = unverified("unavailable");
      render(
        <AuthGate>
          <p>Contenu protégé</p>
        </AuthGate>,
      );
      expect(screen.getByRole("button", { name: "Réessayer" })).toBeTruthy();
      expect(mocks.replace).not.toHaveBeenCalled();
    });

    it("ne propose que la reconnexion quand la session est rejetée", () => {
      mocks.pathname = "/compte";
      mocks.auth = unverified("expired");
      render(
        <AuthGate>
          <p>Contenu protégé</p>
        </AuthGate>,
      );
      expect(screen.getByText(/Votre session a expiré/)).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Réessayer" })).toBeNull();
      expect(screen.getByRole("link", { name: "Se reconnecter" })).toBeTruthy();
    });

    it("garde la page affichée, sous le bandeau, pour une identité déjà vérifiée", () => {
      mocks.pathname = "/favoris";
      mocks.auth = { ...unverified("unavailable"), user: { id: "u1" } };
      render(
        <AuthGate>
          <p>Contenu protégé</p>
        </AuthGate>,
      );
      expect(screen.getByText("Contenu protégé")).toBeTruthy();
      expect(screen.getByRole("button", { name: "Réessayer" })).toBeTruthy();
    });

    it("n'ajoute aucun bandeau sur une page publique", () => {
      mocks.pathname = "/sales";
      mocks.auth = unverified("unavailable");
      render(
        <AuthGate>
          <p>Catalogue</p>
        </AuthGate>,
      );
      expect(screen.getByText("Catalogue")).toBeTruthy();
      expect(screen.queryByRole("alert")).toBeNull();
    });
  });

  it("laisse les pages publiques s'afficher sans redirection", () => {
    mocks.pathname = "/sales";
    render(
      <AuthGate>
        <p>Catalogue</p>
      </AuthGate>,
    );
    expect(mocks.replace).not.toHaveBeenCalled();
    expect(screen.getByText("Catalogue")).toBeTruthy();
  });

  describe("double authentification de l'administration, chargée à la demande", () => {
    const GATE = "@/components/admin/AdminMfaGate";
    const gateModule = {
      AdminMfaGate: ({ children }: { children: ReactNode }) => (
        <>
          <p>Contrôle passé</p>
          {children}
        </>
      ),
    };

    /** Un `AuthGate` neuf par essai : le module chargé à la demande est gardé d'un rendu à l'autre. */
    async function renderSignedIn(pathname: string, loadGate: () => unknown) {
      mocks.pathname = pathname;
      mocks.auth = {
        user: { id: "admin-1" },
        profile: { user_id: "admin-1", user_role: "admin" } as unknown as null,
        loading: false,
      };
      vi.resetModules();
      vi.doMock(GATE, loadGate as () => Record<string, unknown>);
      const fresh = await import("./AuthGate");
      render(
        <LoadBoundary fallback={<p>Page d'erreur</p>}>
          <fresh.AuthGate>
            <p>Contenu protégé</p>
          </fresh.AuthGate>
        </LoadBoundary>,
      );
    }

    afterEach(() => {
      vi.doUnmock(GATE);
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    });

    it("n'affiche rien de l'administration tant que le contrôle n'est pas chargé", async () => {
      let arrive!: () => void;
      const arrived = new Promise<void>((resolve) => (arrive = resolve));
      const loadGate = vi.fn(() => arrived.then(() => gateModule));
      await renderSignedIn("/admin", loadGate);

      await vi.waitFor(() => expect(loadGate).toHaveBeenCalledTimes(1));
      expect(screen.queryByText("Contenu protégé")).toBeNull();

      arrive();
      expect(await screen.findByText("Contenu protégé")).toBeTruthy();
      expect(screen.getByText("Contrôle passé")).toBeTruthy();
    });

    it("si le contrôle ne se charge pas : rien de l'administration, et un bouton qui recharge la page", async () => {
      // `next/dynamic` garde l'échec pour toute la vie de la page : un nouveau rendu n'y change rien.
      const reload = vi.fn();
      vi.stubGlobal("location", { ...window.location, reload });
      await renderSignedIn("/admin", () => {
        throw new Error("module introuvable");
      });

      fireEvent.click(await screen.findByRole("button", { name: "Recharger la page" }));
      expect(reload).toHaveBeenCalledOnce();
      expect(screen.queryByText("Contenu protégé")).toBeNull();
      expect(screen.queryByText("Page d'erreur")).toBeNull();
    });

    it("laisse l'erreur d'une vue de l'administration aller à la page d'erreur du site", async () => {
      vi.spyOn(console, "error").mockImplementation(() => undefined);
      const failing = {
        AdminMfaGate: () => {
          throw new Error("vue en échec");
        },
      };
      await renderSignedIn("/admin", () => failing);
      expect(await screen.findByText("Page d'erreur")).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Recharger la page" })).toBeNull();
    });

    it("ne le charge pas pour les autres pages protégées", async () => {
      const loadGate = vi.fn(() => gateModule);
      await renderSignedIn("/favoris", loadGate);

      expect(screen.getByText("Contenu protégé")).toBeTruthy();
      expect(loadGate).not.toHaveBeenCalled();
    });
  });

  describe("publication réservée aux comptes pro (repasse n° 14 et 18)", () => {
    function signIn(profile: Record<string, unknown>) {
      mocks.auth = {
        user: { id: "user-1" },
        profile: { user_id: "user-1", user_role: "user", ...profile } as unknown as null,
        loading: false,
      };
    }

    it("envoie un compte pro en cours de validation vers son espace pro, pas vers une impasse", () => {
      signIn({ account_type: "b2b", professional_status: "pending" });
      render(
        <AuthGate>
          <p>Contenu protégé</p>
        </AuthGate>,
      );
      expect(
        screen.getByRole("heading", { name: "Accès pro en cours de validation" }),
      ).toBeTruthy();
      expect(
        screen
          .getByRole("link", { name: "Suivre ma demande dans l'espace pro" })
          .getAttribute("href"),
      ).toBe("/espace-pro");
      expect(screen.queryByText("Contenu protégé")).toBeNull();
    });

    it("fait demander l'accès pro d'un compte particulier par le contact « Espace professionnel »", () => {
      signIn({ account_type: "b2c", professional_status: "not_applicable" });
      render(
        <AuthGate>
          <p>Contenu protégé</p>
        </AuthGate>,
      );
      const request = screen.getByRole("link", { name: "Demander un accès pro" });
      expect(request.getAttribute("href")).toBe("/contact?sujet=professionnel");
      expect(request.className).toContain("bg-brand-navy");
      expect(screen.getByRole("link", { name: "Retour aux annonces" }).getAttribute("href")).toBe(
        "/sales",
      );
      expect(document.body.innerHTML).not.toMatch(/liquid-|glass-shell/);
    });
  });
});
