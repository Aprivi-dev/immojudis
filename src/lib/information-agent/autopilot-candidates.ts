import "server-only";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import type { Json } from "@/integrations/supabase/types";
import {
  loadAdminInformationAgentSale,
  loadInformationAgentContactSales,
  type AdminInformationAgentSale,
} from "@/lib/admin-information-agent-sale";
import { readSaleFactClaims } from "@/lib/auction-fact-claims";
import { getFactReliabilitiesFromClaims } from "@/lib/fact-reliability";
import { buildInformationAgentInventory } from "@/lib/information-agent-inventory";
import {
  detectInformationGaps,
  selectDefaultInformationAgentQuestionKeys,
} from "@/lib/information-agent-questions";
import {
  checkMailDomain,
  informationAgentAddressCheckEnabled,
} from "@/lib/information-agent/address-deliverability";
import {
  informationAgentAddressHygieneIssue,
  isConsumerMailAddress,
  mailDomainOf,
} from "@/lib/information-agent/address-hygiene";
import {
  loadAutopilotAlreadyInformed,
  loadAutopilotFirstRecordedAt,
  loadAutopilotHistoryFacts,
  loadAutopilotRegistryFacts,
} from "@/lib/information-agent/autopilot-facts";
import {
  courtRegistryListingRefusal,
  courtRegistrySaleRefusal,
} from "@/lib/information-agent/autopilot-court-registry";
import { findCourtRegistryFallback } from "@/lib/information-agent/court-registry";
import {
  autopilotArt14Refusal,
  autopilotEstablishedRecipientType,
  autopilotIdentityComplete,
  autopilotNamedProfessional,
  autopilotQueueRefusal,
  autopilotRecipientBudgetRefusal,
  autopilotRecipientTypeRefusal,
  evaluateAutopilotCandidate,
  isAutopilotServiceContact,
  saleDateRefusal,
  type AutopilotContactType,
  type AutopilotSettings,
  type AutopilotStats,
} from "@/lib/information-agent/autopilot-rules";
import { autopilotRecipientTypeGaps } from "@/lib/information-agent/autopilot-readiness";
import {
  loadExcludedIdentityKeys,
  loadPendingSimulatedDrafts,
} from "@/lib/information-agent/autopilot-settings";
import {
  assertInformationAgentContactAllowed,
  persistInformationAgentContactObservations,
} from "@/lib/information-agent/contacts";
import { assertInformationAgentRecipientCooldown } from "@/lib/information-agent/recipient-cooldown";
import { PublicApiError } from "@/lib/api-errors";
import {
  resolveInformationAgentListingContacts,
  selectInformationAgentContact,
  type InformationAgentContactCandidate,
} from "@/lib/information-agent/contact-resolution";
import { informationAgentNotarySendClosed } from "@/lib/information-agent/config";
import { informationAgentCapStructure } from "@/lib/information-agent/contact-structure";
import {
  informationAgentQuestionAudience,
  informationAgentRoleAudience,
  informationAgentSaleAudience,
  isInformationAgentQuestionAllowed,
  type InformationAgentQuestionAudience,
} from "@/lib/information-agent/recipient-questions";
import { normalizedEmail } from "@/lib/information-agent/email-address";
import {
  NO_RECIPIENT_OPPOSITION_KEYS,
  personIdentityKeys,
  recipientAddressExclusionKey,
  type InformationAgentRecipientOppositionKeys,
} from "@/lib/information-agent/opposition-keys";
import { listingContactOppositionKeys } from "@/lib/information-agent/listing-contact-keys";

