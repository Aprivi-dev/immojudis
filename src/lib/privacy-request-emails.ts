import type { ResendEmailMessage } from "@/lib/email-alerts";
import {
  emailButton,
  emailHeading,
  emailKeyValueRows,
  emailLayout,
  emailLink,
  emailParagraph,
  emailPanel,
  emailPreheaderFrom,
} from "@/lib/email-layout";
import { formatDate, formatDateTime } from "@/lib/format/dates";
import { lowerFirst } from "@/lib/format/text";
import { escapeHtml } from "@/lib/guards";
import {
  CONTRACT_WITHDRAWAL_RESPONSE_DAYS,
  privacyResponseDelayLabel,
} from "@/lib/privacy-deadline";
import {
  privacyRequestTypeLabel,
  WITHDRAWAL_RECEIPT_LABELS,
  WITHDRAWAL_TARGET_NAMES,
  withdrawalTargetDescription,
  withdrawalSentAt,
  withdrawalTargetSummary,
  type PrivacyRequestType,
  type WithdrawalTarget,
} from "@/lib/privacy-request-types";

/**
 * Emails de suivi d'une demande de droits (module pur : aucune lecture de la base ni de
 * l'environnement ; l'envoi est dans `privacy-request-notifications.ts`).
 *
 * - À l'exploitation (`OPERATIONS_ALERT_EMAIL_TO`) : nature, dates et lien vers Conformité. JAMAIS
 *   l'adresse ni le message du demandeur.
 * - Au demandeur : accusé de réception au dépôt (pour une rétractation, il reprend le message de la
 *   personne, la seule donnée saisie par elle dans ces emails), puis email de clôture. Pour un effacement, l'email de
 *   clôture reprend mot pour mot la politique de confidentialité publiée (`src/routes/privacy.tsx` ;
 *   `privacy-request-emails.test.ts` vérifie que chaque citation y figure toujours).
 */

/** « Effacement du compte et exceptions » de la politique de confidentialité, cité tel quel. */
export const ACCOUNT_ERASURE_POLICY_TEXT =
  "La suppression du compte entraîne la suppression en cascade des favoris, alertes, rapports, notes, journal des emails liés à votre compte et principaux espaces personnels. Les données strictement nécessaires à une obligation comptable, à la preuve d’un contrat, au traitement d’une demande ou à la défense d’un droit sont isolées et conservées jusqu’à l’expiration de leur durée, puis purgées automatiquement.";

/** Lignes du tableau des traitements de la politique : finalité, puis durée de conservation, citées telles quelles. */
export const ACCOUNT_ERASURE_RETAINED_ROWS: ReadonlyArray<
  readonly [purpose: string, retention: string]
> = [
  [
    "Commande et accès payant",
    "Preuves contractuelles et comptables jusqu’à 10 ans ; données carte conservées par Stripe, pas par Immojudis",
  ],
  ["Exercice des droits et rétractation", "Demandes clôturées supprimées après 5 ans"],
];

/** Phrase de la page de demande du professionnel (`/api/information-agent/rights`), citée telle quelle. */
export const PROFESSIONAL_ERASURE_KEPT_TEXT =
  "Votre adresse restera sur la liste des contacts à ne plus solliciter.";

const CNIL_COMPLAINT_URL = "https://www.cnil.fr/fr/plaintes";

export type PrivacyRequestSubjectKind = "account" | "information_agent_professional";

type Envelope = { from: string; to: string; appUrl: string };

/**
 * Faits d'une demande, communs aux trois emails. Une rétractation porte toujours son contrat concerné, le
 * prénom et le nom déclarés et le message de la personne (nuls s'ils manquent) ; les autres types n'en ont
 * pas.
 */
export type PrivacyRequestFacts = {
  submittedAt: string;
  dueAt: string;
  subjectKind: PrivacyRequestSubjectKind;
} & (
  | {
      requestType: "contract_withdrawal";
      withdrawal: WithdrawalTarget;
      declarant: string | null;
      message: string | null;
    }
  | {
      requestType: Exclude<PrivacyRequestType, "contract_withdrawal">;
      withdrawal?: never;
      declarant?: never;
      message?: never;
    }
);

