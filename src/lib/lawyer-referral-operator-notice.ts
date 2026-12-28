import "server-only";
import type { ResendEmailMessage } from "@/lib/email-alerts";
import {
  emailButton,
  emailHeading,
  emailKeyValueRows,
  emailLayout,
  emailParagraph,
  emailPreheaderFrom,
} from "@/lib/email-layout";
import { formatDate } from "@/lib/format/dates";
import { escapeHtml } from "@/lib/guards";
import { errorCode } from "@/lib/log-error-code";
import { resolveOperationalAlertEmailConfig } from "@/lib/operational-alerts";
import { sendTrackedEmail } from "@/lib/send-tracked-email";
import { resolveSiteOrigin } from "@/lib/site-url";

const DEFAULT_ORIGIN = "https://immojudis.com";

/**
 * Tout ce que l'email peut dire : la vente, et si un avocat est proposé. JAMAIS le nom, l'adresse, le
 * téléphone, le message, le financement ni l’enchère plafond de l’acheteur, ni le nom de l'avocat :
 * ils se lisent dans l'administration.
 */
export type LawyerReferralNoticeFacts = {
  saleTitle: string;
  tribunal: string | null;
  saleDate: string | null;
  lawyerProposed: boolean;
};

/** Email interne à l'exploitation : une demande de mise en relation vient d'arriver. */
export function buildLawyerReferralOperatorMessage(
  facts: LawyerReferralNoticeFacts,
  { from, to, appUrl }: { from: string; to: string; appUrl: string },
): ResendEmailMessage {
  const title = "Nouvelle demande de mise en relation";
  const subject = `[Immojudis] ${title}`;
  const panelUrl = `${appUrl}/admin/lawyers`;
  const intro = "Un acheteur demande à être mis en relation avec un avocat.";
  const rows = [
    ["Vente", facts.saleTitle],
    ["Tribunal", facts.tribunal ?? "à préciser"],
    ["Date de la vente", formatDate(facts.saleDate, "à préciser")],
    [
      "À faire",
      facts.lawyerProposed
        ? "un avocat est proposé, il reste à lui envoyer la demande"
        : "aucun avocat n’est proposé, la demande est à traiter à la main",
    ],
  ] as const;
  const privacyNote =
    "Les coordonnées de l’acheteur et le nom de l’avocat ne sont pas repris ici : ils se lisent dans l’écran Avocats.";
  const text = [
    title,
    "",
    intro,
    "",
    ...rows.map(([key, value]) => `${key} : ${value}`),
    "",
    `Ouvrir l’écran Avocats : ${panelUrl}`,
    "",
    privacyNote,
  ].join("\n");
  const html = emailLayout({
    title: subject,
    preheader: emailPreheaderFrom(facts.saleTitle),
    content: [
      emailHeading(title),
      emailParagraph(escapeHtml(intro)),
      emailKeyValueRows(rows),
      emailButton(panelUrl, "Ouvrir l’écran Avocats"),
      emailParagraph(escapeHtml(privacyNote), {
        tone: "muted",
        size: "caption",
        marginBottom: 0,
      }),
    ].join(""),
    footer: null,
  });
  return { from, to, replyTo: null, subject, html, text };
}

/**
 * Prévient l'exploitation (canal `OPERATIONS_ALERT_EMAIL_TO`) d'une demande nouvelle. Sans adresse
 * réglée, rien ne part. Ne lève jamais : un échec est journalisé par son code, sans adresse ni message.
 * Pas de reprise automatique : la demande est enregistrée et reste visible sur l'accueil de
 * l'administration.
 */
export async function notifyLawyerReferralReceived(
  requestId: string,
  facts: LawyerReferralNoticeFacts,
  env: Pick<NodeJS.ProcessEnv, string> = process.env,
): Promise<void> {
  try {
    const config = resolveOperationalAlertEmailConfig(env);
    if (!config) return;
    const appUrl = resolveSiteOrigin(env, DEFAULT_ORIGIN) ?? DEFAULT_ORIGIN;
    for (const to of config.to) {
      try {
        await sendTrackedEmail({
          apiKey: config.apiKey,
          idempotencyKey: `lawyer-referral-operator-${requestId}-${to}`.slice(0, 256),
          fetchImpl: fetch,
          message: buildLawyerReferralOperatorMessage(facts, { from: config.from, to, appUrl }),
          category: "operations",
          templateKey: "lawyer_referral_operator",
        });
      } catch (error) {
        // Une adresse en échec n'empêche pas les suivantes.
        logFailure(error);
      }
    }
  } catch (error) {
    logFailure(error);
  }
}

function logFailure(error: unknown) {
  console.error(
    JSON.stringify({ scope: "lawyer-referral-operator-notice", code: errorCode(error) }),
  );
}
