import { NextResponse } from "next/server";
import { NotFoundError } from "@/lib/api-errors";
import { adminRoute } from "@/lib/admin-route-deadline";
import { createApprovedEvidenceSignedUrl } from "@/lib/information-agent-evidence-url";
import { enforceIpRateLimit } from "@/lib/rate-limit";
import { RATE_LIMIT_POLICIES } from "@/lib/rate-limit-policies";

// Délai maximal des routes admin : 30 s (voir src/lib/admin-route-deadline.ts).
export const maxDuration = 30;

/**
 * Pièce acceptée du bucket privé des pièces approuvées, pour un administrateur seulement : le fichier nomme la
 * personne saisie et les créanciers, il n'est jamais servi aux abonnés ni au public (décision du propriétaire du
 * 29/11/2026 ; la fiche des abonnés mentionne la pièce sans fichier). Jeton puis rôle administrateur vérifiés
 * avant toute lecture (401 sans session, 403 pour un compte ordinaire). Le chemin doit être celui d'un fait
 * accepté d'une vente visible. Réponse : une redirection vers une adresse signée valable 10 minutes, ou, avec
 * `format=json`, cette adresse (même forme que /api/admin/information-agent/evidence/[id], qui évite la
 * redirection opaque d'une requête du navigateur portant le jeton).
 */
export const GET = adminRoute(
  {
    scope: "api.information-agent.evidence",
    fallbackMessage: "Pièce indisponible.",
    guard: "admin",
  },
  async (request) => {
    await enforceIpRateLimit({
      request,
      bucketKey: "information-agent.evidence",
      ...RATE_LIMIT_POLICIES.publicIp,
    });
    const url = new URL(request.url);
    const signedUrl = await createApprovedEvidenceSignedUrl(url.searchParams.get("path"));
    if (!signedUrl) throw new NotFoundError("Pièce introuvable.");
    if (url.searchParams.get("format") === "json") return { signedUrl };
    return NextResponse.redirect(signedUrl, {
      status: 307,
      headers: { "referrer-policy": "no-referrer" },
    });
  },
);
