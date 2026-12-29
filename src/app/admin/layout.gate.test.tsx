// @vitest-environment jsdom

import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * Comportement de la porte /admin : la vraie mise en page (`layout.tsx`), le vrai `AuthGate`, le
 * vrai `AdminMfaGate` et le vrai cadre (`AdminFrame`). Seuls la session (`useAuth`) et le client
 * Supabase (niveau d'assurance et facteurs TOTP) sont simulés. Le cadre de la console (barre
 * latérale, liens /admin, adresse de l'administrateur) ne doit apparaître qu'avec la vue, une fois
 * l'accès accordé. Le HTML rendu côté serveur : `layout.gate-ssr.test.tsx`.
 */

const mocks = vi.hoisted(() => ({
  pathname: "/admin",
  auth: {} as Record<string, unknown>,
  assurance: { currentLevel: "aal2", nextLevel: "aal2" } as {
    currentLevel: "aal1" | "aal2";
    nextLevel: "aal1" | "aal2";
  },
  factors: [{ id: "facteur-1", factor_type: "totp", status: "verified" }],
}));

vi.mock("next/navigation", () => ({
  usePathname: () => mocks.pathname,
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
}));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => mocks.auth }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: {
      mfa: {
        getAuthenticatorAssuranceLevel: async () => ({ data: mocks.assurance, error: null }),
        listFactors: async () => ({ data: { all: mocks.factors }, error: null }),
      },
    },
  },
}));

import AdminLayout from "./layout";

const ADMIN_EMAIL = "camille@example.test";
const admin = { id: "u-admin", email: ADMIN_EMAIL, app_metadata: { role: "admin" } };
const adminProfile = { user_id: "u-admin", user_role: "admin", account_type: "b2c" };
const member = { id: "u-membre", email: "membre@example.test", app_metadata: {} };
const memberProfile = { user_id: "u-membre", user_role: "user", account_type: "b2c" };
const signedOut = { user: null, profile: null, loading: false, authError: null };

const ADMIN_PATHS = ["/admin", "/admin/operations", "/admin/securite"] as const;

afterEach(cleanup);

function renderLayout(pathname: string, auth: Record<string, unknown>) {
  mocks.pathname = pathname;
  mocks.auth = { authErrorKind: null, retry: vi.fn(), ...auth };
  const { container } = render(
    <AdminLayout>
      <p>VUE-ADMIN</p>
    </AdminLayout>,
  );
  return container;
}

/** Laisse arriver `AdminMfaGate`, chargé à la demande, puis aboutir son contrôle du niveau d'assurance. */
async function settle() {
  await act(async () => {
    await import("@/components/admin/AdminMfaGate");
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function shown(container: HTMLElement) {
  return {
    frame: Boolean(
      container.querySelector(
        ".admin-console, .admin-sidebar, nav[aria-label='Navigation administrateur'], a[href^='/admin']",
      ) || container.textContent?.includes(ADMIN_EMAIL),
    ),
    view: Boolean(container.textContent?.includes("VUE-ADMIN")),
  };
}

describe("porte du layout /admin", () => {
  describe.each(ADMIN_PATHS)("%s", (pathname) => {
    it.each([
      ["pendant le chargement de la session", { ...signedOut, loading: true }],
      ["déconnecté", signedOut],
      [
        "session rejetée",
        {
          ...signedOut,
          authError: "Votre session n’a pas pu être vérifiée.",
          authErrorKind: "expired",
        },
      ],
      ["compte non administrateur", { ...signedOut, user: member, profile: memberProfile }],
      ["compte non administrateur, profil absent", { ...signedOut, user: member }],
    ])("%s : ni cadre ni vue", async (_state, auth) => {
      const container = renderLayout(pathname, auth);
      expect(shown(container)).toEqual({ frame: false, view: false });
      await settle();
      expect(shown(container)).toEqual({ frame: false, view: false });
    });

    it("administrateur au second niveau (aal2) : le cadre et la vue", async () => {
      mocks.assurance = { currentLevel: "aal2", nextLevel: "aal2" };
      const container = renderLayout(pathname, {
        ...signedOut,
        user: admin,
        profile: adminProfile,
      });
      await settle();
      expect(shown(container)).toEqual({ frame: true, view: true });
      expect(container.querySelector(".admin-sidebar")).toBeTruthy();
      expect(screen.queryByRole("heading", { name: "Code de vérification" })).toBeNull();
    });
  });

  it.each(["/admin", "/admin/operations"])(
    "%s, administrateur au premier niveau (aal1) avec facteur : le défi, ni cadre ni vue",
    async (pathname) => {
      mocks.assurance = { currentLevel: "aal1", nextLevel: "aal2" };
      const container = renderLayout(pathname, {
        ...signedOut,
        user: admin,
        profile: adminProfile,
      });
      // Contrôle en cours : rien n'est affiché.
      expect(shown(container)).toEqual({ frame: false, view: false });
      await settle();
      expect(screen.getByRole("heading", { name: "Code de vérification" })).toBeTruthy();
      expect(shown(container)).toEqual({ frame: false, view: false });
    },
  );

  it("/admin/securite, administrateur au premier niveau (aal1) : le cadre et la vue, pour inscrire son facteur", async () => {
    mocks.assurance = { currentLevel: "aal1", nextLevel: "aal2" };
    const container = renderLayout("/admin/securite", {
      ...signedOut,
      user: admin,
      profile: adminProfile,
    });
    await settle();
    expect(shown(container)).toEqual({ frame: true, view: true });
    expect(screen.queryByRole("heading", { name: "Code de vérification" })).toBeNull();
  });
});
