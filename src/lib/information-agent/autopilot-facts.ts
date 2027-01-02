import "server-only";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import {
  INFORMATION_AGENT_PIPELINE_CHANNEL,
  isSupersededInformationAgentContact,
} from "@/lib/information-agent/contact-resolution";
import { INFORMATION_AGENT_REPLY_PAUSE_DAYS } from "@/lib/information-agent-compliance";
import {
  domainAddressPattern,
  firmMissions,
  firmRhythmDomain,
  lastReplyByCase,
} from "@/lib/information-agent/firm-history";
import {
  personIdentityKeys,
  type InformationAgentRecipientOppositionKeys,
} from "@/lib/information-agent/opposition-keys";
import { escapeLikePattern } from "@/lib/like-pattern";
import type { AutopilotCandidateFacts } from "@/lib/information-agent/autopilot-rules";

/**
 * Faits que le pilote lit en base, partagés par la sélection (`autopilot-candidates.ts`) et la revérification juste
 * avant l'envoi (`autopilot-send-guard.ts`) : une seule lecture des pauses, de l'origine et des dates de relevé.
 */
const DAY_MS = 86_400_000;

/** Ce que le registre sait d'une adresse pour UNE vente. */
type AutopilotSaleContactFacts = {
  /** Dernière date de relevé (`observed_at`) du contact pour cette vente. Nulle : absente (refus). */
  observedAt: string | null;
  /** Origines enregistrées pour cette adresse sur cette vente (`source_kind`). */
  originKinds: string[];
  /** L'adresse vient du décodage Licitor du pipeline. */
  licitorDecoded: boolean;
};

export type AutopilotRegistryFacts = AutopilotSaleContactFacts & {
  /**
   * Première collecte connue de l'adresse, toutes ventes confondues (art. 14) : la plus ancienne date du registre, de
   * l'annuaire des avocats et des annonces en base qui la citent (`information_agent_first_collected_at`). Nulle :
   * inconnue.
   */
  firstRecordedAt: string | null;
};

/**
 * Lignes de CETTE vente, filtrées dans la requête avant la limite : pour un avocat relevé sur de nombreuses ventes, la
 * date de relevé de la vente courante n'est jamais coupée. Sans elle, `address_stale` refuse (aucun repli) ; une adresse
 * que son annonce ne donne plus n'en a pas.
 */
export async function loadAutopilotSaleContactFacts(
  email: string,
  saleId: string,
): Promise<AutopilotSaleContactFacts> {
  const { data, error } = await supabaseAdmin
    .from("information_agent_contacts")
    .select("observed_at,source_kind,metadata")
    .eq("normalized_email", email)
    .eq("scope_sale_id", saleId)
    .limit(50);
  if (error) throw error;
  const forSale = (data ?? []).filter(
    ({ metadata }) => !isSupersededInformationAgentContact(metadata),
  );
  const observed = forSale
    .map((row) => row.observed_at)
    .filter(
      (value): value is string => typeof value === "string" && Number.isFinite(Date.parse(value)),
    )
    .sort();
  return {
    observedAt: observed[observed.length - 1] ?? null,
    originKinds: [...new Set(forSale.flatMap((row) => (row.source_kind ? [row.source_kind] : [])))],
    licitorDecoded: forSale.some((row) => {
      const metadata = row.metadata;
      return (
        Boolean(metadata) &&
        typeof metadata === "object" &&
        !Array.isArray(metadata) &&
        (metadata as { observation_channel?: unknown }).observation_channel ===
          INFORMATION_AGENT_PIPELINE_CHANNEL
      );
    }),
  };
}

/** Faits de la vente et première collecte de l'adresse (article 14) : deux lectures. */
export async function loadAutopilotRegistryFacts(
  email: string,
  saleId: string,
): Promise<AutopilotRegistryFacts> {
  const [first, sale] = await Promise.all([
    supabaseAdmin.rpc("information_agent_first_collected_at", {
      p_email: email,
      p_sale_id: saleId,
    }),
    loadAutopilotSaleContactFacts(email, saleId),
  ]);
  if (first.error) throw first.error;
  return { ...sale, firstRecordedAt: first.data ?? null };
}