/**
 * Candidats du pilote automatique. Point de départ : la file de l'agent (RPC `admin_information_agent_queue`,
 * classe A), lue page par page. Chaque page passe d'abord un tri SANS EXAMEN COÛTEUX : sur la lecture légère de
 * l'annonce et du registre interne (`loadInformationAgentContactSales`, celle de la classe de contact), un contact
 * choisi seul par le résolveur (classe A), `autopilotQueueRefusal` (identité, messagerie, adresse Licitor décodée
 * selon le réglage et le type, date de la vente), la garde des envois aux notaires (vente notariale), puis le type du
 * destinataire (ouvert, conditions tenues, plafonds non atteints) ; puis, pour les ventes restantes de la page, des
 * lectures groupées (une par page, jamais une par vente) : brouillon d'un administrateur, brouillon simulé en
 * attente, première collecte de l'adresse et, pour les adresses hors délai, envois précédents (article 14). Seules
 * les ventes qui passent ce tri comptent parmi les `maxExamined` examens du passage : vérification candidat par
 * candidat, `evaluateAutopilotCandidate` (règles pures) sur des faits lus ici, qui reste la garde finale. Jamais de
 * recherche réseau d'adresse ici : `autopilot-address-search.ts` la fait à part, et la vente entre ensuite dans la file.
 *
 * Greffes (classe C) : lus en dernier, pour les places restantes et si leur type est ouvert ; une seule vente par
 * tribunal, sans aucun professionnel connu (`courtRegistrySaleRefusal`).
 *
 * Deux refus de la sélection évitent qu'un brouillon devenu caduc soit refusé à l'aperçu, ce qui compterait comme
 * un rejet de politique (deux en 7 jours arrêtent le pilote) : une vente qui a déjà un brouillon simulé en attente
 * n'est pas reprise (T1, 14/11/2026), et le délai de 30 jours par destinataire est appliqué dès l'examen.
 */
export type AutopilotCandidate = {
  saleId: string;
  tribunalCode: string | null;
  /** Type du destinataire : le brouillon doit être adressé au même. */
  recipientType: AutopilotContactType;
  email: string;
  domain: string;
  /** Code d'office publié par l'annonce (notaire) : unité de plafond sur un domaine partagé. */
  officeCode?: string | null;
  /** Tribunal du greffe destinataire : son unité de plafond. */
  courtRegistryCode?: string;
  identityKeys: string[];
};

export type AutopilotCandidateSearch = {
  candidates: AutopilotCandidate[];
  /** Nombre de ventes écartées, par code de motif. */
  skipped: Record<string, number>;
  examined: number;
};

const SALE_BATCH = 100;
/**
 * Ventes demandées par lecture de la file, triées ensuite par pages de `SALE_BATCH` : chaque lecture classe toute la
 * file, quelle que soit la page. 200 est le maximum que la RPC accepte.
 */
export const QUEUE_READ_SIZE = 200;
/** Lecture légère par paquets de 50 identifiants, comme la classe de contact (`classifyInformationAgentSaleContacts`). */
export const CONTACT_SALES_CHUNK = 50;
/**
 * Ventes de la file lues au plus par passage : borne le coût d'une file dont la tête est refusée d'avance (5 lectures
 * de la file, et pour chacune des 10 pages deux lectures légères et les lectures groupées du tri). Les examens réels
 * restent bornés par `maxExamined`.
 */
const MAX_QUEUE_SCAN = 1000;

export async function readQueue(contactClass: "A" | "C" | "D", offset = 0): Promise<string[]> {
  const { data, error } = await supabaseAdmin.rpc("admin_information_agent_queue", {
    p_limit: QUEUE_READ_SIZE,
    p_offset: offset,
    p_class: contactClass,
  });
  if (error) throw error;
  return ((data as { items?: Array<{ id: string }> } | null)?.items ?? []).map((item) => item.id);
}

/** Contact retenu, avec ce que le brouillon enregistrera du destinataire et de la vente (mêmes fonctions). */
type ListingSelection = {
  selected: InformationAgentContactCandidate;
  questionAudience: InformationAgentQuestionAudience;
  saleAudience: ReturnType<typeof informationAgentSaleAudience>;
  recipientType: AutopilotContactType | null;
};

/** Contact que le résolveur choisit seul dans l'annonce (adresses mal formées écartées si le contrôle est actif). */
function listingSelection(
  sale: AdminInformationAgentSale,
  checkAddresses: boolean,
): ListingSelection | null {
  const { candidates, organizerType, sourceName } = resolveInformationAgentListingContacts(sale);
  const selected = selectInformationAgentContact(
    candidates.filter(
      (candidate) => !checkAddresses || !informationAgentAddressHygieneIssue(candidate.email),
    ),
  );
  if (!selected) return null;
  const { role, structureKind, recipientKind } = selected;
  const questionAudience = informationAgentQuestionAudience({
    role,
    structureKind,
    organizerType,
    sourceName,
  });
  return {
    selected,
    questionAudience,
    saleAudience: informationAgentSaleAudience({ organizerType, sourceName }),
    recipientType: autopilotEstablishedRecipientType({
      recipientKind,
      questionAudience,
      roleAudience: informationAgentRoleAudience({ role, structureKind }),
    }),
  };
}

