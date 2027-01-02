import "server-only";
import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import type { Database } from "@/integrations/supabase/types";
import { safeExternalHttpUrl } from "@/lib/external-url";
import {
  CONTRIBUTION_FIELD_MESSAGES,
  CONTRIBUTION_LIMITS,
  contributionBodyText,
  type ContributionFieldName,
} from "@/lib/information-agent-contribution-rules";
import { ConfigurationError, PublicApiError, RateLimitError } from "@/lib/api-errors";
import {
  INFORMATION_AGENT_QUESTIONS,
  informationAgentQuestionText,
  type InformationAgentQuestionKey,
} from "@/lib/information-agent-questions";
import {
  informationAgentOptOutPath,
  normalizeSignedLinkEmail,
  requireInformationAgentPortalSecret,
} from "@/lib/information-agent-signed-link";
import { recordReplyPause } from "@/lib/information-agent/reply-pause";
import { questionFirstLayout } from "@/lib/information-agent/question-first-message";
import { quickQuestionKeys } from "@/lib/information-agent-quick-answers";
import { informationAgentCaseReference } from "@/lib/information-agent/case-reference";
import { missionSaleReference } from "@/lib/information-agent/mission-identity";
import { errorCode } from "@/lib/log-error-code";
import { enforceUserRateLimit } from "@/lib/rate-limit";
import { resolveSiteOrigin } from "@/lib/site-url";
import { publicLegalPublisher } from "@/lib/legal-documents";
import { detectInformationAgentContactOptOut } from "@/lib/information-agent-inbound/reply-intent";
import {
  extractInformationAgentFacts,
  extractQuickAnswerFacts,
} from "@/lib/information-agent-inbound/fact-extraction";
import { persistFactCandidates } from "@/lib/information-agent-inbound/attachments";
import { recordInformationAgentContactOpposition } from "@/lib/information-agent/contacts";
import {
  createInformationAgentContributionToken,
  verifyInformationAgentContributionToken,
} from "./information-agent-contribution-token";

const BUCKET = "information-agent-evidence";
const MEGABYTE = 1024 * 1024;
/** Limites d'un dépôt, transmises à la page par `informationAgentContributionPage`. */
export const MAX_FILE_BYTES = 20 * MEGABYTE;
export const MAX_SUBMISSION_BYTES = 40 * MEGABYTE;
export const MAX_FILES = 10;
const UPLOAD_TICKET_LIFETIME_MS = 2 * 60 * 60 * 1000;
const PORTAL_UPLOAD_RESERVATION_BYTES = 40 * MEGABYTE;
const PORTAL_UPLOAD_QUOTA_FILES = 12;
const PORTAL_UPLOAD_QUOTA_BYTES = PORTAL_UPLOAD_RESERVATION_BYTES * PORTAL_UPLOAD_QUOTA_FILES;
const ALLOWED_MIME_TYPES = new Set([
  "application/pdf",
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/heic",
  "image/heif",
  "text/plain",
]);

type Mission = Database["public"]["Tables"]["information_agent_missions"]["Row"];
type InformationCase = Database["public"]["Tables"]["information_agent_cases"]["Row"];

type PortalUploadQuotaRpcError = {
  code?: string;
  message?: string;
};

export type ContributionSession = {
  mission: Mission;
  informationCase: InformationCase;
};

/** Refus du dépôt, montré tel quel sur la page (`{ error, field }`). */
export class InformationAgentContributionError extends PublicApiError {
  constructor(
    message: string,
    status: number,
    /** Champ du formulaire en cause : le navigateur le met en évidence. */
    public readonly field?: ContributionFieldName,
  ) {
    super(message, status);
    this.name = "InformationAgentContributionError";
  }
}

export const prepareContributionUploadSchema = z.object({
  token: z.string().regex(/^[a-f0-9]{64}$/),
  filename: z.string().trim().min(1).max(CONTRIBUTION_LIMITS.fileNameMax),
  mimeType: z.string().trim().max(100),
  size: z.number().int().min(1).max(MAX_FILE_BYTES),
});

