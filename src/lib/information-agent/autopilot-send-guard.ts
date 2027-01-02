import "server-only";
import { PublicApiError } from "@/lib/api-errors";
import {
  informationAgentAddressHygieneIssue,
  isConsumerMailAddress,
} from "@/lib/information-agent/address-hygiene";
import { informationAgentAddressCheckEnabled } from "@/lib/information-agent/address-deliverability";
import { loadAdminInformationAgentSale } from "@/lib/admin-information-agent-sale";
import { courtRegistrySaleRefusal } from "@/lib/information-agent/autopilot-court-registry";
import {
  loadAutopilotHistoryFacts,
  loadAutopilotRegistryFacts,
  loadAutopilotSaleContactFacts,
} from "@/lib/information-agent/autopilot-facts";
import {
  autopilotEstablishedRecipientType,
  autopilotIdentityComplete,
  autopilotNamedProfessional,
  autopilotRecipientRefusal,
  evaluateAutopilotSendTime,
} from "@/lib/information-agent/autopilot-rules";
import { isInformationAgentSearchedSourceKind } from "@/lib/information-agent/contact-resolution";
import { INFORMATION_AGENT_COURT_REGISTRY_FALLBACK } from "@/lib/information-agent/court-registry-fallback";
import { recipientAddressExclusionKey } from "@/lib/information-agent/opposition-keys";
import type { InformationAgentQuestionAudience } from "@/lib/information-agent/recipient-questions";
import {
  loadAutopilotSettings,
  loadExcludedIdentityKeys,
} from "@/lib/information-agent/autopilot-settings";

/**
 * Refus du pilote au moment de l'envoi : une règle revérifiée ne tient plus, ou le pilote n'est plus en mode réel
 * (`not_live`, levé ici ou par le filet SQL de la garde des missions). Une décision, jamais une erreur d'API :
 * l'exécuteur la journalise à part et ne la compte pas parmi les erreurs consécutives du fournisseur.
 */
export class AutopilotSendRefusedError extends PublicApiError {
  /** Code du motif (`not_live`, `identity_excluded`, `reply_pause`…). */
  readonly refusal: string;

  constructor(refusal: string, options: { cause?: unknown } = {}) {
    super(`Envoi automatique refusé (${refusal}) : validation manuelle requise.`, 409, options);
    this.name = "AutopilotSendRefusedError";
    this.refusal = refusal;
  }
}

/** Destinataire d'un message, avec la VRAIE origine résolue de son adresse (`resolveInformationAgentAddressOrigin`). */
export type AutopilotRecipient = {
  saleId: string;
  email: string;
  identityKeys: readonly string[];
  recipientKind: string;
  /**
   * `metadata.question_audience` de la mission et ce que `missionRecipient()` sait du destinataire. Le remerciement,
   * réservé à l'avocat, ne les donne pas : tout autre destinataire, et toute messagerie grand public, est alors refusé.
   */
  questionAudience?: unknown;
  roleAudience?: InformationAgentQuestionAudience | null;
  serviceContact?: boolean;
  namedInContactField?: boolean;
  firmDomain?: string | null;
  /** `court_registry_fallback` : la mission est une demande au greffe. */
  recipientOrigin?: typeof INFORMATION_AGENT_COURT_REGISTRY_FALLBACK | null;
  addressOriginKind: string | null;
};

/**
 * Faits du destinataire relus en base, communs à l'envoi du pilote et au remerciement. L'appelant choisit la lecture du
 * registre : la première collecte de l'adresse ne sert qu'à l'article 14, donc aux demandes.
 */
async function loadRecipientFacts<
  Registry extends Awaited<ReturnType<typeof loadAutopilotSaleContactFacts>>,