/**
 * Adresse Licitor décodée parmi les `registry_contacts` de la vente : même canal que `loadAutopilotSaleContactFacts`
 * (`autopilot-facts.ts`), relu à l'examen.
 */
function isLicitorRegistryAddress(sale: AdminInformationAgentSale, email: string): boolean {
  const wanted = normalizedEmail(email);
  return (sale.registry_contacts ?? []).some(
    (contact) => contact.licitorDecoded && normalizedEmail(contact.email) === wanted,
  );
}

/**
 * La garde des envois aux notaires refusera ce candidat à l'aperçu : même prédicat que la garde
 * (`informationAgentNotarySendClosed`, config.ts), sur le destinataire et la vente tels que le brouillon les
 * enregistrera (`question_audience`, `sale_audience`). Écarté d'avance, il ne
 * compte ni parmi les examens du passage ni en rejet de politique (arrêt automatique).
 */
function notarySendWillBeRefused(
  { selected, questionAudience, saleAudience }: ListingSelection,
  env: Readonly<Record<string, string | undefined>>,
): boolean {
  return informationAgentNotarySendClosed(
    { role: selected.role, questionAudience, saleAudience, email: selected.email },
    env,
  );
}

/**
 * Le type du destinataire écarte ce candidat : type fermé, condition d'ouverture qui ne tient plus, ou plafond déjà
 * atteint. Les plafonds ne sont lus ici que pour un autre destinataire qu'un avocat : un candidat qui ne pourrait pas
 * partir ne prend pas la place d'un avocat dans le passage.
 */
function recipientTypeQueueRefusal(
  sale: AdminInformationAgentSale,
  { selected, recipientType }: ListingSelection,
  settings: AutopilotSettings,
  stats: AutopilotStats,
  env: Readonly<Record<string, string | undefined>>,
): string | null {
  const closed = autopilotRecipientTypeRefusal(recipientType, settings);
  if (closed || !recipientType || recipientType === "lawyer") return closed;
  return (
    autopilotRecipientTypeGaps(recipientType, env)[0] ??
    autopilotRecipientBudgetRefusal(stats, {
      recipientType,
      domain: mailDomainOf(selected.email),
      structure: informationAgentCapStructure(selected),
      court: tribunalCodeOf(sale),
    })
  );
}

function tribunalCodeOf(sale: AdminInformationAgentSale): string | null {
  return sale.tribunal_code?.trim() || null;
}

/**
 * Ventes de la page qui ont déjà un brouillon simulé en attente : il attend la décision d'un administrateur
 * (« Prêtes à valider »), le pilote ne le reprend pas. Une vente n'a qu'un brouillon du pilote à la fois (les autres
 * sont annulés avant d'en créer un) : deux lignes par vente suffisent.
 */
async function salesWithPendingSimulatedDraft(saleIds: readonly string[]): Promise<Set<string>> {
  const { rows } = await loadPendingSimulatedDrafts({ saleIds, limit: saleIds.length * 2 });
  return new Set(rows.flatMap((row) => (row.sale_id ? [row.sale_id] : [])));
}

/**
 * Délai de 30 jours par destinataire, toutes ventes confondues, dès la sélection : même règle et mêmes clés que la
 * création du brouillon (`assertInformationAgentRecipientCooldown`, clés d'identité complètes). Seul son refus
 * (409) écarte le candidat ; une lecture impossible est propagée.
 */
async function recipientCooldownActive(
  saleId: string,
  email: string,
  {
    identityKeys,
    firmDomain,
  }: Pick<InformationAgentRecipientOppositionKeys, "identityKeys" | "firmDomain">,
  now: Date,
): Promise<boolean> {
  try {
    await assertInformationAgentRecipientCooldown({
      saleId,
      email,
      identityKeys,
      firmDomain,
      now,
    });
    return false;
  } catch (error) {
    if (error instanceof PublicApiError && error.status === 409) return true;
    throw error;
  }
}

