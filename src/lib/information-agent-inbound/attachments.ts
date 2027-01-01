import "server-only";
import { createHash } from "node:crypto";
import { Resend, type AttachmentData } from "resend";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import type { Database } from "@/integrations/supabase/types";
import { z } from "zod";
import { optionalText, type SharedCase } from "@/lib/information-agent-inbound/types";
import {
  EMPTY_REPLY_TEXT,
  replyTextForExtraction,
  safeFilename,
} from "@/lib/information-agent-inbound/text";
import {
  ensureInboundJobLease,
  type InboundJobLeaseGuard,
} from "@/lib/information-agent-inbound/lease";
import {
  conflictsWithSale,
  type ExtractedInformationAgentFact,
  factSourceAnchor,
} from "@/lib/information-agent-inbound/fact-extraction";
import { reviewLot, type LotContext } from "@/lib/information-agent-inbound/review-signals";
import type { ReviewReason } from "@/lib/information-agent-review-reasons";

const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;
const MAX_TOTAL_ATTACHMENT_BYTES = 40 * 1024 * 1024;
const MAX_LISTED_ATTACHMENTS = 500;
/** Au-dessous, une image citée par le corps du message (cid:) est un logo ou une signature. */
const MAX_INLINE_SIGNATURE_IMAGE_BYTES = 60 * 1024;
const ALLOWED_ATTACHMENT_MIME_TYPES = new Set([
  "application/pdf",
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/heic",
  "image/heif",
  "text/plain",
]);
const ATTACHMENT_MIME_ALIASES: Record<string, string> = {
  "application/acrobat": "application/pdf",
  "application/octet-stream": "",
  "application/pdf": "application/pdf",
  "application/x-pdf": "application/pdf",
  "image/jpg": "image/jpeg",
  "image/pjpeg": "image/jpeg",
  "text/csv": "text/plain",
  "text/markdown": "text/plain",
};
const ATTACHMENT_EXTENSION_MIME_TYPES: Record<string, string> = {
  ".csv": "text/plain",
  ".heic": "image/heic",
  ".heif": "image/heif",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".md": "text/plain",
  ".pdf": "application/pdf",
  ".png": "image/png",
  ".txt": "text/plain",
  ".webp": "image/webp",
};

const inboundAttachmentSchema = z.object({
  id: optionalText,
  filename: optionalText,
  content_type: optionalText,
  size: z
    .unknown()
    .transform((value) =>
      typeof value === "number" && Number.isSafeInteger(value) ? value : null,
    ),
  download_url: optionalText,
  content_disposition: optionalText,
  content_id: optionalText,
});
type InboundAttachmentFields = z.infer<typeof inboundAttachmentSchema>;

function parseInboundAttachment(attachment: unknown): InboundAttachmentFields {
  const parsed = inboundAttachmentSchema.safeParse(attachment);
  return parsed.success
    ? parsed.data
    : {
        id: null,
        filename: null,
        content_type: null,
        size: null,
        download_url: null,
        content_disposition: null,
        content_id: null,
      };
}

export type StoredInboundEvidenceAsset = {
  id: string;
  filename: string;
  mimeType: string;
  storagePath: string;
  size: number;
};

/**
 * Pièces qu'un dossier peut porter quand un tiers écrit (corps des messages compris, chacun étant lu par l'IA). Même
 * nombre que le plafond des dépôts par dossier (`reserve_information_agent_portal_upload`).
 */
export const OUTSIDER_EVIDENCE_CAP = 12;

/**
 * Inscrit sur chaque pièce d'un tiers : la base compte celles du dossier sous verrou et refuse la suivante (migration
 * 20270105003430). `outsiderEvidenceRoom` ne voit pas un autre message lu au même moment.
 */
function outsiderCapMetadata(outsider: boolean) {
  return outsider ? { outsider_evidence_cap: OUTSIDER_EVIDENCE_CAP } : {};
}
/** Refus de la base ; le fichier déjà déposé, sans ligne de pièce, est supprimé par le ramassage des orphelins. */
const OUTSIDER_CAP_REACHED = "54000";

