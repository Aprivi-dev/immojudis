import "server-only";
import { createHash } from "node:crypto";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import {
  loadAdminInformationAgentSale,
  loadInformationAgentContactSales,
  type AdminInformationAgentSale,
} from "@/lib/admin-information-agent-sale";
import { PublicApiError } from "@/lib/api-errors";
import {
  informationAgentSearchSites,
  isInformationAgentAddressSearchOrigin,
  searchInformationAgentAddress,
} from "@/lib/information-agent/address-search";
import {
  CONTACT_SALES_CHUNK,
  QUEUE_READ_SIZE,
  readQueue,
  saleInformationGaps,
} from "@/lib/information-agent/autopilot-candidates";
import { autopilotRunGate, saleDateRefusal } from "@/lib/information-agent/autopilot-rules";
import {
  loadAutopilotSettings,
  loadExcludedIdentityKeys,
  recordAutopilotEvent,
} from "@/lib/information-agent/autopilot-settings";
import { informationAgentAppOrigin } from "@/lib/information-agent/config";
import { resolveInformationAgentListingContacts } from "@/lib/information-agent/contact-resolution";
import {
  assertInformationAgentContactAllowed,
  persistInformationAgentContactObservations,
} from "@/lib/information-agent/contacts";
import { siteHost } from "@/lib/information-agent/firm-site-extract";
import { informationAgentIdentityKeys } from "@/lib/information-agent/identity";
import { listingContactOppositionKeys } from "@/lib/information-agent/listing-contact-keys";
import {
  informationAgentSaleFieldRole,
  informationAgentTitleQuality,
} from "@/lib/information-agent/listing-contacts";
import { saleIdentityPlace } from "@/lib/information-agent/mission-identity";
import { isInformationAgentQuestionAllowed } from "@/lib/information-agent/recipient-questions";
import { selectDefaultInformationAgentQuestionKeys } from "@/lib/information-agent-questions";
import { errorCode } from "@/lib/log-error-code";

/**
 * Recherche planifiée de l'adresse d'un avocat que l'annonce nomme sans donner d'adresse utilisable. Elle n'envoie rien :
 * l'adresse trouvée va au registre interne avec son origine réelle, et la vente entre alors dans la file du pilote, qui
 * l'examine avec toutes ses règles. Lancée APRÈS les envois du passage, bornée en nombre et en temps.
 *
 * Mémoire : un évènement `address_search` du journal par vente cherchée (vente, code du résultat), sans nom ni adresse.
 */
const SEARCHES_PER_RUN = 3;
const SEARCH_AGAIN_AFTER_DAYS = 30;
/** Durée de la recherche dans un passage ; une vente n'est commencée que si sa propre recherche peut y finir. */
const RUN_BUDGET_MS = 60_000;
/** Lecture des sites (15 s au plus), lectures et écritures en base comprises. */
const SALE_MAX_MS = 20_000;
/** Ventes lues au plus par classe de la file et par passage. */
const MAX_SCAN = 1000;

export type AutopilotAddressSearchSummary = { searched: number; found: number; error?: string };

export async function runAutopilotAddressSearches({
  finishBy,
  env = process.env,
  now = () => new Date(),
}: {
  /** Heure à laquelle tout doit être fini (borne de la route). */
  finishBy: Date;
  env?: Readonly<Record<string, string | undefined>>;
  now?: () => Date;
}): Promise<AutopilotAddressSearchSummary | null> {
  const siteOrigin = informationAgentAppOrigin(env);
  if (env.VERCEL_ENV !== "production" || !isInformationAgentAddressSearchOrigin(siteOrigin)) {
    return null;
  }
  const deadline = Math.min(finishBy.getTime(), now().getTime() + RUN_BUDGET_MS);
  const summary: AutopilotAddressSearchSummary = { searched: 0, found: 0 };
  const done = () =>
    summary.searched >= SEARCHES_PER_RUN || now().getTime() + SALE_MAX_MS > deadline;
  try {
    const settings = await loadAutopilotSettings();
    if (!settings.allowSearchedAddresses || !autopilotRunGate(settings, now()).ok) return null;
    // Classes sans adresse directe, dans l'ordre de la file.
    for (const contactClass of ["C", "D"] as const) {
      for (let offset = 0; offset < MAX_SCAN && !done(); offset += QUEUE_READ_SIZE) {
        const queued = await readQueue(contactClass, offset);
        for (let start = 0; start < queued.length && !done(); start += CONTACT_SALES_CHUNK) {
          const chunk = queued.slice(start, start + CONTACT_SALES_CHUNK);
          for (const saleId of await salesToSearch(chunk, now())) {
            if (done()) break;
            const code = await searchSale(saleId, siteOrigin, now());
            if (!code) continue;
            summary.searched += 1;
            if (code === "found") summary.found += 1;
          }
        }
        if (queued.length < QUEUE_READ_SIZE) break;
      }
    }
  } catch (error) {
    // Jamais propagée : les envois du passage ont réussi, une panne d'ici ne doit pas les dire en échec.
    summary.error = errorCode(error);
    logFailure(summary.error);
  }
  return summary;
}