/**
 * Motif d'un refus du contrôle d'opposition : `opposed` (409 : opposition ou rebond définitif), `address_excluded`
 * (400 : adresse exclue ou structure inconnue). Toute autre erreur (base, registre indisponible) écarte aussi le
 * candidat, sous `opposition_check_failed`, et se journalise : le pilote reste fermé sans la confondre avec une
 * opposition.
 */
async function oppositionCheckRefusal(
  saleId: string,
  check: () => Promise<unknown>,
): Promise<string | null> {
  try {
    await check();
    return null;
  } catch (error) {
    if (error instanceof PublicApiError && error.status === 409) return "opposed";
    if (error instanceof PublicApiError && error.status === 400) return "address_excluded";
    const code = (error as { code?: unknown } | null)?.code;
    console.error(
      JSON.stringify({
        scope: "information_agent.autopilot",
        level: "error",
        code: "opposition_check_failed",
        saleId,
        error: {
          name: error instanceof Error ? error.name : typeof error,
          code: typeof code === "string" ? code.slice(0, 20) : null,
        },
      }),
    );
    return "opposition_check_failed";
  }
}

/** Missions encore ouvertes sur une vente : brouillon, ou échec à reprendre. */
const OPEN_DRAFT_STATUSES = ["draft", "failed"];
/** Lignes lues au plus par la lecture groupée des brouillons d'une page de la file. */
const PAGE_DRAFTS_LIMIT = 500;

/** Mission ouverte par un administrateur, pas par le pilote : le pilote ne la touche jamais. */
function isHumanDraft(row: { metadata: Json }): boolean {
  const metadata = row.metadata;
  const trigger =
    metadata && typeof metadata === "object" && !Array.isArray(metadata) ? metadata.trigger : null;
  return trigger !== "autopilot";
}

/** Brouillon d'un administrateur (ou échec à reprendre) sur cette vente : le pilote ne le touche jamais. */
async function humanDraftExists(saleId: string): Promise<boolean> {
  const { data, error } = await supabaseAdmin
    .from("information_agent_missions")
    .select("id,metadata")
    .eq("sale_id", saleId)
    .in("status", OPEN_DRAFT_STATUSES)
    .limit(20);
  if (error) throw error;
  return (data ?? []).some(isHumanDraft);
}

/**
 * Ventes d'une page de la file qui portent un brouillon d'administrateur, en UNE lecture : même définition que
 * `humanDraftExists`. Une vente coupée par la limite est simplement absente : l'examen la vérifie.
 */
async function loadHumanDraftSaleIds(saleIds: readonly string[]): Promise<Set<string>> {
  if (!saleIds.length) return new Set();
  const { data, error } = await supabaseAdmin
    .from("information_agent_missions")
    .select("sale_id,metadata")
    .in("sale_id", [...saleIds])
    .in("status", OPEN_DRAFT_STATUSES)
    .limit(PAGE_DRAFTS_LIMIT);
  if (error) throw error;
  return new Set(
    (data ?? []).flatMap((row) => (row.sale_id && isHumanDraft(row) ? [row.sale_id] : [])),
  );
}

/**
 * Clés d'opposition du contact retenu (`listingContactOppositionKeys`), clés de la personne seule, et règles « identité
 * complète » (`autopilotIdentityComplete`) et « professionnel nommé » (`autopilotNamedProfessional`). Même calcul pour le tri
 * de la file et pour l'examen.
 */
function contactIdentity(
  sale: AdminInformationAgentSale,
  { selected, recipientType }: ListingSelection,
) {
  const oppositionKeys = listingContactOppositionKeys(sale, selected);
  const identityKeys = personIdentityKeys(oppositionKeys.identityKeys);
  return {
    oppositionKeys,
    identityKeys,
    identityComplete: autopilotIdentityComplete({
      recipientType,
      identityKeys,
      serviceContact: isAutopilotServiceContact(selected),
      firmDomain: oppositionKeys.firmDomain,
    }),
    namedProfessional: autopilotNamedProfessional({
      recipientType,
      identityKeys,
      namedInContactField: selected.namedInContactField ?? false,
    }),
  };
}

