/** État d'un remerciement et ses motifs de refus, pour le serveur et l'écran d'administration. Module sans import. */

/** Motif d'un remerciement non envoyé : code en base (`reason`), libellé dans l'onglet Envois. */
export const THANK_YOU_REFUSAL_LABELS = {
  data_missing: "données du dossier manquantes ou illisibles",
  check_failed: "contrôle impossible (panne passagère)",
  slot_missed: "jour prévu passé sans envoi",
  footer_not_announced: "la demande n’annonçait pas de remerciement",
  recipient_not_lawyer: "le destinataire n’est pas l’avocat poursuivant",
  recipient_not_eligible:
    "adresse à laquelle le pilote n’écrirait pas (hors annonce, grand public, exclue ou relevé ancien)",
  request_not_delivered: "la demande n’est pas confirmée comme remise",
  case_not_open: "dossier clos, en échec ou opposé",
  already_answered: "un autre message a déjà été envoyé dans ce dossier",
  not_email_reply:
    "réponse déposée par le lien, consignée à la main ou reçue sans référence de dossier",
  sender_not_verified: "expéditeur différent ou non authentifié",
  reply_in_review: "réponse en relecture ou pas encore traitée",
  evidence_not_read: "une pièce ou le corps de la réponse n’est pas entièrement lu",
  possible_opposition: "opposition, retrait ou plainte possible",
  wrong_recipient: "erreur de destinataire possible",
  do_not_publish: "demande possible de ne pas publier",
  sale_status_change: "report, annulation ou vente conclue possible",
  tool_instruction: "consigne adressée à un outil",
  refusal_to_answer: "refus de répondre",
  unexpected_wording:
    "la réponse contient autre chose que des informations sur le bien et des politesses",
  nothing_useful: "aucune information ni pièce lue",
  sale_withdrawn: "vente retirée",
  sale_hidden: "vente que le site ne montre pas",
  sale_past: "vente passée, sans date ou de date changée",
  contact_opposed: "contact opposé ou adresse en rebond",
  address_refused: "adresse qui ne reçoit pas de courrier ou hors essai",
  commercial_wording: "le message contiendrait une mention commerciale ou un lien refusé",
  agent_stopped: "agent ou pilote arrêté avant l’envoi",
  send_rejected: "refusé par le fournisseur d’emails",
} as const satisfies Record<string, string>;
export type ThankYouRefusal = keyof typeof THANK_YOU_REFUSAL_LABELS;

/** État affiché d'un remerciement (`information_agent_thank_yous`). */
export type ThankYouState = {
  status: "skipped" | "sending" | "sent" | "failed";
  reason: string | null;
  sentAt: string | null;
};
