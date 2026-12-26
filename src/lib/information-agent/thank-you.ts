import "server-only";
import { buildThankYouParts } from "../../../emails/information-request-thank-you";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { isAvailableInformationAgentStatus } from "@/lib/admin-information-agent-sale";
import { PublicApiError } from "@/lib/api-errors";
import { chunks } from "@/lib/chunks";
import { ResendRejectedError } from "@/lib/email-alerts";
import { assertNoInformationAgentCommercialMention } from "@/lib/information-agent-commercial-guard";
import { informationAgentControllerIdentity } from "@/lib/information-agent-compliance";
import {
  buildInformationAgentOptOutUrl,
  informationAgentPortalSecret,
} from "@/lib/information-agent-signed-link";
import { assertInformationAgentAddressDeliverable } from "@/lib/information-agent/address-deliverability";
import { autopilotRunGate } from "@/lib/information-agent/autopilot-rules";
import { loadAutopilotSettings } from "@/lib/information-agent/autopilot-settings";
import {
  assertInformationAgentCanaryRecipient,
  informationAgentOutboundEnabled,
  resolveInformationAgentEmailConfig,
} from "@/lib/information-agent/config";
import { assertInformationAgentContactAllowed } from "@/lib/information-agent/contacts";
import { saleSourceTexts } from "@/lib/information-agent/draft-checks";
import { normalizedEmail } from "@/lib/information-agent/email-address";
import {
  missionRecipient,
  type InformationAgentMissionRecipient,
} from "@/lib/information-agent/mission-identity";
import { asObject, type MissionRow } from "@/lib/information-agent/mission-store";
import { buildThankYouMessage } from "@/lib/information-agent/thank-you-message";
import {
  announcedRequest,
  refuseThankYou,
  thankYouDay,
  threadMessageId,
  type ThankYouFacts,
} from "@/lib/information-agent/thank-you-policy";
import type { ThankYouRefusal } from "@/lib/information-agent/thank-you-state";
import {
  claimThankYou,
  loadThankYous,
  recordThankYouRefusal,
  settleThankYou,
  type ThankYouRow,
} from "@/lib/information-agent/thank-you-store";
import { informationAgentThankYouOpen } from "@/lib/information-agent/thank-you-switch";
import { parisDateKey } from "@/lib/paris-time";
import { sendTrackedEmail, type SendTrackedEmailInput } from "@/lib/send-tracked-email";

/**
 * Remerciement automatique à l'avocat qui a répondu : passage de la tâche planifiée du pilote, après le sien. Fermé par
 * défaut (`thank-you-switch.ts`) ; règles dans `thank-you-policy.ts` ; au plus un par dossier, garanti en base
 * (`thank-you-store.ts`). Ce n'est pas une demande : ni mission, ni message du dossier, ni ligne « pilote » au journal,
 * donc rien dans les délais, les plafonds, les statistiques du pilote ou la date de purge.
 *
 * Une issue inconnue (délai dépassé, coupure) laisse la ligne « en cours » : le message n'est jamais renvoyé.
 */

/** Réponses relues par passage : un week-end prolongé tient dans cette fenêtre. */
const REPLY_WINDOW_MS = 8 * 86_400_000;
const READ_LIMIT = 1000;

export type ThankYouSummary = { sent: number; refused: number; unknown: number };

type Deps = {
  now: () => Date;
  env: NodeJS.ProcessEnv;
  fetchImpl: typeof fetch;
  /** Aucun dossier n'est commencé après cette date (durée maximale de la route). */
  finishBy: Date;
};

/** `null` : interrupteur fermé, rien n'est lu. */
export async function runInformationAgentThankYous(
  overrides: Partial<Deps> = {},
): Promise<ThankYouSummary | null> {
  const deps: Deps = {
    now: () => new Date(),
    env: process.env,
    fetchImpl: fetch,
    finishBy: new Date(Date.now() + 60_000),
    ...overrides,
  };
  if (!informationAgentThankYouOpen(deps.env)) return null;
  const summary: ThankYouSummary = { sent: 0, refused: 0, unknown: 0 };
  if (!(await agentIsRunning(deps))) return summary;
  for (const caseId of await casesWithRecentReply(deps.now())) {
    if (deps.now() >= deps.finishBy) break;
    try {
      const outcome = await thankCase(caseId, deps);
      if (outcome) summary[outcome] += 1;
    } catch (error) {
      logFailure("case", error);
      summary.unknown += 1;
    }
  }
  return summary;
}

