import { containsInformationAgentAccountInvitation } from "../src/lib/information-agent-email-template";
import {
  INFORMATION_AGENT_CNIL_COMPLAINT_URL,
  informationAgentLegalFooterLines,
  informationAgentLegalFooterSections,
  type InformationAgentLegalFooter,
  type InformationAgentReplyDisplay,
} from "../src/lib/information-agent-compliance";
import type { QuestionFirstLayout } from "../src/lib/information-agent/question-first-message";
import {
  emailLayout,
  emailLink,
  emailPanel,
  emailParagraph,
  escapeEmailHtml,
} from "../src/lib/email-layout";

export type InformationRequestEmailProps = {
  subject: string;
  bodyText: string;
  replyTo: string;
  caseReference: string;
  /** Origine du site, pour les liens absolus construits par l'appelant (non affichée dans le message). */
  appUrl?: string;
  contributionUrl?: string;
  /** GDPR art. 14 information and one-click objection link, mandatory for real sends. */
  legalFooter?: InformationAgentLegalFooter;
  /**
   * Message « question en tête » (`question-first-message.ts`) : le lien du formulaire suit aussitôt les questions, et
   * l'origine de l'adresse passe sous les consignes, avant la signature. Absent : le message habituel.
   */
  questionFirst?: QuestionFirstLayout | null;
};

/**
 * Version du rendu, inscrite avec chaque envoi. v15 (27/11/2026) : les mentions sous la signature et la note du
 * dépôt privé ne promettent plus de relecture avant toute mise à jour ; elle permet de retrouver les messages
 * envoyés sous l'ancienne promesse. v16 (29/11/2026) : la mention sous la signature et la rubrique « Envoi
 * automatique » du pied comptent les pièces jointes parmi ce qui peut être repris sans relecture ; jusqu'à la v15,
 * elles en semblaient exclues. v17 : cette rubrique dit à qui l'outil écrit, et sa variante des professionnels autres
 * que l'avocat poursuivant annonce la relecture de leur réponse, comme la mention sous la signature. v18 : cette
 * variante ne vaut plus que pour un rôle non établi ; les dates de visite s'ajoutent à ce qui peut être repris.
 */
export const INFORMATION_REQUEST_EMAIL_TEMPLATE_VERSION = "information_request_v18";

/** Aperçu de la messagerie sous l'objet : ce qu'on attend, et que c'est facultatif. */
export const INFORMATION_REQUEST_PREHEADER =
  "Quelques points sur une annonce ; répondre est facultatif.";

type BodyBlock =
  | { kind: "paragraph"; lines: string[] }
  | { kind: "questions"; lines: string[] }
  | { kind: "sale"; lines: string[] };

const e = escapeEmailHtml;

/**
 * Message de l'agent d'information, en forme de courrier : formule d'appel, présentation d'Immojudis
 * et origine de l'adresse, vente concernée, questions, consignes de réponse, signature ; la référence
 * de suivi et le pied juridique (art. 14 RGPD) viennent après la carte, dans l'encadré du pied.
 *
 * Les textes (corps du modèle, pied juridique de `information-agent-compliance.ts`, phrase d'origine)
 * ne sont ni réécrits ni abrégés : seuls leur place et leur mise en page changent. Cadre commun
 * (logo, carte, mode sombre) : `emailLayout()`. Pas de lien vers le site, hors opposition, dépôt
 * privé et politique de confidentialité (garde `information-agent-commercial-guard.ts`). Le dépôt
 * privé est une ligne de texte après les consignes de réponse : ni encadré doré ni bouton, qui
 * évoqueraient un hameçonnage, et aucune invitation à joindre des pièces (C13 et J15 du 14/11/2026).
 */
