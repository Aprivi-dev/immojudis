import type { FlattenedValue } from "@/lib/analysis-text";
import { cleanTextDeep } from "@/lib/clean-text";
import { formatPercent, formatPrice } from "@/lib/format";
import { occupancyLabel } from "@/lib/format/property-labels";
import { sourceDisplayName } from "@/lib/source-names";

/**
 * Ce que l'écran montre d'un champ des blocs source : « Usage : Habitation ». Les analyses cherchent
 * leurs indices dans le chemin et la valeur du champ ; ni le chemin ni un code n'est affiché.
 */

type FieldUnit = "euros" | "percent";

/** Champs dont le nom dit avec certitude ce qu'est la valeur, et l'unité d'une valeur chiffrée. */
const FIELDS: Readonly<Record<string, readonly [label: string, unit?: FieldUnit]>> = {
  consignation: ["Garantie", "euros"],
  montant_consignation: ["Garantie", "euros"],
  deposit_eur: ["Garantie", "euros"],
  modalites_consignation: ["Remise de la garantie"],
  deposit_transfer_terms: ["Remise de la garantie"],
  seance_paiement: ["Paiement de la garantie"],
  deposit_payment: ["Paiement de la garantie"],
  frais_prealables: ["Frais préalables", "euros"],
  frais_preliminaires: ["Frais préliminaires", "euros"],
  frais_de_vente: ["Frais de vente"],
  frais_acheteur_pct: ["Frais à la charge de l’acheteur", "percent"],
  honoraires_acquereur_pourcent: ["Honoraires à la charge de l’acquéreur", "percent"],
  honoraires_negociation: ["Honoraires de négociation"],
  advertising_fees_eur: ["Frais de publicité", "euros"],
  taxe_fonciere: ["Taxe foncière", "euros"],
  taxe_fonciere_eur: ["Taxe foncière", "euros"],
  property_tax_eur: ["Taxe foncière", "euros"],
  modalite_de_paiement: ["Modalités de paiement"],
  surenchere: ["Surenchère"],
  conditions_vente: ["Conditions de vente"],
  conditions_de_vente: ["Conditions de vente"],
  conditions_mise_a_prix: ["Conditions de la mise à prix"],
  usage: ["Usage"],
  etat: ["État"],
  travaux: ["Travaux"],
  ancien_neuf: ["Ancien ou neuf"],
  occupation: ["Occupation"],
  occupation_operateur: ["Occupation"],
  occupation_declaree: ["Occupation déclarée"],
  dpe: ["DPE"],
  dpe_classe: ["Classe DPE"],
  ges: ["GES"],
  ges_classe: ["Classe GES"],
  servitude: ["Servitude"],
  copropriete: ["Copropriété"],
  urbanisme: ["Urbanisme"],
  cadastre: ["Cadastre"],
  designation_cadastrale: ["Désignation cadastrale"],
  quartier: ["Quartier"],
  proximites: ["À proximité"],
};

/** Codes des annonces notariales, recopiés tels quels dans les blocs. */
const VALUE_WORDS: Readonly<Record<string, string>> = {
  OUI: "oui",
  NON: "non",
  BON: "bon état",
  RENOVER: "à rénover",
  RAFRAICHIR: "à rafraîchir",
  ANCIEN: "ancien",
  NEUF: "neuf",
  VIREMENT: "virement bancaire",
  CHEQUE: "chèque",
  CHEQUE_BANQUE: "chèque de banque",
};

/** Champs qui portent un code de la collecte (« observed »), pas un texte de l'annonce. */
const CODE_KEY =
  /^(?:state|status|kind|code|key|id|type|method|reason|unit|category|group|source|source_name|.+_(?:type|status|mode|method|framework|version|kind|code))$/;

/** Une adresse web, un nom composé avec des tirets bas, ou un nombre seul : illisible sans son champ. */
const TECHNICAL_VALUE = /^(?:https?:\/\/\S+|[a-z0-9]+(?:_[a-z0-9]+)+|[\d\s.,]+)$/i;

/** Le nom du champ : la dernière clé du chemin, ou celle du fait dont `value` est la valeur. */
function fieldName(path: string): string {
  const keys = path.replace(/\[\d+\]/g, "").split(".");
  const last = keys.at(-1) ?? "";
  return (last === "value" ? (keys.at(-2) ?? "") : last).toLowerCase();
}

function fieldOf(path: string) {
  const name = fieldName(path);
  return Object.hasOwn(FIELDS, name) ? FIELDS[name] : null;
}

/** Un nombre écrit seul (« 9500 », « 9 500,50 ») ; `null` pour un texte ou un nombre ambigu (« 1.200.5 »). */
function soleNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string" || !/^\d[\d\s]*(?:,\d{1,2})?$/.test(value.trim())) return null;
  return Number(value.replace(/\s/g, "").replace(",", "."));
}

/**
 * La valeur d'un champ en mots, `null` quand elle ne se lit pas : absente, booléenne, codée, ou un
 * nombre dont le champ ne dit pas l'unité.
 */
function valueText({ path, value }: FlattenedValue): string | null {
  const text = cleanTextDeep(value);
  if (!text) return null;
  const amount = soleNumber(value);
  const unit = fieldOf(path)?.[1];
  if (amount != null && unit) {
    if (amount <= 0) return null;
    return unit === "euros" ? formatPrice(amount) : formatPercent(amount, 1);
  }
  if (Object.hasOwn(VALUE_WORDS, text)) return VALUE_WORDS[text];
  if (fieldName(path).startsWith("occupation") && /^[a-z_]+$/.test(text)) {
    const label = occupancyLabel(text);
    return TECHNICAL_VALUE.test(label) ? null : label;
  }
  if (TECHNICAL_VALUE.test(text)) return null;
  if (CODE_KEY.test(path.split(".").at(-1) ?? "") && /^[a-z0-9_.-]+$/.test(text)) return null;
  return text;
}

/**
 * « Garantie : 9 500 € », ou la valeur seule quand le champ n'a pas de libellé connu ou qu'elle le dit
 * déjà ; `null` quand la valeur ne se lit pas. `clause` choisit la partie montrée d'un long texte.
 */
export function readableSourceField(
  field: FlattenedValue,
  clause: (text: string) => string = (text) => text,
): string | null {
  const text = valueText(field);
  if (!text) return null;
  const shown = clause(text);
  const label = fieldOf(field.path)?.[0];
  const plain = (words: string) =>
    words
      .normalize("NFD")
      .replace(/\p{Diacritic}/gu, "")
      .toLowerCase();
  return !label || plain(text).startsWith(plain(label)) ? shown : `${label} : ${shown}`;
}

/** Le texte montré d'un champ retenu comme indice : une phrase neutre quand sa valeur ne se lit pas. */
export function shownSourceField(field: FlattenedValue): string {
  return (
    readableSourceField(field) ??
    (field.value == null || field.value === ""
      ? "Valeur non renseignée"
      : "Mention relevée dans l’annonce")
  );
}

const KEYED_SOURCE = /^(Données source) ([a-z0-9_]+)(?::[a-z0-9]+)?$/;

/**
 * La provenance montrée : la clé de collecte des blocs (« licitor:primary », « source_1 ») devient le
 * nom de la source, ou disparaît quand elle n'en a pas. Les analyses comparent la provenance d'origine.
 */
export function shownSourceName(source: string): string {
  const [, prefix, key] = KEYED_SOURCE.exec(source) ?? [];
  if (!prefix) return source;
  const name = sourceDisplayName(key);
  return name ? `${prefix} ${name}` : prefix;
}