/**
 * « Déjà informé » veut dire « remis » (art. 14, relectures juridique et sécurité du 23/11/2026) : seul un envoi dont
 * le dossier ou la mission porte l'état `delivered` (évènement `email.delivered`) ou `complained` (une plainte suppose
 * un message remis) dans `metadata.delivery` (`information-agent-inbound/case-delivery.ts`). Un rebond, un échec ou
 * l'absence d'état (envoi antérieur à cette marque, évènement jamais reçu) ne prouve rien : non informé. Le journal
 * des envois (`email_send_log`) n'est pas lu ici : il est purgé après 90 jours et ne prouve pas une remise. Il ne sert
 * qu'au délai entre deux demandes (`recipient-cooldown.ts`), pour refuser un envoi.
 */
const INFORMED_STATES: ReadonlySet<string> = new Set(["delivered", "complained"]);

/** L'envoi compte pour « déjà informé » : remis selon son dossier ou sa mission. */
export function sendInformedRecipient(deliveryStatus: string | null | undefined): boolean {
  return Boolean(deliveryStatus && INFORMED_STATES.has(deliveryStatus));
}

/**
 * Domaines dont un envoi n'informe aucun professionnel : adresses de test de Resend et domaines internes
 * (`information_agent_internal_domains`, dossier d'essai de l'aller-retour). Lecture seule ; une erreur remonte.
 */
async function loadNonProfessionalDomains(): Promise<ReadonlySet<string>> {
  const { data, error } = await supabaseAdmin
    .from("information_agent_internal_domains")
    .select("domain");
  if (error) throw error;
  return new Set(["resend.dev", ...(data ?? []).map((row) => row.domain)]);
}

/**
 * Chemin par identité : une mission compte si elle a été remise ET si son adresse n'est ni une adresse de test ni
 * une adresse interne (un essai envoyé à l'équipe sous la clé d'identité d'un avocat n'informe pas cet avocat).
 */
function missionInformedRecipient(
  row: { delivery_status: string | null; recipient_email: string | null },
  nonProfessional: ReadonlySet<string>,
): boolean {
  const domain = (row.recipient_email ?? "").trim().toLowerCase().split("@")[1] ?? "";
  return sendInformedRecipient(row.delivery_status) && !nonProfessional.has(domain);
}

/** Lignes lues au plus par lecture groupée du tri de la file (sous le plafond de lignes de l'API). */
const GROUPED_READ_LIMIT = 500;
/** Clés d'identité par lecture groupée des missions : borne la longueur de l'URL de la requête. */
const IDENTITY_KEYS_PER_READ = 100;

/**
 * Première collecte de plusieurs adresses, en UNE lecture, pour le tri de la file : mêmes dates que `firstRecordedAt`
 * de `loadAutopilotRegistryFacts`, sauf la recherche dans les autres annonces en base, laissée à l'examen. Une date
 * rendue ici n'est donc jamais plus ancienne : ce que le tri refuse, l'examen le refuserait. Une adresse de date
 * inconnue est absente de la table rendue ; une réponse d'une autre forme est une erreur.
 */
export async function loadAutopilotFirstRecordedAt(
  recipients: ReadonlyArray<{ email: string; saleId: string }>,
): Promise<Map<string, string>> {
  if (!recipients.length) return new Map();
  const { data, error } = await supabaseAdmin.rpc("information_agent_known_first_collections", {
    p_emails: recipients.map((recipient) => recipient.email),
    p_sale_ids: recipients.map((recipient) => recipient.saleId),
  });
  if (error) throw error;
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new Error("Dates de première collecte illisibles.");
  }
  return new Map(
    Object.entries(data).map(([email, date]) => {
      if (typeof date !== "string") throw new Error("Date de première collecte illisible.");
      return [email, date];
    }),
  );
}

/**
 * Destinataires déjà informés, pour plusieurs à la fois : même définition que `alreadyInformed` de
 * `loadAutopilotHistoryFacts` (un dossier remis à l'adresse, ou une mission remise à l'une des clés d'identité hors
 * adresses de test et internes : `sendInformedRecipient`, `missionInformedRecipient`).
 * Rendu dans l'ordre des destinataires. Nul quand une lecture atteint sa limite : un envoi a pu échapper à la
 * lecture, et personne ne peut alors être dit « jamais informé ».
 */
