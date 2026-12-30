"use client";

import type { ReactNode } from "react";
import { useEffect } from "react";
import { usePathname, useRouter } from "next/navigation";
import { useAuth } from "@/hooks/use-auth";
import { loginPathWithRedirect, type LoginReason } from "@/lib/navigation";
import {
  getAccountType,
  getProfessionalStatus,
  isAdminAccount,
  isProfessionalAccount,
} from "@/lib/account";
import dynamic from "next/dynamic";
import Link from "next/link";
import { AuthConnectionBanner } from "@/components/AuthConnectionBanner";
import { GateScreen } from "@/components/GateScreen";
import { Button, buttonClasses } from "@/components/ui/primitives";
import {
  PROFESSIONAL_ACCESS_REQUEST_HREF,
  PROFESSIONAL_WORKSPACE_HREF,
} from "@/lib/professional-access";

/**
 * Chargé pour la seule administration : il entraîne `supabase-js`, inutile aux autres pages protégées.
 * Échec fermé : les vues sont ses enfants, donc rien ne s'affiche tant qu'il n'est pas arrivé, et
 * `AdminMfaGateUnavailable` les ignore. L'échec est traité ici et non par une limite d'erreur
 * (`LoadBoundary`), qui prendrait aussi les erreurs des vues pour un échec du contrôle.
 */
const AdminMfaGate = dynamic<{ children: ReactNode }>(
  () =>
    import("@/components/admin/AdminMfaGate").then(
      (module) => module.AdminMfaGate,
      () => AdminMfaGateUnavailable,
    ),
  { loading: () => null },
);

const PUBLIC_PATHS = new Set([
  "/",
  "/login",
  "/sales",
  "/avocats",
  "/annonce-exemple",
  "/accompagnement",
  "/offres",
  "/a-propos",
  "/contact",
  "/ressources",
  "/ventes-immobilieres-judiciaires",
  "/legal",
  "/conditions-generales",
  "/privacy",
  "/properties",
]);
const PROFESSIONAL_PATHS = new Set(["/publish"]);
/** Pages de l'espace personnel dont la connexion s'explique sur la page de connexion. */
const LOGIN_REASON_BY_PATH: Readonly<Record<string, LoginReason>> = {
  "/favoris": "mes-favoris",
  "/alertes": "mes-alertes",
};
const ADMIN_PREFIX = "/admin";
const ADMIN_SECURITY_PATH = "/admin/securite";

function normalizePath(pathname: string) {
  if (pathname === "/") return pathname;
  return pathname.replace(/\/+$/, "");
}

export function AuthGate({ children }: { children: ReactNode }) {
  const { user, profile, loading, authError } = useAuth();
  const router = useRouter();
  const pathname = normalizePath(usePathname());
  const isPublic =
    PUBLIC_PATHS.has(pathname) ||
    pathname.startsWith("/ressources/") ||
    pathname.startsWith("/sales/") ||
    pathname.startsWith("/properties/") ||
    pathname.startsWith("/reports/shared/");
  const requiresProfessionalAccount = PROFESSIONAL_PATHS.has(pathname);
  const requiresAdminAccount = pathname === ADMIN_PREFIX || pathname.startsWith(`${ADMIN_PREFIX}/`);
  const isAdmin = isAdminAccount(user, profile);
  const isPendingProfessional =
    getAccountType(user, profile) === "b2b" && getProfessionalStatus(profile) !== "approved";

  useEffect(() => {
    // Une identité qui n'a pas pu être vérifiée (réseau, session rejetée) n'est pas un visiteur :
    // le bandeau propose de réessayer ou de se reconnecter, sans renvoyer d'office vers /login.
    if (isPublic || loading || user || authError) return;
    // The query string is only needed at redirect time, so it is read from the browser then:
    // subscribing to it with useSearchParams() would push every protected page out of the
    // prerendered HTML.
    const redirect = `${window.location.pathname}${window.location.search}`;
    router.replace(
      loginPathWithRedirect(redirect, { mode: "login", reason: LOGIN_REASON_BY_PATH[pathname] }),
    );
  }, [authError, isPublic, loading, pathname, router, user]);

  if (isPublic) return <>{children}</>;

  if (loading) {
    return (
      <GateScreen
        role="status"
        title="Vérification de l'accès"
        description="Cette page est réservée aux comptes connectés."
      >
        <div aria-hidden className="flex animate-pulse gap-2">
          {[0, 1, 2, 3].map((point) => (
            <span key={point} className="size-3.5 bg-gold" />
          ))}
        </div>
      </GateScreen>
    );
  }

  if (!user) {
    if (!authError) return null;
    return (
      <main id="contenu" className="min-h-[60svh] px-(--page-gutter) py-10">
        <h1 className="sr-only">Accès protégé</h1>
        <AuthConnectionBanner />
      </main>
    );
  }

  if (requiresAdminAccount && !isAdmin) {
    return (
      <GateScreen
        note="Admin"
        title="Accès administrateur"
        description="Cette zone est réservée au compte administrateur Immojudis."
      >
        <Link href="/sales" className={buttonClasses({ variant: "primary", size: "lg" })}>
          Retour aux annonces
        </Link>
      </GateScreen>
    );
  }

  if (requiresProfessionalAccount && !isProfessionalAccount(user, profile)) {
    // Un compte pro en cours de validation suit sa demande dans l'espace pro ; les autres comptes
    // demandent un accès pro par le contact (sujet « Espace professionnel »), sans impasse.
    return (
      <GateScreen
        note="Pro"
        title={
          isPendingProfessional
            ? "Accès pro en cours de validation"
            : "Espace réservé aux professionnels"
        }
        description={
          isPendingProfessional
            ? "Votre compte professionnel doit être validé avant de transmettre une annonce."
            : "La publication d'annonces est destinée aux comptes B2B : avocats, notaires, huissiers ou commissaires de justice."
        }
      >
        {isPendingProfessional ? (
          <Link
            href={PROFESSIONAL_WORKSPACE_HREF}
            className={buttonClasses({ variant: "primary", size: "lg" })}
          >
            Suivre ma demande dans l'espace pro
          </Link>
        ) : (
          <Link
            href={PROFESSIONAL_ACCESS_REQUEST_HREF}
            className={buttonClasses({ variant: "primary", size: "lg" })}
          >
            Demander un accès pro
          </Link>
        )}
        <Link href="/sales" className={buttonClasses({ size: "lg" })}>
          Retour aux annonces
        </Link>
      </GateScreen>
    );
  }

  // Admin pages ask for the TOTP code first when the session is still aal1. The enrolment page
  // itself stays reachable so a fresh administrator can set the factor up.
  if (requiresAdminAccount && pathname !== ADMIN_SECURITY_PATH) {
    return (
      <>
        <AuthConnectionBanner className="mt-3" />
        <AdminMfaGate>{children}</AdminMfaGate>
      </>
    );
  }

  // Identité déjà vérifiée mais revérification impossible (réseau) : la page reste affichée.
  return (
    <>
      <AuthConnectionBanner className="mt-3" />
      {children}
    </>
  );
}

/** Pas de « Réessayer » sur place : `next/dynamic` garde l'échec pour toute la vie de la page. */
function AdminMfaGateUnavailable() {
  return (
    <GateScreen
      note="Admin"
      title="Vérification indisponible"
      description="Le contrôle d’accès à l’administration n’a pas pu être chargé."
    >
      <Button variant="primary" size="lg" onClick={() => window.location.reload()}>
        Recharger la page
      </Button>
    </GateScreen>
  );
}