/** Production, envois de l'agent ouverts, pilote en mode réel, non arrêté, dans sa plage horaire. */
async function agentIsRunning({ env, now }: Deps): Promise<boolean> {
  if (env.VERCEL_ENV !== "production" || !informationAgentOutboundEnabled(env)) return false;
  const settings = await loadAutopilotSettings();
  return settings.mode === "live" && autopilotRunGate(settings, now()).ok;
}

/** Lignes d'une lecture ; une erreur ou un total supérieur aux lignes reçues n'est jamais pris pour une liste complète. */
function allRows<T>({
  data,
  error,
  count,
}: {
  data: T[] | null;
  error: unknown;
  count: number | null;
}): T[] {
  if (error) throw error;
  if (!data || count === null || count > data.length) throw new Error("Thank-you read truncated");
  return data;
}

/** Dossiers qui ont reçu un message récemment et dont la demande annonçait le remerciement. */
async function casesWithRecentReply(now: Date): Promise<string[]> {
  const replies = allRows(
    await supabaseAdmin
      .from("information_agent_messages")
      .select("case_id", { count: "exact" })
      .eq("direction", "inbound")
      .gte("received_at", new Date(now.getTime() - REPLY_WINDOW_MS).toISOString())
      .order("received_at", { ascending: true })
      .limit(READ_LIMIT),
  );
  const caseIds = [...new Set(replies.flatMap((row) => row.case_id ?? []))];
  const announced = new Set<string>();
  for (const ids of chunks(caseIds)) {
    const requests = allRows(
      await supabaseAdmin
        .from("information_agent_messages")
        .select(
          "id,case_id,direction,message_kind,subject,body_text,received_at,sent_at,metadata",
          {
            count: "exact",
          },
        )
        .in("case_id", ids)
        .eq("message_kind", "initial")
        .limit(READ_LIMIT),
    );
    for (const request of requests) {
      if (request.case_id && announcedRequest([request])) announced.add(request.case_id);
    }
  }
  return caseIds.filter((id) => announced.has(id));
}

type ThankYouCase = {
  facts: ThankYouFacts & {
    recipient: (InformationAgentMissionRecipient & { recipientKind: string; email: string }) | null;
  };
  mission: MissionRow;
  replyToken: string;
  previous: ThankYouRow | null;
};

