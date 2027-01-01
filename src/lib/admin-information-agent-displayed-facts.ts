import "server-only";
import { z } from "zod";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { assertAdminAuth } from "@/lib/admin-auth.server";
import { NotFoundError, PublicApiError } from "@/lib/api-errors";
import { namesPrivatePerson } from "@/lib/information-agent/auto-publication-text";
import { acceptedReplyFactSentence } from "@/lib/lawyer-pieces-read";

/**
 * Visite et DPE reçus par l'agent d'information et affichés tels quels sur la fiche des abonnés : aperçu exact avant
 * l'acceptation, liste de ce qui est affiché, retrait. La base décide seule de ce qui s'affiche et du texte masqué
 * (migration 20270102100000) ; la phrase est celle de la fiche (`acceptedReplyFactSentence`).
 */
const DISPLAYED_KEYS: ReadonlySet<string> = new Set(["visit_information", "energy_diagnostics"]);

export type ReplyFactPreview = {
  /** Phrase que la fiche affichera ; nulle si elle n'affichera rien. */
  sentence: string | null;
  /** Le texte semble citer une personne : l'acceptation demande une confirmation de plus. */
  namesPerson: boolean;
};

type ReviewedFact = { id: string; fact_key: string; display_value: string };

const citesPerson = (fact: { fact_key: string; display_value: string }) =>
  fact.fact_key === "visit_information" && namesPrivatePerson(fact.display_value);

/** Aperçu de chaque visite ou DPE à relire, par information. Nul si la lecture échoue : l'écran le dit. */
export async function previewReplyFacts(
  facts: readonly ReviewedFact[],
): Promise<Map<string, ReplyFactPreview | null>> {
  const shown = facts.filter((fact) => DISPLAYED_KEYS.has(fact.fact_key));
  if (!shown.length) return new Map();
  const { data, error } = await supabaseAdmin.rpc("preview_information_agent_reply_facts", {
    p_fact_ids: shown.map((fact) => fact.id),
  });
  if (error) {
    console.warn(
      JSON.stringify({
        scope: "admin.information-agent.review",
        event: "reply_fact_preview_failed",
        code: error.code,
      }),
    );
    return new Map(shown.map((fact) => [fact.id, null]));
  }
  const sentences = new Map(data.map((row) => [row.fact_id, acceptedReplyFactSentence(row)]));
  return new Map(
    shown.map((fact) => [
      fact.id,
      { sentence: sentences.get(fact.id) ?? null, namesPerson: citesPerson(fact) },
    ]),
  );
}

/** Refuse d'accepter sans confirmation une visite dont le texte semble citer une personne. */
export async function assertNamedPersonConfirmed(input: {
  factId: string;
  namedPersonConfirmed?: boolean;
}): Promise<void> {
  if (input.namedPersonConfirmed) return;
  const { data: fact, error } = await supabaseAdmin
    .from("information_agent_fact_candidates")
    .select("fact_key,display_value")
    .eq("id", input.factId)
    .maybeSingle();
  if (error) throw error;
  if (fact && citesPerson(fact)) {
    throw new PublicApiError(
      "Ce texte semble citer une personne : refusez-le, ou confirmez qu’il peut être affiché tel quel.",
      409,
    );
  }
}

export type DisplayedReplyFact = {
  factId: string;
  saleId: string;
  sentence: string;
  acceptedAt: string | null;
};

/** Visites et DPE affichés aujourd'hui sur les fiches, les derniers acceptés d'abord. */
export async function listDisplayedReplyFacts(): Promise<DisplayedReplyFact[]> {
  const { data, error } = await supabaseAdmin.rpc("list_sale_accepted_reply_facts");
  if (error) throw error;
  return data.flatMap((row) => {
    const sentence = acceptedReplyFactSentence(row);
    return sentence
      ? [
          {
            factId: row.fact_id,
            saleId: row.sale_id,
            sentence,
            acceptedAt: row.reviewed_at,
          },
        ]
      : [];
  });
}

export type WithdrawnVisit = {
  factId: string;
  saleId: string;
  /** Créneaux à venir que la fiche ne montre plus. */
  slots: string;
  publishedAt: string;
};

/** Visites publiées sans relecture, puis retirées de la fiche par un message plus récent ou par l'annonce. */
export async function listWithdrawnVisits(): Promise<WithdrawnVisit[]> {
  const { data, error } = await supabaseAdmin.rpc("list_information_agent_withdrawn_visits");
  if (error) throw error;
  return data.map((row) => ({
    factId: row.fact_id,
    saleId: row.sale_id,
    slots: row.value,
    publishedAt: row.published_at,
  }));
}

export const withdrawDisplayedReplyFactSchema = z.object({ factId: z.string().guid() });

/** « Retirer de la fiche » : définitif, sans opposition ; la base garde l'auteur et la date. */
export async function withdrawDisplayedReplyFact({
  authToken,
  factId,
}: {
  authToken: string;
  factId: string;
}): Promise<{ ok: true }> {
  const auth = await assertAdminAuth(authToken);
  const { error } = await supabaseAdmin.rpc("withdraw_sale_accepted_reply_fact", {
    p_reviewer_id: auth.userId,
    p_fact_id: factId,
  });
  if (error?.code === "P0002") throw new NotFoundError("Information introuvable.");
  if (error?.code === "55000") {
    throw new PublicApiError(
      "Cette information n’est plus acceptée : rien n’a été retiré. La liste a été rechargée, vérifiez ce que la fiche affiche.",
      409,
    );
  }
  if (error) throw error;
  return { ok: true };
}
