/**
 * Pièces transmises par l'avocat poursuivant, mentionnées sans fichier sur la fiche des abonnés (décision du
 * propriétaire du 29/11/2026) : `get_sale_lawyer_pieces` (type, jour de réception, nombre de pages) et
 * `get_sale_lawyer_fact_pages` (pièce et page d'une valeur que l'avocat y a transmise), lignes validées une à une.
 * La base décide seule qui les reçoit (offre Analyse, vente débloquée) et quelles pièces sont mentionnées. Module
 * chargé à la demande par le navigateur (`sale-lawyer-pieces.client.ts`) : les phrases sont posées ici, hors du
 * JavaScript initial de la fiche.
 */

import { parseDocumentFactSources } from "@/lib/document-fact-sources-read";
import { formatNumericDate } from "@/lib/format/dates";
import {
  isReplySenderType,
  lawyerFactMentionText,
  REPLY_SENDERS,
  replySourceText,
} from "@/lib/lawyer-fact-sources";
import type { LawyerPieces } from "@/lib/lawyer-pieces";
import type { AcceptedReplyFacts, DocumentFactSource, LawyerPiece } from "@/lib/types";

/**
 * Nom d'une pièce dans les mentions : seul, avec son article, et le participe accordé. Mêmes types que la liste
 * fermée de la base (`app_private.sale_lawyer_piece_type`, 20261212100000) ; un autre type, ou aucun, est
 * « une pièce ».
 */
const PIECE_NAMES: Readonly<
  Record<string, readonly [alone: string, inSentence: string, sent: string]>
> = {
  annonce_vente: ["Annonce de vente", "l’annonce de vente", "transmise"],
  cadastre: ["Document cadastral", "le document cadastral", "transmis"],
  cahier_conditions_vente: [
    "Cahier des conditions de vente",
    "le cahier des conditions de vente",
    "transmis",
  ],
  conditions_vente: ["Conditions de vente", "les conditions de vente", "transmises"],
  copropriete: ["Pièce de copropriété", "la pièce de copropriété", "transmise"],
  diagnostics_techniques: ["Diagnostics techniques", "les diagnostics techniques", "transmis"],
  procedure_saisie: [
    "Pièce de la procédure de saisie",
    "la pièce de la procédure de saisie",
    "transmise",
  ],
  proces_verbal: ["Procès-verbal", "le procès-verbal", "transmis"],
  pv_notaire: ["Procès-verbal notarié", "le procès-verbal notarié", "transmis"],
  titre_propriete: ["Titre de propriété", "le titre de propriété", "transmis"],
};
const ANY_PIECE = ["Pièce", "une pièce", "transmise"] as const;

const DAY = /^\d{4}-\d{2}-\d{2}$/;

function pieceName(documentType: string | null) {
  return (
    (documentType && Object.hasOwn(PIECE_NAMES, documentType) && PIECE_NAMES[documentType]) ||
    ANY_PIECE
  );
}

/** « Cahier des conditions de vente transmis par l’avocat poursuivant le 13/11/2026 (48 pages) ». */
export function lawyerPieceMention(
  documentType: string | null,
  receivedOn: string,
  pageCount: number | null,
): string {
  const [alone, , sent] = pieceName(documentType);
  const pages = pageCount ? ` (${pageCount} page${pageCount > 1 ? "s" : ""})` : "";
  return `${alone} ${sent} par l’avocat poursuivant le ${formatNumericDate(receivedOn)}${pages}`;
}

/**
 * Lignes de `get_sale_lawyer_pieces`, validées une à une : une ligne hors contrat est ignorée (jamais de mention
 * inventée).
 */
export function parseLawyerPieces(data: unknown): LawyerPiece[] {
  if (!Array.isArray(data)) return [];
  const pieces: LawyerPiece[] = [];
  for (const row of data) {
    if (!row || typeof row !== "object") continue;
    const {
      document_type: type,
      received_on: receivedOn,
      page_count: pages,
    } = row as Record<string, unknown>;
    if (typeof receivedOn !== "string" || !DAY.test(receivedOn)) continue;
    const documentType = typeof type === "string" && Object.hasOwn(PIECE_NAMES, type) ? type : null;
    const pageCount =
      typeof pages === "number" && Number.isInteger(pages) && pages > 0 ? pages : null;
    pieces.push({
      documentType,
      receivedOn,
      pageCount,
      mention: lawyerPieceMention(documentType, receivedOn, pageCount),
    });
  }
  return pieces;
}

/**
 * Lignes de `get_sale_lawyer_fact_pages` : mêmes colonnes que la lecture automatique des pièces, validées de la
 * même façon (`parseDocumentFactSources`), sans lien vers le fichier (aucune empreinte), et la pièce nommée comme
 * l'avocat l'a transmise.
 */