type RejectedInboundEvidence = { filename: string; reason: string };
type InboundEvidenceStorage = {
  stored: StoredInboundEvidenceAsset[];
  rejected: RejectedInboundEvidence[];
};

function storedEvidence(row: {
  id: string;
  original_filename: string;
  mime_type: string;
  storage_path: string;
  size_bytes: number;
}): StoredInboundEvidenceAsset {
  return {
    id: row.id,
    filename: row.original_filename,
    mimeType: row.mime_type,
    storagePath: row.storage_path,
    size: Number(row.size_bytes),
  };
}

/** Refus du plafond, à montrer à la relecture. */
function outsiderCapRejection(filename: string): RejectedInboundEvidence {
  return {
    filename,
    reason: `Expéditeur tiers : plafond de ${OUTSIDER_EVIDENCE_CAP} pièces par dossier atteint`,
  };
}

/** Places restantes dans le dossier, sans compter ce message (un rejeu retrouve les siennes). */
export async function outsiderEvidenceRoom(caseId: string, messageId: string): Promise<number> {
  const { count, error } = await supabaseAdmin
    .from("information_agent_evidence_assets")
    .select("id", { count: "exact", head: true })
    .eq("case_id", caseId)
    .neq("message_id", messageId);
  if (error) throw error;
  return Math.max(0, OUTSIDER_EVIDENCE_CAP - (count ?? OUTSIDER_EVIDENCE_CAP));
}

export async function fetchInboundAttachments(resend: Resend, emailId: string) {
  const attachments: AttachmentData[] = [];
  let after: string | undefined;
  while (attachments.length < MAX_LISTED_ATTACHMENTS) {
    const { data, error } = await resend.emails.receiving.attachments.list({
      emailId,
      limit: 100,
      after,
    });
    if (error) throw new Error("Inbound attachment list failed", { cause: error });
    const page = data?.data ?? [];
    attachments.push(...page);
    if (!data?.has_more) return { attachments, truncated: false };
    const next = page.at(-1)?.id;
    if (!next || next === after) throw new Error("Inbound attachment pagination cursor invalid");
    after = next;
  }
  return { attachments: attachments.slice(0, MAX_LISTED_ATTACHMENTS), truncated: true };
}

