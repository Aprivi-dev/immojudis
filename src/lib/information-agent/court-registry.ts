import "server-only";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { PublicApiError } from "@/lib/api-errors";
import {
  courtRegistryDailyCap,
  courtRegistryFallbackEmails,
  INFORMATION_AGENT_COURT_REGISTRY_FALLBACK,
  type CourtRegistryFallbackSale,
} from "@/lib/information-agent/court-registry-fallback";
import {
  isInformationAgentContactBlocked,
  loadInformationAgentContactRegistry,
} from "@/lib/information-agent/contacts";
import { normalizedEmail } from "@/lib/information-agent/email-address";
import { type InformationAgentContactCandidate } from "@/lib/information-agent/contact-resolution";
import { formatInformationAgentOriginDate } from "@/lib/information-agent-compliance";

/**
 * Greffe de secours (lecture du référentiel `court_registry_contacts`, limites d'envoi). Seul module
 * serveur qui nomme la table (voir `scripts/check-security-invariants.mjs`). La règle pure (quelle
 * vente, quelles adresses) est dans `court-registry-fallback.ts`.
 *
 * L'agent n'écrit à un greffe que dans un cas : vente au tribunal reconnue, sans aucun destinataire
 * avocat ou cabinet exploitable (annonce, registre, recherche automatique). Gardes ordinaires
 * conservées (interrupteur d'envoi, opposition, rebond, délai de 30 jours par adresse, aperçu
 * obligatoire, un seul message par vente) ; limites propres aux greffes : une sollicitation par
 * tribunal et par vente, et un message par tribunal sur 7 jours.
 */

type CourtRegistryContact = {
  courtCode: string;
  name: string;
  emails: string[];
  importedAt: string;
};

export type CourtRegistryFallbackSaleInput = CourtRegistryFallbackSale & { id: string };

/** Ligne du référentiel d'un tribunal, ou null s'il n'y est pas. Une erreur de base est propagée. */
async function loadCourtRegistryContact(courtCode: string): Promise<CourtRegistryContact | null> {
  const { data, error } = await supabaseAdmin
    .from("court_registry_contacts")
    .select("court_code,name,emails,imported_at")
    .eq("court_code", courtCode)
    .maybeSingle();
  if (error) throw error;
  if (!data) return null;
  return {
    courtCode: data.court_code,
    name: data.name,
    emails: data.emails ?? [],
    importedAt: data.imported_at,
  };
}

/** Blocages de chaque adresse d'un greffe. Une opposition vaut pour tout le greffe ; un rebond, pour sa seule adresse. */
async function loadCourtRegistryBlocks(emails: readonly string[], saleId: string | null) {
  const registry = await Promise.all(
    emails.map(async (email) => ({
      email,
      blocks: (await loadInformationAgentContactRegistry(email, saleId)).filter((row) =>
        isInformationAgentContactBlocked(row, saleId),
      ),
    })),
  );
  const opposed = registry.some(({ blocks }) =>
    blocks.some((row) => row.opposition_status === "opposed"),
  );
  return { registry, opposed };
}

export type CourtRegistryFallback = {
  candidate: InformationAgentContactCandidate;
  court: { code: string; name: string };
};

/**
 * Greffe de secours de cette vente : la première adresse de SON tribunal que l'agent peut solliciter
 * (rebond permanent contrôlé pour la vente), ou null, aussi dès qu'une de ses adresses est opposée. Une erreur de lecture est
 * propagée : un contrôle indisponible ne vaut jamais autorisation.
 */
export async function findCourtRegistryFallback(
  sale: CourtRegistryFallbackSaleInput,
): Promise<CourtRegistryFallback | null> {
  const courtCode = sale.tribunal_code?.trim();
  if (!courtCode) return null;
  const contact = await loadCourtRegistryContact(courtCode);
  if (!contact) return null;
  const emails = courtRegistryFallbackEmails(sale, contact.emails);
  const { registry, opposed } = await loadCourtRegistryBlocks(emails, sale.id);
  if (opposed) return null;
  for (const { email, blocks } of registry) {
    if (blocks.length) continue;
    return {
      court: { code: contact.courtCode, name: contact.name },
      candidate: {
        email,
        name: null,
        role: "source_contact",
        recipientKind: "source_contact",
        confidence: "medium",
        score: 60,
        provenance: [
          {
            kind: "court_registry",
            field: "court_registry_contacts",
            sourceName: contact.name,
            sourceUrl: null,
          },
        ],
        source: {
          kind: INFORMATION_AGENT_COURT_REGISTRY_FALLBACK,
          url: null,
          // Relevée à l'import du référentiel : c'est la date que le pied du message annonce.
          observedAt: contact.importedAt,
          observedBy: "agent",
        },
      },
    };
  }
  return null;
}

/** Trace du greffe dans `information_agent_missions.metadata` (journal, administration, plafonds). */
export function courtRegistryFallbackMetadata(court: { code: string; name: string }) {
  return {
    address_origin: INFORMATION_AGENT_COURT_REGISTRY_FALLBACK,
    court_registry_fallback: { court_code: court.code, court_name: court.name },
  };
}

/**
 * Tribunal d'une mission adressée à son greffe, si `recipientEmail` est bien l'adresse de greffe
 * retenue pour ce brouillon. Un destinataire modifié par l'administrateur suit la voie ordinaire
 * (l'exclusion des adresses de juridiction s'applique alors).
 */
