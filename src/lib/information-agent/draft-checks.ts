import "server-only";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import type { Database, Json } from "@/integrations/supabase/types";
import { isAvailableInformationAgentStatus } from "@/lib/admin-information-agent-sale";
import { PublicApiError } from "@/lib/api-errors";
import { formatInformationAgentOriginDate } from "@/lib/information-agent-compliance";
import { normalizedEmail } from "@/lib/information-agent/email-address";
import { isUnverifiedSend } from "@/lib/information-agent/schemas";
import { isCourtRegistryDraft } from "@/lib/information-agent/court-registry-mission";
import {
  assertInformationAgentQuestionsAllowed,
  isInformationAgentQuestionAudience,
} from "@/lib/information-agent/recipient-questions";
import { isAskableQuestionSet, MAX_QUESTIONS_PER_REQUEST } from "@/lib/information-agent-questions";

/**
 * Contrôles d'un brouillon de l'agent d'information avant l'aperçu et l'envoi (vente relue, au
 * moins une question, vente déjà sollicitée) et mise en forme du texte (salutation, signature,
 * titre court de l'objet). Extraits de `information-agent.ts`, réexportés par lui.
 */

type MissionRow = Database["public"]["Tables"]["information_agent_missions"]["Row"];

function asObject(value: Json): Record<string, Json | undefined> {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

export const INFORMATION_AGENT_SALE_HIDDEN_MESSAGE =
  "Le site ne montre pas cette vente pour le moment : aucun email ne peut partir à son sujet. Vous pourrez renvoyer la demande si la vente réapparaît.";

/** Vente masquée du catalogue (`catalogue_quarantined`) : un refus qui peut se lever, donc la demande n'est pas annulée. */
export class InformationAgentSaleHiddenError extends PublicApiError {
  constructor() {
    super(INFORMATION_AGENT_SALE_HIDDEN_MESSAGE, 409);
    this.name = "InformationAgentSaleHiddenError";
  }
}

/**
 * Relit la vente à l'aperçu et à l'envoi : un brouillon préparé lundi pour une audience jeudi ne
 * doit pas partir vendredi en demandant de « confirmer la date de l'audience ». Bloque une vente
 * retirée, vendue ou supprimée, une date passée, une vente que le site ne montre pas
 * (`InformationAgentSaleHiddenError`), et une date ou une mise à prix qui ont changé depuis le
 * brouillon (`sale_snapshot`, absent des missions anciennes : pas de comparaison).
 */
export async function assertInformationAgentSaleCurrent(
  mission: Pick<MissionRow, "sale_id" | "sale_snapshot">,
): Promise<void> {
  if (!mission.sale_id) return;
  const { data, error } = await supabaseAdmin
    .from("auction_sales")
    .select("status,sale_date,starting_price_eur,catalogue_quarantined")
    .eq("id", mission.sale_id)
    .maybeSingle();
  if (error) throw error;
  if (!data || !isAvailableInformationAgentStatus(data.status ?? null)) {
    throw new PublicApiError(
      "La vente n’est plus disponible (retirée, vendue ou supprimée) : la demande n’a plus d’objet.",
      409,
    );
  }
  const saleTime = data.sale_date ? Date.parse(data.sale_date) : Number.NaN;
  if (Number.isFinite(saleTime) && saleTime + 24 * 60 * 60 * 1000 < Date.now()) {
    throw new PublicApiError(
      "La date annoncée de la vente est passée : la demande n’a plus d’objet.",
      409,
    );
  }
  if (data.catalogue_quarantined) throw new InformationAgentSaleHiddenError();
  const snapshot = asObject(mission.sale_snapshot);
  const sameDate = (left: unknown, right: unknown) =>
    (left ?? null) === (right ?? null) ||
    (typeof left === "string" &&
      typeof right === "string" &&
      Date.parse(left) === Date.parse(right));
  const changed = [
    "sale_date" in snapshot && !sameDate(snapshot.sale_date, data.sale_date) ? "la date" : null,
    "starting_price_eur" in snapshot &&
    Number(snapshot.starting_price_eur ?? Number.NaN) !==
      Number(data.starting_price_eur ?? Number.NaN) &&
    !(snapshot.starting_price_eur == null && data.starting_price_eur == null)
      ? "la mise à prix"
      : null,
  ].filter(Boolean);
  if (changed.length) {
    throw new PublicApiError(
      `La vente a changé depuis la préparation du brouillon (${changed.join(" et ")}) : régénérez le brouillon pour que le message reste exact.`,
      409,
    );
  }
}

export const INFORMATION_AGENT_NO_QUESTION_MESSAGE =
  "Le message ne contient aucune question : gardez au moins une ligne commençant par « - » (une question par ligne).";

/**
 * Le message demande des précisions : sans aucune question (bloc vidé à l'édition), il annoncerait
 * « les points suivants » suivis de rien. Une question est une ligne commençant par « - » ou « • ».
 */
export function assertInformationAgentHasQuestion(bodyText: string): void {
  if (!/^\s*[-•]\s+\S/m.test(bodyText)) {
    throw new PublicApiError(INFORMATION_AGENT_NO_QUESTION_MESSAGE, 400);
  }
}

export const INFORMATION_AGENT_OUTDATED_QUESTIONS_MESSAGE = `Ce brouillon pose plus de ${MAX_QUESTIONS_PER_REQUEST} questions, ou une question que l’agent ne pose plus : régénérez-le.`;

/**
 * Brouillon préparé avant la règle actuelle des questions : il est régénéré, jamais envoyé tel quel. Un envoi « à
 * vérifier » n'est pas un brouillon : l'email est peut-être parti, et seul son renvoi à l'identique, sous la même clé
 * d'idempotence, évite un second message.
 */
function hasOutdatedQuestions(mission: Pick<MissionRow, "question_keys" | "metadata">): boolean {
  return !isUnverifiedSend(mission) && !isAskableQuestionSet(mission.question_keys);
}

/**
 * Brouillon préparé sans tout ce que le contrôle des oppositions relit (`missionRecipient`) : l'identité lue dans l'annonce
 * et les noms de ses avocats. `null` est une réponse (l'annonce n'en donne pas), l'absence n'en est pas une. Un
 * envoi « à vérifier » n'est pas concerné (voir `hasOutdatedQuestions`).
 */
function hasOutdatedIdentity(mission: Pick<MissionRow, "metadata">): boolean {
  const identity = asObject(asObject(mission.metadata).contact_identity ?? null);
  return (
    !isUnverifiedSend(mission) &&
    (identity.listing === undefined || identity.lawyer_names === undefined)
  );
}

/** L'aperçu et l'envoi refuseraient ce brouillon à cause de son âge : il est à refaire, jamais à reprendre. */
export function isOutdatedDraft(mission: Pick<MissionRow, "question_keys" | "metadata">): boolean {
  return hasOutdatedQuestions(mission) || hasOutdatedIdentity(mission);
}

export function assertInformationAgentQuestionsUpToDate(
  mission: Pick<MissionRow, "question_keys" | "metadata">,
): void {
  if (hasOutdatedQuestions(mission)) {
    throw new PublicApiError(INFORMATION_AGENT_OUTDATED_QUESTIONS_MESSAGE, 409);
  }
}

export const INFORMATION_AGENT_OUTDATED_TEMPLATE_MESSAGE =
  "Ce brouillon date d’avant une mise à jour : régénérez-le.";

/**
 * Le brouillon correspond au type de son destinataire : texte écrit pour lui, questions admises. Un destinataire autre
 * que l'avocat reçoit un modèle propre, dont le brouillon enregistre la révision ; sans elle, son texte a été écrit pour
 * un autre type. Le greffe a son propre texte et sa propre question : rien à comparer. Un envoi « à vérifier » garde son
 * texte (voir `hasOutdatedQuestions`). Dans tous les cas, l'identité à contrôler est enregistrée (`hasOutdatedIdentity`).
 */
export function assertInformationAgentMissionRecipient(
  mission: Pick<MissionRow, "question_keys" | "metadata">,
): void {
  const metadata = asObject(mission.metadata);
  const audience = metadata.question_audience;
  if (isInformationAgentQuestionAudience(audience)) {
    if (hasOutdatedIdentity(mission)) {
      throw new PublicApiError(INFORMATION_AGENT_OUTDATED_TEMPLATE_MESSAGE, 409);
    }
    if (isCourtRegistryDraft(mission.metadata)) return;
    if (
      audience !== "lawyer" &&
      !metadata.recipient_template_revision &&
      !isUnverifiedSend(mission)
    ) {
      throw new PublicApiError(INFORMATION_AGENT_OUTDATED_TEMPLATE_MESSAGE, 409);
    }
  }
  assertInformationAgentQuestionsAllowed(audience, mission.question_keys);
}

export const INFORMATION_AGENT_UNVERIFIED_ADDRESS_MESSAGE =
  "Envoi à vérifier, l’email est peut-être parti : l’adresse ne peut pas changer. Attendez la confirmation du service d’envoi, ou faites trancher cet envoi (envoyé ou non envoyé).";

/** Une autre adresse ouvrirait un autre dossier, donc une autre clé d'idempotence : un second message pourrait partir. */
export function assertUnverifiedSendKeepsAddress(
  mission: Pick<MissionRow, "recipient_email" | "metadata">,
  recipientEmail: string,
): void {
  if (
    isUnverifiedSend(mission) &&
    normalizedEmail(recipientEmail) !== normalizedEmail(mission.recipient_email)
  ) {
    throw new PublicApiError(INFORMATION_AGENT_UNVERIFIED_ADDRESS_MESSAGE, 409);
  }
}

/**
 * A case for this sale and address that already left the draft stage: a new mission would only
 * attach to it as an inert « subscribed » row, and nothing would be sent.
 */
export async function assertNoSentCaseForRecipient(saleId: string, email: string): Promise<void> {
  const { data, error } = await supabaseAdmin
    .from("information_agent_cases")
    .select("status,sent_at,created_at")
    .eq("sale_id", saleId)
    .eq("normalized_recipient_email", normalizedEmail(email) ?? email)
    .in("status", ["sending", "sent", "replied", "review", "completed"])
    .limit(1);
  if (error) throw error;
  const sent = data?.[0];
  if (sent) {
    const on = formatInformationAgentOriginDate(sent.sent_at ?? sent.created_at);
    throw new PublicApiError(
      `Ce professionnel a déjà été sollicité pour cette vente${on ? ` le ${on}` : ""} : un nouveau brouillon n’enverrait rien. Rouvrez la demande existante dans la liste des missions.`,
      409,
    );
  }
}

/**
 * Textes repris de l'annonce dans l'objet et le corps (titre, titre court de l'objet, ville,
 * tribunal) : écartés de la garde anti-prospection, pour qu'un « local commercial avec partenaire »
 * dans le titre d'une annonce ne bloque pas l'envoi. Le reste du message reste contrôlé.
 */
export function saleSourceTexts(mission: Pick<MissionRow, "sale_snapshot">): string[] {
  const snapshot = asObject(mission.sale_snapshot);
  const text = (value: unknown) =>
    typeof value === "string" && value.trim() ? value.trim() : null;
  const title = text(snapshot.title);
  const city = text(snapshot.city);
  const subjectTitle = title
    ? shortenSubjectTitle(
        city && !title.toLowerCase().includes(city.toLowerCase()) ? `${title} à ${city}` : title,
      )
    : null;
  return [subjectTitle, title, city, text(snapshot.tribunal)].filter((value): value is string =>
    Boolean(value),
  );
}

/** Titre de l'objet, court : la date qui le suit doit rester visible sur un téléphone. */
export function shortenSubjectTitle(title: string): string {
  const normalized = title.replace(/\s+/g, " ").trim();
  if (normalized.length <= 45) return normalized;
  const prefix = normalized.slice(0, 44);
  const lastSpace = prefix.lastIndexOf(" ");
  return `${(lastSpace >= 25 ? prefix.slice(0, lastSpace) : prefix).trimEnd()}…`;
}

const TEAM_SIGNATURE = "L’équipe Immojudis";

/**
 * « L’équipe Immojudis » devient « Prénom Nom / Pour l’équipe Immojudis » quand une personne signe.
 * Le texte reste modifiable dans le brouillon ; sans nom configuré, rien ne change.
 */
export function withSignature(bodyText: string, signatureName: string | null | undefined): string {
  const name = signatureName?.replace(/\s+/g, " ").trim().slice(0, 80);
  if (!name || !bodyText.trimEnd().endsWith(TEAM_SIGNATURE)) return bodyText;
  const end = bodyText.trimEnd();
  return `${end.slice(0, end.length - TEAM_SIGNATURE.length)}${name}\nPour l’équipe Immojudis`;
}
