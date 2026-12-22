import "server-only";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { informationAgentCaseReference } from "@/lib/information-agent/case-reference";
import { OPEN_INFORMATION_AGENT_CASE_STATUSES } from "@/lib/information-agent-inbound/types";

type TokenlessCase = { id: string; inbound_token: string; open: boolean };

/** Dossiers que l'adresse exacte d'un expéditeur peut désigner. */
export type TokenlessReplyCases =
  /** Message déjà enregistré (livraison ou reprise rejouée) : son dossier, quoi qu'il soit arrivé depuis. */
  | { kind: "recorded"; inboundToken: string }
  /** Dossiers envoyés à cette adresse avant la réception, et ouverts à ce moment-là. */
  | { kind: "candidates"; cases: TokenlessCase[] };

/** Limite atteinte : la liste est peut-être incomplète, l'adresse ne désigne donc aucun dossier avec certitude. */
const CASE_READ_LIMIT = 20;

/**
 * Dossiers possibles pour ce message, ou null si aucun ne l'est (inutile alors de le lire chez le fournisseur). Un
 * dossier clos APRÈS la réception était ouvert quand le message est arrivé : il compte, et rend le choix ambigu.
 */
export async function loadTokenlessReplyCases({
  providerEmailId,
  senderEmail,
  receivedAt,
}: {
  providerEmailId: string;
  senderEmail: string;
  receivedAt: string;
}): Promise<TokenlessReplyCases | null> {
  const { data: known, error: knownError } = await supabaseAdmin
    .from("information_agent_messages")
    .select("case_id")
    .eq("provider_message_id", providerEmailId)
    .maybeSingle();
  if (knownError) throw knownError;
  if (known?.case_id) {
    const { data: knownCase, error } = await supabaseAdmin
      .from("information_agent_cases")
      .select("inbound_token")
      .eq("id", known.case_id)
      .maybeSingle();
    if (error) throw error;
    return knownCase ? { kind: "recorded", inboundToken: knownCase.inbound_token } : null;
  }

  const { data: rows, error } = await supabaseAdmin
    .from("information_agent_cases")
    .select("id,inbound_token,status,sent_at,updated_at")
    .eq("normalized_recipient_email", senderEmail)
    .not("sent_at", "is", null)
    .order("sent_at", { ascending: false })
    .limit(CASE_READ_LIMIT);
  if (error) throw error;
  if ((rows ?? []).length >= CASE_READ_LIMIT) return null;
  const received = Date.parse(receivedAt);
  const cases = (rows ?? [])
    .map((row) => ({
      ...row,
      open: (OPEN_INFORMATION_AGENT_CASE_STATUSES as readonly string[]).includes(row.status),
    }))
    .filter(
      (row) =>
        Date.parse(row.sent_at ?? "") <= received &&
        (row.open || Date.parse(row.updated_at) > received),
    );
  return cases.some((row) => row.open) ? { kind: "candidates", cases } : null;
}

/** Ce que le message dit lui-même de son dossier, texte cité compris. */
type CitedCaseClues = { tokens: string[]; references: string[] };

/**
 * Adresses `enquete+…@` de notre domaine et références `IJ-…` citées dans l'objet et le corps. Le texte brut est lu en
 * entier, historique et HTML compris : c'est là qu'une réponse cite notre demande. Un jeton tronqué compte aussi : il
 * désigne quelque chose qu'on ne sait pas lire.
 */
export function citedCaseClues(
  message: { subject?: string | null; text?: string | null; html?: string | null },
  inboundDomain: string,
): CitedCaseClues {
  const source = [message.subject, message.text, message.html]
    .join("\n")
    .replace(/%2b|&#43;|&#x2b;|&plus;/gi, "+")
    .replace(/%40|&#64;|&#x40;|&commat;/gi, "@")
    .toLowerCase();
  const domain = inboundDomain.toLowerCase().replaceAll(".", "\\.");
  const unique = (pattern: RegExp) => [
    ...new Set([...source.matchAll(pattern)].map((match) => match[1])),
  ];
  return {
    tokens: unique(new RegExp(`enquete\\+([a-z0-9._-]{1,64})@${domain}`, "g")),
    references: unique(/\b(ij-[0-9a-f]{8})\b/g).map((reference) => reference.toUpperCase()),
  };
}

/**
 * Jeton du seul dossier que ce message peut concerner, ou null. Un jeton cité désigne son dossier parmi ceux de
 * l'expéditeur ; sinon il en faut un seul. Dans les deux cas, tout ce que le message cite doit désigner ce dossier :
 * un dossier disparaît avec sa vente, l'unique dossier restant peut donc être celui d'une autre vente.
 */
export function chooseTokenlessReplyCase(
  found: TokenlessReplyCases,
  clues: CitedCaseClues,
): string | null {
  if (found.kind === "recorded") return found.inboundToken;
  const candidates = clues.tokens.length
    ? found.cases.filter((row) => clues.tokens.includes(row.inbound_token))
    : found.cases;
  const [only] = candidates;
  if (candidates.length !== 1 || !only.open) return null;
  const concordant =
    clues.tokens.every((token) => token === only.inbound_token) &&
    clues.references.every((reference) => reference === informationAgentCaseReference(only.id));
  return concordant ? only.inbound_token : null;
}
