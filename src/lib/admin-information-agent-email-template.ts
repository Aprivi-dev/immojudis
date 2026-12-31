import "server-only";
import { PublicApiError } from "@/lib/api-errors";
import { z } from "zod";
import { assertNoInformationAgentCommercialMention } from "@/lib/information-agent-commercial-guard";
import { informationAgentAddressOrigin } from "@/lib/information-agent-compliance";
import { buildInformationAgentLegalFooter } from "@/lib/information-agent/message-guards";
import { renderInformationRequestEmail } from "../../emails/information-request";
import {
  QUESTION_FIRST_EMAIL_TEMPLATE,
  QUESTION_FIRST_TEMPLATE_REVISION,
  questionFirstMessageOpen,
} from "@/lib/information-agent/question-first-message";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import type { Database, Json } from "@/integrations/supabase/types";
import { resolveSiteOrigin } from "@/lib/site-url";
import {
  DEFAULT_INFORMATION_AGENT_EMAIL_TEMPLATE,
  INFORMATION_AGENT_EMAIL_TEMPLATE_REVISION,
  INFORMATION_AGENT_EMAIL_VARIABLES,
  INFORMATION_AGENT_PROTECTED_EMAIL_BLOCKS,
  MIN_COMPLIANT_TEMPLATE_REVISION,
  informationAgentEmailTemplateContentSchema,
  parseInformationAgentEmailTemplateContent,
  renderInformationAgentEmailContent,
  type InformationAgentEmailTemplateContent,
  type InformationAgentEmailTemplateSummary,
  type InformationAgentEmailTemplateWorkspace,
} from "@/lib/information-agent-email-template";
import { assertAdminAuth } from "@/lib/admin-auth.server";

type TemplateRow = Database["public"]["Tables"]["information_agent_email_templates"]["Row"];

export const adminInformationAgentEmailTemplateActionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("preview"),
    template: informationAgentEmailTemplateContentSchema,
  }),
  z.object({
    action: z.literal("save_draft"),
    draftId: z.string().guid().nullable().optional(),
    template: informationAgentEmailTemplateContentSchema,
  }),
  z.object({
    action: z.literal("publish"),
    draftId: z.string().guid(),
    publicationConfirmed: z.literal(true),
  }),
]);

export type AdminInformationAgentEmailTemplateAction = z.output<
  typeof adminInformationAgentEmailTemplateActionSchema
>;

export async function getAdminInformationAgentEmailTemplateWorkspace(
  authToken: string,
): Promise<InformationAgentEmailTemplateWorkspace> {
  await assertAdminAuth(authToken);
  const { data, error } = await supabaseAdmin
    .from("information_agent_email_templates")
    .select("*")
    .order("revision", { ascending: false })
    .limit(20);
  if (error) throw error;
  const templates = (data ?? []).map(templateSummaryFromRow);
  const published = templates.find((template) => template.status === "published");
  if (!published) throw new Error("No published information-agent email template");

  return {
    published,
    publishedIgnored: published.revision < MIN_COMPLIANT_TEMPLATE_REVISION,
    minCompliantRevision: MIN_COMPLIANT_TEMPLATE_REVISION,
    fallback: {
      ...structuredClone(DEFAULT_INFORMATION_AGENT_EMAIL_TEMPLATE),
      revision: INFORMATION_AGENT_EMAIL_TEMPLATE_REVISION,
    },
    draft: templates.find((template) => template.status === "draft") ?? null,
    history: templates.filter((template) => template.status !== "draft"),
    variables: INFORMATION_AGENT_EMAIL_VARIABLES,
    protectedBlocks: INFORMATION_AGENT_PROTECTED_EMAIL_BLOCKS.map((block) => ({ ...block })),
  };
}

