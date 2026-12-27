// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PasswordRecovery } from "./PasswordRecovery";

const auth = vi.hoisted(() => ({
  getSession: vi.fn(),
  resetPasswordForEmail: vi.fn(),
  updateUser: vi.fn(),
  signOut: vi.fn(),
  onAuthStateChange: vi.fn(() => ({ data: { subscription: { unsubscribe: vi.fn() } } })),
}));
vi.mock("@/integrations/supabase/client", () => ({
  isSupabaseConfigured: true,
  supabase: { auth },
}));
vi.mock("next/link", () => ({ default: "a" }));

beforeEach(() => {
  vi.clearAllMocks();
  auth.getSession.mockResolvedValue({ data: { session: null }, error: null });
  auth.resetPasswordForEmail.mockResolvedValue({ error: null });
  auth.updateUser.mockResolvedValue({ error: null });
  auth.signOut.mockResolvedValue({ error: null });
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/");
});

describe("password recovery", () => {
  it.each([
    "reauthentication_needed",
    "reauthentication_not_valid",
    "current_password_required",
    "current_password_invalid",
    "current_password_mismatch",
  ])("requires a fresh recovery link when the existing session returns %s", async (code) => {
    auth.getSession.mockResolvedValue({ data: { session: { user: { id: "existing" } } } });
    auth.updateUser.mockResolvedValue({ error: { code } });
    render(<PasswordRecovery reset />);
    fireEvent.change(await screen.findByLabelText("Nouveau mot de passe"), {
      target: { value: "new-password" },
    });
    fireEvent.change(screen.getByLabelText("Confirmer le mot de passe"), {
      target: { value: "new-password" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Enregistrer le mot de passe" }));
    const link = await screen.findByRole("link", { name: "Demander un nouveau lien" });
    expect(link.getAttribute("href")).toBe("/mot-de-passe-oublie");
    expect(screen.queryByRole("button", { name: "Enregistrer le mot de passe" })).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
    expect(auth.signOut).not.toHaveBeenCalled();
    expect(auth.resetPasswordForEmail).not.toHaveBeenCalled();
  });

  it("prend les briques du site : carte, titre de page, bouton principal marine, sans habillage « liquid »", () => {
    const { container } = render(<PasswordRecovery />);
    expect(
      screen.getByRole("button", { name: "Recevoir le lien de réinitialisation" }).className,
    ).toContain("bg-brand-navy");
    expect(
      screen.getByRole("heading", { level: 1, name: "Mot de passe oublié" }).className,
    ).toContain("text-[2rem]");
    expect(container.innerHTML).not.toMatch(/liquid-|glass-|red-700/);
  });

  it("uses the recovery destination and does not disclose whether the email exists", async () => {
    render(<PasswordRecovery />);
    fireEvent.change(screen.getByLabelText("Adresse email du compte"), {
      target: { value: "test@example.test" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Recevoir le lien de réinitialisation" }));
    await waitFor(() =>
      expect(auth.resetPasswordForEmail).toHaveBeenCalledWith("test@example.test", {
        redirectTo: `${window.location.origin}/reinitialiser-mot-de-passe`,
      }),
    );
    expect((await screen.findByRole("status")).textContent).toContain("Si un compte correspond");
  });

  it("envoie l'adresse présente dans le champ même si aucun onChange ne l'a signalée", async () => {
    render(<PasswordRecovery />);
    // Saisie avant l'hydratation ou autoremplissage Safari : le champ est rempli, sans événement.
    const field = screen.getByLabelText<HTMLInputElement>("Adresse email du compte");
    field.value = "  avant.hydratation@example.test ";
    fireEvent.click(screen.getByRole("button", { name: "Recevoir le lien de réinitialisation" }));
    await waitFor(() =>
      expect(auth.resetPasswordForEmail).toHaveBeenCalledWith("avant.hydratation@example.test", {
        redirectTo: `${window.location.origin}/reinitialiser-mot-de-passe`,
      }),
    );
    expect(auth.resetPasswordForEmail).toHaveBeenCalledTimes(1);
  });

  it("n'envoie aucune demande et le dit quand le champ est vide", async () => {
    render(<PasswordRecovery />);
    // `submit` direct : dans un navigateur, la validation native `required` bloque déjà ce cas.
    fireEvent.submit(
      screen.getByRole("button", { name: "Recevoir le lien de réinitialisation" }).closest("form")!,
    );
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Saisissez l’adresse email du compte.",
    );
    expect(auth.resetPasswordForEmail).not.toHaveBeenCalled();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("does not accept an expired link even if another session is present", async () => {
    window.history.replaceState(null, "", "/reinitialiser-mot-de-passe#error=access_denied");
    auth.getSession.mockResolvedValue({ data: { session: { user: { id: "existing" } } } });
    render(<PasswordRecovery reset />);
    expect(await screen.findByRole("link", { name: "Demander un nouveau lien" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Enregistrer le mot de passe" })).toBeNull();
    expect(auth.updateUser).not.toHaveBeenCalled();
  });

  it("shows a single message, not two, when the link has expired", async () => {
    window.history.replaceState(null, "", "/reinitialiser-mot-de-passe#error=access_denied");
    render(<PasswordRecovery reset />);
    await screen.findByRole("link", { name: "Demander un nouveau lien" });
    expect(screen.getAllByText(/Ce lien est invalide ou a expiré/)).toHaveLength(1);
    expect(screen.getAllByRole("alert")).toHaveLength(1);
  });

  it("ties the 12-character rule to the new password field", async () => {
    auth.getSession.mockResolvedValue({ data: { session: { user: { id: "recovery" } } } });
    render(<PasswordRecovery reset />);
    const field = await screen.findByLabelText("Nouveau mot de passe");
    const rule = document.getElementById(field.getAttribute("aria-describedby")!);
    expect(rule?.textContent).toBe("Au moins 12 caractères.");
  });

  it("validates confirmation and preserves success if sign-out fails after the update", async () => {
    auth.getSession.mockResolvedValue({ data: { session: { user: { id: "recovery" } } } });
    auth.signOut.mockRejectedValue(new Error("network unavailable"));
    render(<PasswordRecovery reset />);
    const password = await screen.findByLabelText("Nouveau mot de passe");
    fireEvent.change(password, { target: { value: "test-password" } });
    fireEvent.change(screen.getByLabelText("Confirmer le mot de passe"), {
      target: { value: "different-password" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Enregistrer le mot de passe" }));
    expect(screen.getByRole("alert").textContent).toContain("identiques");
    expect(auth.updateUser).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("Confirmer le mot de passe"), {
      target: { value: "test-password" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Enregistrer le mot de passe" }));
    expect((await screen.findByRole("status")).textContent).toContain("a été modifié");
    expect(auth.updateUser).toHaveBeenCalledWith({ password: "test-password" });
  });

  it.each([
    [
      { code: "same_password", message: "New password should be different from the old password." },
      "Le nouveau mot de passe doit être différent de l'ancien.",
    ],
    [
      {
        code: "weak_password",
        message: "Password is known to be weak and easy to guess, please choose a different one.",
      },
      "Ce mot de passe est trop faible. Choisissez-en un autre.",
    ],
    [
      { code: "weak_password", message: "Password should be at least 12 characters." },
      "Le mot de passe est trop court.",
    ],
    [{ code: "autre", message: "Unexpected failure" }, /n’a pas pu être modifié/],
  ])("dit pourquoi le nouveau mot de passe est refusé (%o)", async (error, text) => {
    auth.getSession.mockResolvedValue({ data: { session: { user: { id: "recovery" } } } });
    auth.updateUser.mockResolvedValue({ error });
    render(<PasswordRecovery reset />);
    for (const label of ["Nouveau mot de passe", "Confirmer le mot de passe"])
      fireEvent.change(await screen.findByLabelText(label), {
        target: { value: "un-mot-de-passe" },
      });
    fireEvent.click(screen.getByRole("button", { name: "Enregistrer le mot de passe" }));
    expect((await screen.findByText(text)).getAttribute("role")).toBe("alert");
  });

  it("garde un message neutre quand la demande de lien échoue", async () => {
    auth.resetPasswordForEmail.mockResolvedValue({
      error: { code: "over_email_send_rate_limit", message: "email rate limit exceeded" },
    });
    render(<PasswordRecovery />);
    fireEvent.change(screen.getByLabelText("Adresse email du compte"), {
      target: { value: "claire@example.test" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Recevoir le lien de réinitialisation" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "La demande n’a pas pu être envoyée. Réessayez dans quelques instants.",
    );
  });
});
