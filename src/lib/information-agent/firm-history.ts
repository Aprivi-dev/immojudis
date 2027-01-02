/**
 * Demandes qui comptent pour le rythme d'un cabinet, en plus de celles à la même adresse ou à la même personne. MODULE PUR
 * et SEULE définition, pour le délai de 30 jours (`recipient-cooldown.ts`) et les pauses du pilote (`autopilot-facts.ts`).
 * Deux destinataires d'un même domaine partagent leur rythme dès que l'un des deux n'est connu que par ce domaine :
 *
 * - destinataire connu par son seul domaine (`firmRhythmDomain`) : toute demande à une adresse de ce domaine ;
 * - autre destinataire : les demandes dont la seule clé est celle du domaine de son adresse.
 */
import {
  informationAgentStructureKeys,
  ownMailDomainOf,
} from "@/lib/information-agent/contact-structure";
import { escapeLikePattern } from "@/lib/like-pattern";

/**
 * Dernière réponse à chaque demande, par dossier (`caseId`), que le dossier ou sa mission la porte. Une absence
 * automatique, un rebond ou un message non rattaché n'écrit jamais `replied_at`.
 */
export function lastReplyByCase(
  rows: ReadonlyArray<{ caseId: string; replied_at: string | null }>,
): Map<string, number> {
  const replies = new Map<string, number>();
  for (const { caseId, replied_at } of rows) {
    const time = Date.parse(replied_at ?? "");
    if (Number.isFinite(time)) replies.set(caseId, Math.max(time, replies.get(caseId) ?? time));
  }
  return replies;
}

/** Destinataire : son adresse, les clés qu'il porte et `firmDomain` (`recipientOppositionKeys`). */
type FirmRecipient = {
  email: string;
  identityKeys: readonly string[];
  firmDomain: string | null;
};

/** Domaine qui est tout ce qu'on sait du destinataire : `firmDomain`, ou celui de sa seule clé portée. */
export function firmRhythmDomain({
  email,
  identityKeys,
  firmDomain,
}: FirmRecipient): string | null {
  if (firmDomain) return firmDomain;
  const domain = ownMailDomainOf(email);
  const [domainKey] = informationAgentStructureKeys({ email });
  return domain && identityKeys.length === 1 && identityKeys[0] === domainKey ? domain : null;
}

/** Motif `like` des adresses de ce domaine exact. */
export function domainAddressPattern(domain: string): string {
  return `%@${escapeLikePattern(domain)}`;
}

/** Filtres communs des requêtes sur `information_agent_missions`. */
type MissionFilters<Query> = {
  ilike(column: "recipient_email", pattern: string): Query;
  contains(column: "recipient_identity_keys", keys: string[]): Query;
  containedBy(column: "recipient_identity_keys", keys: string[]): Query;
};

/** Restreint la requête aux demandes du cabinet ; `null` si l'adresse n'a pas de domaine propre. */
export function firmMissions<Query extends MissionFilters<Query>>(
  query: Query,
  recipient: FirmRecipient,
): Query | null {
  const domain = firmRhythmDomain(recipient);
  if (domain) return query.ilike("recipient_email", domainAddressPattern(domain));
  const keys = informationAgentStructureKeys({ email: recipient.email });
  if (!keys.length) return null;
  return query
    .contains("recipient_identity_keys", keys)
    .containedBy("recipient_identity_keys", keys);
}