/** Ventes du paquet à chercher : avocat poursuivant nommé, aucune adresse connue, pas de recherche récente. */
async function salesToSearch(saleIds: readonly string[], now: Date): Promise<string[]> {
  const since = new Date(now.getTime() - SEARCH_AGAIN_AFTER_DAYS * 86_400_000).toISOString();
  const [{ sales, registryReadable }, recent] = await Promise.all([
    loadInformationAgentContactSales({ auth: { isAdmin: true }, saleIds: [...saleIds] }),
    supabaseAdmin
      .from("information_agent_autopilot_events")
      .select("saleId:details->>saleId")
      .eq("kind", "address_search")
      .gte("at", since)
      .in("details->>saleId", [...saleIds]),
  ]);
  if (recent.error) throw recent.error;
  // Registre illisible : une adresse est peut-être déjà connue.
  if (!registryReadable) return [];
  const searched = new Set((recent.data ?? []).map((row) => row.saleId));
  return saleIds.filter((saleId) => {
    const sale = sales.get(saleId);
    return sale && !searched.has(saleId) && isSearchableSale(sale, now);
  });
}

function isSearchableSale(sale: AdminInformationAgentSale, now: Date): boolean {
  if (!lawyerIdentityKeys(sale).length || saleDateRefusal(sale.sale_date ?? null, now)) {
    return false;
  }
  const quality = informationAgentTitleQuality(sale.lawyer_name ?? "");
  if (quality !== null && quality !== "lawyer") return false;
  const { candidates, organizerType, sourceName } = resolveInformationAgentListingContacts(sale);
  return (
    !candidates.length &&
    informationAgentSaleFieldRole({ organizerType, sourceName, lawyerAddress: false }).role ===
      "lawyer"
  );
}

function lawyerIdentityKeys(sale: AdminInformationAgentSale): string[] {
  return informationAgentIdentityKeys({
    role: "lawyer",
    name: sale.lawyer_name,
    ...saleIdentityPlace(sale),
  });
}

/** Cherche, enregistre l'adresse puis le résultat. Nul : rien à demander ou avocat exclu du pilote, aucune recherche. */
async function searchSale(saleId: string, siteOrigin: string, now: Date): Promise<string | null> {
  let code: string;
  let refusedSites: string[] = [];
  try {
    const sale = await loadAdminInformationAgentSale({ auth: { isAdmin: true }, saleId });
    const gaps = (await saleInformationGaps(sale)).filter((gap) =>
      isInformationAgentQuestionAllowed("lawyer", gap.key),
    );
    if (!selectDefaultInformationAgentQuestionKeys(gaps).length) return null;
    if ((await loadExcludedIdentityKeys(lawyerIdentityKeys(sale))).size) return null;
    const outcome = await searchInformationAgentAddress({
      sale,
      identityPlace: saleIdentityPlace(sale),
      siteOrigin,
      now,
      refusedHosts: await loadRefusedHosts(sale),
    });
    refusedSites = outcome.attempts.flatMap(({ detail, host }) =>
      host && (detail === "robots_disallowed" || detail === "blocked")
        ? [siteFingerprint(host)]
        : [],
    );
    code = outcome.status;
    if (outcome.status === "found") {
      const keys = listingContactOppositionKeys(sale, outcome.candidate);
      try {
        // La structure de l'adresse trouvée peut être opposée : rien n'est alors enregistré.
        await assertInformationAgentContactAllowed({
          saleId,
          email: outcome.candidate.email,
          ...keys,
        });
        await persistInformationAgentContactObservations({
          saleId,
          candidates: [{ ...outcome.candidate, identityKeys: keys.identityKeys }],
        });
      } catch (error) {
        if (!(error instanceof PublicApiError)) throw error;
        code = "opposed";
      }
    }
  } catch (error) {
    code = "error";
    logFailure(errorCode(error));
  }
  await recordAutopilotEvent("address_search", null, {
    saleId,
    code,
    ...(refusedSites.length ? { refusedSites } : {}),
  });
  return code;
}

/** Le domaine d'un cabinet porte souvent un nom : le journal n'en garde qu'une empreinte. */
function siteFingerprint(host: string): string {
  return createHash("sha256").update(host).digest("hex").slice(0, 32);
}

/** Sites de cette vente qui ont déjà refusé la lecture (robots.txt, blocage), pour n'importe quelle vente. */
async function loadRefusedHosts(sale: AdminInformationAgentSale): Promise<Set<string>> {
  const hosts = informationAgentSearchSites(sale).map((url) => siteHost(new URL(url).hostname));
  const refused = await Promise.all(
    hosts.map(async (host) => {
      const { data, error } = await supabaseAdmin
        .from("information_agent_autopilot_events")
        .select("id")
        .eq("kind", "address_search")
        .contains("details", { refusedSites: [siteFingerprint(host)] })
        .limit(1);
      if (error) throw error;
      return data?.length ? [host] : [];
    }),
  );
  return new Set(refused.flat());
}

function logFailure(code: string): void {
  console.error(
    JSON.stringify({
      scope: "information_agent.autopilot",
      level: "error",
      code: "address_search_failed",
      error: { code },
    }),
  );
}