export async function runAdminInformationAgentEmailTemplateAction({
  authToken,
  input,
}: {
  authToken: string;
  input: AdminInformationAgentEmailTemplateAction;
}) {
  const auth = await assertAdminAuth(authToken);
  if (input.action === "preview") {
    return previewTemplate(input.template);
  }
  if (input.action === "save_draft") {
    await saveDraft({
      adminId: auth.userId,
      draftId: input.draftId ?? null,
      template: input.template,
    });
  } else {
    await publishDraft({ adminId: auth.userId, draftId: input.draftId });
  }
  return getAdminInformationAgentEmailTemplateWorkspace(authToken);
}

/** Modèle des professionnels utilisé maintenant : celui de l'éditeur, ou « question en tête » si le réglage l'ouvre. */
export async function getPublishedInformationAgentEmailTemplate(): Promise<{
  id: string | null;
  revision: number;
  content: InformationAgentEmailTemplateContent;
  questionFirst?: boolean;
}> {
  if (questionFirstMessageOpen()) {
    return {
      id: null,
      revision: QUESTION_FIRST_TEMPLATE_REVISION,
      content: structuredClone(QUESTION_FIRST_EMAIL_TEMPLATE),
      questionFirst: true,
    };
  }
  const { data, error } = await supabaseAdmin
    .from("information_agent_email_templates")
    .select("id,revision,name,subject_template,blocks")
    .eq("status", "published")
    .maybeSingle();
  if (error || !data) {
    console.warn(
      `[Information agent] Published email content template unavailable; using code fallback${
        error ? ` (${error.message})` : ""
      }.`,
    );
    return {
      id: null,
      revision: INFORMATION_AGENT_EMAIL_TEMPLATE_REVISION,
      content: structuredClone(DEFAULT_INFORMATION_AGENT_EMAIL_TEMPLATE),
    };
  }
  // Un modèle publié avant la mise en conformité (présentation d'Immojudis, invitation à créer un
  // compte…) n'est jamais utilisé : le modèle du code le remplace, sans écriture en base. Pour
  // personnaliser le texte, republier un modèle depuis l'éditeur.
  if (Number(data.revision) < MIN_COMPLIANT_TEMPLATE_REVISION) {
    console.warn(
      `[Information agent] Published email content template v${data.revision} predates v${MIN_COMPLIANT_TEMPLATE_REVISION}; using code template.`,
    );
    return {
      id: null,
      revision: INFORMATION_AGENT_EMAIL_TEMPLATE_REVISION,
      content: structuredClone(DEFAULT_INFORMATION_AGENT_EMAIL_TEMPLATE),
    };
  }
  return {
    id: data.id,
    revision: Number(data.revision),
    content: parseInformationAgentEmailTemplateContent({
      name: data.name,
      subjectTemplate: data.subject_template,
      blocks: data.blocks,
    }),
  };
}

async function saveDraft({
  adminId,
  draftId,
  template,
}: {
  adminId: string;
  draftId: string | null;
  template: InformationAgentEmailTemplateContent;
}) {
  const parsed = informationAgentEmailTemplateContentSchema.parse(template);
  const values = {
    name: parsed.name,
    subject_template: parsed.subjectTemplate,
    blocks: parsed.blocks as unknown as Json,
    updated_by: adminId,
  };

  if (draftId) {
    const { data, error } = await supabaseAdmin
      .from("information_agent_email_templates")
      .update(values)
      .eq("id", draftId)
      .eq("status", "draft")
      .select("id")
      .maybeSingle();
    if (error) throw error;
    if (!data) {
      throw new PublicApiError("Ce brouillon n’est plus modifiable. Rechargez la page.", 409);
    }
    return;
  }

  const { error } = await supabaseAdmin.from("information_agent_email_templates").insert({
    ...values,
    status: "draft",
    created_by: adminId,
  });
  if (error) throw error;
}

