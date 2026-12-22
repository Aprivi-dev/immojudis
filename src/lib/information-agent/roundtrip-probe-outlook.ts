/**
 * Ce qu'un administrateur peut attendre de la sonde d'aller-retour (`roundtrip-probe.ts`) quand la preuve manque ou a
 * expiré.
 */
export type RoundtripProbeOutlook =
  /** Une sonde partira au prochain passage du pilote. */
  | "scheduled"
  /** La dernière sonde n'est pas revenue ou a été refusée : l'alerte en donne la raison. */
  | "failed"
  /** Pilote éteint, arrêté ou en pause, ou envoi de l'agent fermé. */
  | "not_sending";

export const ROUNDTRIP_PROBE_OUTLOOK_TEXT: Record<RoundtripProbeOutlook, string> = {
  scheduled:
    "Rien à faire : le pilote envoie lui-même un message de contrôle et le reçoit au passage suivant. S’il ne revient pas, une alerte s’ouvre.",
  failed:
    "Le dernier message de contrôle a échoué : la raison est dans l’alerte « le contrôle automatique a échoué » (Opérations).",
  not_sending:
    "Aucun message de contrôle ne part : le pilote est éteint, arrêté ou en pause, ou l’envoi de l’agent est fermé.",
};