>(
  { saleId, email, identityKeys, addressOriginKind, ...recipient }: AutopilotRecipient,
  loadRegistry: (email: string, saleId: string) => Promise<Registry>,
) {
  const normalized = email.trim().toLowerCase();
  const [registry, excluded] = await Promise.all([
    loadRegistry(normalized, saleId),
    loadExcludedIdentityKeys([...identityKeys, recipientAddressExclusionKey(normalized)]),
  ]);
  const recipientType = autopilotEstablishedRecipientType(recipient);
  const expectedOrigin =
    recipient.recipientOrigin ??
    (isInformationAgentSearchedSourceKind(addressOriginKind) ? addressOriginKind : "sale_listing");
  const otherOrigin = registry.originKinds.some((kind) => kind !== expectedOrigin);
  const check = informationAgentAddressCheckEnabled();
  const facts = {
    sourceKind: otherOrigin ? "multiple_origins" : addressOriginKind,
    recipientType,
    identityComplete: autopilotIdentityComplete({
      recipientType,
      identityKeys,
      serviceContact: recipient.serviceContact ?? false,
      firmDomain: recipient.firmDomain ?? null,
    }),
    addressHygieneIssue: check ? informationAgentAddressHygieneIssue(normalized) : null,
    consumerDomain: isConsumerMailAddress(normalized),
    namedProfessional: autopilotNamedProfessional({
      recipientType,
      identityKeys,
      namedInContactField: recipient.namedInContactField ?? false,
    }),
    licitorDecoded: registry.licitorDecoded,
    addressObservedAt: registry.observedAt,
    identityExcluded: excluded.size > 0,
  };
  return { facts, registry };
}

/**
 * Le pilote pourrait-il écrire à ce destinataire, rythme des demandes mis à part (`autopilotRecipientRefusal`) ? Une
 * lecture impossible est propagée.
 */
export async function isAutopilotRecipient(
  recipient: AutopilotRecipient,
  now: Date,
): Promise<boolean> {
  const [settings, { facts }] = await Promise.all([
    loadAutopilotSettings(),
    loadRecipientFacts(recipient, loadAutopilotSaleContactFacts),
  ]);
  return autopilotRecipientRefusal(facts, settings, now) === null;
}

/**
 * Revérification des règles du pilote JUSTE AVANT l'envoi (déclencheur `autopilot` seulement) : l'état a pu changer
 * entre la sélection et l'envoi (origine de l'adresse, identité exclue, réponse reçue, pilote coupé…).
 *
 * Sont imposés : pilote en mode réel, aucune autre origine que l'annonce, que la recherche de l'agent pour un avocat
 * (selon le réglage), ou que le référentiel pour un greffe (la VRAIE origine résolue, et aucune autre
 * enregistrée pour cette adresse et cette vente), destinataire d'un type encore
 * ouvert, messagerie grand public d'un professionnel nommé seulement, aucune identité exclue, pauses après une réponse
 * et après deux silences, article 14, adresses Licitor décodées sous réserve du réglage, date de relevé présente et récente ; pour un
 * greffe, aucun professionnel connu pour la vente. Une origine absente est un refus.
 */
export async function assertAutopilotSendAllowed({
  now = new Date(),
  ...recipient
}: AutopilotRecipient & { now?: Date }): Promise<void> {
  const refuse = (code: string): never => {
    throw new AutopilotSendRefusedError(code);
  };
  const settings = await loadAutopilotSettings();
  if (settings.mode !== "live") refuse("not_live");
  const [{ facts, registry }, history] = await Promise.all([
    loadRecipientFacts(recipient, loadAutopilotRegistryFacts),
    loadAutopilotHistoryFacts(
      recipient.email.trim().toLowerCase(),
      { identityKeys: recipient.identityKeys, firmDomain: recipient.firmDomain ?? null },
      now,
    ),
  ]);
  const verdict = evaluateAutopilotSendTime(
    { ...facts, contactFirstRecordedAt: registry.firstRecordedAt, ...history },
    settings,
    now,
  );
  if (!verdict.ok) refuse(verdict.code);
  if (recipient.recipientOrigin) {
    const sale = await loadAdminInformationAgentSale({
      auth: { isAdmin: true },
      saleId: recipient.saleId,
    });
    const code = await courtRegistrySaleRefusal(sale);
    if (code) refuse(code);
  }
}