export function buildInformationRequestParts(props: InformationRequestEmailProps): {
  html: string;
  text: string;
} {
  const { subject, bodyText, replyTo, caseReference, contributionUrl, legalFooter } = props;
  const questionFirst = Boolean(props.questionFirst);
  const blocks = withOrigin(parseBodyBlocks(bodyText), legalFooter, questionFirst);
  const deposit = questionFirst ? QUESTION_FIRST_DEPOSIT : LETTER_DEPOSIT;
  const replyHref = `mailto:${replyTo}`;
  // Après le premier paragraphe qui suit les questions (« Répondre est facultatif… »), sinon à la fin.
  const lastQuestions = blocks.map((block) => block.kind).lastIndexOf("questions");
  const depositIndex =
    lastQuestions >= 0
      ? Math.min(lastQuestions + (questionFirst ? 0 : 1), blocks.length - 1)
      : blocks.length - 1;

  const body: string[] = [];
  blocks.forEach((block, index) => {
    body.push(blockHtml(block, index === blocks.length - 1 && index !== depositIndex));
    if (contributionUrl && index === depositIndex) body.push(depositHtml(contributionUrl, deposit));
  });
  if (contributionUrl && blocks.length === 0) body.push(depositHtml(contributionUrl, deposit));
  // Une ligne sous la signature : le destinataire n'a pas à descendre jusqu'au pied pour s'opposer.
  if (legalFooter?.optOutUrl) body.push(optOutLineHtml(legalFooter.optOutUrl));

  const legalHtml = legalFooter ? legalFooterHtml(legalFooter) : { panels: "", links: [] };
  const html = emailLayout({
    title: subject,
    preheader: INFORMATION_REQUEST_PREHEADER,
    siteLinks: false,
    content: body.join(""),
    footer: {
      extraHtml: [
        emailParagraph(`Référence de suivi : ${e(caseReference)}`, {
          tone: "muted",
          size: "caption",
          marginBottom: 4,
        }),
        emailParagraph(`Adresse de réponse : ${emailLink(replyHref, e(replyTo))}`, {
          tone: "muted",
          size: "caption",
          marginBottom: 16,
        }),
        legalHtml.panels,
        emailParagraph(noticeLines(props).map(e).join("<br>"), {
          tone: "muted",
          size: "caption",
          marginBottom: legalHtml.links.length ? 12 : 0,
        }),
      ].join(""),
      links: legalHtml.links,
    },
  });

  const text = textVersion({ blocks, depositIndex, props });
  return { html, text };
}

/**
 * Mentions de transparence du pied (IA, rôle d'Immojudis, pièces). La réponse par email d'un professionnel au type
 * établi, pièces jointes comprises, peut être publiée sans relecture (`auto-publication-policy.ts`) ; un contact au
 * rôle non établi lit que la sienne est relue, le greffe garde la mention commune. La ligne sur les pièces reste
 * telle quelle, pour ne pas inviter à en joindre.
 */
const AI_READING_NOTICE =
  "Immojudis n’agit pas au nom d’un tribunal. Une IA aide à lire et classer les réponses et leurs pièces jointes.";
const unreviewedNotice = (reply: string) =>
  `Certaines informations d’${reply}, pièces jointes comprises, peuvent être reprises sur la fiche sans relecture préalable par notre équipe ; les autres sont relues avant toute mise à jour.`;
const REVIEWED_REPLY_NOTICE =
  "Notre équipe relit chaque information avant toute mise à jour de la fiche.";
const NO_DOCUMENTS_NOTICE =
  "Inutile de nous transmettre des pièces : nous indiquer où les consulter suffit.";

function publicationNotice(display: InformationAgentReplyDisplay | null | undefined): string {
  if (display === "professional") return REVIEWED_REPLY_NOTICE;
  return unreviewedNotice(
    !display || display === "source_lawyer" || display === "court_registry"
      ? "une réponse par email de l’avocat poursuivant"
      : "une réponse par email",
  );
}

function noticeLines({ questionFirst, legalFooter }: InformationRequestEmailProps): string[] {
  const notice = `${AI_READING_NOTICE} ${publicationNotice(legalFooter?.replyDisplay)}`;
  // La dernière ligne contredirait une demande qui accepte les pièces du dossier.
  return questionFirst?.asksDocuments ? [notice] : [notice, NO_DOCUMENTS_NOTICE];
}

const POLICY_LABEL = "Politique de confidentialité et vos droits";
const CNIL_LABEL = "Réclamation auprès de la CNIL";
const OPT_OUT_LABEL = "Ne plus être contacté";

function optOutLineHtml(optOutUrl: string): string {
  return emailParagraph(emailLink(optOutUrl, e(OPT_OUT_LABEL)), {
    tone: "muted",
    size: "caption",
    marginBottom: 0,
  });
}

/**
 * Le message à un greffe n'a pas de phrase d'origine en ouverture : « Pourquoi vous ? » n'y est pas
 * répété, l'origine reste dans « Vos données » du pied.
 */
