import type { PrivacyRequestType } from "@/lib/privacy-request-types";
import type { PrivacyRequestAdminSummary, PrivacyRequestStatus } from "@/lib/privacy-requests";

type ClosedStatus = Extract<PrivacyRequestStatus, "completed" | "rejected">;

/**
 * Issues d'une demande, dites à l'administration (le demandeur lit `privacyResolutionText`) : libellé, et
 * statuts de clôture qu'elles ne contredisent pas. `recordedBySite` : posée par une exécution du site,
 * jamais à choisir à la main.
 */
const RESOLUTIONS = new Map<
  string,
  { label: string; closes: readonly ClosedStatus[]; recordedBySite?: true }
>([
  ["access_copy_delivered", { label: "Copie des données transmise", closes: ["completed"] }],
  [
    "withdrawal_executed",
    { label: "Rétractation exécutée par le site", closes: ["completed"], recordedBySite: true },
  ],
  [
    "withdrawal_executed_manually",
    { label: "Rétractation traitée à la main", closes: ["completed"] },
  ],
  [
    "erasure_executed",
    { label: "Effacement exécuté", closes: ["completed"], recordedBySite: true },
  ],
  [
    "information_agent_professional_erasure_executed",
    {
      label: "Effacement exécuté (professionnel sans compte)",
      closes: ["completed"],
      recordedBySite: true,
    },
  ],
  ["erasure_not_applicable", { label: "Rien à effacer", closes: ["completed"] }],
  // Le serveur accepte aussi « Traitée » pour un effacement refusé (clôture sans exécution).
  ["erasure_refused", { label: "Effacement refusé", closes: ["completed", "rejected"] }],
  // Issues internes : le demandeur n'en lit rien, la réponse est dans l'email de clôture.
  ["request_handled", { label: "Demande traitée", closes: ["completed"] }],
  ["request_refused", { label: "Demande refusée", closes: ["rejected"] }],
]);

const GENERAL_CODES = ["request_handled", "request_refused"] as const;

const CODES_BY_TYPE: Record<PrivacyRequestType, readonly string[]> = {
  access: ["access_copy_delivered", ...GENERAL_CODES],
  portability: ["access_copy_delivered", ...GENERAL_CODES],
  rectification: GENERAL_CODES,
  erasure: ["erasure_not_applicable", "erasure_refused"],
  restriction: GENERAL_CODES,
  objection: GENERAL_CODES,
  consent_withdrawal: GENERAL_CODES,
  contract_withdrawal: ["withdrawal_executed_manually", "request_refused"],
};

/** Libellé d'une issue connue ; un code saisi librement est rendu tel quel. */
export function resolutionLabel(code: string): string {
  return RESOLUTIONS.get(code)?.label ?? code;
}

export function isKnownResolution(code: string): boolean {
  return RESOLUTIONS.has(code);
}

/**
 * Issues à proposer pour le statut choisi : celles de la nature de la demande une fois close, et celle déjà
 * enregistrée tant qu'elle ne contredit pas ce statut.
 */
export function proposedResolutionCodes(
  request: Pick<PrivacyRequestAdminSummary, "requestType" | "status" | "resolutionCode">,
  status: PrivacyRequestStatus,
): string[] {
  const closed = status === "completed" || status === "rejected";
  const codes = closed
    ? CODES_BY_TYPE[request.requestType].filter((code) =>
        RESOLUTIONS.get(code)?.closes.includes(status),
      )
    : [];
  const recorded = request.resolutionCode;
  const resolution = recorded ? RESOLUTIONS.get(recorded) : undefined;
  if (!recorded || !resolution || codes.includes(recorded)) return codes;
  const kept = resolution.recordedBySite
    ? closed && status === request.status
    : !closed || status === request.status || resolution.closes.includes(status);
  return kept ? [...codes, recorded] : codes;
}