async function loadThankYouCase(caseId: string): Promise<ThankYouCase> {
  const { data: informationCase, error: caseError } = await supabaseAdmin
    .from("information_agent_cases")
    .select("id,sale_id,status,metadata,inbound_token,normalized_recipient_email")
    .eq("id", caseId)
    .single();
  if (caseError) throw caseError;
  const [messages, candidates, extractions, assets, sale, previous] = await Promise.all([
    supabaseAdmin
      .from("information_agent_messages")
      .select(
        "id,mission_id,direction,message_kind,subject,body_text,received_at,sent_at,metadata",
        { count: "exact" },
      )
      .eq("case_id", caseId)
      .limit(READ_LIMIT)
      .then(allRows),
    supabaseAdmin
      .from("information_agent_fact_candidates")
      .select("status", { count: "exact" })
      .eq("case_id", caseId)
      .limit(READ_LIMIT)
      .then(allRows),
    supabaseAdmin
      .from("information_agent_evidence_extractions")
      .select("asset_id,message_id,status,attempts,locked_at,metadata", { count: "exact" })
      .eq("case_id", caseId)
      .limit(READ_LIMIT)
      .then(allRows),
    supabaseAdmin
      .from("information_agent_evidence_assets")
      .select("id,metadata", { count: "exact" })
      .eq("case_id", caseId)
      .limit(READ_LIMIT)
      .then(allRows),
    supabaseAdmin
      .from("auction_sales")
      .select("status,sale_date")
      .eq("id", informationCase.sale_id)
      .maybeSingle(),
    loadThankYous([caseId]),
  ]);
  if (sale.error) throw sale.error;
  const { data: mission, error: missionError } = await supabaseAdmin
    .from("information_agent_missions")
    .select("*")
    .eq("id", announcedMissionId(messages))
    .single();
  if (missionError) throw missionError;
  const email = normalizedEmail(mission.recipient_email);
  const sameRecipient =
    email !== null && email === normalizedEmail(informationCase.normalized_recipient_email);
  const attachments = new Set(
    assets
      .filter((asset) => asObject(asset.metadata).evidence_kind !== "email_body")
      .map((asset) => asset.id),
  );
  const draftSaleDate = asObject(mission.sale_snapshot).sale_date;
  return {
    facts: {
      informationCase,
      recipient: sameRecipient
        ? {
            ...missionRecipient(mission, mission.recipient_name, email),
            recipientKind: mission.recipient_kind,
            email,
          }
        : null,
      messages,
      factStatuses: candidates.map((candidate) => candidate.status),
      analyses: extractions.map((row) => ({
        messageId: row.message_id,
        status: row.status,
        attempts: row.attempts,
        lockedAt: row.locked_at,
        complete: asObject(asObject(row.metadata).reading ?? null).complete,
        isBody: !attachments.has(row.asset_id),
      })),
      sale: {
        available: isAvailableInformationAgentStatus(sale.data?.status ?? null),
        saleDate: sale.data?.sale_date ?? null,
        draftSaleDate: typeof draftSaleDate === "string" ? draftSaleDate : null,
      },
    },
    mission,
    replyToken: informationCase.inbound_token,
    previous: previous[0] ?? null,
  };
}

function announcedMissionId(
  messages: Array<ThankYouFacts["messages"][number] & { mission_id: string }>,
) {
  const request = announcedRequest(messages);
  const missionId = messages.find((message) => message.id === request?.id)?.mission_id;
  if (!missionId) throw new Error("Thank-you request not found");
  return missionId;
}

type Prepared =
  | { refusal: ThankYouRefusal }
  | { refusal: null; bodyText: string; email: SendTrackedEmailInput["message"]; apiKey: string };

/** Tous les contrôles, l'opposition en dernier : rien ne s'intercale entre elle et l'appel qui suit. */
async function prepareThankYou(
  { facts, mission, replyToken }: ThankYouCase,
  { env, now }: Deps,
): Promise<Prepared> {
  const instant = now();
  const refusal = refuseThankYou(facts, { now: instant, today: parisDateKey(instant) }, env);
  if (refusal) return { refusal };
  const request = announcedRequest(facts.messages);
  const message = buildThankYouMessage({
    requestSubject: request?.subject,
    requestSentAt: request?.sent_at,
    recipientName: mission.recipient_name,
    saleSnapshot: mission.sale_snapshot,
  });
  const controller = informationAgentControllerIdentity(env);
  const secret = informationAgentPortalSecret(env);
  const inReplyTo = threadMessageId(facts.messages);
  if (!message || !controller || !secret || !inReplyTo || !facts.recipient) {
    return { refusal: "data_missing" };
  }
  const { email, keys } = facts.recipient;
  const config = resolveInformationAgentEmailConfig(env);
  const optOutUrl = buildInformationAgentOptOutUrl({ appUrl: config.appUrl, email, secret });
  const { html, text } = buildThankYouParts({
    message,
    footer: {
      controllerName: controller.name,
      controllerAddress: controller.address,
      contactEmail: controller.contactEmail,
      privacyUrl: new URL("/privacy", config.appUrl).toString(),
      optOutUrl,
    },
  });
  if (
    await isRefused(() =>
      assertNoInformationAgentCommercialMention(`${message.subject}\n${html}\n${text}`, {
        appOrigin: config.appUrl,
        ignore: saleSourceTexts(mission),
      }),
    )
  ) {
    return { refusal: "commercial_wording" };
  }
  if (
    await isRefused(async () => {
      assertInformationAgentCanaryRecipient(email, env);
      await assertInformationAgentAddressDeliverable(email);
    })
  ) {
    return { refusal: "address_refused" };
  }
  if (
    await isRefused(() =>
      assertInformationAgentContactAllowed({ saleId: mission.sale_id, email, ...keys }),
    )
  ) {
    return { refusal: "contact_opposed" };
  }
  return {
    refusal: null,
    bodyText: message.bodyText,
    apiKey: config.apiKey,
    email: {
      from: config.from,
      to: email,
      replyTo: `enquete+${replyToken}@${config.inboundDomain}`,
      subject: message.subject,
      text,
      html,
      unsubscribeUrl: optOutUrl,
      oneClickUnsubscribe: true,
      inReplyTo,
    },
  };
}