function withOrigin(
  blocks: BodyBlock[],
  legalFooter: InformationAgentLegalFooter | undefined,
  questionFirst: boolean,
): BodyBlock[] {
  if (!legalFooter?.addressOrigin || typeof legalFooter.courtRegistryDailyCap === "number") {
    return blocks;
  }
  const origin: BodyBlock = { kind: "paragraph", lines: [legalFooter.addressOrigin] };
  if (questionFirst) return [...blocks.slice(0, -1), origin, ...blocks.slice(-1)];
  const saleIndex = blocks.findIndex((block) => block.kind === "sale");
  const lead = saleIndex > 0 ? blocks[saleIndex - 1] : null;
  if (lead?.kind === "paragraph") {
    // La présentation d'Immojudis se termine par la phrase qui annonce la vente (« … sur cette vente : ») :
    // l'origine de l'adresse s'intercale entre les deux, sans toucher à un mot.
    const text = lead.lines.join(" ");
    const cut = text.lastIndexOf(". ");
    const split: BodyBlock[] =
      cut > 0 && text.endsWith(":")
        ? [
            { kind: "paragraph", lines: [text.slice(0, cut + 1)] },
            origin,
            { kind: "paragraph", lines: [text.slice(cut + 2)] },
          ]
        : [origin, lead];
    return [...blocks.slice(0, saleIndex - 1), ...split, ...blocks.slice(saleIndex)];
  }
  // Sans bloc « vente » : après la formule d'appel et le paragraphe de présentation.
  const at = Math.min(2, blocks.length);
  return [...blocks.slice(0, at), origin, ...blocks.slice(at)];
}

function blockHtml(block: BodyBlock, last: boolean): string {
  const marginBottom = last ? 0 : 16;
  if (block.kind === "questions") {
    const items = block.lines
      .map(
        (line) =>
          `<li class="ej-body" style="margin:0 0 8px;">${e(line.replace(/^[-•]\s*/, ""))}</li>`,
      )
      .join("");
    return `<ul class="ej-body" style="margin:0 0 16px;padding-left:20px;font-size:16px;line-height:24px;">${items}</ul>`;
  }
  if (block.kind === "sale") {
    return emailPanel(
      block.lines
        .map((line) => {
          const [label, value] = splitSaleLine(line);
          return emailParagraph(label ? `${e(label)} : <strong>${e(value)}</strong>` : e(value), {
            size: "fact",
            marginBottom: 8,
          });
        })
        .join(""),
    );
  }
  return emailParagraph(block.lines.map(e).join("<br>"), { marginBottom });
}

function splitSaleLine(line: string): [string | null, string] {
  const separatorIndex = line.indexOf(":");
  return separatorIndex >= 0
    ? [line.slice(0, separatorIndex).trim(), line.slice(separatorIndex + 1).trim()]
    : [null, line];
}

function depositHost(contributionUrl: string): string {
  try {
    return new URL(contributionUrl).host.replace(/^www\./, "");
  } catch {
    return "";
  }
}

type DepositWording = { lead: string; link: string; note: string };

// Le dépôt privé n'est jamais publié automatiquement (motif `not_email_reply` de `auto-publication-policy.ts`).
const LETTER_DEPOSIT: DepositWording = {
  lead: "Vous pouvez aussi répondre dans",
  link: "l’espace privé de ce dossier",
  note: "Ce lien est propre à ce dossier. Ce qui y est déposé est relu par notre équipe avant toute publication.",
};
// Juste sous les questions, aucun mot de `SIGNAL_WORD_RE` (own-message.ts : « sans », « plus », « publication ») :
// cité sous une réponse, il passerait pour elle. La relecture du dépôt est dite plus bas, dans le corps du modèle.
const QUESTION_FIRST_DEPOSIT: DepositWording = {
  lead: "Réponse rapide :",
  link: "le formulaire de cette vente",
  note: "Ce lien est propre à ce dossier.",
};

/** « Vous pouvez aussi répondre dans <lien>, sur immojudis.com ». */
function depositHtml(contributionUrl: string, { lead, link, note }: DepositWording): string {
  const host = depositHost(contributionUrl);
  return emailParagraph(
    `${e(lead)} ${emailLink(contributionUrl, e(link))}${host ? `, sur ${e(host)}` : ""}. ${e(note)}`,
  );
}

function depositText(contributionUrl: string, { lead, link, note }: DepositWording): string {
  const host = depositHost(contributionUrl);
  return `${lead} ${link}${host ? `, sur ${host}` : ""} : ${contributionUrl}\n${note}`;
}