const SIGNATURE_TEXT = ["Cordialement,", "L’équipe Immojudis"];
const SIGNATURE = emailParagraph("Cordialement,<br />L’équipe Immojudis", { marginBottom: 0 });

function subjectKindLabel(kind: PrivacyRequestSubjectKind): string {
  return kind === "account" ? "Titulaire d’un compte" : "Professionnel contacté, sans compte";
}

/** Email interne à l'exploitation : une demande vient d'être déposée. */
export function buildPrivacyRequestOperatorMessage(
  facts: PrivacyRequestFacts,
  { from, to, appUrl }: Envelope,
): ResendEmailMessage {
  const label = privacyRequestTypeLabel(facts.requestType);
  const panelUrl = `${appUrl}/admin/compliance`;
  const subject = `[Immojudis] Nouvelle demande de droits : ${label}`;
  const rows = [
    ["Nature", label],
    ["Demandeur", subjectKindLabel(facts.subjectKind)],
    ["Déposée le", formatDate(facts.submittedAt)],
    ["Échéance", `${formatDate(facts.dueAt)} (${privacyResponseDelayLabel(facts.requestType)})`],
  ] as const;
  const privacyNote =
    "L’adresse et le message du demandeur ne sont pas repris ici : ils se lisent dans Conformité.";
  const text = [
    "Nouvelle demande de droits",
    "",
    ...rows.map(([key, value]) => `${key} : ${value}`),
    "",
    `Traiter la demande : ${panelUrl}`,
    "",
    privacyNote,
  ].join("\n");
  const html = emailLayout({
    title: subject,
    preheader: emailPreheaderFrom(`${label} · échéance ${formatDate(facts.dueAt)}`),
    content: [
      emailHeading("Nouvelle demande de droits"),
      emailKeyValueRows(rows),
      emailButton(panelUrl, "Ouvrir Conformité"),
      emailParagraph(escapeHtml(privacyNote), {
        tone: "muted",
        size: "caption",
        marginBottom: 0,
      }),
    ].join(""),
    // Email interne : le cadre commun sans pied (comme les alertes d'exploitation).
    footer: null,
  });
  return { from, to, replyTo: null, subject, html, text };
}

type AcknowledgementContent = {
  subject: string;
  preheader: string;
  intro: string;
  rows: ReadonlyArray<readonly [label: string, value: string]>;
  /** Message de la personne, repris tel quel après le tableau ; jamais dans l'objet ni l'aperçu. */
  message: string | null;
};

function responseDueValue(facts: PrivacyRequestFacts): string {
  return `${formatDate(facts.dueAt)} (${privacyResponseDelayLabel(facts.requestType)})`;
}

function requestAcknowledgement(facts: PrivacyRequestFacts): AcknowledgementContent {
  const label = privacyRequestTypeLabel(facts.requestType);
  return {
    subject: `Nous avons bien reçu votre demande : ${label}`,
    preheader: `Demande enregistrée le ${formatDate(facts.submittedAt)}, réponse au plus tard le ${formatDate(facts.dueAt)}.`,
    intro:
      "Nous avons bien reçu votre demande. Elle est enregistrée et sera traitée au plus tard à l’échéance indiquée.",
    rows: [
      ["Nature de la demande", label],
      ["Déposée le", formatDate(facts.submittedAt)],
      ["Échéance de réponse", responseDueValue(facts)],
    ],
    message: null,
  };
}

/**
 * Rétractation : la déclaration telle que la page « Renoncer au contrat » l'a reçue (contrat concerné,
 * prénom et nom, heure d'envoi `submittedAt` à Paris, message de la personne), avec les intitulés de son
 * écran de confirmation, sans rien dire de l'issue (ni montant ni délai de remboursement, ni appréciation
 * du droit). Une demande ancienne sans prénom ni nom n'a pas cette ligne.
 */
