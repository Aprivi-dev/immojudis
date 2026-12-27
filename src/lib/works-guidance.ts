import { getListingPublicInformation } from "@/lib/listing-public-information";
import type { WorksScenarioKey } from "@/lib/profitability";
import type { AuctionSale } from "@/lib/types";

export type WorksSuggestion = {
  /** `null`: the description points to a property taken as is. */
  scenario: WorksScenarioKey | null;
  reason: string;
};

const NORMALIZE = (value: string) => value.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

// Expressions lues sur un texte sans accents, en minuscules et avec des apostrophes droites.
const FULLY = "(?:entierement|totalement|completement|integralement)";
const FULL = "(?:complete|totale|entiere|integrale|generale)";
const RENOVATED = "(?:renove|rehabilite|rafraichi|modernise|restaure|refait|repeint)e?s?";
const RENOVATION = "(?:renovations?|rehabilitation|rafraichissement|refection|remise en etat)";
const CARRIED_OUT = "(?:realise|effectue|termine|acheve|fait)e?s?";
const GOOD_STATE = "(?:tres )?(?:bon|excellent|parfait) etat(?: (?:general|d'entretien|d'usage))*";
const NO_WORKS = `(?:sans|aucune?s?|pas d(?:e |')) ?(?:(?:gros |petits )?travaux(?: d(?:e |')(?:${RENOVATION}|entretien))?|${RENOVATION})`;
const NOT_DAMAGED = "(?:non|pas) (?:degrade|vetuste|insalubre|sinistre)e?s?";

const whole = (source: string) => new RegExp(`^(?:${source})$`);
const every = (source: string) => new RegExp(`\\b(?:${source})\\b`, "g");