const submittedFileSchema = z.object({
  path: z.string().min(1).max(500),
  filename: z.string().trim().min(1).max(CONTRIBUTION_LIMITS.fileNameMax),
  mimeType: z.string().trim().max(100),
  size: z.number().int().min(1).max(MAX_FILE_BYTES),
  ticket: z.string().regex(/^\d{13}\.[a-f0-9]{64}$/),
});

export const submitContributionSchema = z.object({
  token: z.string().regex(/^[a-f0-9]{64}$/),
  submissionId: z.string().guid(),
  senderName: z
    .string()
    .trim()
    .min(CONTRIBUTION_LIMITS.senderNameMin)
    .max(CONTRIBUTION_LIMITS.senderNameMax),
  senderEmail: z.string().trim().email().max(CONTRIBUTION_LIMITS.senderEmailMax),
  note: z.string().trim().max(CONTRIBUTION_LIMITS.noteMax).default(""),
  externalLinks: z
    .array(z.string().trim().max(CONTRIBUTION_LIMITS.linkMax))
    .max(CONTRIBUTION_LIMITS.linksMax)
    .default([]),
  authorizedToTransmit: z.literal(true),
  files: z.array(submittedFileSchema).max(MAX_FILES).default([]),
});

export type SubmitContributionInput = z.output<typeof submitContributionSchema>;

export function informationAgentContributionUrl(
  mission: Pick<
    Mission,
    "id" | "created_at" | "case_id" | "recipient_email" | "contribution_token_version"
  >,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const origin = resolveSiteOrigin(env);
  const secret = requireInformationAgentPortalSecret(env);
  if (!origin) throw new ConfigurationError("Site origin missing for the contribution link.");
  if (new URL(origin).protocol !== "https:") {
    throw new ConfigurationError("The contribution link requires an HTTPS site origin.");
  }
  if (!mission.case_id) {
    throw new InformationAgentContributionError(
      "Cette enquête n'est pas encore rattachée à un dossier.",
      409,
    );
  }
  const token = createInformationAgentContributionToken(
    mission.id,
    mission.created_at,
    mission.case_id,
    mission.recipient_email,
    mission.contribution_token_version,
    secret,
  );
  if (
    !verifyInformationAgentContributionToken({
      missionId: mission.id,
      createdAt: mission.created_at,
      caseId: mission.case_id,
      recipientEmail: mission.recipient_email,
      contributionTokenVersion: mission.contribution_token_version,
      token,
      secret,
    })
  ) {
    throw new InformationAgentContributionError(
      "Ce brouillon est trop ancien ; créez une nouvelle demande.",
      410,
    );
  }
  // The fragment is not sent to the server in the initial HTTP request.
  return `${origin}/contribuer/${mission.id}#${token}`;
}

