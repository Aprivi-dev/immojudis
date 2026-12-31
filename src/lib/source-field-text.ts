import type { FlattenedValue } from "@/lib/analysis-text";
import { cleanTextDeep } from "@/lib/clean-text";
import { formatPercent, formatPrice } from "@/lib/format";
import { formatPriceWithCents } from "@/lib/format/numbers";
import { occupancyLabel } from "@/lib/format/property-labels";
import { sourceDisplayName } from "@/lib/source-names";

/**
 * Ce que l'écran montre d'un champ des blocs source : « Usage : Habitation ». Les analyses cherchent
 * leurs indices dans le chemin et la valeur du champ ; ni le chemin ni un code n'est affiché.
 */

type FieldUnit = "euros" | "percent" | "kWh/m²/an" | "kg CO₂/m²/an";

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
  charges_copropriete_annuelles_eur: ["Charges annuelles de copropriété", "euros"],
  charges_annuelles_copropriete: ["Charges annuelles de copropriété", "euros"],
  coownership_charges_annual_eur: ["Charges annuelles de copropriété", "euros"],
  annual_charges_eur: ["Charges annuelles de copropriété", "euros"],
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
  dpe_class: ["Classe DPE"],
  dpe_value: ["Consommation énergétique", "kWh/m²/an"],
  energy_consumption_kwh_m2_year: ["Consommation énergétique", "kWh/m²/an"],
  ges: ["GES"],
  ges_classe: ["Classe GES"],
  ges_class: ["Classe GES"],
  ges_value: ["Émissions de GES", "kg CO₂/m²/an"],
  emissions_kg_co2_m2_year: ["Émissions de GES", "kg CO₂/m²/an"],
  servitude: ["Servitude"],
  copropriete: ["Copropriété"],
  urbanisme: ["Urbanisme"],
  cadastre: ["Cadastre"],
  designation_cadastrale: ["Désignation cadastrale"],
  quartier: ["Quartier"],
  proximites: ["À proximité"],
};

/** Libellés d'un champ dont la valeur est « oui » ou « non », quand le nom seul ne dirait pas la question. */
const YES_NO_LABELS: Readonly<Record<string, string>> = { surenchere: "Surenchère possible" };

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
  /^(?:state|status|kind|code|key|id|type|methods?|reason|unit|category|group|source|source_name|source_hint|provenance|grade|locator|origin|family|channel|field|priorities|.+_(?:type|status|mode|method|framework|version|kind|code|scope|fields|families))$/;

/** Un mot seul, tout en minuscules ou tout en capitales : la forme d'un code. */
const CODE_VALUE = /^(?:[a-z0-9_.-]+|[A-Z0-9_.-]+)$/;

/**
 * Illisible sans son champ : une adresse web, un nom composé avec des tirets bas, une affectation
 * (« works_to_plan=False »), une unité, une date de machine ou un nombre seul.
 */
const TECHNICAL_VALUE =
  /^(?:https?:\/\/\S+|[a-z0-9]+(?:_[a-z0-9]+)+|[\w.]+=.*|kWh\/m²\/an|kg CO₂\/m²\/an|\d{4}-\d{2}-\d{2}(?:T\S+)?|[\d\s.,]+)$/i;

/** Champs de la collecte qui disent l'occupation, dans son vocabulaire (`occupancyClass`). */
const OCCUPANCY_KEY = /^(?:occupation|occupancy(?!_scope)|legal_possession)/;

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

/** Un chiffre publié, sans l'arrondir ; un montant entier ne prend pas de centimes. */
function amountText(amount: number, unit: FieldUnit): string {
  if (unit === "euros") {
    return Number.isInteger(amount) ? formatPrice(amount) : formatPriceWithCents(amount);
  }
  return unit === "percent"
    ? formatPercent(amount, 6)
    : `${amount.toLocaleString("fr-FR")}\u00a0${unit}`;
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
    return amount > 0 ? amountText(amount, unit) : null;
  }
  if (Object.hasOwn(VALUE_WORDS, text)) return VALUE_WORDS[text];
  const name = fieldName(path);
  if (OCCUPANCY_KEY.test(name) && CODE_VALUE.test(text)) {
    // `legal_possession` écrit « free » ; les autres champs, le vocabulaire de `occupancyClass`.
    const label = occupancyLabel(text === "free" ? "vacant" : text);
    return TECHNICAL_VALUE.test(label) ? null : label;
  }
  if (TECHNICAL_VALUE.test(text) || (CODE_KEY.test(name) && CODE_VALUE.test(text))) return null;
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
  const name = fieldName(field.path);
  const label = /^(?:oui|non)$/.test(text)
    ? (YES_NO_LABELS[name] ?? fieldOf(field.path)?.[0])
    : fieldOf(field.path)?.[0];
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
      : "Information présente dans les données source")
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