/** Faits de l'annonce lus par le tri de la file pour une vente retenue jusque-là. */
type QueueSurvivor = {
  saleId: string;
  email: string;
  identityKeys: string[];
  facts: Parameters<typeof autopilotQueueRefusal>[0];
};

/**
 * Tri préalable d'une page de la file, sans examen : le motif de refus de chaque vente (nul : à examiner). Deux
 * lectures légères (paquets de 50), puis, pour les ventes restantes, une lecture groupée des brouillons
 * d'administrateur, une des brouillons simulés en attente et une de la première collecte des adresses (article 14,
 * toujours appliqué), et une des envois précédents pour les seules adresses hors délai. Une étape du passage au sens
 * de la borne de temps.
 */
async function queuePageRefusals(
  queued: readonly string[],
  settings: AutopilotSettings,
  stats: AutopilotStats,
  now: Date,
  env: Readonly<Record<string, string | undefined>>,
  checkAddresses: boolean,
): Promise<Map<string, string | null>> {
  const refusals = new Map<string, string | null>();
  const survivors: QueueSurvivor[] = [];
  for (let start = 0; start < queued.length; start += CONTACT_SALES_CHUNK) {
    const chunk = queued.slice(start, start + CONTACT_SALES_CHUNK);
    const { sales } = await loadInformationAgentContactSales({
      auth: { isAdmin: true },
      saleIds: chunk,
    });
    for (const saleId of chunk) {
      const sale = sales.get(saleId);
      // Classe A vérifiée avec le résolveur du brouillon : un contact choisi seul dans l'annonce.
      const selection = sale ? listingSelection(sale, checkAddresses) : null;
      if (!sale || !selection) {
        refusals.set(saleId, "not_class_a");
        continue;
      }
      const { selected } = selection;
      const { identityKeys, identityComplete, namedProfessional } = contactIdentity(
        sale,
        selection,
      );
      const facts = {
        sourceKind: selected.source?.kind ?? null,
        identityComplete,
        consumerDomain: isConsumerMailAddress(selected.email),
        namedProfessional,
        licitorDecoded: isLicitorRegistryAddress(sale, selected.email),
        saleDate: sale.sale_date ?? null,
      };
      const refusal =
        autopilotQueueRefusal(facts, settings, now) ??
        (notarySendWillBeRefused(selection, env) ? "notary_send_closed" : null) ??
        recipientTypeQueueRefusal(sale, selection, settings, stats, env);
      refusals.set(saleId, refusal);
      const email = normalizedEmail(selected.email);
      // Adresse invalide : rien à lire pour elle, l'examen la refuse (`address_invalid`).
      if (!refusal && email) survivors.push({ saleId, email, identityKeys, facts });
    }
  }
  if (!survivors.length) return refusals;
  const survivorSaleIds = survivors.map((survivor) => survivor.saleId);
  const [humanDrafts, simulated, firstRecorded] = await Promise.all([
    loadHumanDraftSaleIds(survivorSaleIds),
    // Mode réel : un brouillon de simulation n'attend plus personne, il ne retient pas la vente.
    settings.mode === "live" ? new Set<string>() : salesWithPendingSimulatedDraft(survivorSaleIds),
    loadAutopilotFirstRecordedAt(survivors),
  ]);
  // Envois précédents lus pour les seules adresses que l'article 14 refuserait à une personne jamais informée.
  const late = survivors.filter((survivor) => {
    const contactFirstRecordedAt = firstRecorded.get(survivor.email) ?? null;
    return (
      contactFirstRecordedAt !== null &&
      autopilotArt14Refusal({ alreadyInformed: false, contactFirstRecordedAt }, settings, now) !==
        null
    );
  });
  const informed = late.length ? await loadAutopilotAlreadyInformed(late) : [];
  const alreadyInformed = new Map(
    informed ? late.map((survivor, index) => [survivor.saleId, informed[index]] as const) : [],
  );
  for (const survivor of survivors) {
    refusals.set(
      survivor.saleId,
      autopilotQueueRefusal(
        {
          ...survivor.facts,
          humanDraftExists: humanDrafts.has(survivor.saleId),
          contactFirstRecordedAt: firstRecorded.get(survivor.email) ?? null,
          alreadyInformed: alreadyInformed.get(survivor.saleId),
        },
        settings,
        now,
      ) ?? (simulated.has(survivor.saleId) ? "simulated_draft_pending" : null),
    );
  }
  return refusals;
}

