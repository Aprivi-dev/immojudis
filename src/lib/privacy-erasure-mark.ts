import { z } from "zod";
import type { Json } from "@/integrations/supabase/types";
import { asRecord } from "@/lib/guards";

/*
 * Deux traces d'un effacement dans `metadata` d'une demande : l'accord du propriétaire et le départ.
 */

/**
 * Marque `metadata.erasure_approval` d'une demande : l'accord du propriétaire, posé par
 * `supabase/repairs/20270105100000_approve_account_erasure.sql`, puis son issue. Toute écriture qui rend
 * l'accord caduc passe par ce module.
 */
const erasureApprovalSchema = z.object({
  status: z.enum(["approved", "executed", "refused", "failed"]),
  approved_at: z.string().datetime({ offset: true }),
  attempts: z.number().int().min(0),
  last_attempt_at: z.string().datetime({ offset: true }).optional(),
  /** Motif d'un refus ou d'un abandon, repris dans le journal opérateur. */
  reason: z.string().optional(),
});
export type ErasureApproval = z.infer<typeof erasureApprovalSchema>;

/** L'approbation en attente ; `null` si elle est absente, passée ou illisible : rien ne s'exécute alors. */
export function pendingErasureApprovalOf(metadata: Json): ErasureApproval | null {
  const parsed = erasureApprovalSchema.safeParse(asRecord(metadata).erasure_approval);
  return parsed.success && parsed.data.status === "approved" ? parsed.data : null;
}

export function withErasureApproval(metadata: Json, approval: ErasureApproval): Json {
  return { ...asRecord(metadata), erasure_approval: approval } as Json;
}

/**
 * Effacement commencé : le compte visé (la demande perd `user_id` avec le compte), l'heure du dernier départ et,
 * dès que des données de ce compte sont supprimées dans la base, celle des contrôles qui l'ont précédé.
 */
export function erasureStartOf(metadata: Json | null | undefined): {
  accountId: string | null;
  startedAt: string | null;
  deletionCheckedAt: string | null;
} {
  const erasure = asRecord(asRecord(metadata).erasure);
  return {
    accountId: typeof erasure.account_id === "string" ? erasure.account_id : null,
    startedAt: typeof erasure.started_at === "string" ? erasure.started_at : null,
    deletionCheckedAt:
      typeof erasure.deletion_checked_at === "string" ? erasure.deletion_checked_at : null,
  };
}

/** L'effacement a commencé depuis cette approbation : il doit se terminer, même après son délai. */
export function erasureStartedSince(approval: ErasureApproval, metadata: Json): boolean {
  const { startedAt } = erasureStartOf(metadata);
  return startedAt !== null && Date.parse(startedAt) >= Date.parse(approval.approved_at);
}

/** Métadonnées sans l'accord en attente ; `null` s'il n'y en a pas : rien n'est alors à écrire. */
export function withoutPendingErasureApproval(metadata: Json): Json | null {
  if (!pendingErasureApprovalOf(metadata)) return null;
  const { erasure_approval: _withdrawn, ...rest } = asRecord(metadata);
  return rest as Json;
}

/** Effacement exécuté, par le bouton ou par le passage : l'accord a servi. */
export function withExecutedErasureApproval(metadata: Json): Json {
  const approval = pendingErasureApprovalOf(metadata);
  return approval ? withErasureApproval(metadata, { ...approval, status: "executed" }) : metadata;
}
