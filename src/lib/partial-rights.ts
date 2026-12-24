/**
 * Droits partiels mentionnés par l'annonce : nue-propriété, usufruit, quote-part.
 *
 * Le pipeline (`services/data-pipeline/src/property_rights.py`) les pose dans
 * `raw_payload.property_rights`. Ce module est la seule règle du site pour les lire ; la base a la
 * sienne, avec les mêmes trois codes, pour la bande publique (`get_public_sale_market_gap_band`, migration
 * 20270103110000) et pour les lignes du catalogue, qui ne portent que le booléen `partial_rights`
 * (migration 20270103200000). Seuls ces codes sont lus, par `PARTIAL_RIGHTS_KINDS_SELECT` : l'extrait de
 * l'annonce (`evidence`) reste dans la base.
 *
 * Aucun code ne veut dire « aucune mention lue », jamais « pleine propriété ». Et une nue-propriété dont
 * l'annonce nomme l'usufruitier porte les deux codes : les textes disent ce que l'annonce mentionne,
 * pas ce qui est vendu.
 */
const PARTIAL_RIGHT_LABELS = {
  bare_ownership: "une nue-propriété",
  usufruct: "un usufruit",
  undivided_share: "une quote-part",
} as const;

export type PartialRightKind = keyof typeof PARTIAL_RIGHT_LABELS;

const PARTIAL_RIGHT_KINDS = Object.keys(PARTIAL_RIGHT_LABELS) as PartialRightKind[];

/** Colonne calculée à demander sur `auction_sales` : la liste des codes, sans l'extrait. */
export const PARTIAL_RIGHTS_KINDS_SELECT =
  "property_rights_kinds:raw_payload->property_rights->kinds" as const;

/** Les codes connus de la liste, toujours dans le même ordre ; vide pour toute autre valeur. */
export function partialRightKinds(kinds: unknown): PartialRightKind[] {
  return Array.isArray(kinds) ? PARTIAL_RIGHT_KINDS.filter((kind) => kinds.includes(kind)) : [];
}

/** Pourquoi la vente n'est pas estimée, sans point final (message d'une `MarketEstimateError`). */
export function partialRightsEstimateReason(kinds: readonly PartialRightKind[]): string {
  const mentioned = new Intl.ListFormat("fr", { type: "conjunction" }).format(
    kinds.map((kind) => PARTIAL_RIGHT_LABELS[kind]),
  );
  return `l’annonce mentionne ${mentioned}, et l’estimation est calculée pour une pleine propriété`;
}

/** Le motif quand les codes ne sont pas connus de l'écran, sans majuscule ni point final. */
export const PARTIAL_RIGHTS_MENTION =
  "l’annonce mentionne une nue-propriété, un usufruit ou une quote-part";

/** Le même motif en tête de phrase. */
export const PARTIAL_RIGHTS_SENTENCE_START = `L${PARTIAL_RIGHTS_MENTION.slice(1)}`;

/** À côté d'un plafond calculé sur le prix au m² saisi par l'utilisateur. */
export const PARTIAL_RIGHTS_PRICE_WARNING = `${PARTIAL_RIGHTS_SENTENCE_START} : votre prix au m² est appliqué comme pour une pleine propriété.`;