export async function loadAutopilotAlreadyInformed(
  recipients: ReadonlyArray<{ email: string; identityKeys: readonly string[] }>,
): Promise<boolean[] | null> {
  if (!recipients.length) return [];
  const emails = [...new Set(recipients.map((recipient) => recipient.email))];
  const keys = [...new Set(recipients.flatMap((recipient) => recipient.identityKeys))];
  const keyChunks: string[][] = [];
  for (let start = 0; start < keys.length; start += IDENTITY_KEYS_PER_READ) {
    keyChunks.push(keys.slice(start, start + IDENTITY_KEYS_PER_READ));
  }
  const [nonProfessional, cases, ...missions] = await Promise.all([
    keys.length ? loadNonProfessionalDomains() : Promise.resolve(new Set<string>()),
    supabaseAdmin
      .from("information_agent_cases")
      .select("normalized_recipient_email,delivery_status:metadata->delivery->>status")
      .in("normalized_recipient_email", emails)
      .not("sent_at", "is", null)
      .limit(GROUPED_READ_LIMIT),
    ...keyChunks.map((chunk) =>
      supabaseAdmin
        .from("information_agent_missions")
        .select(
          "recipient_identity_keys,recipient_email,delivery_status:metadata->delivery->>status",
        )
        .overlaps("recipient_identity_keys", chunk)
        .not("sent_at", "is", null)
        .limit(GROUPED_READ_LIMIT),
    ),
  ]);
  if (cases.error) throw cases.error;
  for (const read of missions) if (read.error) throw read.error;
  const reads = [cases.data ?? [], ...missions.map((read) => read.data ?? [])];
  if (reads.some((rows) => rows.length >= GROUPED_READ_LIMIT)) return null;
  const sentEmails = new Set(
    (cases.data ?? [])
      .filter((row) => sendInformedRecipient(row.delivery_status))
      .map((row) => row.normalized_recipient_email),
  );
  const sentKeys = new Set(
    missions.flatMap((read) =>
      (read.data ?? [])
        .filter((row) => missionInformedRecipient(row, nonProfessional))
        .flatMap((row) => row.recipient_identity_keys),
    ),
  );
  return recipients.map(
    (recipient) =>
      sentEmails.has(recipient.email) || recipient.identityKeys.some((key) => sentKeys.has(key)),
  );
}

/**
 * Dossiers envoyés depuis `since` et restés sans réponse. Un même envoi figure deux fois dans les lignes, par son
 * dossier et par sa mission : il compte une fois, et une réponse portée par l'une des deux suffit.
 */
function silentCaseCount(
  rows: ReadonlyArray<{ caseId: string; sent_at: string | null }>,
  answered: ReadonlyMap<string, number>,
  since: number,
): number {
  return new Set(
    rows
      .filter((row) => !answered.has(row.caseId) && Date.parse(row.sent_at ?? "") >= since)
      .map((row) => row.caseId),
  ).size;
}

/**
 * Dates des demandes sans réponse qui suivaient un silence (`metadata.follows_silence`), tant que ce silence tient. Il est
 * levé quand une demande des six mois d'avant a reçu une réponse tardive, arrivée après la demande marquée, et qu'aucune
 * autre n'est muette. Une demande précédente supprimée avec sa vente reste un silence : rien ne dit le contraire.
 */
function silencesAfterSilence(
  rows: ReadonlyArray<{ caseId: string; sent_at: string | null }>,
  sends: ReadonlyArray<{ caseId: string; sent_at: string | null; follows_silence: string | null }>,
  replies: ReadonlyMap<string, number>,
): number[] {
  return sends
    .filter((row) => row.follows_silence === "true" && !replies.has(row.caseId))
    .map((row) => Date.parse(row.sent_at ?? ""))
    .filter((sentAt) => {
      const previous = rows.filter((row) => {
        const time = Date.parse(row.sent_at ?? "");
        return time < sentAt && time >= sentAt - 183 * DAY_MS;
      });
      const answeredLate = previous.some((row) => (replies.get(row.caseId) ?? 0) > sentAt);
      return (
        Number.isFinite(sentAt) &&
        (!answeredLate || previous.some((row) => !replies.has(row.caseId)))
      );
    });
}

/**
 * Envois et réponses précédents à cette adresse, à cette identité ou à ce cabinet (`firm-history.ts`), dossiers et
 * missions. RÈGLE LIÉE : `alreadyInformed` est lu pour plusieurs destinataires à la fois par le tri de la file
 * (`loadAutopilotAlreadyInformed`).
 */
export async function loadAutopilotHistoryFacts(
  email: string,
  {
    identityKeys,
    firmDomain,
  }: {
    identityKeys: readonly string[];
    firmDomain: InformationAgentRecipientOppositionKeys["firmDomain"];
  },
  now: Date,
): Promise<
  Pick<
    AutopilotCandidateFacts,
    | "alreadyInformed"
    | "lastReplyAt"
    | "lastLongPauseReplyAt"
    | "silentSendsInSixMonths"
    | "lastSilenceAfterSilenceAt"
    | "lastSendAt"
  >
