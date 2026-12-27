"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { Button, Card, PageTitle } from "@/components/ui/primitives";
import { isSupabaseConfigured, supabase } from "@/integrations/supabase/client";
import { PASSWORD_RESET_PATH } from "@/lib/expired-confirmation-link";
import { userMessage } from "@/lib/user-messages";

export function PasswordRecovery({ reset = false }: { reset?: boolean }) {
  const emailField = useRef<HTMLInputElement>(null);
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(!reset);
  const [checking, setChecking] = useState(reset);
  const [done, setDone] = useState(false);
  const [needsNewRecoveryLink, setNeedsNewRecoveryLink] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!reset) return;
    let active = true;
    const invalidLink =
      new URLSearchParams(window.location.hash.slice(1)).has("error") ||
      new URLSearchParams(window.location.search).has("error");
    if (invalidLink) {
      // `ready` reste faux : le bloc « lien invalide » ci-dessous porte l'unique message.
      setChecking(false);
      return;
    }
    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, session) => {
      if (active) {
        setReady(Boolean(session));
        setChecking(false);
      }
    });
    void supabase.auth
      .getSession()
      .then(({ data, error: sessionError }) => {
        if (!active) return;
        setReady(Boolean(data.session) && !sessionError);
        setChecking(false);
      })
      .catch(() => {
        if (active) {
          setReady(false);
          setChecking(false);
        }
      });
    return () => {
      active = false;
      subscription.unsubscribe();
    };
  }, [reset]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    if (!isSupabaseConfigured) {
      setError("La récupération du compte est temporairement indisponible.");
      return;
    }
    if (reset && password !== confirmation) {
      setError("Les deux mots de passe doivent être identiques.");
      return;
    }
    // L'adresse se lit dans le champ, pas dans un état React : une saisie faite avant l'hydratation
    // (ou un autoremplissage Safari) ne déclenche aucun onChange, l'état resterait vide alors que
    // le champ est rempli et que la validation native `required` laisse passer.
    const email = emailField.current?.value.trim() ?? "";
    if (!reset && !email) {
      setError("Saisissez l’adresse email du compte.");
      return;
    }
    setBusy(true);
    try {
      if (reset) {
        const { error: updateError } = await supabase.auth.updateUser({ password });
        if (
          updateError?.code &&
          [
            "reauthentication_needed",
            "reauthentication_not_valid",
            "current_password_required",
            "current_password_invalid",
            "current_password_mismatch",
          ].includes(updateError.code)
        ) {
          // This page is a recovery flow. A new recovery link creates a fresh
          // recovery session, including when another login session was present.
          setNeedsNewRecoveryLink(true);
          return;
        }
        if (updateError) throw updateError;
        setDone(true);
        // The password has already changed even if signing out encounters a network error.
        await supabase.auth.signOut().catch(() => undefined);
      } else {
        const { error: sendError } = await supabase.auth.resetPasswordForEmail(email, {
          redirectTo: `${window.location.origin}${PASSWORD_RESET_PATH}`,
        });
        if (sendError) throw sendError;
        setDone(true);
      }
    } catch (failure) {
      // La demande de lien garde un message neutre : il ne dit jamais si l'adresse a un compte.
      setError(
        reset
          ? userMessage(
              failure,
              "Le mot de passe n’a pas pu être modifié. Vérifiez le lien et choisissez un mot de passe conforme aux exigences du compte.",
            )
          : "La demande n’a pas pu être envoyée. Réessayez dans quelques instants.",
      );
    } finally {
      setBusy(false);
    }
  }

  const invalid = reset && !checking && (!ready || needsNewRecoveryLink);
  return (
    <main id="contenu" className="mx-auto min-h-[75vh] w-full max-w-md px-4 py-12 text-foreground">
      <Card as="section" className="sm:p-8">
        <PageTitle>{reset ? "Nouveau mot de passe" : "Mot de passe oublié"}</PageTitle>
        {done ? (
          <p role="status" className="mt-5 text-sm leading-relaxed">
            {reset
              ? "Votre mot de passe a été modifié. Vous pouvez vous reconnecter."
              : "Si un compte correspond à cette adresse, vous recevrez un lien pour choisir un nouveau mot de passe. Pensez à vérifier vos courriers indésirables."}
          </p>
        ) : checking ? (
          <p role="status" className="mt-5">
            Vérification du lien…
          </p>
        ) : invalid ? (
          <p role="alert" className="mt-5 text-sm">
            {needsNewRecoveryLink
              ? "Pour confirmer votre identité, demandez un nouveau lien de récupération avant de changer votre mot de passe."
              : "Ce lien est invalide ou a expiré. Demandez un nouveau lien pour continuer."}
          </p>
        ) : (
          <form onSubmit={submit} className="mt-6 grid gap-5">
            {reset ? (
              <>
                <label className="grid gap-2 text-sm">
                  Nouveau mot de passe
                  <input
                    autoComplete="new-password"
                    type="password"
                    required
                    minLength={12}
                    aria-describedby="recovery-password-rule"
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                    className="form-input"
                  />
                </label>
                <p id="recovery-password-rule" className="text-xs text-muted-foreground">
                  Au moins 12 caractères.
                </p>
                <label className="grid gap-2 text-sm">
                  Confirmer le mot de passe
                  <input
                    autoComplete="new-password"
                    type="password"
                    required
                    minLength={12}
                    value={confirmation}
                    onChange={(event) => setConfirmation(event.target.value)}
                    className="form-input"
                  />
                </label>
              </>
            ) : (
              <label className="grid gap-2 text-sm">
                Adresse email du compte
                {/* Sans `name` : un envoi natif avant l'hydratation mettrait l'adresse dans l'URL. */}
                <input
                  ref={emailField}
                  autoComplete="email"
                  type="email"
                  required
                  className="form-input"
                />
              </label>
            )}
            <Button type="submit" variant="primary" disabled={busy}>
              {busy
                ? "Veuillez patienter…"
                : reset
                  ? "Enregistrer le mot de passe"
                  : "Recevoir le lien de réinitialisation"}
            </Button>
          </form>
        )}
        {error ? (
          <p role="alert" className="mt-4 text-sm text-danger">
            {error}
          </p>
        ) : null}
        {invalid ? (
          <Link href="/mot-de-passe-oublie" className="mt-5 block text-sm underline">
            Demander un nouveau lien
          </Link>
        ) : null}
        <Link href="/login" className="mt-6 block text-sm underline">
          Retour à la connexion
        </Link>
      </Card>
    </main>
  );
}
