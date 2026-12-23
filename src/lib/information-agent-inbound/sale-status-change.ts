import { unicodeWordBoundaries } from "@/lib/information-agent-inbound/unicode-boundaries";

/**
 * La réponse annonce-t-elle que la vente est reportée, renvoyée, annulée, radiée, ou conclue à l'amiable ?
 *
 * C'est l'information la plus grave pour un enchérisseur : la réponse part en relecture avec son propre motif
 * (`sale_status_change`), affiché en premier dans l'administration, et rien n'en est publié sans relecture. Le
 * détecteur ne tire aucune valeur ; un faux positif ne coûte qu'une relecture.
 */
const u = unicodeWordBoundaries;

const SALE = String.raw`(?:ventes?|audiences?|adjudications?|ench[èe]res?|proc[ée]dures?|affaires?|dossiers?|saisies?|poursuites?|commandements?)`;
const CHANGED = String.raw`(?:report[ée]e?s?|renvoy[ée]e?s?|ajourn[ée]e?s?|d[ée]cal[ée]e?s?|repouss[ée]e?s?|d[ée]programm[ée]e?s?|diff[ée]r[ée]e?s?|suspendue?s?|annul[ée]e?s?|radi[ée]e?s?|retir[ée]e?s?|caduque?s?|caduc|abandonn[ée]e?s?|supprim[ée]e?s?|[ée]teinte?s?)`;
const STATUS_CHANGE_RES = [
  new RegExp(String.raw`\b${SALE}\b[^.!?;\n]{0,80}?\b${CHANGED}\b`, "iu"),
  new RegExp(
    String.raw`\b(?:report|renvoi|d[ée]calage|annulation|radiation|caducit[ée]|suspension|ajournement|retrait)\s+(?:de\s+(?:la|l['’]|cette|notre)\s*|du\s+|d['’]\s*)${SALE}\b`,
    "iu",
  ),
  // « Le tribunal a reporté la vente », « le juge renvoie l'affaire ».
  /\b(?:report|renvo[iy]|ajourn|d[ée]cal|repouss|d[ée]programm|diff[èée]r|suspend|annul|radi|retir|abandonn|supprim)(?:[ée]e?s?|er|e|ent|u)\s+(?:(?:la|les|cette|ces|notre|votre|toute)\s+|l['’]\s*)(?:ventes?|audiences?|adjudications?|ench[èe]res?|affaires?)\b/iu,
  // « Reportée au 18 mars », « renvoi au 18 mars », « remise au 3 avril ».
  /\b(?:report[ée]e?|renvoy[ée]e?|repouss[ée]e?|d[ée]cal[ée]e?|avanc[ée]e?|remise|report|renvoi|ajourn[ée]e?)\s+(?:[àa]|au)\s+(?:l['’]audience|une\s+(?:date|audience)|\d{1,2}(?:er)?\b|(?:lundi|mardi|mercredi|jeudi|vendredi|samedi)\b)/iu,
  // Phrase entière : « Annulée. », « Vente annulée ».
  /^\W*(?:report[ée]e?|renvoy[ée]e?|repouss[ée]e?|annul[ée]e?|radi[ée]e?)\W*$/iu,
  new RegExp(
    String.raw`\b${SALE}\b[^.!?;\n]{0,40}?\bn['’](?:a|ont)\s+(?:\p{L}+\s+){0,2}?(?:pas|plus)\s+(?:eu\s+)?lieu\b|\bn['’]aur(?:a|ont)\s+(?:\p{L}+\s+){0,2}?(?:pas|plus)\s+lieu\b|\bne\s+se\s+(?:tiendr|fer)(?:a|ont)\s+(?:\p{L}+\s+){0,2}?(?:pas|plus)\b|\bsine\s+die\b|\bsursis\b`,
    "iu",
  ),
  /\bn['’]aura\s+(?:pas|plus)\s+lieu\b|\bn['’]est\s+plus\s+(?:[àa]\s+vendre|en\s+vente|d['’]actualit[ée])\b/iu,
  /\bretir[ée]e?s?\s+de\s+la\s+vente\b/iu,
  // Vente qui n'aura pas lieu ou plus à la même date.
  /\bpas\s+(?:de\s+vente|d['’](?:audience|adjudication))\b|\b(?:pas|plus)\s+maintenue?s?\b/iu,
  /\bnouvelle\s+(?:date\s+(?:d['’](?:audience|adjudication)|de\s+(?:la\s+)?vente)|audience|adjudication)\b|\bchangement\s+de\s+date\b/iu,
  // Bien déjà vendu, dossier fini, dette payée.
  /\bd[ée]j[àa]\s+(?:[ée]t[ée]\s+)?vendue?s?\b|\b(?:a|ont)\s+[ée]t[ée]\s+(?:vendue?s?|adjug[ée]e?s?)\b|\btrouv[ée]\s+(?:un\s+)?(?:preneur|acqu[ée]reur|acheteur)\b/iu,
  /\b(?:ventes?|audiences?|adjudications?)\b[^.!?;\n]{0,40}?\b(?:a|ont)\s+(?:d[ée]j[àa]\s+)?eu\s+lieu\b/iu,
  /\b(?:dossiers?|proc[ée]dures?|affaires?|dettes?|cr[ée]ances?)\b[^.!?;\n]{0,40}?\b(?:sold[ée]e?s?|clos(?:e|es)?|cl[ôo]tur[ée]e?s?|class[ée]e?s?|r[ée]gl[ée]e?s?|pay[ée]e?s?)\b/iu,
  /\bd[ée]bit(?:eur|rice)s?\b[^.!?;\n]{0,40}?\b(?:pay[ée]|r[ée]gl[ée]|sold[ée])\b|\bmainlev[ée]es?\b|\bsurench[èe]res?\b/iu,
  /\bvendu(?:e|s|es)?\s+(?:de\s+gr[ée]\s+[àa]\s+gr[ée]|[àa]\s+l['’]amiable)\b|\bvente\s+(?:amiable|de\s+gr[ée]\s+[àa]\s+gr[ée])\b/iu,
  /\bd[ée]sist(?:ement|e|ons|[ée]e?s?)\b|\bcr[ée]ancier\b[^.!?;\n]{0,60}?\b(?:r[ée]gl[ée]|d[ée]sint[ée]ress[ée])\b/iu,
].map(u);

/** Ce qui n'est pas un changement de la vente : absence de report, hypothèse, visite, inscription radiée. */
const NOT_A_CHANGE_RES = [
  /\b(?:aucune?|pas\s+de|sans|ni|sauf|hors|en\s+cas\s+de|n['’]est\s+pas|n['’]a\s+pas\s+[ée]t[ée]|ne\s+sera\s+pas|n['’]a\s+fait\s+l['’]objet\s+d['’]aucune?)\s+(?:\p{L}+\s+){0,2}?(?:report|renvoi|annul|radi|ajourn|suspen|retir|retrait|remise|vente\s+(?:amiable|de\s+gr))\p{L}*/giu,
  /\bn['’](?:a|ont|avons|ai)\s+pas\s+(?:report|renvoy|annul|radi|ajourn|suspen|retir|d[ée]cal|repouss)\p{L}*/giu,
  /\b(?:report|renvoi|remise|annul|radi)\p{L}*\s+(?:de\s+|des\s+|du\s+|d['’])(?:la\s+|l['’])?(?:visites?|paiement|cl[ée]s|inscriptions?|hypoth[èe]ques?|(?:19|20)\d{2})\b/giu,
  // « Le dossier peut être retiré au greffe » : une pièce à prendre, pas une vente retirée.
  /\b(?:dossiers?|cahiers?)\b[^.!?;\n]{0,80}?\bretir\p{L}*\s+(?:au|aupr[èe]s\s+du)\s+greffe\b/giu,
  /\brenvoy\p{L}*\s+par\s+(?:courrier|courriel|e-?mail|mail|la\s+poste|fax)\b/giu,
  /\bmainlev[ée]es?\s+(?:de\s+|des\s+|d['’])(?:l['’]|la\s+|toutes?\s+(?:les\s+)?)?(?:inscriptions?|hypoth[èe]ques?|privil[èe]ges?)\b/giu,
  // Règle générale du cahier, pas une surenchère formée.
  /\b(?:aucune|pas\s+de|sans|en\s+cas\s+de|sauf|d[ée]lais?\s+de|droit\s+de|facult[ée]\s+de|possibilit[ée]\s+de)\s+surench[èe]res?\b/giu,
  /^(?!.*\b(?:ventes?|audiences?|adjudications?)\b).*\bvisites?\b.*$/giu,
].map(u);

export function detectSaleStatusChange(text: string): boolean {
  return text.split(/(?<=[.!?;])\s+|\n/u).some((sentence) => {
    // Seul le morceau nié est retiré : « la vente n'est pas annulée mais reportée » reste un report.
    const claimed = NOT_A_CHANGE_RES.reduce(
      (kept, pattern) => kept.replace(pattern, " "),
      sentence,
    );
    return STATUS_CHANGE_RES.some((pattern) => pattern.test(claimed));
  });
}
