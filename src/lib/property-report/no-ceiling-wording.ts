const NOTE_FEES = "Noter tous les frais annoncés.";

/**
 * Phrases des analyses qui renvoient au calcul du plafond, et ce qu'elles deviennent pour une vente qui
 * n'en a pas. Correspondance exacte, sur la phrase entière : un extrait de pièce n'est jamais réécrit.
 */
const PHRASES: ReadonlyMap<string, string> = new Map(
  Object.entries({
    // Frais et conditions.
    "Ajouter les frais spécifiques trouvés dans les sources à la simulation de plafond.": NOTE_FEES,
    "Reporter tous les frais spécifiques dans la simulation de plafond.": NOTE_FEES,
    "La simulation doit être complétée avec les frais du cahier des conditions et les frais taxés.":
      "Les frais de l’annonce et du cahier des conditions s’ajoutent au prix.",
    "Récupérer et relire le cahier des conditions avant de figer l’enchère plafond.":
      "Récupérer et relire le cahier des conditions avant de fixer votre prix maximum.",
    "Récupérer le cahier des conditions avant de figer le plafond.":
      "Récupérer le cahier des conditions avant de fixer votre prix maximum.",
    "Les points ouverts peuvent modifier le plafond, le calendrier ou la capacité à enchérir.":
      "Les points ouverts peuvent modifier votre budget, le calendrier ou la capacité à enchérir.",
    // Occupation.
    "Ne pas figer l’enchère plafond avant d'avoir levé la contradiction entre les sources (annonce, PV descriptif, cahier des conditions).":
      "Ne pas fixer votre prix maximum avant d’avoir levé la contradiction entre les sources (annonce, PV descriptif, cahier des conditions).",
    "Le plafond dépend du bail, du loyer, des impayés éventuels et des conditions de sortie.":
      "Votre budget dépend du bail, du loyer, des impayés éventuels et des conditions de sortie.",
    "Statut bloquant pour le plafond : une occupation inconnue peut déplacer le risque et le calendrier.":
      "Statut à lever avant de fixer votre budget : une occupation inconnue peut déplacer le risque et le calendrier.",
    // Travaux, diagnostics, façade et urbanisme.
    "Ne pas fixer l’enchère plafond sans devis ou visite technique : le coût complet peut absorber tout l’écart avec le marché.":
      "Ne pas fixer votre prix maximum sans devis ou visite technique : le coût des travaux peut absorber tout l’écart avec le marché.",
    "Intégrer une enveloppe de remise en état dans le plafond, même si le signal reste modéré.":
      "Ajouter une enveloppe travaux à votre budget, même si le signal reste modéré.",
    "État insuffisamment qualifié : prévoir une marge de sécurité dans l’enchère plafond.":
      "État insuffisamment qualifié : prévoir une marge de sécurité dans votre budget.",
    "Reporter l'enveloppe travaux dans le calcul d’enchère plafond.":
      "Ajouter une enveloppe travaux à votre budget.",
    "Chiffrer un scénario de rénovation énergétique avant de fixer l’enchère plafond.":
      "Chiffrer un scénario de rénovation énergétique avant de fixer votre prix maximum.",
    "Prévoir une enveloppe de travaux ou d'amélioration énergétique dans le plafond.":
      "Prévoir une enveloppe de travaux ou d’amélioration énergétique dans votre budget.",
    "Contrôler façade, accès, rue, mitoyenneté et nuisances visibles avant de finaliser le plafond.":
      "Contrôler façade, accès, rue, mitoyenneté et nuisances visibles avant de fixer votre prix maximum.",
    "Noter toute nuisance visible à intégrer au plafond ou à la visite.":
      "Noter toute nuisance visible à la visite.",
    "Transformer les contraintes repérées en impact sur usage, travaux, délai ou revente avant de figer le plafond.":
      "Transformer les contraintes repérées en impact sur usage, travaux, délai ou revente avant de fixer votre prix maximum.",
    // Marché, quartier et demande locative.
    "Calculer ou renseigner une référence de marché avant de figer l’enchère plafond.":
      "Calculer ou renseigner une référence de marché avant de fixer votre prix maximum.",
    "Calculer ou renseigner une fourchette de marché avant de fixer l’enchère plafond.":
      "Calculer ou renseigner une fourchette de marché avant de fixer votre prix maximum.",
    "Comparer la mise à prix à des ventes comparables avant de fixer l’enchère plafond.":
      "Comparer la mise à prix à des ventes comparables avant de fixer votre prix maximum.",
    "La médiane du secteur vaut pour une pleine propriété : elle ne sert pas de base au plafond.":
      "La médiane du secteur vaut pour une pleine propriété : elle ne donne pas la valeur de ce bien.",
    "Ne pas utiliser la médiane comme base de plafond tant que l'estimation manque.":
      "Ne pas fonder votre prix maximum sur la médiane tant que l’estimation manque.",
    "Ne pas figer le plafond sans comparables complémentaires.":
      "Ne pas fixer votre prix maximum sans comparables complémentaires.",
    "Tester le plafond avec frais, travaux et concurrence d'audience.":
      "Tenir compte des frais, des travaux et de la concurrence le jour de la vente.",
    "Tester le plafond avec frais, travaux, occupation et concurrence d'audience.":
      "Tenir compte des frais, des travaux, de l’occupation et de la concurrence le jour de la vente.",
    "Estimation robuste pour cadrer le plafond": "Estimation robuste",
    "Utiliser la médiane comme repère, mais prévoir une marge de sécurité avant le plafond.":
      "Utiliser la médiane comme repère, mais prévoir une marge de sécurité.",
    "Ne pas fonder le plafond uniquement sur cette fourchette : recouper avec d'autres références.":
      "Ne pas fonder votre prix maximum uniquement sur cette fourchette : recouper avec d’autres références.",
    "Le plafond doit rester manuel tant que l'estimation manque.":
      "Fixer vous-même votre prix maximum tant que l’estimation manque.",
    "Sans comparable actif, l'arbitrage repose surtout sur DVF, risques et plafond de mise.":
      "Sans comparable actif, l’arbitrage repose surtout sur DVF et les risques.",
    "Comparer les mises à prix au m² avec le plafond calculé du bien étudié.":
      "Comparer les mises à prix au m² avec celle du bien étudié.",
    "Croiser marché, services, façade/rue et signaux source pour ajuster valeur, liquidité et stratégie de plafond.":
      "Croiser marché, services, façade/rue et signaux source pour ajuster valeur, liquidité et prix maximum.",
    "Reporter les points favorables et défavorables dans le calcul d’enchère plafond.":
      "Tenir compte des points favorables et défavorables dans votre prix maximum.",
    "Recouper loyer, vacance et cible de locataire avant de fixer le plafond.":
      "Recouper loyer, vacance et cible de locataire avant de fixer votre prix maximum.",
    "Vérifier ces mentions avec des données locales datées avant d’ajuster la cible locative ou le plafond.":
      "Vérifier ces mentions avec des données locales datées avant d’ajuster la cible locative ou votre prix maximum.",
    "Ne pas fonder le plafond sur la demande locale tant que les données démographiques ne sont pas enrichies.":
      "Ne pas fonder votre prix maximum sur la demande locale tant que les données démographiques ne sont pas enrichies.",
  }),
);