export function parseLawyerFactPages(data: unknown): DocumentFactSource[] {
  return parseDocumentFactSources(data).map((source) => {
    const [, inSentence, sent] = pieceName(source.documentType);
    return {
      ...source,
      documentKey: null,
      transmittedPiece: `${inSentence} ${sent} par l’avocat`,
    };
  });
}

/**
 * Phrase affichée pour une visite ou un DPE accepté : le texte, puis sa source. Une valeur lue dans une pièce dit la
 * pièce et sa page. `null` pour une ligne hors contrat. L'écran d'acceptation montre cette même phrase.
 */
export function acceptedReplyFactSentence(row: unknown): string | null {
  if (!row || typeof row !== "object") return null;
  const {
    fact_key: key,
    value,
    received_on: receivedOn,
    sender_type: sentBy,
    document_type: type,
    page_number: page,
  } = row as Record<string, unknown>;
  if (key !== "visit_information" && key !== "energy_diagnostics") return null;
  if (typeof value !== "string" || !value.trim()) return null;
  if (typeof receivedOn !== "string" || !DAY.test(receivedOn)) return null;
  const text = value.trim().replace(/[\s.]+$/u, "");
  const day = formatNumericDate(receivedOn);
  const sender = isReplySenderType(sentBy) ? sentBy : null;
  let source = sender ? lawyerFactMentionText(day, false, sender) : null;
  if (typeof page === "number") {
    const [, inSentence, sent] = pieceName(typeof type === "string" ? type : null);
    const origin = sender ? REPLY_SENDERS[sender].by : "avec une réponse reçue";
    source = replySourceText(`${inSentence} ${sent} ${origin} le ${day}, page ${page}`, sender);
  }
  source ??= replySourceText(`réponse reçue le ${day}`);
  return `${key === "visit_information" ? "Visite : " : ""}${text}. ${source}`;
}

/** Lignes de `get_sale_accepted_reply_facts`, avec la phrase affichée ; une ligne hors contrat est ignorée. */
export function parseAcceptedReplyFacts(data: unknown): AcceptedReplyFacts {
  const facts: AcceptedReplyFacts = {};
  if (!Array.isArray(data)) return facts;
  for (const row of data) {
    const sentence = acceptedReplyFactSentence(row);
    if (!sentence) continue;
    if ((row as { fact_key: unknown }).fact_key === "visit_information") {
      // Une visite publiée sans relecture s'ajoute aux autres.
      facts.visit = facts.visit ? `${facts.visit} ${sentence}` : sentence;
    } else facts.energy = sentence;
  }
  return facts;
}

type RpcAnswer = { data: unknown; error: unknown };
type LawyerPiecesClient = {
  rpc(fn: "get_sale_lawyer_pieces", args: { p_sale_id: string }): PromiseLike<RpcAnswer>;
  rpc(fn: "get_sale_lawyer_fact_pages", args: { p_sale_id: string }): PromiseLike<RpcAnswer>;
  rpc(fn: "get_sale_accepted_reply_facts", args: { p_sale_id: string }): PromiseLike<RpcAnswer>;
};

/** Lecture en échec : le code seul, jamais le message ni la vente. */
export class LawyerPiecesReadError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

async function answerOf(call: () => PromiseLike<RpcAnswer>): Promise<unknown> {
  let answer: RpcAnswer;
  try {
    answer = await call();
  } catch {
    throw new LawyerPiecesReadError("network");
  }
  if (answer.error) {
    throw new LawyerPiecesReadError(String((answer.error as { code?: unknown }).code ?? "unknown"));
  }
  return answer.data;
}

/**
 * Les trois lectures d'une vente, en parallèle. Toute erreur est levée (`LawyerPiecesReadError`) : l'appelant ne
 * la met jamais en cache comme « aucune pièce ».
 */
export async function fetchLawyerPieces(
  client: LawyerPiecesClient,
  saleId: string,
): Promise<LawyerPieces> {
  const args = { p_sale_id: saleId };
  const [pieces, facts, accepted] = await Promise.all([
    answerOf(() => client.rpc("get_sale_lawyer_pieces", args)),
    answerOf(() => client.rpc("get_sale_lawyer_fact_pages", args)),
    answerOf(() => client.rpc("get_sale_accepted_reply_facts", args)),
  ]);
  return {
    pieces: parseLawyerPieces(pieces),
    facts: parseLawyerFactPages(facts),
    accepted: parseAcceptedReplyFacts(accepted),
  };
}

/** Trace d'une lecture en échec : une ligne JSON avec le code d'erreur seul. */
export function warnLawyerPiecesFailure(error: unknown): void {
  console.warn(
    JSON.stringify({
      scope: "sale-lawyer-pieces",
      level: "warn",
      event: "rpc_failed",
      code: error instanceof LawyerPiecesReadError ? error.code : "exception",
    }),
  );
}