function withdrawalAcknowledgement(
  facts: PrivacyRequestFacts & { requestType: "contract_withdrawal" },
): AcknowledgementContent {
  const { withdrawal } = facts;
  const submittedAt = formatDateTime(facts.submittedAt);
  const sentAt = withdrawalSentAt(facts.submittedAt);
  return {
    subject: `Votre rétractation est enregistrée : ${lowerFirst(WITHDRAWAL_TARGET_NAMES[withdrawal.kind])}`,
    preheader: `Rétractation envoyée le ${submittedAt}, heure de Paris.`,
    intro: `Nous avons enregistré votre rétractation le ${sentAt}. Elle porte sur votre ${lowerFirst(withdrawalTargetDescription(withdrawal))}. Nous vous répondrons par email au plus tard à l’échéance indiquée ci-dessous.`,
    rows: [
      ["Nature de la demande", privacyRequestTypeLabel(facts.requestType)],
      [WITHDRAWAL_RECEIPT_LABELS.contract, withdrawalTargetSummary(withdrawal)],
      ...(facts.declarant ? [[WITHDRAWAL_RECEIPT_LABELS.declarant, facts.declarant] as const] : []),
      [WITHDRAWAL_RECEIPT_LABELS.sentAt, sentAt],
      // « 14 jours après l'envoi » : ne se confond pas avec le délai de rétractation.
      [
        "Échéance de réponse",
        `${formatDate(facts.dueAt)} (${CONTRACT_WITHDRAWAL_RESPONSE_DAYS} jours après l’envoi)`,
      ],
    ],
    message: facts.message?.trim() ? facts.message : null,
  };
}

const MESSAGE_HEADING = `${WITHDRAWAL_RECEIPT_LABELS.message} :`;

/** Accusé de réception au demandeur : celui d'une rétractation, ou l'accusé commun des autres demandes. */
export function buildPrivacyRequestAcknowledgementMessage(
  facts: PrivacyRequestFacts,
  { from, to, appUrl }: Envelope,
): ResendEmailMessage {
  const { subject, preheader, intro, rows, message } =
    facts.requestType === "contract_withdrawal"
      ? withdrawalAcknowledgement(facts)
      : requestAcknowledgement(facts);
  const rightsUrl = `${appUrl}/mes-droits`;
  const follow =
    facts.subjectKind === "account"
      ? "Vous pouvez suivre son avancement depuis l’espace Mes droits de votre compte."
      : "La réponse vous sera adressée à cette adresse email.";
  const text = [
    "Bonjour,",
    "",
    intro,
    "",
    ...rows.map(([key, value]) => `${key} : ${value}`),
    ...(message ? ["", MESSAGE_HEADING, message] : []),
    "",
    follow,
    ...(facts.subjectKind === "account" ? [rightsUrl] : []),
    "",
    ...SIGNATURE_TEXT,
  ].join("\n");
  const html = emailLayout({
    title: subject,
    preheader: emailPreheaderFrom(preheader),
    content: [
      emailParagraph("Bonjour,"),
      emailParagraph(escapeHtml(intro)),
      emailKeyValueRows(rows),
      // Les précisions, citées dans un encadré : un texte saisi ne se confond pas avec l'email.
      ...(message
        ? [
            emailParagraph(MESSAGE_HEADING, { marginBottom: 8, weight: 700 }),
            emailPanel(emailParagraph(escapeHtml(message).replace(/\r\n?|\n/g, "<br />"))),
          ]
        : []),
      emailParagraph(escapeHtml(follow)),
      ...(facts.subjectKind === "account" ? [emailButton(rightsUrl, "Suivre ma demande")] : []),
      SIGNATURE,
    ].join(""),
    footer: {},
  });
  return { from, to, subject, html, text };
}

export type PrivacyRequestClosure = {
  status: "completed" | "rejected";
  closedAt: string;
  /** Exécution de l'effacement (compte ou professionnel) : l'email dit ce qui a été effacé et ce qui reste. */
  erasureExecuted: boolean;
  /** Réponse de l'équipe au demandeur (suites données, motifs d'un refus), texte brut. */
  response: string | null;
};