/** Textes écrits avec un montant ou un score : le reste est gardé. */
const PATTERNS: readonly (readonly [RegExp, string])[] = [
  [/^Tester le plafond avec (?=\d)/, "Comparer votre budget travaux à la fourchette de "],
  [/^Estimation robuste pour cadrer le plafond(?= · score )/, "Estimation robuste"],
];

/**
 * L'analyse d'une vente sans plafond, sans consigne qui renvoie à son calcul. S'applique aux phrases
 * d'origine des analyses, donc avant les mots du type de vente (`notarial-wording.ts`).
 */
export function withoutCeilingInstructions<T>(value: T): T {
  return reworded(value) as T;
}

function reworded(value: unknown): unknown {
  if (typeof value === "string") return rewordedText(value);
  if (Array.isArray(value)) return value.map(reworded);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, reworded(item)]));
  }
  return value;
}

function rewordedText(text: string): string {
  const phrase = PHRASES.get(text);
  if (phrase) return phrase;
  // Point d'attention écrit « libellé : consigne ».
  const [label, ...rest] = text.split(" : ");
  const action = PHRASES.get(rest.join(" : "));
  if (action) return `${label} : ${action}`;
  return PATTERNS.reduce((result, [pattern, wording]) => result.replace(pattern, wording), text);
}