> {
  const recipient = { email, identityKeys, firmDomain };
  const rhythmDomain = firmRhythmDomain(recipient);
  const firm = firmMissions(
    supabaseAdmin
      .from("information_agent_missions")
      .select(
        "id,case_id,sent_at,replied_at,reply_pause_days:metadata->>reply_pause_days,follows_silence:metadata->>follows_silence",
      )
      .not("sent_at", "is", null),
    recipient,
  );
  const none = { data: [], error: null };
  const [nonProfessional, cases, missions, emailSends, firmCases, firmSends] = await Promise.all([
    identityKeys.length ? loadNonProfessionalDomains() : Promise.resolve(new Set<string>()),
    supabaseAdmin
      .from("information_agent_cases")
      .select("id,sent_at,replied_at,delivery_status:metadata->delivery->>status")
      .eq("normalized_recipient_email", email)
      .not("sent_at", "is", null)
      .order("sent_at", { ascending: false })
      .limit(50),
    identityKeys.length
      ? supabaseAdmin
          .from("information_agent_missions")
          .select(
            "id,case_id,sent_at,replied_at,reply_pause_days:metadata->>reply_pause_days,follows_silence:metadata->>follows_silence,recipient_email,recipient_identity_keys,delivery_status:metadata->delivery->>status",
          )
          .overlaps("recipient_identity_keys", [...identityKeys])
          .not("sent_at", "is", null)
          .order("sent_at", { ascending: false })
          .limit(50)
      : none,
    // La demande survit à son dossier, supprimé avec la vente.
    supabaseAdmin
      .from("information_agent_missions")
      .select(
        "id,case_id,sent_at,replied_at,reply_pause_days:metadata->>reply_pause_days,follows_silence:metadata->>follows_silence",
      )
      .ilike("recipient_email", escapeLikePattern(email))
      .not("sent_at", "is", null)
      .order("sent_at", { ascending: false })
      .limit(50),
    rhythmDomain
      ? supabaseAdmin
          .from("information_agent_cases")
          .select("id,sent_at,replied_at")
          .like("normalized_recipient_email", domainAddressPattern(rhythmDomain))
          .not("sent_at", "is", null)
          .order("sent_at", { ascending: false })
          .limit(50)
      : none,
    firm ? firm.order("sent_at", { ascending: false }).limit(50) : none,
  ]);
  for (const { error } of [cases, missions, emailSends, firmCases, firmSends]) {
    if (error) throw error;
  }
  const personKeys = new Set(personIdentityKeys(identityKeys));
  const caseRows = cases.data ?? [];
  const missionRows = missions.data ?? [];
  // Une mission sans dossier est un envoi à elle seule.
  const sends = [...missionRows, ...(emailSends.data ?? []), ...(firmSends.data ?? [])].map(
    (row) => ({ ...row, caseId: row.case_id ?? row.id }),
  );
  const rows = [
    ...[...caseRows, ...(firmCases.data ?? [])].map((row) => ({ ...row, caseId: row.id })),
    ...sends,
  ];
  const sixMonthsAgo = now.getTime() - 183 * DAY_MS;
  const sentAt = rows.map((row) => Date.parse(row.sent_at ?? "")).filter(Number.isFinite);
  const replies = lastReplyByCase(rows);
  const shortPause = new Set(
    sends
      .filter((row) => Number(row.reply_pause_days) === INFORMATION_AGENT_REPLY_PAUSE_DAYS)
      .map((row) => row.caseId),
  );
  const longPause = [...replies].flatMap(([id, time]) => (shortPause.has(id) ? [] : [time]));
  const latest = (times: number[]) =>
    times.length ? new Date(Math.max(...times)).toISOString() : null;
  return {
    // Seuls les envois remis informent, à cette adresse ou à cette personne, jamais à un collègue de sa structure ; les
    // pauses (réponse, silence, dernier envoi) comptent tous les envois.
    alreadyInformed:
      caseRows.some((row) => sendInformedRecipient(row.delivery_status)) ||
      missionRows.some(
        (row) =>
          row.recipient_identity_keys.some((key) => personKeys.has(key)) &&
          missionInformedRecipient(row, nonProfessional),
      ),
    lastReplyAt: latest([...replies.values()]),
    lastLongPauseReplyAt: latest(longPause),
    silentSendsInSixMonths: silentCaseCount(rows, replies, sixMonthsAgo),
    lastSilenceAfterSilenceAt: latest(silencesAfterSilence(rows, sends, replies)),
    lastSendAt: latest(sentAt),
  };
}