/** Les seules formules lues comme « aucun travaux » : elles portent sur tout le bien. */
const NOTHING_TO_DO = [
  GOOD_STATE,
  "(?:etat |comme )?neuf",
  `${FULLY} (?:renove|rehabilite)e?`,
  `(?:${FULLY} )?(?:refait|renove)e? a neuf`,
  `(?:ayant|a) fait l'objet d'une renovation ${FULL}`,
  `renovation ${FULL} ${CARRIED_OUT}`,
  // « Pas de gros travaux à prévoir » en laisse de petits : l'adjectif suffit à s'abstenir.
  `(?!.*\\b(?:gros|petits)\\b)${NO_WORKS} (?:a prevoir|necessaires?)`,
].map(whole);
/** Ce qui peut les accompagner sans rien y changer. */
const NEUTRAL = whole(`${NO_WORKS}|${NOT_DAMAGED}`);
const SUBJECT =
  /^(?:(?:l'|(?:le|la|ce|cet|cette) )?(?:bien|logement|appartement|maison|studio|villa|pavillon) )?(?:(?:est|a ete|en) )*/;
const DATED = / (?:recemment|en (\d{4}))$/;
/** Une rénovation plus ancienne ne dit plus l'état d'aujourd'hui. */
const RECENT_YEARS = 10;

/** Le texte entier dit qu'il n'y a rien à faire. Un mot de plus, et la réponse est non. */
function saysNothingToDo(text: string): boolean {
  const clauses = text
    .split(/[,;.]| et /)
    .map((clause) => clause.trim().replace(SUBJECT, ""))
    .filter((clause) => clause && !NEUTRAL.test(clause));
  return (
    clauses.length > 0 &&
    clauses.every((clause) => {
      const year = DATED.exec(clause)?.[1];
      if (year && Number(year) < new Date().getFullYear() - RECENT_YEARS) return false;
      const undated = clause.replace(DATED, "");
      return NOTHING_TO_DO.some((formula) => formula.test(undated));
    })
  );
}

/** Ce qui ne demande pas de travaux : travaux écartés, bon état, travaux déjà faits. */
const NOT_NEEDED = [
  `${NO_WORKS}(?: (?:importante?s?|lourde?s?))*`,
  `${NOT_DAMAGED}|pas a (?:renover|rehabiliter|rafraichir|moderniser)`,
  GOOD_STATE,
  `peintures? (?:${RENOVATED}|neuves?|recentes?)`,
  // « Une rénovation a été effectuée en 2015 », mais pas « rénovation à prévoir » ni « non réalisée ».
  `(?:${RENOVATION}|(?:gros |petits )?travaux)(?: (?!(?:a|doit|devra|sera|etre|non|pas|jamais|reste|prevue?s?)\\b)[a-z']+){0,4}(?: (?:a|ont) ete)? ${CARRIED_OUT}`,
  `(?:ayant|a) fait l'objet d'une ${RENOVATION}`,
  `${RENOVATION}(?: ${FULL})? (?:soignee?|recente?|de qualite|en (?:19|20)\\d\\d)`,
].map(every);

/** « Rénové », avec ce qui le précède : « non rénové » et « devrait être rénové » laissent les travaux à faire. */
const RENOVATED_WITH_LEAD = every(
  `(?:([a-z]+(?: d'|'| )?)?\\b(etre) |(non|pas|jamais) )?(?:(?:${FULLY}|recemment|encore|ete) ){0,3}${RENOVATED}`,
);
/** « Semble être rénové », « vient d'être rénové », « ne doit pas être rénové ». */
const NOT_TO_DO_LEAD = /^(?:sembl|parai|vien|venant|pas)/;

function worksLeft(text: string): string {
  const left = NOT_NEEDED.reduce((rest, formula) => rest.replace(formula, " "), text);
  return left.replace(RENOVATED_WITH_LEAD, (match, before?: string, toBe?: string, not?: string) =>
    not || (toBe && !NOT_TO_DO_LEAD.test(before ?? "")) ? match : " ",
  );
}

/**
 * Suggests a works scenario from the condition published for the property
 * (« État du bien ») and its DPE class. When in doubt the condition suggests
 * nothing, and the DPE class decides. It is only a suggestion: no budget is
 * retained until the user picks a scenario.
 */
export function suggestWorksScenario(
  condition: string | null | undefined,
  dpeClass: string | null | undefined,
): WorksSuggestion | null {
  if (condition?.trim()) {
    const text = NORMALIZE(condition).replaceAll("’", "'").replace(/\s+/g, " ").trim();
    const from = (scenario: WorksScenarioKey | null): WorksSuggestion => ({
      scenario,
      reason: `Suggéré par l’état décrit (« ${condition.trim()} »).`,
    });
    if (saysNothingToDo(text)) return from(null);
    const needs = worksLeft(text);
    if (
      /degrad|insalubr|ruine|rehabilit|gros travaux|tout a refaire|a renover entierement|sinistr/.test(
        needs,
      )
    )
      return from("premium");
    if (/renov|moderniser|travaux importants|a remettre aux normes|vetuste/.test(needs))
      return from("confort");
    if (/rafraich|peinture|remise en etat|petits travaux|travaux legers|entretien/.test(needs))
      return from("rafraichissement");
  }
  const dpe = dpeClass?.trim().toUpperCase();
  if (dpe === "F" || dpe === "G") {
    return {
      scenario: "confort",
      reason: `Suggéré par la classe DPE ${dpe} : une rénovation énergétique sera nécessaire pour louer.`,
    };
  }
  return null;
}

export type DpeRentalNote = { tone: "risk" | "watch" | "neutral"; text: string };

/**
 * Rental ban calendar of the loi Climat et résilience (n° 2021-1104, art. 160)
 * for metropolitan France. Overseas departments follow a later calendar.
 */
export function dpeRentalNote(dpeClass: string | null | undefined): DpeRentalNote | null {
  const dpe = dpeClass?.trim().toUpperCase();
  if (!dpe || !/^[A-G]$/.test(dpe)) return null;
  if (dpe === "G") {
    return {
      tone: "risk",
      text: "Classe G : logement interdit à la nouvelle location depuis le 1er janvier 2025 en métropole. Une rénovation énergétique est indispensable pour le louer.",
    };
  }
  if (dpe === "F") {
    return {
      tone: "risk",
      text: "Classe F : logement interdit à la location à partir du 1er janvier 2028 en métropole. Prévoyez une rénovation énergétique pour louer au-delà.",
    };
  }
  if (dpe === "E") {
    return {
      tone: "watch",
      text: "Classe E : logement interdit à la location à partir du 1er janvier 2034 en métropole. À intégrer dans un projet locatif de long terme.",
    };
  }
  return {
    tone: "neutral",
    text: `Classe ${dpe} : aucune interdiction de location prévue par la loi Climat et résilience.`,
  };
}

/** Published condition (« État du bien »): sourced fact first, then the raw source block. */
export function saleCondition(sale: AuctionSale): string | null {
  const fact = getListingPublicInformation(sale).items.find((item) => item.id === "condition");
  if (fact?.value) return fact.value;
  const block = (sale.source_blocks as Record<string, unknown> | null | undefined)?.etat;
  return typeof block === "string" && block.trim() ? block.trim() : null;
}