export async function loadInformationAgentContribution(
  missionId: string,
  token: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<ContributionSession> {
  if (!z.string().guid().safeParse(missionId).success || !/^[a-f0-9]{64}$/.test(token)) {
    throw new InformationAgentContributionError("Lien de dépôt invalide.", 404);
  }
  const secret = requireInformationAgentPortalSecret(env);
  const { data: mission, error: missionError } = await supabaseAdmin
    .from("information_agent_missions")
    .select("*")
    .eq("id", missionId)
    .maybeSingle();
  if (missionError) throw missionError;
  if (
    !mission ||
    !mission.case_id ||
    !verifyInformationAgentContributionToken({
      missionId: mission.id,
      createdAt: mission.created_at,
      caseId: mission.case_id,
      recipientEmail: mission.recipient_email,
      contributionTokenVersion: mission.contribution_token_version,
      token,
      secret,
    })
  ) {
    throw new InformationAgentContributionError("Lien de dépôt invalide ou expiré.", 404);
  }
  if (!["sending", "sent", "replied"].includes(mission.status)) {
    throw new InformationAgentContributionError("Ce dossier n'accepte plus de dépôt.", 410);
  }
  const { data: informationCase, error: caseError } = await supabaseAdmin
    .from("information_agent_cases")
    .select("*")
    .eq("id", mission.case_id)
    .maybeSingle();
  if (caseError) throw caseError;
  if (
    !informationCase ||
    !["sending", "sent", "replied", "review"].includes(informationCase.status)
  ) {
    throw new InformationAgentContributionError("Ce dossier n'accepte plus de dépôt.", 410);
  }
  if (
    informationCase.normalized_recipient_email !== normalizeSignedLinkEmail(mission.recipient_email)
  ) {
    throw new InformationAgentContributionError("Lien de dépôt invalide.", 404);
  }
  if (informationCase.initiator_mission_id && informationCase.initiator_mission_id !== mission.id) {
    throw new InformationAgentContributionError("Lien de dépôt invalide.", 404);
  }
  return { mission, informationCase };
}

/**
 * Ce que la page de dépôt reçoit : la vente et la référence de suivi citées dans l'email, les questions posées
 * (celles enregistrées avec la mission), les limites du dépôt et le lien signé d'opposition du destinataire de
 * cette mission (celui du pied de l'email), que la page garde en mémoire.
 */
export async function informationAgentContributionPage(
  { mission, informationCase }: ContributionSession,
  env: NodeJS.ProcessEnv = process.env,
) {
  const questionFirst = questionFirstLayout(mission) !== null;
  return {
    caseReference: informationAgentCaseReference(informationCase.id),
    saleReference: missionSaleReference(mission) ?? informationCase.subject,
    questions: mission.question_keys
      .filter((key): key is InformationAgentQuestionKey =>
        Object.hasOwn(INFORMATION_AGENT_QUESTIONS, key),
      )
      .map((key) => informationAgentQuestionText(key)),
    // Demande « question en tête » : formulaire à choix fermés, avec l'origine de l'adresse écrite dans l'email.
    quickQuestions: questionFirst ? quickQuestionKeys(mission.question_keys) : [],
    addressOrigin: questionFirst ? await sentAddressOrigin(informationCase.id) : null,
    maxFiles: MAX_FILES,
    maxFileBytes: MAX_FILE_BYTES,
    maxSubmissionBytes: MAX_SUBMISSION_BYTES,
    maxPortalBytes: PORTAL_UPLOAD_QUOTA_BYTES,
    maxPortalFiles: PORTAL_UPLOAD_QUOTA_FILES,
    optOutPath: informationAgentOptOutPath(mission.recipient_email, env),
  };
}

/** Phrase d'origine de l'adresse, telle que l'email envoyé l'a donnée. Illisible : le formulaire s'ouvre sans elle. */
async function sentAddressOrigin(caseId: string): Promise<string | null> {
  const { data, error } = await supabaseAdmin
    .from("information_agent_messages")
    .select("origin:metadata->>address_origin_text")
    .eq("case_id", caseId)
    .eq("direction", "outbound")
    .not("metadata->>address_origin_text", "is", null)
    .order("created_at", { ascending: true })
    .limit(1);
  if (error) {
    console.error(
      JSON.stringify({
        scope: "information_agent.contribution",
        code: "address_origin_unreadable",
        error: errorCode(error),
      }),
    );
  }
  return data?.[0]?.origin ?? null;
}

export async function prepareInformationAgentContributionUpload({
  missionId,
  input,
  env = process.env,
}: {
  missionId: string;
  input: z.output<typeof prepareContributionUploadSchema>;
  env?: NodeJS.ProcessEnv;
}) {
  const { informationCase } = await loadInformationAgentContribution(missionId, input.token, env);
  if (!ALLOWED_MIME_TYPES.has(input.mimeType)) {
    throw new InformationAgentContributionError("Format de fichier non pris en charge.", 400);
  }
  await enforceContributionRateLimit(informationCase, "prepare", 16, 24 * 60 * 60);
  await releaseExpiredInformationAgentPortalUploads(informationCase.id);
  const safeName = storageFilename(input.filename);
  const path = `${informationCase.id}/portal/${randomUUID()}/${safeName}`;
  const uploadExpiresAt = new Date(Date.now() + UPLOAD_TICKET_LIFETIME_MS).toISOString();
  // Generate the private ticket first. If Storage is unavailable, no durable
  // quota slot is consumed; callers only receive the token after reservation.
  const { data, error } = await supabaseAdmin.storage.from(BUCKET).createSignedUploadUrl(path);
  if (error || !data?.token) throw error ?? new Error("Signed upload URL missing from storage");
  const { data: quotaRows, error: quotaError } = await supabaseAdmin.rpc(
    "reserve_information_agent_portal_upload",
    {
      p_case_id: informationCase.id,
      p_storage_path: path,
      p_size_bytes: input.size,
      p_expires_at: uploadExpiresAt,
    },
  );
  if (quotaError) throwPortalUploadQuotaError(quotaError);
  const quota = quotaRows?.[0];
  if (!quota) throw new Error("Portal upload reservation returned no row");
  return {
    bucket: BUCKET,
    path,
    token: data.token,
    expiresAt: uploadExpiresAt,
    remainingBytes: quota.remaining_bytes,
    remainingFiles: quota.remaining_files,
    ticket: createUploadTicket(
      informationCase.id,
      path,
      input.filename,
      input.size,
      input.mimeType,
      env,
    ),
  };
}

/** Marge après l'expiration d'un lien signé : un envoi commencé juste avant a le temps de finir. */
const RELEASE_GRACE_MS = 15 * 60 * 1000;

/**
 * Rend au dossier la capacité des réservations jamais validées (onglet fermé, envoi abandonné,
 * nouvel essai après une erreur). Une réservation expirée reste comptée tant que son objet peut
 * exister : l'objet orphelin est d'abord supprimé du stockage, la réservation n'est libérée
 * qu'ensuite. Sans cela, douze essais suffisaient à fermer le dépôt d'un dossier pour toujours.
 */
async function releaseExpiredInformationAgentPortalUploads(caseId: string): Promise<number> {
  const { data, error } = await supabaseAdmin
    .from("information_agent_portal_upload_reservations")
    .select("id,storage_path")
    .eq("case_id", caseId)
    .eq("status", "reserved")
    .lt("expires_at", new Date(Date.now() - RELEASE_GRACE_MS).toISOString())
    .limit(50);
  if (error) throw error;
  const expired = data ?? [];
  if (!expired.length) return 0;
  const { error: removeError } = await supabaseAdmin.storage
    .from(BUCKET)
    .remove(expired.map((reservation) => reservation.storage_path));
  // The objects may still exist: keep counting them rather than reopen capacity blindly.
  if (removeError) return 0;
  const { error: releaseError } = await supabaseAdmin
    .from("information_agent_portal_upload_reservations")
    .update({ status: "released" })
    .in(
      "id",
      expired.map((reservation) => reservation.id),
    )
    .eq("status", "reserved");
  if (releaseError) throw releaseError;
  return expired.length;
}

async function consumeInformationAgentPortalUpload({
  caseId,
  path,
  size,
}: {
  caseId: string;
  path: string;
  size: number;
}): Promise<void> {
  const { error } = await supabaseAdmin.rpc("consume_information_agent_portal_upload", {
    p_case_id: caseId,
    p_storage_path: path,
    p_size_bytes: size,
  });
  if (error) throwPortalUploadQuotaError(error);
}

function throwPortalUploadQuotaError(error: PortalUploadQuotaRpcError): never {
  const message = error.message ?? "";
  if (message.includes("INFORMATION_AGENT_PORTAL_QUOTA_EXCEEDED")) {
    const contactEmail = publicLegalPublisher().contactEmail;
    throw new InformationAgentContributionError(
      `La capacité de dépôt de ce dossier est atteinte (${PORTAL_UPLOAD_QUOTA_FILES} fichiers). Répondez plutôt à l’email reçu${
        contactEmail ? ` ou écrivez à ${contactEmail}` : ""
      }.`,
      413,
    );
  }
  if (
    message.includes("reservation expired") ||
    message.includes("reservation not found") ||
    message.includes("upload asset mismatch")
  ) {
    throw new InformationAgentContributionError(
      "Cette autorisation de fichier n'est plus valide. Recommencez le dépôt de la pièce.",
      409,
    );
  }
  if (error.code === "22023" || error.code === "23514" || error.code === "P0002") {
    throw new InformationAgentContributionError(
      "Autorisation de fichier invalide ou expirée.",
      400,
    );
  }
  throw new Error("Portal upload quota check failed", { cause: error });
}

export async function submitInformationAgentContribution({
  missionId,
  input,
  env = process.env,
}: {
  missionId: string;
  input: SubmitContributionInput;
  env?: NodeJS.ProcessEnv;
}) {
  const { mission, informationCase } = await loadInformationAgentContribution(
    missionId,
    input.token,
    env,
  );
  if (!input.note && !input.files.length && !input.externalLinks.length) {
    throw new InformationAgentContributionError(CONTRIBUTION_FIELD_MESSAGES.empty, 400, "note");
  }
  if (input.files.reduce((total, file) => total + file.size, 0) > MAX_SUBMISSION_BYTES) {
    throw new InformationAgentContributionError(
      `Le dépôt dépasse ${MAX_SUBMISSION_BYTES / MEGABYTE} Mo au total.`,
      400,
    );
  }
  if (new Set(input.files.map((file) => file.path)).size !== input.files.length) {
    throw new InformationAgentContributionError(
      "Une pièce figure plusieurs fois dans le dépôt.",
      400,
    );
  }
  const links = input.externalLinks.map((value) => safeExternalHttpUrl(value));
  if (links.some((value) => !value)) {
    throw new InformationAgentContributionError(
      CONTRIBUTION_FIELD_MESSAGES.linkInvalid,
      400,
      "externalLinks",
    );
  }
  const normalizedLinks = links.filter((value): value is string => Boolean(value));
  const bodyText = contributionBodyText(input.note, normalizedLinks);
  if (bodyText.length > CONTRIBUTION_LIMITS.bodyMax) {
    throw new InformationAgentContributionError(
      CONTRIBUTION_FIELD_MESSAGES.bodyTooLong,
      400,
      "note",
    );
  }
  await enforceContributionRateLimit(informationCase, "submit", 8, 24 * 60 * 60);

  const validatedFiles: Array<{
    path: string;
    filename: string;
    mimeType: string;
    size: number;
    sha256: string;
  }> = [];
  for (const file of input.files) {
    if (
      !ALLOWED_MIME_TYPES.has(file.mimeType) ||
      !file.path.startsWith(`${informationCase.id}/portal/`) ||
      !verifyUploadTicket(informationCase.id, file, env)
    ) {
      throw new InformationAgentContributionError(
        "Autorisation de fichier invalide ou expirée.",
        400,
      );
    }
    const { data: downloaded, error } = await supabaseAdmin.storage
      .from(BUCKET)
      .download(file.path);
    if (error || !downloaded) {
      throw new InformationAgentContributionError("Le fichier déposé est introuvable.", 400);
    }
    if (downloaded.size !== file.size || downloaded.size > MAX_FILE_BYTES) {
      await discardInvalidUpload(file.path);
      throw new InformationAgentContributionError("La taille du fichier ne correspond pas.", 400);
    }
    const bytes = new Uint8Array(await downloaded.arrayBuffer());
    if (!matchesFileSignature(bytes, file.mimeType)) {
      await discardInvalidUpload(file.path);
      throw new InformationAgentContributionError(
        "Le contenu du fichier ne correspond pas à son format.",
        400,
      );
    }
    validatedFiles.push({
      path: file.path,
      filename: displayFilename(file.filename),
      mimeType: file.mimeType,
      size: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    });
  }

  // Claim every validated reservation before creating the inbound message.
  // A stale or missing reservation must not leave a message without its
  // corresponding evidence asset.
  for (const file of validatedFiles) {
    await consumeInformationAgentPortalUpload({
      caseId: informationCase.id,
      path: file.path,
      size: file.size,
    });
  }

  const submissionHash = createHash("sha256")
    .update(
      JSON.stringify({
        bodyText,
        senderName: input.senderName,
        senderEmail: input.senderEmail,
        files: validatedFiles,
      }),
    )
    .digest("hex");
  const senderMatches =
    input.senderEmail.toLowerCase() === informationCase.normalized_recipient_email;
  const messageId = await insertOrLoadPortalMessage({
    mission,
    informationCase,
    input,
    bodyText,
    submissionHash,
    senderMatches,
    links: normalizedLinks,
  });

  const assets = [] as Array<{
    id: string;
    filename: string;
    mimeType: string;
    storagePath: string;
    size: number;
  }>;
  for (const file of validatedFiles) {
    const { data: inserted, error } = await supabaseAdmin
      .from("information_agent_evidence_assets")
      .insert({
        case_id: informationCase.id,
        message_id: messageId,
        sale_id: informationCase.sale_id,
        provider_attachment_id: `portal:${file.path}`,
        storage_bucket: BUCKET,
        storage_path: file.path,
        original_filename: file.filename,
        mime_type: file.mimeType,
        size_bytes: file.size,
        sha256: file.sha256,
        rights_status: "unverified",
        metadata: {
          channel: "portal",
          sender_name: input.senderName,
          sender_email: input.senderEmail,
          sender_identity_verified: false,
          authorized_to_transmit_attested: true,
        },
      })
      .select("id")
      .single();
    if (error) {
      const { data: existing, error: existingError } = await supabaseAdmin
        .from("information_agent_evidence_assets")
        .select("id,case_id,message_id,sha256")
        .eq("storage_path", file.path)
        .maybeSingle();
      // La pièce est déjà enregistrée pour ce dossier (envoi précédent interrompu, puis repris avec
      // une réponse corrigée, donc un autre message) : même chemin, même contenu, on la réutilise.
      // Le conflit n'est une erreur que si la ligne existante est celle d'un autre dossier ou d'un
      // autre contenu.
      if (
        existingError ||
        !existing ||
        existing.case_id !== informationCase.id ||
        existing.sha256 !== file.sha256
      ) {
        throw error;
      }
      assets.push({
        id: existing.id,
        filename: file.filename,
        mimeType: file.mimeType,
        storagePath: file.path,
        size: file.size,
      });
    } else {
      assets.push({
        id: inserted.id,
        filename: file.filename,
        mimeType: file.mimeType,
        storagePath: file.path,
        size: file.size,
      });
    }
  }

  const now = new Date().toISOString();
  await persistFactCandidates({
    sharedCase: informationCase,
    messageId,
    facts: questionFirstLayout(mission)
      ? extractQuickAnswerFacts(input.note, now)
      : extractInformationAgentFacts(input.note, now),
    assets,
  });

  // Le lien de dépôt n'est remis qu'au destinataire de la demande : une note qui demande de ne
  // plus être contacté vaut opposition pour cette adresse (s'opposer est sans risque pour elle).
  const opposed = Boolean(input.note && detectInformationAgentContactOptOut(input.note));
  if (opposed) {
    await recordInformationAgentContactOpposition({
      email: informationCase.normalized_recipient_email,
    });
  }

  const { data: updatedCase, error: caseUpdateError } = await supabaseAdmin
    .from("information_agent_cases")
    .update({ status: "review", replied_at: now })
    .eq("id", informationCase.id)
    .in("status", ["sending", "sent", "replied", "review"])
    .select("id")
    .maybeSingle();
  if (caseUpdateError) throw caseUpdateError;
  if (!updatedCase) {
    throw new InformationAgentContributionError(
      "Ce dossier a été fermé pendant le dépôt. Votre réponse reste conservée pour contrôle.",
      409,
    );
  }
  const { error: missionUpdateError } = await supabaseAdmin
    .from("information_agent_missions")
    .update({ status: "replied", replied_at: now })
    .eq("case_id", informationCase.id)
    .in("status", ["sending", "sent", "subscribed", "replied"]);
  if (missionUpdateError) throw missionUpdateError;
  await recordReplyPause(informationCase.id);

  return { messageId, assetCount: assets.length, senderMatches, assets, opposed };
}

async function discardInvalidUpload(path: string): Promise<void> {
  try {
    await supabaseAdmin.storage.from(BUCKET).remove([path]);
  } catch {
    // Keep the validation error. A failed private-object cleanup can be
    // reconciled later without making an invalid upload publishable.
  }
}

async function insertOrLoadPortalMessage({
  mission,
  informationCase,
  input,
  bodyText,
  submissionHash,
  senderMatches,
  links,
}: {
  mission: Mission;
  informationCase: InformationCase;
  input: SubmitContributionInput;
  bodyText: string;
  submissionHash: string;
  senderMatches: boolean;
  links: string[];
}): Promise<string> {
  const providerMessageId = `portal:${input.submissionId}`;
  const { data: existing, error: lookupError } = await supabaseAdmin
    .from("information_agent_messages")
    .select("id,case_id,metadata")
    .eq("provider_message_id", providerMessageId)
    .maybeSingle();
  if (lookupError) throw lookupError;
  if (existing) {
    assertSameSubmission(existing, informationCase.id, submissionHash);
    return existing.id;
  }
  const id = randomUUID();
  const { error } = await supabaseAdmin.from("information_agent_messages").insert({
    id,
    mission_id: mission.id,
    case_id: informationCase.id,
    user_id: mission.user_id,
    direction: "inbound",
    message_kind: "reply",
    delivery_status: "received",
    from_email: input.senderEmail,
    to_email: null,
    subject: `Contribution au dossier ${informationCase.id.slice(0, 8)}`,
    body_text: bodyText,
    provider_message_id: providerMessageId,
    received_at: new Date().toISOString(),
    metadata: {
      channel: "portal",
      content_trust: "untrusted",
      sender_name: input.senderName,
      sender_matches_recipient: senderMatches,
      sender_identity_verified: false,
      external_links: links,
      submission_hash: submissionHash,
      authorized_to_transmit_attested: true,
    },
  });
  if (!error) return id;
  const { data: concurrent, error: concurrentError } = await supabaseAdmin
    .from("information_agent_messages")
    .select("id,case_id,metadata")
    .eq("provider_message_id", providerMessageId)
    .maybeSingle();
  if (concurrentError || !concurrent) throw error;
  assertSameSubmission(concurrent, informationCase.id, submissionHash);
  return concurrent.id;
}

function assertSameSubmission(
  message: { case_id: string | null; metadata: unknown },
  caseId: string,
  submissionHash: string,
) {
  const metadata = message.metadata;
  if (
    message.case_id !== caseId ||
    !metadata ||
    typeof metadata !== "object" ||
    Array.isArray(metadata) ||
    (metadata as Record<string, unknown>).submission_hash !== submissionHash
  ) {
    throw new InformationAgentContributionError(
      "Ce dépôt a déjà été utilisé pour un autre contenu.",
      409,
    );
  }
}

function createUploadTicket(
  caseId: string,
  path: string,
  filename: string,
  size: number,
  mimeType: string,
  env: NodeJS.ProcessEnv,
): string {
  const issuedAt = Date.now();
  const digest = createHmac("sha256", requireInformationAgentPortalSecret(env))
    .update(JSON.stringify([caseId, path, filename, size, mimeType, issuedAt]))
    .digest("hex");
  return `${issuedAt}.${digest}`;
}

function verifyUploadTicket(
  caseId: string,
  file: z.output<typeof submittedFileSchema>,
  env: NodeJS.ProcessEnv,
): boolean {
  const [issuedText, digest] = file.ticket.split(".");
  const issuedAt = Number(issuedText);
  if (
    !Number.isSafeInteger(issuedAt) ||
    issuedAt > Date.now() ||
    Date.now() - issuedAt > UPLOAD_TICKET_LIFETIME_MS
  ) {
    return false;
  }
  const expected = createHmac("sha256", requireInformationAgentPortalSecret(env))
    .update(JSON.stringify([caseId, file.path, file.filename, file.size, file.mimeType, issuedAt]))
    .digest("hex");
  return timingSafeEqual(Buffer.from(digest, "hex"), Buffer.from(expected, "hex"));
}

function storageFilename(value: string): string {
  const filename = value.split(/[\\/]/).at(-1) ?? "piece";
  const safe = filename
    .normalize("NFKC")
    .replace(/[^\p{L}\p{N}._-]/gu, "_")
    .slice(0, 120);
  return safe && safe !== "." && safe !== ".." ? safe : "piece";
}

function displayFilename(value: string): string {
  return (
    [...(value.split(/[\\/]/).at(-1) ?? "pièce")]
      .filter((character) => {
        const codePoint = character.codePointAt(0) ?? 0;
        return (
          codePoint >= 32 &&
          codePoint !== 127 &&
          !(codePoint >= 0x80 && codePoint <= 0x9f) &&
          !(codePoint >= 0x202a && codePoint <= 0x202e) &&
          !(codePoint >= 0x2066 && codePoint <= 0x2069)
        );
      })
      .join("")
      .trim()
      .slice(0, 180) || "pièce"
  );
}

function matchesFileSignature(bytes: Uint8Array, mimeType: string): boolean {
  if (!bytes.length) return false;
  if (mimeType === "application/pdf") {
    return bytes.length >= 5 && new TextDecoder().decode(bytes.subarray(0, 5)) === "%PDF-";
  }
  if (mimeType === "image/jpeg") return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (mimeType === "image/png") {
    return [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every(
      (byte, index) => bytes[index] === byte,
    );
  }
  if (mimeType === "image/webp") {
    return (
      bytes.length >= 12 &&
      new TextDecoder().decode(bytes.subarray(0, 4)) === "RIFF" &&
      new TextDecoder().decode(bytes.subarray(8, 12)) === "WEBP"
    );
  }
  if (mimeType === "image/heic" || mimeType === "image/heif") {
    if (bytes.length < 12 || new TextDecoder().decode(bytes.subarray(4, 8)) !== "ftyp")
      return false;
    return ["heic", "heix", "hevc", "hevx", "mif1", "msf1"].includes(
      new TextDecoder().decode(bytes.subarray(8, 12)),
    );
  }
  if (mimeType === "text/plain") {
    if (bytes.subarray(0, 4096).includes(0)) return false;
    try {
      new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

async function enforceContributionRateLimit(
  informationCase: InformationCase,
  action: "prepare" | "submit",
  limit: number,
  windowSeconds: number,
) {
  try {
    await enforceUserRateLimit({
      userId: informationCase.created_by,
      bucketKey: `information-agent-portal:${informationCase.id}:${action}`,
      limit,
      windowSeconds,
    });
  } catch (error) {
    if (error instanceof RateLimitError) {
      throw new InformationAgentContributionError(
        "Limite de dépôts atteinte pour ce dossier.",
        429,
      );
    }
    throw error;
  }
}
