// @vitest-environment jsdom
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({
  state: { user: null, loading: true, authErrorKind: null } as {
    user: { id: string } | null;
    loading: boolean;
    authErrorKind: "expired" | "unavailable" | null;
  },
}));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => auth.state }));

import { useExpiredConfirmationLink } from "./use-expired-confirmation-link";

const navigate = vi.fn();
const anonymous = { user: null, loading: false, authErrorKind: null };

/** Arrivée sur `path`, compte en cours de vérification ; `settle` donne l'issue. */
function arrive(path: string) {
  window.history.replaceState(null, "", path);
  auth.state = { user: null, loading: true, authErrorKind: null };
  const { rerender } = renderHook(() => useExpiredConfirmationLink(navigate));
  return (state: typeof auth.state) => {
    auth.state = state;
    rerender();
  };
}
const REFUSED = "/bienvenue#error=access_denied&error_code=otp_expired";

beforeEach(() => navigate.mockReset());
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/");
});

it("attend la vérification, puis mène à la page qui explique le lien refusé", () => {
  const settle = arrive(REFUSED);
  expect(navigate).not.toHaveBeenCalled();
  // Une redirection a pu changer l'adresse entre-temps.
  window.history.replaceState(null, "", "/login");
  settle(anonymous);
  expect(navigate).toHaveBeenCalledExactlyOnceWith(
    `/auth/confirmer?error=otp_expired&redirect_to=${encodeURIComponent(`${window.location.origin}/bienvenue`)}`,
  );
});

it("une session qui n'est plus valable ne cache pas l'explication", () => {
  arrive(REFUSED)({ ...anonymous, authErrorKind: "expired" });
  expect(navigate).toHaveBeenCalledTimes(1);
});

it("laisse en place un compte connecté, même s'il se déconnecte ensuite", () => {
  const settle = arrive(REFUSED);
  settle({ ...anonymous, user: { id: "u1" } });
  settle(anonymous);
  expect(navigate).not.toHaveBeenCalled();
});

it("sans réponse du serveur, attend le nouvel essai", () => {
  const settle = arrive(REFUSED);
  settle({ ...anonymous, authErrorKind: "unavailable" });
  expect(navigate).not.toHaveBeenCalled();
  settle(anonymous);
  expect(navigate).toHaveBeenCalledTimes(1);
});

it("ne déplace personne sur une adresse ordinaire", () => {
  arrive("/sales#carte")(anonymous);
  expect(navigate).not.toHaveBeenCalled();
});