export async function findAutopilotCandidates({
  settings,
  stats,
  now,
  limit,
  maxExamined = 25,
  env = process.env,
  shouldStop = () => false,
}: {
  settings: AutopilotSettings;
  stats: AutopilotStats;
  now: Date;
  /** Nombre de candidats recherchés. */
  limit: number;
  maxExamined?: number;
  env?: Readonly<Record<string, string | undefined>>;
  /** Borne de temps du passage : vrai, plus aucune lecture de la file ni aucun examen n'est entamé. */
  shouldStop?: () => boolean;
}): Promise<AutopilotCandidateSearch> {
  const result: AutopilotCandidateSearch = { candidates: [], skipped: {}, examined: 0 };
  const skip = (code: string) => {
    result.skipped[code] = (result.skipped[code] ?? 0) + 1;
  };
  const done = () =>
    result.candidates.length >= limit || result.examined >= maxExamined || shouldStop();
  const checkAddresses = informationAgentAddressCheckEnabled(env);

  const sortPage = async (page: string[]) => {
    const refusals = await queuePageRefusals(page, settings, stats, now, env, checkAddresses);
    for (const saleId of page) {
      if (done()) return;
      const refusal = refusals.get(saleId);
      if (refusal) {
        skip(refusal);
        continue;
      }
      result.examined += 1;
      const examined = await examineAutopilotSale(saleId, settings, now, checkAddresses);
      if ("skip" in examined) skip(examined.skip);
      else result.candidates.push(examined);
    }
  };

  for (let offset = 0; offset < MAX_QUEUE_SCAN && !done(); offset += QUEUE_READ_SIZE) {
    const queued = await readQueue("A", offset);
    for (let start = 0; start < queued.length && !done(); start += SALE_BATCH) {
      await sortPage(queued.slice(start, start + SALE_BATCH));
    }
    if (queued.length < QUEUE_READ_SIZE) break;
  }

  const courtRegistryOpen =
    !autopilotRecipientTypeRefusal("court_registry", settings) &&
    !autopilotRecipientTypeGaps("court_registry", env).length;
  if (done() || !courtRegistryOpen) return result;
  const courts = new Set<string>();
  const refusals = await courtRegistryQueueRefusals(await readQueue("C"), settings, stats, now);
  for (const [saleId, { refusal, court }] of refusals) {
    if (done()) break;
    // Une seule demande par tribunal : la seconde serait refusée par le plafond de la semaine.
    const code = refusal ?? (courts.has(court) ? "court_registry_week_cap" : null);
    if (code) {
      skip(code);
      continue;
    }
    result.examined += 1;
    const examined = await examineCourtRegistrySale(saleId, settings, now, checkAddresses);
    if ("skip" in examined) skip(examined.skip);
    else {
      courts.add(court);
      result.candidates.push(examined);
    }
  }
  return result;
}

/** Tri préalable des ventes dont le greffe est le seul contact, sur les lectures légères de la page. */
async function courtRegistryQueueRefusals(
  queued: readonly string[],
  settings: AutopilotSettings,
  stats: AutopilotStats,
  now: Date,
): Promise<Map<string, { refusal: string | null; court: string }>> {
  const refusals = new Map<string, { refusal: string | null; court: string }>();
  const simulated =
    settings.mode === "live" ? new Set<string>() : await salesWithPendingSimulatedDraft(queued);
  for (let start = 0; start < queued.length; start += CONTACT_SALES_CHUNK) {
    const chunk = queued.slice(start, start + CONTACT_SALES_CHUNK);
    const { sales } = await loadInformationAgentContactSales({
      auth: { isAdmin: true },
      saleIds: chunk,
    });
    for (const saleId of chunk) {
      const sale = sales.get(saleId);
      const court = sale ? tribunalCodeOf(sale) : null;
      if (!sale || !court) {
        refusals.set(saleId, { refusal: "court_registry_sale", court: "" });
        continue;
      }
      const refusal =
        courtRegistryListingRefusal(sale) ??
        saleDateRefusal(sale.sale_date ?? null, now) ??
        (simulated.has(saleId) ? "simulated_draft_pending" : null) ??
        autopilotRecipientBudgetRefusal(stats, {
          recipientType: "court_registry",
          domain: null,
          structure: informationAgentCapStructure({ email: "", courtRegistryCode: court }),
          court,
        });
      refusals.set(saleId, { refusal, court });
    }
  }
  return refusals;
}

