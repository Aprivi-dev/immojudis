import { renderToString } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

/**
 * HTML que le serveur rend pour /admin : la vraie mise en page, le vrai `AuthGate` et le vrai
 * `useAuth`, dans son état initial (session pas encore lue). Seul le client Supabase est simulé.
 * Ni le cadre de la console ni la vue ne doivent y figurer. Les états de la session côté
 * navigateur : `layout.gate.test.tsx`.
 */

const mocks = vi.hoisted(() => ({ pathname: "/admin" }));

vi.mock("next/navigation", () => ({
  usePathname: () => mocks.pathname,
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
}));
vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));

import AdminLayout from "./layout";

describe("HTML serveur du layout /admin", () => {
  it.each(["/admin", "/admin/operations", "/admin/securite"])(
    "%s : l'écran de vérification, ni cadre, ni lien de la console, ni vue",
    (pathname) => {
      mocks.pathname = pathname;
      const html = renderToString(
        <AdminLayout>
          <p>VUE-ADMIN</p>
        </AdminLayout>,
      );
      // « Vérification de l'accès » : l'apostrophe est échappée dans le HTML.
      expect(html).toContain("Vérification de l");
      expect(html).not.toContain("VUE-ADMIN");
      expect(html).not.toContain("admin-sidebar");
      expect(html).not.toContain("admin-console");
      expect(html).not.toContain("Navigation administrateur");
      expect(html).not.toContain('href="/admin');
      expect(html).not.toContain("/admin/");
    },
  );
});
