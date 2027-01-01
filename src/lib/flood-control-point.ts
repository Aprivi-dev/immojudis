import {
  fetchTriZonage,
  type FloodApiFailure,
  type FloodApiOptions,
} from "@/lib/land-risks-provider";

/**
 * Point de contrôle de la source : sur la Garonne à Toulouse (TRI de Toulouse, `FRF_TRI_TOULOUSE`), en plein lit du
 * fleuve, `tri_zonage` rend le scénario `01For` (aléa de forte probabilité, carte arrêtée le 03/12/2014). Relevé le
 * 28/10/2026 : toute la zone autour (environ 130 m sur 90 m) rend `01For` ; ce n'est pas un point de limite. La
 * cartographie des TRI est stable (arrêtés de 2012 à 2014) : si ce point ne rend plus `01For`, c'est la réponse de
 * l'API qui a changé (paramètre ignoré ou inversé, réponse vide) et aucun verdict « hors zone » ne doit être écrit.
 */
export const FLOOD_CONTROL_POINT = { latitude: 43.6026, longitude: 1.4314 };
export const FLOOD_CONTROL_SCENARIO = "01For";

/** L'échec tel qu'il s'écrit dans un message : son code, et la précision de la source quand il y en a une. */
export function failureLabel({ code, detail }: Pick<FloodApiFailure, "code" | "detail">): string {
  return detail ? `${code} : ${detail}` : code;
}

/**
 * Interroge le point de contrôle connu. `null` : la source répond comme prévu (scénario `01For`) ; sinon le libellé
 * de ce qu'elle a rendu (`no_scenario`, `rate_limited`, `network_…`, `http_…`), jamais de coordonnée.
 */
export async function checkFloodControlPoint(api: FloodApiOptions): Promise<string | null> {
  const response = await fetchTriZonage(FLOOD_CONTROL_POINT, api);
  if (response.kind === "rate_limited") return "rate_limited";
  if (response.kind === "failure") return failureLabel(response);
  return response.scenarios.includes(FLOOD_CONTROL_SCENARIO) ? null : "no_scenario";
}