async function publishDraft({ adminId, draftId }: { adminId: string; draftId: string }) {
  const { data: draft, error: draftError } = await supabaseAdmin
    .from("information_agent_email_templates")
    .select("name,subject_template,blocks,status,revision")
    .eq("id", draftId)
    .single();
  if (draftError) throw draftError;
  if (draft.status !== "draft") {
    throw new PublicApiError("Ce template n’est plus un brouillon.", 409);
  }
  if (Number(draft.revision) < MIN_COMPLIANT_TEMPLATE_REVISION) {
    throw new PublicApiError(
      `Ce brouillon est antérieur à la révision ${MIN_COMPLIANT_TEMPLATE_REVISION} : un modèle publié avant elle serait ignoré. Appliquez la migration de mise en conformité des gabarits.`,
      409,
    );
  }
  const content = parseInformationAgentEmailTemplateContent({
    name: draft.name,
    subjectTemplate: draft.subject_template,
    blocks: draft.blocks,
  });
  // Aucune mention commerciale dans un modèle publié (objet et blocs, variables remplacées).
  assertNoInformationAgentCommercialMention(
    [
      content.subjectTemplate,
      ...content.blocks.map((block) => block.content),
      renderInformationAgentEmailContent({
        template: content,
        values: Object.fromEntries(
          INFORMATION_AGENT_EMAIL_VARIABLES.map((variable) => [variable.key, variable.example]),
        ) as Record<(typeof INFORMATION_AGENT_EMAIL_VARIABLES)[number]["key"], string>,
      }).bodyText,
    ].join("\n\n"),
  );

  const { error } = await supabaseAdmin.rpc("publish_information_agent_email_template", {
    p_admin_id: adminId,
    p_template_id: draftId,
  });
  if (error) throw error;
}

async function previewTemplate(template: InformationAgentEmailTemplateContent) {
  const previewAppUrl =
    resolveSiteOrigin(process.env, "https://immojudis.com") ?? "https://immojudis.com";
  const exampleOrigin = informationAgentAddressOrigin({
    sourceName: "licitor",
    sourceUrl: "https://www.licitor.com/annonce/exemple.html",
    observedAt: new Date(),
  });
  const renderedContent = renderInformationAgentEmailContent({
    template,
    appUrl: previewAppUrl,
    values: Object.fromEntries(
      INFORMATION_AGENT_EMAIL_VARIABLES.map((variable) => [variable.key, variable.example]),
    ) as Record<(typeof INFORMATION_AGENT_EMAIL_VARIABLES)[number]["key"], string>,
  });
  const renderedEmail = await renderInformationRequestEmail({
    subject: renderedContent.subject,
    bodyText: renderedContent.bodyText,
    replyTo: "enquete+exemple@reponses.immojudis.com",
    caseReference: "IJ-EXEMPLE",
    appUrl: previewAppUrl,
    // The legal footer is added to every real send; show it so the template can be validated whole.
    // Ce qui manque à la configuration apparaît en repère « à configurer » (l'aperçu du modèle ne bloque rien).
    legalFooter: buildInformationAgentLegalFooter({
      appUrl: previewAppUrl,
      email: null,
      addressOrigin: exampleOrigin,
      saleReference: "Appartement T3 à Bordeaux — Tribunal judiciaire de Bordeaux",
      // Le modèle des professionnels part à l'avocat poursuivant : son pied annonce l'affichage des réponses.
      recipientKind: "source_lawyer",
      preview: { blockers: [] },
    }),
  });
  return {
    preview: {
      subject: renderedContent.subject,
      bodyText: renderedContent.bodyText,
      html: renderedEmail.html,
      text: renderedEmail.text,
    },
  };
}

function templateSummaryFromRow(row: TemplateRow): InformationAgentEmailTemplateSummary {
  const content = parseInformationAgentEmailTemplateContent({
    name: row.name,
    subjectTemplate: row.subject_template,
    blocks: row.blocks,
  });
  return {
    id: row.id,
    revision: Number(row.revision),
    status: row.status as InformationAgentEmailTemplateSummary["status"],
    ...content,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    publishedAt: row.published_at,
  };
}