/** Email de clôture : demande traitée ou refusée. */
export function buildPrivacyRequestClosureMessage(
  facts: PrivacyRequestFacts,
  closure: PrivacyRequestClosure,
  { from, to, appUrl }: Envelope,
): ResendEmailMessage {
  const label = privacyRequestTypeLabel(facts.requestType);
  const completed = closure.status === "completed";
  const subject = completed
    ? `Votre demande a été traitée : ${label}`
    : `Votre demande est clôturée : ${label}`;
  const intro = completed
    ? `Votre demande « ${label} », déposée le ${formatDate(facts.submittedAt)}, a été traitée le ${formatDate(closure.closedAt)}.`
    : `Votre demande « ${label} », déposée le ${formatDate(facts.submittedAt)}, a été clôturée le ${formatDate(closure.closedAt)} sans que nous puissions y donner suite.`;
  const accountErased = closure.erasureExecuted && facts.subjectKind === "account";
  const professionalErased =
    closure.erasureExecuted && facts.subjectKind === "information_agent_professional";

  const textBlocks: string[][] = [["Bonjour,", "", intro]];
  const htmlBlocks: string[] = [emailParagraph("Bonjour,"), emailParagraph(escapeHtml(intro))];

  if (accountErased) {
    const done = "Votre compte Immojudis et les données qui y sont liées ont été effacés.";
    const kept =
      "Comme l’indique notre politique de confidentialité, certaines données sont conservées pour une durée limitée :";
    textBlocks.push([
      done,
      "",
      ACCOUNT_ERASURE_POLICY_TEXT,
      "",
      kept,
      ...ACCOUNT_ERASURE_RETAINED_ROWS.map(([purpose, retention]) => `- ${purpose} : ${retention}`),
    ]);
    htmlBlocks.push(
      emailParagraph(escapeHtml(done)),
      emailParagraph(escapeHtml(ACCOUNT_ERASURE_POLICY_TEXT)),
      emailParagraph(escapeHtml(kept), { marginBottom: 8 }),
      emailKeyValueRows(ACCOUNT_ERASURE_RETAINED_ROWS),
    );
  }
  if (professionalErased) {
    const done =
      "Les messages, dossiers et pièces de l’agent d’information liés à votre adresse ont été effacés.";
    textBlocks.push([done, PROFESSIONAL_ERASURE_KEPT_TEXT]);
    htmlBlocks.push(emailParagraph(escapeHtml(`${done} ${PROFESSIONAL_ERASURE_KEPT_TEXT}`)));
  }
  if (closure.response?.trim()) {
    const response = closure.response.trim();
    textBlocks.push(["Réponse de notre équipe :", response]);
    htmlBlocks.push(
      emailParagraph("Réponse de notre équipe :", { marginBottom: 8, weight: 700 }),
      emailParagraph(escapeHtml(response).replace(/\n/g, "<br />")),
    );
  }
  // Une demande RGPD refusée : la personne peut saisir la CNIL (art. 12.4 RGPD). La rétractation relève du
  // droit de la consommation, pas de la CNIL.
  if (!completed && facts.requestType !== "contract_withdrawal") {
    const cnil = "Vous pouvez introduire une réclamation auprès de la CNIL :";
    textBlocks.push([`${cnil} ${CNIL_COMPLAINT_URL}`]);
    htmlBlocks.push(
      emailParagraph(
        `${escapeHtml(cnil)} ${emailLink(CNIL_COMPLAINT_URL, escapeHtml("www.cnil.fr/fr/plaintes"))}`,
      ),
    );
  }
  if (facts.subjectKind === "account" && !accountErased) {
    const rightsUrl = `${appUrl}/mes-droits`;
    textBlocks.push([`Retrouvez cette demande dans Mes droits : ${rightsUrl}`]);
    htmlBlocks.push(emailButton(rightsUrl, "Voir mes demandes", { variant: "secondary" }));
  }
  textBlocks.push(SIGNATURE_TEXT);
  htmlBlocks.push(SIGNATURE);

  return {
    from,
    to,
    subject,
    text: textBlocks.map((block) => block.join("\n")).join("\n\n"),
    html: emailLayout({
      title: subject,
      preheader: emailPreheaderFrom(intro),
      content: htmlBlocks.join(""),
      footer: {},
    }),
  };
}