/** Un contrôle qui refuse lève une `PublicApiError` ; toute autre erreur est une panne, propagée. */
async function isRefused(check: () => void | Promise<void>): Promise<boolean> {
  try {
    await check();
    return false;
  } catch (error) {
    if (error instanceof PublicApiError) return true;
    throw error;
  }
}

async function thankCase(caseId: string, deps: Deps): Promise<keyof ThankYouSummary | null> {
  const loaded = await loadThankYouCase(caseId);
  const exists = loaded.previous !== null;
  if (loaded.previous && loaded.previous.status !== "skipped") return null;
  const day = thankYouDay(loaded.facts.messages);
  const today = parisDateKey(deps.now());
  if (!day || today < day) return null;
  if (today > day) {
    // Jour passé : jamais d'envoi plus tard. Un motif déjà inscrit ce jour-là reste.
    if (!exists) await recordThankYouRefusal(caseId, false, "slot_missed");
    return null;
  }
  const refuse = async (reason: ThankYouRefusal) => {
    if (loaded.previous?.reason !== reason) await recordThankYouRefusal(caseId, exists, reason);
    return "refused" as const;
  };
  let first: Prepared;
  try {
    first = await prepareThankYou(loaded, deps);
  } catch (error) {
    logFailure("prepare", error);
    return refuse("check_failed");
  }
  if (first.refusal) return refuse(first.refusal);
  const claimed = await claimThankYou(caseId, exists, {
    subject: first.email.subject,
    bodyText: first.bodyText,
  });
  return claimed ? sendClaimed(caseId, deps) : null;
}

/** Le dossier est réservé : tout est relu (une réponse ou une opposition a pu arriver), puis un seul appel. */
async function sendClaimed(caseId: string, deps: Deps): Promise<keyof ThankYouSummary> {
  const fail = async (reason: ThankYouRefusal) => {
    await settleThankYou(caseId, { status: "failed", reason });
    return "refused" as const;
  };
  let prepared: Prepared;
  try {
    if (!(await agentIsRunning(deps))) return await fail("agent_stopped");
    prepared = await prepareThankYou(await loadThankYouCase(caseId), deps);
  } catch (error) {
    logFailure("recheck", error);
    return fail("check_failed");
  }
  if (prepared.refusal) return fail(prepared.refusal);
  let delivery: { id: string | null };
  try {
    delivery = await sendTrackedEmail({
      apiKey: prepared.apiKey,
      idempotencyKey: `immojudis-information-agent-thank-you-${caseId}`,
      fetchImpl: deps.fetchImpl,
      category: "agent",
      templateKey: "agent_thank_you",
      message: prepared.email,
    });
  } catch (error) {
    logFailure("send", error);
    return error instanceof ResendRejectedError ? fail("send_rejected") : "unknown";
  }
  await settleThankYou(caseId, {
    status: "sent",
    provider_message_id: delivery.id,
    sent_at: deps.now().toISOString(),
  });
  return "sent";
}

/** Étape et nature de l'erreur seulement : ni adresse, ni nom, ni texte du message. */
function logFailure(stage: string, error: unknown): void {
  const code = (error as { code?: unknown } | null)?.code;
  console.error(
    JSON.stringify({
      scope: "information_agent.thank_you",
      stage,
      errorName: error instanceof Error ? error.name : "Error",
      ...(typeof code === "string" ? { code } : {}),
    }),
  );
}
