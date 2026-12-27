// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const chunk = vi.hoisted(() => ({
  requested: vi.fn(),
  release: (_failure?: Error) => {},
}));
const ANONYMOUS = vi.hoisted(() => ({ session: null, user: null, profile: null, loading: false }));
vi.mock("@/hooks/use-auth", async (original) => ({
  ...(await original<typeof import("@/hooks/use-auth")>()),
  useVerifiedAuth: () => ANONYMOUS,
}));
vi.mock("next/navigation", () => ({ usePathname: () => "/compte" }));
import { AuthProvider } from "./AuthProvider";
import { useAuth } from "@/hooks/use-auth";

/** Une page réservée aux comptes : elle renvoie vers la connexion dès que le compte est vérifié. */
function ReservedPage() {
  return <p>{useAuth().loading ? "en vérification" : "vers la connexion"}</p>;
}

function arrive(path: string) {
  window.history.replaceState(null, "", path);
  render(
    <AuthProvider>
      <ReservedPage />
    </AuthProvider>,
  );
}
const REFUSED = "/compte?a=1#error=access_denied&error_code=otp_expired";

beforeEach(() => {
  chunk.requested.mockReset();
  // Déclaré à chaque test : un module déjà chargé ne repasserait pas par l'attente.
  vi.doMock("@/components/ExpiredConfirmationLink", async () => {
    chunk.requested();
    await new Promise<void>((resolve, reject) => {
      chunk.release = (failure) => (failure ? reject(failure) : resolve());
    });
    return { ExpiredConfirmationLink: ({ href }: { href: string }) => <p>Explique {href}</p> };
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});

it("retient la page réservée aux comptes jusqu'à l'explication, avec l'adresse d'arrivée", async () => {
  arrive(REFUSED);
  const arrival = window.location.href;
  await vi.waitFor(() => expect(chunk.requested).toHaveBeenCalled());
  expect(screen.getByText("en vérification")).toBeTruthy();

  window.history.replaceState(null, "", "/login");
  await act(async () => chunk.release());
  expect(await screen.findByText(`Explique ${arrival}`)).toBeTruthy();
  expect(screen.getByText("vers la connexion")).toBeTruthy();
});

it("rend la page si l'explication ne se charge pas", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  arrive(REFUSED);
  await vi.waitFor(() => expect(chunk.requested).toHaveBeenCalled());
  await act(async () => chunk.release(new Error("réseau coupé")));
  expect(await screen.findByText("vers la connexion")).toBeTruthy();
  expect(log).toHaveBeenCalled();
});

it("ne charge ni ne retient rien sur une adresse ordinaire", async () => {
  arrive("/compte#factures");
  expect(screen.getByText("vers la connexion")).toBeTruthy();
  await vi.dynamicImportSettled();
  expect(chunk.requested).not.toHaveBeenCalled();
});