export function courtRegistryFallbackOfMission(
  mission: { metadata: unknown; recipient_email: string },
  recipientEmail: string,
): { courtCode: string; courtName: string | null } | null {
  const metadata = (mission.metadata ?? {}) as {
    contact_discovery?: { method?: unknown };
    court_registry_fallback?: { court_code?: unknown; court_name?: unknown };
  };
  const code = metadata.court_registry_fallback?.court_code;
  if (
    metadata.contact_discovery?.method !== INFORMATION_AGENT_COURT_REGISTRY_FALLBACK ||
    typeof code !== "string" ||
    !code ||
    normalizedEmail(mission.recipient_email) !== normalizedEmail(recipientEmail)
  ) {
    return null;
  }
  const name = metadata.court_registry_fallback?.court_name;
  return { courtCode: code, courtName: typeof name === "string" ? name : null };
}

const COURT_REGISTRY_ADDRESS_CHANGED_MESSAGE =
  "Cette adresse n’est plus celle du greffe indiquée par le référentiel des tribunaux : annulez ce brouillon et relancez la préparation.";

const COURT_REGISTRY_OPPOSED_MESSAGE =
  "Une adresse de ce greffe s’est opposée à être contactée : aucune de ses adresses n’est sollicitée.";

/**
 * L'adresse figure toujours dans le référentiel pour ce tribunal, et aucune adresse de ce greffe ne s'est opposée
 * depuis le brouillon (relu à l'aperçu et à l'envoi).
 */
export async function assertCourtRegistryFallbackAddress(
  courtCode: string,
  email: string,
  saleId: string | null,
): Promise<void> {
  const contact = await loadCourtRegistryContact(courtCode);
  const emails = (contact?.emails ?? []).flatMap((item) => normalizedEmail(item) ?? []);
  const normalized = normalizedEmail(email);
  if (!normalized || !emails.includes(normalized)) {
    throw new PublicApiError(COURT_REGISTRY_ADDRESS_CHANGED_MESSAGE, 409);
  }
  if ((await loadCourtRegistryBlocks(emails, saleId)).opposed) {
    throw new PublicApiError(COURT_REGISTRY_OPPOSED_MESSAGE, 409);
  }
}

// ---------------------------------------------------------------------------
// Limites propres aux greffes
// ---------------------------------------------------------------------------
const BLOCKING_MISSION_STATUSES = [
  "approved",
  "sending",
  "sent",
  "replied",
  "review",
  "completed",
] as const;
const COURT_REGISTRY_WEEK_MS = 7 * 86_400_000;

export const COURT_REGISTRY_WEEK_CAP_MESSAGE =
  "Un message est déjà parti à ce tribunal depuis moins de 7 jours : attendez la fin de ce délai.";

/**
 * Deux limites propres aux greffes, pour lesquels le délai de 30 jours par adresse est levé :
 *  - au plus une sollicitation par tribunal et par vente (même si le tribunal a plusieurs adresses) ;
 *  - au plus un message par tribunal sur 7 jours glissants, manuel ou automatique. La base la garantit sous verrou
 *    (`guard_information_agent_mission_contact`) ; ce contrôle le dit dès le brouillon et l'aperçu.
 * `INFORMATION_AGENT_COURT_REGISTRY_DAILY_CAP` à 0 ferme les demandes aux greffes.
 * Comptent les missions approuvées et non échouées, et celles dont l'envoi est « à vérifier ». Avec
 * `approvedAt` (contrôle après approbation) seules les approbations plus anciennes comptent : les
 * approbations concurrentes se départagent, la plus ancienne passe.
 */
export async function assertCourtRegistryFallbackLimits({
  courtCode,
  saleId,
  missionId,
  approvedAt,
  now = new Date(),
  env = process.env,
}: {
  courtCode: string;
  saleId: string | null;
  missionId?: string | null;
  approvedAt?: string | null;
  now?: Date;
  env?: Readonly<Record<string, string | undefined>>;
}): Promise<void> {
  if (courtRegistryDailyCap(env) === 0) {
    throw new PublicApiError(
      "Les demandes aux greffes sont fermées (INFORMATION_AGENT_COURT_REGISTRY_DAILY_CAP à 0).",
      409,
    );
  }
  const weekStart = new Date(now.getTime() - COURT_REGISTRY_WEEK_MS).toISOString();
  const missions = (unverifiedSend: boolean, scope: "sale" | "week") => {
    const base = supabaseAdmin
      .from("information_agent_missions")
      .select("id,approved_at")
      .eq("metadata->court_registry_fallback->>court_code", courtCode);
    let query = unverifiedSend
      ? base.eq("status", "failed").eq("metadata->>send_outcome", "unverified")
      : base.in("status", [...BLOCKING_MISSION_STATUSES]);
    if (scope === "sale") query = query.eq("sale_id", saleId ?? "");
    else query = query.gt("approved_at", weekStart);
    if (missionId) query = query.neq("id", missionId);
    if (approvedAt) query = query.lte("approved_at", approvedAt);
    return query.limit(1);
  };
  const [saleSent, saleUnverified, weekSent, weekUnverified] = await Promise.all([
    saleId ? missions(false, "sale") : Promise.resolve({ data: [], error: null }),
    saleId ? missions(true, "sale") : Promise.resolve({ data: [], error: null }),
    missions(false, "week"),
    missions(true, "week"),
  ]);
  for (const { error } of [saleSent, saleUnverified, weekSent, weekUnverified]) {
    if (error) throw error;
  }
  const forSale = [...(saleSent.data ?? []), ...(saleUnverified.data ?? [])];
  if (forSale.length > 0) {
    const on = formatInformationAgentOriginDate(forSale[0]?.approved_at ?? null);
    throw new PublicApiError(
      `Ce tribunal a déjà été sollicité pour cette vente${on ? ` le ${on}` : ""} : une seule demande est autorisée par tribunal et par vente.`,
      409,
    );
  }
  if (weekSent.data?.length || weekUnverified.data?.length) {
    throw new PublicApiError(COURT_REGISTRY_WEEK_CAP_MESSAGE, 409);
  }
}