/** Examen complet d'une demande au greffe : mêmes règles que les autres destinataires, sur l'adresse du référentiel. */
async function examineCourtRegistrySale(
  saleId: string,
  settings: AutopilotSettings,
  now: Date,
  checkAddresses: boolean,
): Promise<AutopilotCandidate | { skip: string }> {
  const sale = await loadAdminInformationAgentSale({ auth: { isAdmin: true }, saleId });
  const saleRefusal = await courtRegistrySaleRefusal(sale);
  if (saleRefusal) return { skip: saleRefusal };
  // Oppositions et rebonds définitifs sont écartés par cette lecture.
  const fallback = await findCourtRegistryFallback(sale);
  if (!fallback) return { skip: "court_registry_no_address" };
  const { email, source } = fallback.candidate;
  const [history, excluded, humanDraft, gaps] = await Promise.all([
    loadAutopilotHistoryFacts(email, NO_RECIPIENT_OPPOSITION_KEYS, now),
    loadExcludedIdentityKeys([recipientAddressExclusionKey(email)]),
    humanDraftExists(saleId),
    saleInformationGaps(sale),
  ]);
  const mailDomain = checkAddresses ? await checkMailDomain(mailDomainOf(email)) : "ok";
  const verdict = evaluateAutopilotCandidate(
    {
      sourceKind: source?.kind ?? null,
      recipientType: "court_registry",
      selectedUnambiguously: true,
      identityComplete: true,
      addressHygieneIssue: checkAddresses ? informationAgentAddressHygieneIssue(email) : null,
      consumerDomain: isConsumerMailAddress(email),
      namedProfessional: false,
      licitorDecoded: false,
      addressObservedAt: source?.observedAt ?? null,
      mailDomain,
      saleDate: sale.sale_date ?? null,
      hasUnpublishedGap: selectDefaultInformationAgentQuestionKeys(gaps).length > 0,
      humanDraftExists: humanDraft,
      identityExcluded: excluded.size > 0,
      contactFirstRecordedAt: null,
      ...history,
    },
    settings,
    now,
  );
  if (!verdict.ok) return { skip: verdict.code };
  return {
    saleId,
    tribunalCode: tribunalCodeOf(sale),
    recipientType: "court_registry",
    email,
    domain: mailDomainOf(email),
    courtRegistryCode: fallback.court.code,
    identityKeys: [],
  };
}

/** Informations que la fiche n'a pas : mêmes lectures que le brouillon. */
export async function saleInformationGaps(sale: AdminInformationAgentSale) {
  const { claims } = await readSaleFactClaims(sale.id);
  const facts = getFactReliabilitiesFromClaims(sale, claims);
  return detectInformationGaps(sale, facts, buildInformationAgentInventory(sale, facts));
}