/** Pied juridique : sections de l'art. 14 dans un encadré, opposition dans un encadré doré à part. */
function legalFooterHtml(footer: InformationAgentLegalFooter): {
  panels: string;
  links: Array<{ text: string; href: string }>;
} {
  const sections = informationAgentLegalFooterSections(footer);
  const section = (label: string, text: string) =>
    emailParagraph(`<strong>${e(label)}</strong> ${e(text)}`, {
      tone: "muted",
      size: "caption",
      marginBottom: 10,
    });
  const regular = sections.filter((entry) => entry.label !== "Opposition :");
  const objection = sections.filter((entry) => entry.label === "Opposition :");
  const panels =
    emailPanel(regular.map((entry) => section(entry.label, entry.text)).join("")) +
    objection
      .map((entry) =>
        emailPanel(
          section(entry.label, entry.text) +
            emailParagraph(emailLink(footer.optOutUrl, e(OPT_OUT_LABEL)), {
              size: "fact",
              marginBottom: 14,
            }),
          "gold",
        ),
      )
      .join("");
  return {
    panels,
    links: [
      { text: POLICY_LABEL, href: footer.privacyUrl },
      { text: CNIL_LABEL, href: INFORMATION_AGENT_CNIL_COMPLAINT_URL },
    ],
  };
}

function textVersion({
  blocks,
  depositIndex,
  props,
}: {
  blocks: BodyBlock[];
  depositIndex: number;
  props: InformationRequestEmailProps;
}): string {
  const { replyTo, caseReference, contributionUrl, legalFooter } = props;
  const deposit = props.questionFirst ? QUESTION_FIRST_DEPOSIT : LETTER_DEPOSIT;
  const out: string[] = [];
  blocks.forEach((block, index) => {
    if (block.kind === "questions") {
      out.push(block.lines.map((line) => `- ${line.replace(/^[-•]\s*/, "")}`).join("\n"));
    } else {
      out.push(block.lines.join("\n"));
    }
    if (contributionUrl && index === depositIndex) {
      out.push(depositText(contributionUrl, deposit));
    }
  });
  if (contributionUrl && blocks.length === 0) out.push(depositText(contributionUrl, deposit));
  if (legalFooter?.optOutUrl) out.push(`${OPT_OUT_LABEL} : ${legalFooter.optOutUrl}`);
  out.push("—", `Référence de suivi : ${caseReference}\nAdresse de réponse : ${replyTo}`);
  if (legalFooter) {
    out.push(
      ...informationAgentLegalFooterLines(legalFooter),
      `${CNIL_LABEL} : ${INFORMATION_AGENT_CNIL_COMPLAINT_URL}`,
    );
  }
  out.push(noticeLines(props).join("\n"));
  return out.join("\n\n");
}

export async function renderInformationRequestEmail(
  props: InformationRequestEmailProps,
): Promise<{ html: string; text: string }> {
  return buildInformationRequestParts(props);
}

/** Aperçu `email dev` : le message tel qu'il part. */
export function InformationRequestEmail(props: InformationRequestEmailProps) {
  return <div dangerouslySetInnerHTML={{ __html: buildInformationRequestParts(props).html }} />;
}

/** Lignes du bloc « vente » : « Vente concernée : … », « Cession concernée : … », « Audience annoncée, à confirmer : … ». */
const SALE_LINE =
  /^((?:Vente|Cession) concernée|Référence(?: de l[’']annonce)?|Audience annoncée|Date annoncée|Date de vente annoncée|Mise à prix annoncée)(?:, à confirmer)?\s*:/i;

function parseBodyBlocks(bodyText: string): BodyBlock[] {
  return (
    bodyText
      .replace(/\r\n?/g, "\n")
      .split(/\n\s*\n/)
      .map((block) =>
        block
          .split("\n")
          .map((line) => line.trim())
          .filter(Boolean),
      )
      .filter((lines) => lines.length > 0)
      // Defence in depth: a legacy prospecting block is dropped even if it reached the body.
      .filter((lines) => !containsInformationAgentAccountInvitation(lines.join("\n")))
      .map((lines) => {
        if (lines.every((line) => /^[-•]\s+/.test(line))) {
          return { kind: "questions" as const, lines };
        }
        if (lines.every((line) => SALE_LINE.test(line))) {
          return { kind: "sale" as const, lines };
        }
        return { kind: "paragraph" as const, lines };
      })
  );
}

export default InformationRequestEmail;