export async function readBoundedAttachment(
  response: Response,
  limit: number,
): Promise<Uint8Array | null> {
  if (!response.body) return null;
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  if (!size) return null;
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

export async function persistInboundBodyEvidence({
  bodyText,
  sharedCase,
  messageId,
  providerEmailId,
  outsider,
  assertJobLease,
  leaseId,
}: {
  bodyText: string;
  sharedCase: SharedCase;
  messageId: string;
  providerEmailId: string;
  outsider: boolean;
  assertJobLease?: InboundJobLeaseGuard;
  leaseId?: string;
}): Promise<InboundEvidenceStorage> {
  const bodyForEvidence = replyTextForExtraction(bodyText).trim();
  if (!bodyForEvidence || bodyForEvidence === EMPTY_REPLY_TEXT) return { stored: [], rejected: [] };
  await ensureInboundJobLease(assertJobLease);

  const bytes = new TextEncoder().encode(bodyForEvidence);
  if (!bytes.length || bytes.length > MAX_TOTAL_ATTACHMENT_BYTES) {
    return { stored: [], rejected: [] };
  }
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const providerAttachmentId = `email-body:${messageId}`;
  const { data: existing, error: existingError } = await supabaseAdmin
    .from("information_agent_evidence_assets")
    .select("id,original_filename,mime_type,storage_path,size_bytes,sha256")
    .eq("message_id", messageId)
    .eq("provider_attachment_id", providerAttachmentId)
    .maybeSingle();
  if (existingError) throw existingError;
  if (existing) {
    if (existing.sha256 !== sha256) {
      throw new Error("Inbound body asset already stored with different content");
    }
    return {
      stored: [storedEvidence(existing)],
      rejected: [],
    };
  }

  const storagePath = `${sharedCase.id}/${messageId}/body/${sha256}-email-body.txt`;
  const { error: uploadError } = await supabaseAdmin.storage
    .from("information-agent-evidence")
    .upload(storagePath, bytes, {
      contentType: "text/plain",
      upsert: false,
    });
  if (uploadError && !/already exists|duplicate/i.test(uploadError.message)) throw uploadError;

  await ensureInboundJobLease(assertJobLease);
  const { data: asset, error: assetError } = await supabaseAdmin
    .from("information_agent_evidence_assets")
    .insert({
      case_id: sharedCase.id,
      message_id: messageId,
      sale_id: sharedCase.sale_id,
      provider_attachment_id: providerAttachmentId,
      storage_bucket: "information-agent-evidence",
      storage_path: storagePath,
      original_filename: "email-body.txt",
      mime_type: "text/plain",
      size_bytes: bytes.length,
      sha256,
      metadata: {
        evidence_kind: "email_body",
        content_trust: "untrusted_external_evidence",
        prompt_instructions_ignored: true,
        provider_email_id: providerEmailId,
        ...outsiderCapMetadata(outsider),
        ...(leaseId ? { inbound_lease_id: leaseId, inbound_message_id: messageId } : {}),
      },
    })
    .select("id,original_filename,mime_type,storage_path,size_bytes")
    .single();
  if (assetError) {
    const { data: concurrentAsset, error: concurrentError } = await supabaseAdmin
      .from("information_agent_evidence_assets")
      .select("id,original_filename,mime_type,storage_path,size_bytes,sha256")
      .eq("message_id", messageId)
      .eq("provider_attachment_id", providerAttachmentId)
      .maybeSingle();
    if (!concurrentError && !concurrentAsset && assetError.code === OUTSIDER_CAP_REACHED) {
      return { stored: [], rejected: [outsiderCapRejection("Corps du message")] };
    }
    if (concurrentError || !concurrentAsset) {
      throw assetError;
    }
    if (concurrentAsset.sha256 !== sha256) {
      throw new Error("Concurrent inbound body asset has different content");
    }
    return {
      stored: [storedEvidence(concurrentAsset)],
      rejected: [],
    };
  }
  return {
    stored: [storedEvidence(asset)],
    rejected: [],
  };
}

export async function storeInboundAttachments({
  attachments,
  sharedCase,
  messageId,
  fetchImpl,
  outsider,
  assertJobLease,
  leaseId,
}: {
  attachments: AttachmentData[];
  sharedCase: SharedCase;
  messageId: string;
  fetchImpl: typeof fetch;
  outsider: boolean;
  assertJobLease?: InboundJobLeaseGuard;
  leaseId?: string;
}): Promise<InboundEvidenceStorage> {
  const stored: StoredInboundEvidenceAsset[] = [];
  const rejected: RejectedInboundEvidence[] = [];
  let totalBytes = 0;

  for (const attachment of attachments) {
    await ensureInboundJobLease(assertJobLease);
    const fields = parseInboundAttachment(attachment);
    const attachmentId = fields.id;
    const rawFilename = fields.filename;
    const filename = safeFilename(rawFilename || `piece-${attachmentId || "jointe"}`);
    const rawMimeType = normalizeRawMimeType(fields.content_type);
    const mimeType = normalizeAttachmentMimeType(rawMimeType, filename);
    const declaredSize = fields.size;
    const downloadUrl = normalizeAttachmentDownloadUrl(fields.download_url);
    // Logos and signature images: inline and small. A photo pasted in the body (Apple Mail sends
    // them inline too) is larger and stays a candidate.
    if (
      mimeType.startsWith("image/") &&
      fields.content_id &&
      !/^attachment/i.test(fields.content_disposition ?? "") &&
      declaredSize !== null &&
      declaredSize <= MAX_INLINE_SIGNATURE_IMAGE_BYTES
    ) {
      continue;
    }
    if (
      !attachmentId ||
      !ALLOWED_ATTACHMENT_MIME_TYPES.has(mimeType) ||
      declaredSize === null ||
      declaredSize <= 0 ||
      declaredSize > MAX_ATTACHMENT_BYTES ||
      totalBytes + declaredSize > MAX_TOTAL_ATTACHMENT_BYTES ||
      !downloadUrl
    ) {
      rejected.push({
        filename,
        reason: rawMimeType.startsWith("video/")
          ? "Vidéo non traitée : demander un autre mode de transmission"
          : !downloadUrl
            ? "Lien de téléchargement absent ou non sécurisé"
            : !ALLOWED_ATTACHMENT_MIME_TYPES.has(mimeType)
              ? "Format non pris en charge (Word, archive…) : demander une version PDF à l’expéditeur"
              : "Taille hors limite",
      });
      continue;
    }

    const { data: existing, error: existingError } = await supabaseAdmin
      .from("information_agent_evidence_assets")
      .select("id,original_filename,mime_type,storage_path,size_bytes")
      .eq("message_id", messageId)
      .eq("provider_attachment_id", attachmentId)
      .maybeSingle();
    if (existingError) throw existingError;
    if (existing) {
      stored.push(storedEvidence(existing));
      totalBytes += Number(existing.size_bytes);
      continue;
    }

    let response: Response;
    try {
      response = await fetchImpl(downloadUrl, {
        headers: { accept: mimeType },
        redirect: "error",
      });
    } catch {
      // A Resend attachment URL is short-lived. Let the signed webhook be
      // retried for transient transport failures so a fresh URL can be
      // obtained from the provider before falling back to manual review.
      throw new Error("Attachment download unavailable; retry required");
    }
    if (!response.ok) {
      if ([408, 425, 429].includes(response.status) || response.status >= 500) {
        throw new Error(
          `Attachment download unavailable (HTTP ${response.status}); retry required`,
        );
      }
      rejected.push({
        filename,
        reason: `Téléchargement impossible (HTTP ${response.status}) ; contrôle manuel requis`,
      });
      continue;
    }
    let bytes: Uint8Array | null;
    try {
      bytes = await readBoundedAttachment(
        response,
        Math.min(MAX_ATTACHMENT_BYTES, MAX_TOTAL_ATTACHMENT_BYTES - totalBytes),
      );
    } catch {
      rejected.push({ filename, reason: "Lecture du fichier impossible ; contrôle manuel requis" });
      continue;
    }
    if (!bytes) {
      rejected.push({ filename, reason: "Taille réelle hors limite ou fichier vide" });
      continue;
    }

    await ensureInboundJobLease(assertJobLease);
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const attachmentKey = createHash("sha256").update(attachmentId).digest("hex");
    const storagePath = `${sharedCase.id}/${messageId}/${attachmentKey}/${sha256}-${filename}`;
    const { error: uploadError } = await supabaseAdmin.storage
      .from("information-agent-evidence")
      .upload(storagePath, bytes, {
        contentType: mimeType,
        upsert: false,
      });
    if (uploadError && !/already exists|duplicate/i.test(uploadError.message)) throw uploadError;

    await ensureInboundJobLease(assertJobLease);
    const { data: asset, error: assetError } = await supabaseAdmin
      .from("information_agent_evidence_assets")
      .insert({
        case_id: sharedCase.id,
        message_id: messageId,
        sale_id: sharedCase.sale_id,
        provider_attachment_id: attachmentId,
        storage_path: storagePath,
        original_filename: filename,
        mime_type: mimeType,
        size_bytes: bytes.length,
        sha256,
        metadata: {
          ...(fields.content_disposition
            ? { content_disposition: fields.content_disposition }
            : {}),
          ...(fields.content_id ? { content_id: fields.content_id } : {}),
          ...(rawMimeType ? { declared_content_type: rawMimeType } : {}),
          declared_size: declaredSize,
          ...outsiderCapMetadata(outsider),
          ...(leaseId ? { inbound_lease_id: leaseId, inbound_message_id: messageId } : {}),
        },
      })
      .select("id")
      .single();
    if (assetError) {
      // A concurrent replay can win the same insert after this request's lookup.
      // Only reuse a row tied to the exact provider attachment and content.
      const { data: concurrentAsset, error: concurrentError } = await supabaseAdmin
        .from("information_agent_evidence_assets")
        .select("id,original_filename,mime_type,storage_path,size_bytes,sha256")
        .eq("message_id", messageId)
        .eq("provider_attachment_id", attachmentId)
        .maybeSingle();
      if (!concurrentError && !concurrentAsset && assetError.code === OUTSIDER_CAP_REACHED) {
        rejected.push(outsiderCapRejection(filename));
        continue;
      }
      if (concurrentError || !concurrentAsset || concurrentAsset.sha256 !== sha256) {
        throw assetError;
      }
      stored.push(storedEvidence(concurrentAsset));
      totalBytes += Number(concurrentAsset.size_bytes);
      continue;
    }
    stored.push({
      id: asset.id,
      filename,
      mimeType,
      storagePath,
      size: bytes.length,
    });
    totalBytes += bytes.length;
  }
  return { stored, rejected };
}

export async function persistFactCandidates({
  sharedCase,
  messageId,
  facts,
  assets,
  assertJobLease,
  leaseId,
  lotUnidentified = false,
}: {
  sharedCase: SharedCase;
  messageId: string;
  facts: ExtractedInformationAgentFact[];
  assets: Array<{
    id: string;
    filename: string;
    mimeType: string;
    storagePath: string;
    size: number;
  }>;
  assertJobLease?: InboundJobLeaseGuard;
  leaseId?: string;
  /** Vente à plusieurs lots et réponse sans numéro de lot : à rattacher au bon lot à la relecture. */
  lotUnidentified?: boolean;
}) {
  await ensureInboundJobLease(assertJobLease);
  const { data: sale, error: saleError } = await supabaseAdmin
    .from("auction_sales")
    .select(
      "surface_m2,app_surface_m2,land_surface_m2,rooms_count,occupancy_status,sale_date,starting_price_eur,property_type,address,quality_flags,source_lot_selection:raw_payload->source_lot_selection",
    )
    .eq("id", sharedCase.sale_id)
    .single();
  if (saleError) throw saleError;

  // Lot de chaque fait, maintenant que la vente est connue : un autre lot nommé écarte le fait, un lot
  // non nommé ou invérifiable le laisse en relecture (mêmes règles que la lecture par l'IA).
  const lotContext = saleLotContext(sale.quality_flags, sale.source_lot_selection);
  const reviewedFacts: Array<{ fact: ExtractedInformationAgentFact; reasons: ReviewReason[] }> = [];
  for (const fact of facts) {
    const anchor = factSourceAnchor(fact);
    const lot = anchor
      ? reviewLot(anchor.text, [anchor.start, anchor.end], lotContext)
      : {
          rejected: false,
          reasons: lotContext.multiLot ? (["lot_unidentified"] as ReviewReason[]) : [],
        };
    if (lot.rejected) continue;
    reviewedFacts.push({
      fact,
      reasons: [
        ...new Set<ReviewReason>([
          ...(fact.reviewReasons ?? []),
          ...lot.reasons,
          ...(lotUnidentified ? (["lot_unidentified"] as ReviewReason[]) : []),
        ]),
      ],
    });
  }

  // Jeton de bail du traitement entrant (retiré par la base), marque « lot non identifié » (affichage
  // historique) et motifs de relecture (`review_reasons`, jamais un fait net).
  const candidateMetadata = (reasons: ReviewReason[] = []) =>
    leaseId || lotUnidentified || reasons.length
      ? {
          metadata: {
            ...(leaseId ? { inbound_lease_id: leaseId, inbound_message_id: messageId } : {}),
            ...(lotUnidentified ? { lot_unidentified: true } : {}),
            ...(reasons.length ? { review_reasons: reasons } : {}),
          },
        }
      : {};

  const rows: Database["public"]["Tables"]["information_agent_fact_candidates"]["Insert"][] = [
    ...reviewedFacts.map(({ fact, reasons }) => ({
      case_id: sharedCase.id,
      message_id: messageId,
      sale_id: sharedCase.sale_id,
      fact_key: fact.factKey,
      proposed_value: fact.proposedValue,
      display_value: fact.displayValue,
      evidence_excerpt: fact.evidenceExcerpt,
      confidence: fact.confidence,
      status: conflictsWithSale(fact, sale) ? ("conflict" as const) : ("pending" as const),
      ...candidateMetadata(reasons),
    })),
    ...assets.map((asset) => ({
      case_id: sharedCase.id,
      message_id: messageId,
      sale_id: sharedCase.sale_id,
      evidence_asset_id: asset.id,
      fact_key: asset.mimeType.startsWith("image/") ? ("photo" as const) : ("document" as const),
      proposed_value: { value: asset.id, storage_path: asset.storagePath },
      display_value: asset.filename,
      evidence_excerpt: null,
      confidence: 1,
      status: "pending" as const,
      ...candidateMetadata(lotUnidentified ? ["lot_unidentified"] : []),
    })),
  ];
  if (!rows.length) return;
  await ensureInboundJobLease(assertJobLease);
  const { error } = await supabaseAdmin.from("information_agent_fact_candidates").upsert(rows, {
    onConflict: "message_id,fact_key,evidence_asset_id,source_page,display_value",
    ignoreDuplicates: true,
  });
  if (error) throw error;
}

/** Lots de la vente (`quality_flags`, `raw_payload.source_lot_selection`), comme `semantic_lot_context`. */
export function saleLotContext(qualityFlags: unknown, lotSelection: unknown): LotContext {
  let soldLot: LotContext["soldLot"] = null;
  if (
    lotSelection &&
    typeof lotSelection === "object" &&
    !Array.isArray(lotSelection) &&
    (lotSelection as Record<string, unknown>).status === "selected"
  ) {
    const selection = lotSelection as Record<string, unknown>;
    const number = Number(selection.lot_number);
    const rawCount = selection.lot_count;
    const lotCount = rawCount == null || rawCount === "" ? null : Number(rawCount);
    const countValid = lotCount == null || (Number.isInteger(lotCount) && lotCount >= 2);
    if (
      Number.isInteger(number) &&
      number >= 1 &&
      countValid &&
      (lotCount == null || number <= lotCount)
    ) {
      soldLot = { number, lotCount };
    }
  }
  const flags = Array.isArray(qualityFlags) ? qualityFlags : [];
  return { multiLot: flags.includes("multi_lot_sale") || soldLot != null, soldLot };
}

function normalizeRawMimeType(value: string | null): string {
  return value?.split(";", 1)[0]?.trim().toLowerCase() ?? "";
}

function normalizeAttachmentMimeType(rawMimeType: string, filename: string): string {
  const alias = ATTACHMENT_MIME_ALIASES[rawMimeType];
  if (alias) return alias;
  if (ALLOWED_ATTACHMENT_MIME_TYPES.has(rawMimeType)) return rawMimeType;
  if (rawMimeType === "" || rawMimeType === "application/octet-stream") {
    const extension = filename.slice(filename.lastIndexOf(".")).toLowerCase();
    return ATTACHMENT_EXTENSION_MIME_TYPES[extension] ?? "";
  }
  return "";
}

function normalizeAttachmentDownloadUrl(value: string | null): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password) return null;
    return url.toString();
  } catch {
    return null;
  }
}