/** Examen complet d'une vente retenue par le tri préalable : lectures en base, puis `evaluateAutopilotCandidate`. */
async function examineAutopilotSale(
  saleId: string,
  settings: AutopilotSettings,
  now: Date,
  checkAddresses: boolean,
): Promise<AutopilotCandidate | { skip: string }> {
  const sale = await loadAdminInformationAgentSale({ auth: { isAdmin: true }, saleId });
  const selection = listingSelection(sale, checkAddresses);
  if (!selection) return { skip: "contact_ambiguous" };
  const { selected, recipientType } = selection;
  const email = normalizedEmail(selected.email);
  if (!email) return { skip: "address_invalid" };
  const { oppositionKeys, identityKeys, identityComplete, namedProfessional } = contactIdentity(
    sale,
    selection,
  );
  // Opposition (adresse et identité) vérifiée dès la sélection.
  const oppositionRefusal = await oppositionCheckRefusal(saleId, () =>
    assertInformationAgentContactAllowed({
      saleId,
      email,
      ...oppositionKeys,
    }),
  );
  if (oppositionRefusal) return { skip: oppositionRefusal };
  // Relevé de l'adresse lue dans l'annonce : enregistré maintenant (comme à la création d'un brouillon), pour que la
  // date de relevé (`observed_at`) vienne du contact, jamais de la vente. La première collecte (art. 14) est la plus
  // ancienne date connue, ventes comprises : cet enregistrement ne la rajeunit pas.
  await persistInformationAgentContactObservations({ saleId, candidates: [selected] });
  const [registry, history, excluded, humanDraft, saleGaps] = await Promise.all([
    loadAutopilotRegistryFacts(email, saleId),
    loadAutopilotHistoryFacts(email, oppositionKeys, now),
    loadExcludedIdentityKeys([...oppositionKeys.identityKeys, recipientAddressExclusionKey(email)]),
    humanDraftExists(saleId),
    saleInformationGaps(sale),
  ]);
  // Questions que ce destinataire peut recevoir : mêmes règles que le brouillon.
  const gaps = saleGaps.filter((gap) =>
    isInformationAgentQuestionAllowed(selection.questionAudience, gap.key),
  );
  const hygiene = checkAddresses ? informationAgentAddressHygieneIssue(email) : null;
  const mailDomain = checkAddresses ? await checkMailDomain(mailDomainOf(email)) : "ok";
  const verdict = evaluateAutopilotCandidate(
    {
      // Origine réelle de l'adresse : absente, ou ni l'annonce ni la recherche de l'agent, refus (aucune valeur par défaut).
      sourceKind: candidateSourceKind(selected, registry.originKinds),
      recipientType,
      selectedUnambiguously: true,
      identityComplete,
      addressHygieneIssue: hygiene,
      consumerDomain: isConsumerMailAddress(email),
      namedProfessional,
      licitorDecoded: registry.licitorDecoded,
      // Date de relevé du contact au registre : jamais un repli sur la date de la vente.
      addressObservedAt: registry.observedAt,
      mailDomain,
      saleDate: sale.sale_date ?? null,
      hasUnpublishedGap: selectDefaultInformationAgentQuestionKeys(gaps).length > 0,
      humanDraftExists: humanDraft,
      identityExcluded: excluded.size > 0,
      contactFirstRecordedAt: registry.firstRecordedAt,
      ...history,
    },
    settings,
    now,
  );
  if (!verdict.ok) return { skip: verdict.code };
  if (!recipientType) return { skip: "recipient_type_unknown" };
  if (await recipientCooldownActive(saleId, email, oppositionKeys, now)) {
    return { skip: "recipient_cooldown" };
  }
  return {
    saleId,
    tribunalCode: tribunalCodeOf(sale),
    recipientType,
    email,
    domain: mailDomainOf(email),
    officeCode: selected.officeCode ?? null,
    identityKeys,
  };
}

/**
 * Origine de l'adresse retenue : `sale_listing` seulement si toutes ses provenances sont l'annonce (champ, bloc ou
 * texte de la vente, ou ligne du registre `sale_listing`) et si aucune autre origine n'est enregistrée pour cette
 * adresse et cette vente. Sinon l'origine réelle ; aucune provenance : `null` (refus).
 */
export function candidateSourceKind(
  candidate: {
    source?: { kind: string };
    provenance: ReadonlyArray<{ kind: string }>;
  },
  registryKinds: readonly string[],
): string | null {
  if (registryKinds.some((kind) => kind !== "sale_listing")) {
    return registryKinds.find((kind) => kind !== "sale_listing") ?? null;
  }
  if (candidate.source && candidate.source.kind !== "sale_listing") return candidate.source.kind;
  const kinds = candidate.provenance.map((item) => item.kind);
  if (!kinds.length) return null;
  const listing = new Set(["sale_field", "source_block", "source_text"]);
  if (kinds.every((kind) => listing.has(kind) || candidate.source?.kind === "sale_listing")) {
    return "sale_listing";
  }
  return kinds.find((kind) => !listing.has(kind)) ?? null;
}
