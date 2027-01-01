/**
 * Filtre déterministe des noms de personnes physiques dans les textes d'annonces.
 *
 * Miroir TypeScript de `services/data-pipeline/src/personal_data.py` : mêmes règles, mêmes cas
 * (`services/data-pipeline/tests/fixtures/personal_data_filter_cases.json`, exécutés par
 * `personal-data-filter.test.ts` et par pytest). Toute évolution se fait des deux côtés.
 *
 * Les annonces judiciaires nomment parfois un occupant, un locataire, un propriétaire ou un
 * créancier particulier (« occupés par Monsieur X suivant bail », « À la requête de Madame Y, née
 * le … à …, demeurant … »). Le filtre remplace le nom, la date et le lieu de naissance et l'adresse
 * personnelle par un rôle générique.
 *
 * - Un nom sans civilité n'est retiré qu'après une formule : « occupé(e)(s) par », « habité(e)(s)
 *   par », « locataire », « bail consenti à », « loué à », « à la requête de », « appartenant à »,
 *   « propriété de », « né(e) le … », « demeurant / domicilié / résidant », « époux / épouse »,
 *   « divorcé(e) », « veuf / veuve », « née », « consorts », « hoirs », « héritiers de », « succession de »,
 *   « contre », « à l'encontre de », « en présence de », « représenté(e)(s) par ».
 * - Une civilité de particulier suivie d'un nom est retirée partout, même sans formule (« Lors de
 *   la visite, Mme Martin nous a indiqué… » devient « Lors de la visite, un particulier nous a
 *   indiqué… » ; « Un particulier » en début de phrase). Civilités : Monsieur, Madame, Mademoiselle,
 *   Messieurs, Mesdames, M., MM., Mme(s), Mlle, Melle, Mr, avec ou sans point, et « M. et Mme ».
 *   Sont épargnés : « Me », « Maître », « Maitre » (avocats, notaires, commissaires de justice), un
 *   titre (« M. le Maire », « Madame la Présidente », « Monsieur le juge de l'exécution »), une voie
 *   ou un bâtiment (« rue Madame », « bâtiment M. Escalier B »), un « M » sans point (« lot M ») et
 *   un « M. » qui suit un prénom de la liste (initiale : « Maître Jean M. DUPONT »).
 * - Il ne retire jamais une commune, une rue, un tribunal, une étude notariale ni une société (SCI,
 *   SARL…) : un nom n'est reconnu qu'après une civilité (Monsieur, Mme, M.…) ou sous la forme
 *   « Prénom NOM », « J.-P. NOM » ou « NOM Prénom » (« DUPONT Pierre » : le prénom doit figurer dans
 *   la liste `FIRST_NAMES`, sans quoi « EDF Collectivités » ou « BNP Paribas » seraient pris pour des
 *   noms). Un sigle à points (« S.A.R.L. LES ORMEAUX ») est une société, pas des initiales.
 * - Après un rôle (« le débiteur », « propriétaire », « vendeur »… suivi de `:`, d'une virgule ou
 *   d'un espace), le nom est retiré avec ou sans civilité (« Le saisi, Paul ROY, occupe… »), sauf si
 *   le mot qui suit est « Me », « Maître » ou un nom de bien (« propriétaire Local COMMERCIAL »).
 * - « À la requête de : Madame X » (deux-points) et « À la requête de la Mme X » sont reconnus.
 * - Le statut n'est jamais déduit : « occupé(e)(s) par <nom> » et « habité(e)(s) par <nom> » deviennent
 *   toujours « un occupant ». « Un locataire » n'apparaît que si la formule source le dit (« loué à
 *   <nom> », « bail consenti à <nom> », « locataire <nom> » : on remplace le nom, pas le rôle).
 *   « contre <nom> » et « représentée par <nom> » deviennent « … un particulier » ; « à l'encontre de
 *   <nom> » et « en présence de <nom> », « … d'un particulier ».
 * - Après « loué à » et « bail consenti à », un « Prénom Nom » en casse mixte (deux ou trois mots) est reconnu ;
 *   après « occupé par », « habité par », « héritiers de », « propriété de », « appartenant à », « associé
 *   de », « contre », « à l'encontre de », « en présence de » et « représenté par », il l'est aussi, mais
 *   seulement s'il contient un prénom de la liste (« Pierre Martin » ; pas « Orange Business »).
 * - Après « bail … au profit de » (sauf un bail commercial ou professionnel, dont le preneur peut être une
 *   enseigne), le nom est retiré s'il commence par un prénom de la liste (« Pierre MARTIN » ; pas « Chez
 *   Pierre »).
 * - « la famille Martin » et « l'indivision DUPONT » perdent leur nom, le mot reste ; pas « rue de la
 *   Famille Lambert » ni « la Sainte Famille ».
 * - Après « héritiers de » et « succession de », un nom seul est reconnu s'il est en capitales dans une phrase
 *   qui ne l'est pas (« la succession de MARTIN » ; pas « UNE SUCCESSION DE TERRASSES » ni « une succession de
 *   BUREAUX »).
 * - Champ et valeur : quand le libellé désigne une personne (`fieldHolder` : « Locataire », « Nom du
 *   débiteur »), sa valeur est lue avec ce contexte, où un nom seul ou d'un prénom hors liste suffit
 *   (« MARTIN », « Kylian Duvallier » ; dans le doute, le mot est pris pour un nom). `redactPersonalData`
 *   reconnaît le champ dans une clé, un couple `[libellé, valeur]` ou un objet `{label, value}` : la valeur
 *   devient « Un particulier ». Écrit en ligne en début de phrase (« Locataire : MARTIN »), le nom part et
 *   le libellé reste, suivi de « Un particulier » en fin de ligne ; la rubrique suivante (« Étage : 2 »)
 *   n'est pas un nom ; sur la ligne qui suit le libellé, il faut un prénom de la liste. Restent : statut ou
 *   bail (« Libre »), société, administration, professionnel de la vente.
 *   Un vendeur, un propriétaire, un bailleur ou un créancier est souvent un organisme : le nom n'y est retiré
 *   qu'avec une civilité ou un prénom de la liste (« Vendeur : MARTIN Paul »). « Vendeur : Vilogia » reste, et
 *   un nom seul (« Vendeur : MARTIN ») ou d'un prénom hors liste aussi : c'est accepté.
 * - « Civilité NOM Prénom » (« Monsieur DUPONT Jean-Claude »), « M. et Mme NOM », « M. J.-P. NOM » et un
 *   prénom absent de la liste après une civilité (« Mr. Kylian N'DIAYE ») sont reconnus.
 * - Les contacts professionnels (« Me X, avocat, demeurant … ») ne sont pas touchés.
 * - Idempotent : filtrer un texte déjà filtré ne le change pas.
 *
 * Module pur (aucun import serveur) : utilisable côté serveur comme dans les tests.
 */

import { FILE_EXTENSION, GENERIC_DOCUMENT_LABEL, isFileNameLabel } from "@/lib/document-file-name";

// --- Briques de motifs (identiques au miroir Python) --------------------------------------------
const UP = "A-ZÀ-ÖØ-ÞŒ";
// Latin étendu A (U+0100–U+017F : « Yılmaz », « Nowakówski ») : lettres d'un nom après sa majuscule.
const LOW = "a-zß-öø-ÿœĀ-ſ";
const L = "A-Za-zÀ-ÖØ-öø-ÿŒœĀ-ſ";
const SP = String.raw`[^\S\r\n]`; // espace sans retour à la ligne
const APOS = "['’]";
// Mots en capitales qui terminent un nom écrit tout en capitales (« DUPONT PIERRE SUIVANT BAIL »).
const STOP_UP =
  "SUIVANT|SELON|EN|AUX|AU|ET|OU|QUI|DONT|POUR|PAR|SUR|DANS|AVEC|SANS|BAIL|LOCATAIRE|LOCATAIRES" +
  "|PROPRIETAIRE|PROPRIÉTAIRE|DEMEURANT|NE|NÉ|NEE|NÉE|DIVORCE|DIVORCÉ|DIVORCEE|DIVORCÉE|EPOUSE|ÉPOUSE" +
  "|EPOUX|ÉPOUX|VEUF|VEUVE|OCCUPE|OCCUPÉ|OCCUPES|OCCUPÉS|DEPUIS|ACTUELLEMENT|DOMICILIE|DOMICILIÉ";
const NOT_STOP = `(?!(?:${STOP_UP})(?![${L}]))`;
// Élision devant un nom : « d'Angelo », « L'AIGLE », « N'DIAYE », « M'BAPPÉ ».
const ELISION = `(?:[dl${UP}]${APOS})?`;
const CAPW = `${ELISION}[${UP}][${LOW}]+(?:[-'’][${UP}]?[${LOW}]+)*(?![${L}])`;
const UPW = `${ELISION}[${UP}]{2,}(?:[-'’][${UP}]{2,})*(?![${L}])`;
const TOKEN = `(?:${UPW}|${CAPW})`;
const NOT_SENTENCE_START = `(?!(?:Le|La|Les|Un|Une|Il|Elle|Dans|Pour|Sur|Et|Ce|Cette)(?![${L}]))`;
// Mot suivant d'un nom : « Le Gall » est un nom, « Le bien est » commence une phrase.
const NEXT = `(?:(?:Le|La|Les)${SP}+${NOT_STOP}${TOKEN}|${NOT_SENTENCE_START}${NOT_STOP}${TOKEN})`;
const PARTICLE = `(?:de${SP}+la|de|du|des|d${APOS}|van|von|der|den|ben|el|al|di|da|dos|del|della)`;
// Initiale de prénom : « J. », « J.-P. ».
const INITIAL = `[${UP}]\\.(?:-[${UP}]\\.)?${SP}*`;
// Prénoms usuels (liste partagée mot pour mot avec `_FIRST_NAMES` du miroir Python ; un test compare
// les deux). Sert uniquement à reconnaître « NOM Prénom » (« DUPONT Pierre ») sans civilité : sans
// liste, tout « SIGLE Mot » (« EDF Collectivités », « BNP Paribas ») serait pris pour une personne.
// Un prénom absent de la liste n'est pas reconnu sans civilité ; il l'est après « Monsieur », « Mme »…
const FIRST_NAMES =
  "Marie Nathalie Isabelle Sylvie Catherine Françoise Martine Christine Monique Valérie " +
  "Sandrine Patricia Brigitte Nicole Véronique Annie Jacqueline Stéphanie Céline Chantal " +
  "Julie Sophie Anne Laurence Corinne Michèle Dominique Claire Florence Marguerite Danielle " +
  "Hélène Pascale Karine Béatrice Christiane Thérèse Odile Fabienne Sabrina Virginie " +
  "Aurélie Émilie Laetitia Nadia Samira Fatima Léa Camille Chloé Manon Emma Inès Sarah " +
  "Laura Lucie Marine Pauline Mélanie Delphine Agnès Colette Josette Paulette Yvette " +
  "Ginette Odette Simone Suzanne Denise Geneviève Évelyne Josiane Régine Maryse Muriel " +
  "Cécile Élodie Charlotte Audrey Alice Eva Lina Anaïs Juliette Mathilde Louise Jeanne " +
  "Madeleine Yvonne Raymonde Andrée Arlette Bernadette Liliane Gisèle Huguette Nadine Sonia " +
  "Amandine Magali Ghislaine Roselyne Rose Maud Élisabeth Lydie Carole Cathy Jessica Élise " +
  "Aline Alexandra Angélique Adeline Estelle Gaëlle Armelle Solange Mireille Marlène Noémie " +
  "Margaux Clémence Océane Morgane Lisa Anna Clara Zoé Jade Mona Leïla Yasmine Khadija " +
  "Aïcha Malika Naima Latifa Samia Houria Karima Rachida Ana Maria Carmen Rosa Isabel " +
  "Marion Roxane Justine Johanna Séverine Stella Vanessa Wendy Tiphaine Sylviane Reine Jean " +
  "Pierre Michel André Philippe René Louis Alain Jacques Bernard Marcel Daniel Roger Robert " +
  "Paul Claude Christian Henri Georges Nicolas François Patrick Gérard Christophe Joseph " +
  "Yves Éric Frédéric Laurent Stéphane David Pascal Olivier Thierry Sébastien Julien " +
  "Alexandre Maxime Thomas Antoine Mathieu Guillaume Romain Kevin Jérôme Franck Didier " +
  "Denis Gilles Serge Bruno Marc Luc Hervé Raymond Lucien Maurice Albert Fernand Gaston " +
  "Émile Roland Rémy Rémi Vincent Anthony Benoît Cédric Damien Fabrice Fabien Gaël Grégory " +
  "Jonathan Lionel Ludovic Mickaël Nathan Hugo Lucas Théo Enzo Ahmed Mohamed Mohammed Karim " +
  "Youssef Rachid Abdel Samir Hassan Omar Ali Mehdi Nabil Saïd Farid Manuel José Antonio " +
  "Carlos Miguel João Jorge Luis Paulo Giuseppe Mario Marco Stefano Gabriel Adrien Arnaud " +
  "Baptiste Bastien Clément Corentin Dylan Étienne Florian Jordan Léo Loïc Mathis Nolan " +
  "Quentin Raphaël Sylvain Tristan Valentin Victor Xavier Yann Yannick Régis Rodolphe " +
  "Gilbert Gérald Jocelyn Aimé Auguste Édouard Eugène Félix Léon Armand Alfred Noël Max Sam " +
  "Tom Jules Hubert Guy Francis Joël Jacky Jackie Thibault Thibaut Cyril Cyrille Dimitri " +
  "Mathias Matthieu Ibrahim Moussa Mamadou Abdelkader Mustapha Brahim Idriss Anis Amine " +
  "Bilal Yanis Bertrand Gaétan Géraud Josselin Maël Ronan Tanguy Erwan Gwenaël Hugues " +
  "Ludwig Sacha Ulysse Marius Aurélien Pierrick Johan Steven Teddy Stan Rodrigue Léopold " +
  "Basile";
const FIRST_NAME_SET: ReadonlySet<string> = (() => {
  const forms = new Set<string>();
  for (const name of FIRST_NAMES.split(" ")) {
    const bare = name.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
    for (const form of [name, bare]) {
      forms.add(form);
      forms.add(form.toUpperCase());
    }
  }
  return forms;
})();
const FIRST_NAME_FORMS = [...FIRST_NAME_SET]
  .sort((a, b) => b.length - a.length || (a < b ? -1 : a > b ? 1 : 0))
  .join("|");
// Un ou plusieurs prénoms de la liste, composés avec un trait d'union : « Jean-Pierre », « MARIE-CLAIRE ».
const FIRST_NAME = `(?:${FIRST_NAME_FORMS})(?:-(?:${FIRST_NAME_FORMS}))*(?![${L}])`;
// Prénom(s) puis NOM(S) en capitales : « Jean-Pierre DUPONT ».
const BARE_FORENAME_FIRST =
  `${CAPW}(?:${SP}+${CAPW}){0,2}${SP}+${NOT_STOP}${UPW}` +
  `(?:${SP}+(?:${PARTICLE}${SP}*)?${NOT_STOP}${UPW}){0,2}`;
// NOM(S) en capitales puis prénom(s) de la liste : « DUPONT Pierre », « DE LA FONTAINE Claire »,
// « DUPONT PIERRE ».
const BARE_SURNAME_FIRST =
  `${NOT_STOP}${UPW}(?:${SP}+(?:${PARTICLE}${SP}*)?${NOT_STOP}${UPW}){0,2}` +
  `${SP}+${FIRST_NAME}(?:${SP}+${FIRST_NAME}){0,2}`;
// Initiale(s) puis NOM(S) en capitales : « J.-P. DUPONT », « J. DUPONT ».
const BARE_INITIALS =
  `(?:${INITIAL})+${NOT_STOP}${UPW}` + `(?:${SP}+(?:${PARTICLE}${SP}*)?${NOT_STOP}${UPW}){0,2}`;
const BARE = `(?:${BARE_FORENAME_FIRST}|${BARE_SURNAME_FIRST}|${BARE_INITIALS})`;
const NAMESEQ = `(?:${INITIAL})*${TOKEN}(?:${SP}+(?:${PARTICLE}${SP}+)?${NEXT}){0,4}`;
const NAME_SINGLE = `${TOKEN}(?:${SP}+(?:${PARTICLE}${SP}+)?${NEXT}){0,2}`;
// « Pierre Martin » en casse mixte, sans civilité : deux à trois mots, jamais un début de phrase.
// N'est utilisé qu'après « loué à » et « bail consenti à » (`lease`).
const NAME_MIXED = `${NOT_SENTENCE_START}${NOT_STOP}${TOKEN}(?:${SP}+(?:${PARTICLE}${SP}+)?${NEXT}){1,2}`;
const CIV =
  `(?:(?:Monsieur|Madame|MONSIEUR|MADAME|M\\.|Mme)${SP}+(?:et|ou|ET|OU)${SP}+)?` +
  "(?:(?:Monsieur|Madame|Mademoiselle|Messieurs|Mesdames|MONSIEUR|MADAME|MADEMOISELLE|MESSIEURS|MESDAMES" +
  `|Mmes|Mme|MME|Mlle|MLLE|Melle|Mr|MR|MM?)${SP}+|(?:Mmes|Mme|MME|Mlle|MLLE|Melle|Mr|MR|MM?)\\.${SP}*)`;

/** Variante « collante » : `matchAt(regex, text, pos)` ne réussit qu'à la position `pos`. */
function sticky(source: string, flags = ""): RegExp {
  return new RegExp(source, `${flags}y`);
}

function matchAt(regex: RegExp, text: string, pos: number): RegExpExecArray | null {
  regex.lastIndex = pos;
  return regex.exec(text);
}

const PERSON_CIV = sticky(`${CIV}${NAMESEQ}`);
const PERSON_BARE = sticky(BARE);
const PERSON_SINGLE = sticky(NAME_SINGLE);
const PERSON_MIXED = sticky(NAME_MIXED);
// Nom en capitales, avec ou sans prénom de la liste : « MARTIN », « LE GALL », « DUPONT DE LA TOUR », « MARTIN Paul ».
// Un autre mot à majuscule appartient à la suite du texte (« MARTIN Maison à Dax »).
const PERSON_CAPITALS = sticky(
  `${NOT_STOP}${UPW}(?:${SP}+(?:(?:${PARTICLE}|DE${SP}+LA|DE|DU|DES)${SP}+)?(?:${NOT_STOP}${UPW}|${FIRST_NAME})){0,3}`,
);
const CIV_PREFIX = new RegExp(`^${CIV}`);
const ALIAS = sticky(
  `(?:${SP}*,)?${SP}*(?:née|épouse|époux|veuve|veuf|divorcée|divorcé)(?![${L}])${SP}+` +
    `(?:(?:de|d${APOS}|du)${SP}*)?`,
);
const SEPARATOR = sticky(
  `(?:${SP}*,${SP}*|${SP}+(?:et|ou|ainsi${SP}+que)${SP}+(?:(?:de|d${APOS})${SP}*)?)(?:(?:son|sa|ses|leurs?)` +
    `${SP}+(?:épouse|époux|compagne|compagnon|conjoint|conjointe)${SP}+)?`,
);
const AND_OF = sticky(`${SP}+et${SP}+(?:(?:de|du|des)${SP}+|d${APOS}${SP}*)?`);
const LIST_SEPARATOR = sticky(`(?:${SP}*,${SP}*|${SP}+et${SP}+)`);

// Premiers mots qui ne commencent jamais un nom de personne (début de phrase, voies, saints…).
const STOP_FIRST = new Set(
  (
    "Un Une Ce Cette Ces Dans Pour Sur Et Il Elle Son Sa Ses Aux Au Du De Des Les Rue Avenue Boulevard Place " +
    "Impasse Chemin Route Allée Quai Cours Square Passage Saint Sainte Mont Port Grand Grande Val Ville Parc " +
    "Résidence Lotissement Bâtiment Hameau Immeuble Copropriété Cabinet Étude Maître Tribunal " +
    "Me ME Maitre MAITRE MAÎTRE Mtre"
  ).split(" "),
);
const STOP_FIRST_SINGLE = new Set(
  [...STOP_FIRST].filter((word) => !["Du", "De", "Des"].includes(word)),
);
const ORG_RE = new RegExp(
  `(?<![${L}])(?:sci|sarl|sas|sasu|eurl|sa|snc|scp|selarl|selas|scm|sccv|sc|société|societe|banque|caisse` +
    "|crédit|credit|syndicat|association|commune|mairie|ville|département|departement|région|region|état|etat" +
    "|trésor|tresor|fonds|compagnie|mutuelle|cabinet|étude|etude|agence|foncière|fonciere|immobilière" +
    "|immobiliere|immobilier|immobiliers|groupe|union|fédération|federation|communauté|communaute|métropole" +
    "|metropole|office|centre" +
    "|établissement|etablissement|hôpital|hopital|copropriété|copropriete|copropriétaires|syndic|tribunal" +
    "|préfecture|prefecture|ministère|ministere|direction|service|services|administration|domaine|domaines" +
    "|finances|publiques|impôts|impots|urssaf|habitat|logement|logements|patrimoine|gestion|résidence" +
    `|residence|hotel|hôtel|restaurant|pharmacie|garage|france)(?![${L}])`,
  "i",
);
// Une enseigne au nom d'une personne : « Jean Jaurès Automobiles ». Après une civilité, c'est bien une personne ; au
// singulier, « Résidence » commence souvent son adresse.
const SHOP = `(?:Automobiles?|AUTOMOBILES?|Pressing|PRESSING|R[ée]sidences|R[ÉE]SIDENCES)(?![${L}])`;
const SHOP_RE = new RegExp(SHOP);
const SHOP_NEXT = sticky(`${SP}+${SHOP}`);
const TITLE_RE = new RegExp(
  `^(?:(?:le|la|les|du|des)${SP}+|l${APOS})(?:maire|préfet|préfète|prefet|procureur|directeur|directrice` +
    "|président|présidente|president|ministre|juge|syndic|receveur|trésorier|tresorier|comptable|notaire" +
    "|greffier|commissaire|huissier|liquidateur|mandataire|administrateur|gérant|gérante|gerant" +
    "|représentant|responsable|chef|délégué|delegue|conservateur|bâtonnier|secrétaire)" +
    `(?![${L}])`,
  "i",
);

const QUICK = new RegExp(
  "occup|locataire|bail|baux|contrats?\\s+de\\s+location|requête|requete|appartenant|appartien|propriété|propriete|\\bné|demeur|domicili" +
    "|résida|residan|époux|épouse|epou|divorc|veuf|veuve|\\bnée|consort|hoir|héritier|heritier|succession|loué|loue" +
    "|d[ée]biteur|saisi|propri[ée]taire|vendeur|bailleur|cr[ée]ancier|poursuivant|d[ée]fendeur|demandeur" +
    "|requ[ée]rant|int[ée]ress|indivis|associ[ée]|famille|habit|contre|pr[ée]sence|repr[ée]sent" +
    "|preneu|usufruit|conjoint|d[ée]bitrice|venderesse|bailleresse" +
    "|monsieur|madame|mademoiselle|messieurs|mesdames|mme|mlle|melle|mr|m\\.",
  "i",
);

const MONTHS =
  "janvier|février|fevrier|mars|avril|mai|juin|juillet|août|aout|septembre|octobre|novembre|décembre|decembre";
const DATE = `(?:\\d{1,2}(?:er)?${SP}+(?:${MONTHS})${SP}+\\d{4}|\\d{1,2}[/.\\-]\\d{1,2}[/.\\-]\\d{2,4})`;
const PLACE = sticky(
  `${SP}+(?:à|a|au|en)${SP}+(?:(?:Le|La|Les)${SP}+|L${APOS})?${TOKEN}` +
    `(?:(?:${SP}+|-)(?:(?:de|du|des|sur|sous|en|lès|aux|la|le|les)(?:${SP}+|-)|d${APOS})?` +
    `${NOT_STOP}${NOT_SENTENCE_START}${TOKEN}){0,4}` +
    `(?:${SP}+\\d{1,2}(?:er|e|ème))?(?:${SP}*\\([^)\\n]{1,20}\\))?`,
);
const PROFESSIONAL = new RegExp(
  `(?<![${L}])(?:ma[iî]tre|me|avocats?|notaires?|huissiers?|scp|selarl|cabinet|étude|etude)(?![${L}])`,
  "i",
);
const STREET_WORDS =
  "rue|avenue|av|boulevard|bd|bld|chemin|ch|impasse|imp|route|rte|allée|allee|place|pl|quai|cours|passage" +
  "|square|lotissement|résidence|residence|hameau|lieu-dit|lieudit|bâtiment|batiment|bât|bat|appartement" +
  "|app|apt|étage|etage|escalier|esc|villa|cité|cite|domaine|faubourg|fg|mail|parvis|sentier|traverse" +
  "|zone|zac|cedex|bp|chez|clos|rond-point|esplanade|promenade|ruelle|venelle";
const ABBREVIATIONS = "av|bd|bld|bvd|ch|imp|rte|pl|app|apt|esc|fg|bât|bat|st|ste|dr|pr";
const ADDRESS_FILLER = sticky(`(?:ensemble|actuellement|également|egalement|toujours|alors)${SP}+`);
const ADDRESS_CONNECTOR = sticky(`(?:de|du|des|la|le|les|sur|sous|en|aux|au|à)(?![${L}\\d])`);
const ADDRESS_TOKEN = sticky(
  `(?:\\d+(?:[-/]\\d+)*(?:er|ère|ème|e|bis|ter|quater|[A-Za-z])?(?![${L}\\d])|[nN]°|[A-Z](?![${L}\\d'’])` +
    `|(?:${ABBREVIATIONS})\\.|(?:${STREET_WORDS})(?![${L}])|${TOKEN}|\\([^)\\n]{1,25}\\))`,
);
const ADDRESS_SEPARATOR = sticky(`(?:${SP}*,${SP}*|${SP}+|-)`);
const MAX_ADDRESS_TOKENS = 30;

const NO_BEFORE = `(?<![${L}\\d])`;
// « À LA REQUETE DE : Madame X » (deux-points) et « à la requête de la Mme X » (article devant la
// civilité) : le « la » n'est consommé que devant une civilité.
const REQUETE = new RegExp(
  `${NO_BEFORE}([àa]${SP}+la${SP}+requ[êe]te)(${SP}+(?:des|de|du|d${APOS}))(?:${SP}*:)?${SP}*` +
    `(?:(?:la|le)${SP}+(?=${CIV}))?`,
  "gi",
);
const OCCUPIED = new RegExp(
  `${NO_BEFORE}(?:occup|habit)[ée](?:e|s|es)?${SP}+par(?:${SP}*:${SP}*|${SP}+)`,
  "gi",
);
// Poursuites et procès-verbal : « contre <nom> », « représentée par <nom> » ; « à l'encontre de <nom> »,
// « en présence de <nom> » (« de » devient « d'un particulier »).
const AGAINST = new RegExp(
  `${NO_BEFORE}(?:contre|repr[ée]sent[ée](?:e|s|es)?${SP}+par)${SP}+`,
  "gi",
);
const PRESENCE = new RegExp(
  `${NO_BEFORE}([àa]${SP}+l${APOS}encontre|en${SP}+pr[ée]sence)(${SP}+(?:des|de|du)|${SP}+d${APOS})${SP}*`,
  "gi",
);
// Toute civilité, même sans formule : le nom qui la suit est vérifié par `civility`.
const CIVILITY = new RegExp(`${NO_BEFORE}${CIV}`, "g");
// « M DUPONT » sans point : trop ambigu sans formule (« lot M », « type M Duplex »).
const BARE_M = new RegExp(`^MM?${SP}`);
const DOTTED_M = /^MM?\./;
// Voies et bâtiments dont le nom commence par une civilité : « rue Madame », « bâtiment M. Escalier B ».
const PLACE_WORDS = new Set(
  (
    "rue avenue av boulevard bd chemin impasse route allée allee place quai cours passage square " +
    "résidence residence lotissement hameau bâtiment batiment bât bat villa cité cite faubourg " +
    "esplanade promenade parc escalier école ecole collège college lycée lycee"
  ).split(" "),
);
const LETTER = new RegExp(`[${L}]`);
// « le locataire en place, Madame X » : le qualificatif reste, le nom part.
const ROLE_QUALIFIER = `(?:${SP}+(?:en${SP}+place|en${SP}+titre|actuel(?:le)?s?|principa(?:l|le|ux|les)))?`;
const TENANT = new RegExp(
  `${NO_BEFORE}(locataires?)(${ROLE_QUALIFIER})(${SP}*[:,\\-–]${SP}*|${SP}+)`,
  "gi",
);
const LEASE = new RegExp(
  `${NO_BEFORE}(?:bail(?:${SP}+[${L}'’-]+){0,4}?${SP}+consenti(?:e|s|es)?${SP}+(?:à|a|au|aux)` +
    `|lou[ée](?:e|s|es)?${SP}+(?:à|a))${SP}+`,
  "gi",
);
// « bail d'habitation du 1er mars 2020 au profit de <nom> » ; pas un bail commercial ou professionnel : le preneur peut
// être une enseigne qui porte un nom de personne.
const SP_OR_NEW_LINE = `(?:${SP}*\\r?\\n${SP}*|${SP}+)`;
const LEASE_WORD = `${SP}+(?!commercia|professionnel)[^\\s.,;:]+`;
const LEASE_HOLDER = new RegExp(
  `${NO_BEFORE}(?:bail|baux|contrats?${SP}+de${SP}+location)(?:${LEASE_WORD}){0,8}?` +
    // « bail d'habitation, signé le 1er mars 2020, au profit de »
    `(?:,${SP}+(?:sign[ée]|conclu|consenti|dat[ée])s?(?:${LEASE_WORD}){0,6}?,)?` +
    `${SP_OR_NEW_LINE}au${SP}+(?:profit|b[ée]n[ée]fice)(${SP}+(?:de${SP_OR_NEW_LINE}|d${APOS}))`,
  "gi",
);
const OWNER_AT = new RegExp(`${NO_BEFORE}appartien(?:t|nent)|${NO_BEFORE}appartenant`, "gi");
const OWNER_AT_TAIL = sticky(`${SP}+(?:à|a|aux)${SP}+`, "i");
const PROPERTY = new RegExp(
  `${NO_BEFORE}(propri[ée]t[ée])(${SP}+(?:des|de|du)|${SP}+d${APOS})${SP}*`,
  "gi",
);
const HEIRS = new RegExp(
  `${NO_BEFORE}(h[ée]ritiers?|succession)(${SP}+(?:de|d${APOS}|du)${SP}*)` +
    `(?:(?:feu|d[ée]funt|regrett[ée])${SP}+)?`,
  "gi",
);
const CONSORTS = new RegExp(`${NO_BEFORE}(consorts?|hoirs?)${SP}+`, "gi");
// « l'associé de Madame NOM » : le nom part, « de » devient « d'un particulier ».
const ASSOCIATE = new RegExp(
  `${NO_BEFORE}(associ[ée](?:e|s|es)?)(${SP}+(?:de|d${APOS}|du)${SP}*)`,
  "gi",
);
// « la famille Martin », « l'indivision DUPONT » : le nom part, le mot reste.
const FAMILY = new RegExp(
  `${NO_BEFORE}(famille|indivision)(?![${L}])(${SP}+(?:(?:de|du|des)${SP}+|d${APOS}${SP}*)?)`,
  "gi",
);
// « rue de la Famille Lambert », « la Sainte Famille Nantes » : un lieu, lu juste avant le mot. Seulement les voies
// dont le nom n'a pas d'autre sens : « droit de passage de la Famille Martin », « à la place de la Famille Martin ».
const NAMED_PLACE_BEFORE = new RegExp(
  `(?<![${L}])(?:(?:rue|avenue|boulevard|impasse|quartier)${SP}de${SP}la${SP}|(?:sainte|ste)[ -])$`,
  "i",
);
const NAMED_PLACE_WINDOW = 24;
const MARITAL = new RegExp(
  `${NO_BEFORE}([ée]pouses?|[ée]poux|veuf|veuve|divorc[ée]e?s?|n[ée]e)(?![${L}])`,
  "gi",
);
const ROLE = new RegExp(
  `${NO_BEFORE}(débiteurs?|saisis?|saisies?|occupants?|occupantes?|propriétaires?|vendeurs?|bailleurs?` +
    `|créanciers?|poursuivants?|défendeurs?|demandeurs?|requérants?|intéressés?|indivisaires?` +
    `|copropriétaires?)(${ROLE_QUALIFIER})(${SP}*[:,]${SP}*|${SP}+)`,
  "gi",
);
const FIELD_ENDING = "(?:\\([a-z]{1,4}\\)){0,2}s?"; // « Locataire(s) », « Occupant(e)s »
// Libellé d'un champ qui désigne une personne : « Locataire », « Nom du débiteur saisi », « Ancien propriétaire ».
// « Avocat poursuivant », « Loyer du locataire » ou « Saisie » (la procédure) n'en sont pas. Groupe
// `org` : les champs où l'on trouve souvent un organisme.
const PERSON_FIELD =
  `(?:(?:noms?|identit[ée])(?:${SP}+et${SP}+pr[ée]noms?)?${SP}+(?:(?:du|des|de${SP}+la|de)${SP}+|de${SP}+l${APOS})?)?` +
  `(?:(?:le|la|les)${SP}+|l${APOS})?(?:(?:anciens?|anciennes?)${SP}+)?` +
  "(?:(?<org>(?:co|nue?s?-)?propri[ée]taires?|vende(?:urs?|resses?)|baill(?:eurs?|eresses?)" +
  "|cr[ée]anci(?:ers?|[èe]res?)|poursuivant(?:es|e|s)?|demande(?:urs?|resses?)|requ[ée]rant(?:es|e|s)?)" +
  "|locataires?|preneu(?:rs?|ses?)|occupant(?:es|e|s)?|usufruiti(?:ers?|[èe]res?)" +
  `|indivisaires?|d[ée]bit(?:eurs?|rices?)|(?:partie|personne)s?(?:\\(s\\))?${SP}+saisies?|saisis?` +
  "|d[ée]fende(?:urs?|resses?)|h[ée]riti(?:ers?|[èe]res?)|[ée]poux|[ée]pouses?|conjoint(?:es|e|s)?)" +
  `${FIELD_ENDING}(?:${SP}+(?:saisis?|poursuivants?|occupants?|indivis|en${SP}+place|en${SP}+titre|actuel(?:le)?s?` +
  `|principa(?:l|le|ux|les))${FIELD_ENDING})?`;
const PERSON_FIELD_NAME = new RegExp(`^${PERSON_FIELD}$`, "i");
const MAX_FIELD_NAME = 60; // au-delà, une phrase et non un libellé
// Clés construites par un collecteur : « detail_locataire », « operator_vendeur », « occupant_e ».
const FIELD_KEY_PREFIX = /^(?:detail|operator|critere) /;
const FIELD_KEY_ENDING = / (es|e|s)$/;
// En ligne : « Locataire : … », ou le libellé seul sur sa ligne et la valeur sur la suivante.
const FIELD_LINE = new RegExp(
  `${NO_BEFORE}(${PERSON_FIELD})(${SP}*:${SP}*|${SP}*(?::${SP}*)?\\r?\\n${SP}*)(?=[^\\s])`,
  "gi",
);
const FIELD_LINE_BEFORE = '\n\r.;:,|•·/([{«"!?-–—';
// Fin de ligne après un nom ; la naissance et l'adresse qui la précèdent partent avec les règles suivantes.
const LINE_END = sticky(
  `${SP}*(?:,${SP}*)?(?:(?:n[ée]|demeurant|domicili|r[ée]sid)[^\\r\\n.]{0,200})?[\\r\\n]`,
  "i",
);
const FIELD_VALUE_LEAD = new RegExp(
  `^[\\s\\-–•«"(]*(?:(?:[Ss]uccession|SUCCESSION)${SP}+(?:(?:de|DE)${SP}+)?)?`,
);
const FIELD_NAME = sticky(NAMESEQ);
const FIELD_LINK = sticky(`${SP}*[/;&+]${SP}*`);
// La rubrique suivante sur la même ligne : « Année de construction : », « DPE : ». En capitales (« CHAUFFAGE : »),
// elle ressemble à un nom : elle n'est lue qu'après un nom déjà reconnu.
const NEXT_FIELD = sticky(
  `(?:[${UP}][${LOW}'’-]+(?:${SP}+(?!loyer|bail|depuis)[${LOW}'’-]+){0,4}|[${UP}]{2,5})${SP}*:`,
);
const NEXT_FIELD_CAPITALS = sticky(`[${UP}]{2,}(?:${SP}+[${UP}'’-]+){0,4}${SP}*:`);
const NAME_PARTICLES = new Set(
  "le la les de du des d l el al ben da di dos del van von den der".split(" "),
);
// Ce qui suit un nom et en fait une enseigne ou un professionnel : « Martin et Fils », « MARTIN Paul, notaire ».
const FIRM_NEXT = sticky(
  `(?:${SP}*[,(]${SP}*|${SP}+)(?:(?:et|ET|&)${SP}+(?:Fils|FILS|Cie|CIE|[Aa]ssociés|ASSOCI[ÉE]S)` +
    "|SARL|SAS|SASU|EURL|SCI|SNC|SA|SCP|SELARL|[Ii]mmobilier|IMMOBILIER|[Aa]vocate?s?|[Nn]otaires?|[Hh]uissiers?" +
    "|[Cc]ommissaires?|[Mm]andataires?|[Ll]iquidat(?:eur|rice)s?|[Aa]dministrat(?:eur|rice)s?|[Ss]yndic)" +
    `(?![${L}])|${SP}+${SHOP}`,
);
// Un mot en casse mixte suivi d'une minuscule commence une phrase (« Paie son loyer »), sauf devant ces mots.
const SENTENCE_NEXT = sticky(
  `${SP}+(?!(?:depuis|suivant|selon|avec|sans|et|ou|en|par|loué|occup|bail|né|née|demeurant)(?![${L}]))[${LOW}]`,
);
const MARITAL_LINK = sticky(`${SP}+(?:(?:de|d${APOS}|du)${SP}*)?`);
// Ces deux motifs commencent par leur mot-clé : un préfixe d'espaces non ancré (`SP*,?SP*`) serait
// quadratique sur une longue suite d'espaces. L'espace et la virgule qui précèdent le mot-clé sont
// rattachés ensuite, en remontant (`withLeadingSeparator`).
const BIRTH = new RegExp(
  `(?<![${L}])n[ée](?:e|\\(e\\))?(?![${L}])${SP}+(?:le${SP}+${DATE}|en${SP}+\\d{4})`,
  "gi",
);
const RESIDENCE = new RegExp(
  `${NO_BEFORE}(?:demeurant|demeurante|demeurants|domicili[ée](?:e|s|es)?` +
    `|r[ée]sidant|r[ée]sidante)(?![${L}])`,
  "gi",
);
const CIVILITY_AT = sticky(`${NO_BEFORE}${CIV}`);
const SP_CHAR = sticky(SP);
const A_PERSON = "Un particulier";

// Qui un champ désigne : une personne, ou souvent un organisme.
type FieldHolder = "person" | "maybe-organization";
type Edit = [start: number, end: number, replacement: string];
type Handler = (text: string, match: RegExpExecArray) => Edit | null;

function matchEnd(match: RegExpExecArray): number {
  return match.index + match[0].length;
}

function substitute(text: string, pattern: RegExp, handler: Handler): string {
  const regex = new RegExp(pattern.source, pattern.flags);
  let out = "";
  let cursor = 0;
  for (let match = regex.exec(text); match; match = regex.exec(text)) {
    if (match[0] === "") {
      regex.lastIndex += 1;
      continue;
    }
    if (match.index < cursor) continue;
    const edit = handler(text, match);
    if (!edit) continue;
    const [start, end, replacement] = edit;
    out += text.slice(cursor, start) + replacement;
    cursor = end;
  }
  return out + text.slice(cursor);
}

function skipSpacesBack(text: string, index: number): number {
  let start = index;
  while (start > 0 && matchAt(SP_CHAR, text, start - 1)) start -= 1;
  return start;
}

/** Début de `(?:SP*,)?SP*` juste avant `index`, en temps linéaire. */
function withLeadingSeparator(text: string, index: number): number {
  let start = skipSpacesBack(text, index);
  if (start > 0 && text[start - 1] === ",") start = skipSpacesBack(text, start - 1);
  return start;
}

// --- Reconnaissance d'une personne ---------------------------------------------------------------
type PersonKind = "civ" | "bare" | "single";

function acceptable(span: string, kind: PersonKind): boolean {
  // « S.A.R.L. LES ORMEAUX » : sans ses points, le sigle est celui d'une société.
  if (ORG_RE.test(span) || ORG_RE.test(span.replace(/\./g, ""))) return false;
  if (kind === "civ") return !TITLE_RE.test(span.replace(CIV_PREFIX, ""));
  if (SHOP_RE.test(span)) return false;
  if (CIV_PREFIX.test(span)) return false; // « Madame Le MAIRE » : la civilité écartée n'est pas un prénom
  const first = span.trim().split(/[\s'’-]/)[0];
  return !(kind === "single" ? STOP_FIRST_SINGLE : STOP_FIRST).has(first);
}

/** Un mot du nom est un prénom de la liste (« Pierre Martin », « Martin Pierre »). */
function hasFirstName(span: string): boolean {
  return span
    .trim()
    .split(/[\s'’-]+/)
    .some((word) => FIRST_NAME_SET.has(word));
}

function onePerson(
  text: string,
  pos: number,
  single = false,
  mixed = false,
  forename = false,
): number | null {
  let match = matchAt(PERSON_CIV, text, pos);
  if (match && acceptable(match[0], "civ")) return matchEnd(match);
  match = matchAt(PERSON_BARE, text, pos);
  if (match && acceptable(match[0], "bare") && !matchAt(SHOP_NEXT, text, matchEnd(match))) {
    return matchEnd(match);
  }
  if (single) {
    match = matchAt(PERSON_SINGLE, text, pos);
    if (match && acceptable(match[0], "single")) return matchEnd(match);
  }
  if (mixed) {
    match = matchAt(PERSON_MIXED, text, pos);
    if (match && acceptable(match[0], "bare") && (!forename || hasFirstName(match[0]))) {
      return matchEnd(match);
    }
  }
  return null;
}

/**
 * Fin d'une ou plusieurs personnes (« M. X et Mme Y, née Z ») commençant en `pos`. `mixed` : un « Prénom
 * Nom » en casse mixte est reconnu ; `forename` : à condition qu'un prénom de la liste en fasse partie.
 */
function personEnd(text: string, pos: number, mixed = false, forename = false): number | null {
  let end = onePerson(text, pos, false, mixed, forename);
  if (end === null) return null;
  for (;;) {
    let extended = false;
    const alias = matchAt(ALIAS, text, end);
    if (alias) {
      const after = onePerson(text, matchEnd(alias), true);
      if (after !== null) {
        end = after;
        extended = true;
      }
    }
    const separator = matchAt(SEPARATOR, text, end);
    if (separator) {
      const after = onePerson(text, matchEnd(separator), false, mixed, forename);
      if (after !== null) {
        end = after;
        extended = true;
      }
    }
    if (!extended) return end;
  }
}

// --- Règles --------------------------------------------------------------------------------------
const requete: Handler = (text, match) => {
  const end = personEnd(text, matchEnd(match));
  if (end === null) return null;
  return [match.index + match[1].length, end, " du créancier poursuivant"];
};

const occupied: Handler = (text, match) => {
  const start = matchEnd(match);
  const end = personEnd(text, start, true, true);
  if (end === null) return null;
  // Le statut (locataire, occupant sans titre, ancien locataire…) n'est jamais déduit du voisinage.
  return [start, end, "un occupant"];
};

const against: Handler = (text, match) => {
  const start = matchEnd(match);
  const end = personEnd(text, start, true, true);
  if (end === null) return null;
  return [start, end, "un particulier"];
};

const presence: Handler = (text, match) => {
  const end = personEnd(text, matchEnd(match), true, true);
  if (end === null) return null;
  return [match.index + match[1].length, end, " d'un particulier"];
};

/** Mot qui finit en `end` (lettres seules). */
function wordBefore(text: string, end: number): string {
  let start = end;
  while (start > 0 && LETTER.test(text[start - 1])) start -= 1;
  return text.slice(start, end);
}

/** Début de texte, de ligne ou de phrase : le libellé prend une majuscule. */
function startsSentence(text: string, index: number): boolean {
  const before = skipSpacesBack(text, index);
  return before === 0 || ".!?\n\r".includes(text[before - 1]);
}

const civility: Handler = (text, match) => {
  if (BARE_M.test(match[0])) return null;
  const before = skipSpacesBack(text, match.index);
  const dotted = before > 0 && text[before - 1] === "."; // « bd. Madame … »
  const word = wordBefore(text, dotted ? before - 1 : before);
  if (PLACE_WORDS.has(word.toLowerCase())) return null;
  // « Maître Jean M. DUPONT » : après un prénom, « M. » est l'initiale d'un second prénom.
  if (!dotted && DOTTED_M.test(match[0]) && FIRST_NAME_SET.has(word)) return null;
  const end = personEnd(text, match.index);
  if (end === null) return null;
  return [match.index, end, startsSentence(text, match.index) ? A_PERSON : "un particulier"];
};

const tenant: Handler = (text, match) => {
  const end = personEnd(text, matchEnd(match));
  if (end === null) return null;
  return [match.index + match[1].length + match[2].length, end, ""];
};

// Après un rôle sans civilité, ces mots ne commencent pas un nom (avocat, bien décrit en capitales).
const ROLE_NOT_A_NAME = new Set(
  (
    "me maître maitre mtre appartement maison local locaux lot lots bien biens terrain studio garage " +
    "parking cave villa pavillon entrepôt entrepot bâtiment batiment commerce parcelle logement fonds"
  ).split(" "),
);

// Dans un champ de personne, mots (sans accent) qui disent autre chose qu'un nom : statut, bail, rubrique suivante…
const FIELD_NOT_A_NAME = new Set([
  ...ROLE_NOT_A_NAME,
  ...(
    "oui non neant aucun aucune sans selon voir inconnu inconnue inconnus vide vides vacant " +
    "vacante libre libres loue louee loues louees occupe occupee occupes occupees occupation " +
    "occupant occupante occupants location locataire locataires proprietaire proprietaires " +
    "debiteur debiteurs saisi saisie vendeur vendeurs bailleur creancier creanciers poursuivant " +
    "epoux epouse conjoint heritier heritiers indivision consorts hoirs famille bail baux loyer " +
    "loyers contrat convention titre droit particulier particuliers professionnel professionnels " +
    "personne personnes physique morale prive privee public publique couple enfant enfants " +
    "etudiant etudiante retraite retraitee parti partie present presente absent absente actuel " +
    "actuelle ancien ancienne nouveau en hors pas ne au par avec pour depuis suivant est a et ou " +
    "confidentiel confidentielle anonyme divers plusieurs deux trois quatre squat squatteur " +
    "squatteurs meuble meublee commercial commerciale habitation precaire verbal expire resilie " +
    "conge preavis expulsion charges montant mensuel annuel euros duree date nc nd visite " +
    "visites contact tel telephone email adresse prix mise vente audience surface description " +
    "documents monsieur madame mademoiselle messieurs mesdames mr mme mlle duplex triplex " +
    "immeuble chambre piece pieces squatte squattee squattes squattees tiers indetermine " +
    "indeterminee debitrice debitrices usufruitier usufruitiere usufruitiers nu-proprietaire " +
    "nue-proprietaire nus-proprietaires gerant gerante gardien gardienne expulse expulsee expulses " +
    "decede decedee decedes deces heberge hebergee heberges celibataire divorce divorcee etudiants " +
    "retraites absents partis actuellement vendu"
  ).split(" "),
]);
// Sociétés, administrations et professionnels que `ORG_RE` ne connaît pas ; seulement dans un champ de personne.
const FIELD_FIRMS = new Set(
  (
    "bnp paribas lcl cic sncf ratp edf engie enedis ddfip drfip dgfip onf ccas poste armee telecom " +
    "assurance assurances etablissements ets entreprise entreprises scea gaec earl holding " +
    "invest investissement investissements promotion construction constructions transports " +
    "industrie industries distribution boulangerie boucherie coiffure salon bar cafe tabac " +
    "brasserie supermarche magasin boutique pizzeria institut fondation diocese eveche paroisse " +
    "congregation clinique ecole college lycee universite creche theatre notaire notaires avocat " +
    "avocats huissier huissiers mandataire liquidateur chu chr ehpad sdis cci cpam caf " +
    "carsat msa sdc conseil collectivite croix-rouge emmaus bank finance"
  ).split(" "),
);

// Après « succession de », des pièces ou des biens qui se suivent, pas un nom.
const SUCCESSIVE_PARTS = new Set([
  ...ROLE_NOT_A_NAME,
  ..."pièce piece chambre terrasse salle jardin".split(" "),
]);

function firstWord(name: string): string {
  return name.split(/[\s'’-]/, 1)[0].toLowerCase();
}

function isPart(name: string): boolean {
  const word = firstWord(name);
  return SUCCESSIVE_PARTS.has(word) || SUCCESSIVE_PARTS.has(word.replace(/s$/, ""));
}

/** Qui désigne un champ (libellé lu sur la page ou clé d'un collecteur) : une personne, souvent un organisme, ou rien. */
function fieldHolder(name: unknown): FieldHolder | null {
  if (typeof name !== "string" || name.length > MAX_FIELD_NAME) return null;
  const words = name
    .replace(/[()]/g, "")
    .replace(/[_:.\s]+/g, " ")
    .trim()
    .replace(FIELD_KEY_PREFIX, "")
    .replace(FIELD_KEY_ENDING, "$1");
  const field = PERSON_FIELD_NAME.exec(words);
  return field && holder(field);
}

function holder(field: RegExpExecArray): FieldHolder {
  return field.groups?.org ? "maybe-organization" : "person";
}

function folded(word: string): string {
  return word.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
}

function isFirm(word: string): boolean {
  const plain = word.replace(/\./g, "");
  return ORG_RE.test(plain) || SHOP_RE.test(plain) || FIELD_FIRMS.has(folded(plain));
}

/** Le mot en `start` ouvre la rubrique suivante ; `name` : le nom lu avant lui, `known` : reconnu sans le champ. */
function opensNextField(text: string, start: number, name: string, known: boolean): boolean {
  const label =
    matchAt(NEXT_FIELD, text, start) ?? (known ? matchAt(NEXT_FIELD_CAPITALS, text, start) : null);
  if (!label) return false;
  // « Paul Martin : 500 € », « Le Goff : 500 € » : après un prénom seul ou une particule, le mot est le nom de famille.
  const parts = name.split(/[\s'’-]+/);
  const unfinished =
    NAME_PARTICLES.has(parts[parts.length - 1].toLowerCase()) ||
    parts.every((part) => FIRST_NAME_SET.has(part));
  return !unfinished && !hasFirstName(label[0].split(/[\s:]/, 1)[0]);
}

/** Un prénom de la liste et un autre mot : « Paul Martin », pas « Partenord Habitat » ni « OPH de Saint-Denis ». */
function isPersonName(name: string): boolean {
  const words = name.split(/\s+/);
  return (
    words.length > 1 &&
    acceptable(name, "bare") &&
    !words.some((word) => ["saint", "sainte"].includes(folded(word))) &&
    words.some((word) => word.split("-").every((part) => FIRST_NAME_SET.has(part)))
  );
}

/** Fin du nom qui commence en `pos`, dans un champ dont on sait qu'il désigne une personne. */
function fieldNameEnd(text: string, pos: number): number | null {
  if (matchAt(CIVILITY_AT, text, pos)) return onePerson(text, pos);
  const name = matchAt(FIELD_NAME, text, pos);
  if (!name || ROLE_NOT_A_NAME.has(firstWord(name[0]))) return null;
  if (STOP_FIRST_SINGLE.has(name[0].split(/\s/, 1)[0])) return null;
  const bare = matchAt(PERSON_BARE, text, pos);
  const knownEnd = bare && acceptable(bare[0], "bare") ? matchEnd(bare) : pos;
  let end = pos;
  let words = 0;
  for (const word of name[0].matchAll(/\S+/g)) {
    const start = pos + word.index;
    if (isFirm(word[0])) {
      if (pos < knownEnd && knownEnd <= start) break; // « MARTIN Paul Résidence Les Pins »
      return null; // « MARTIN Immobilier », « BNP Paribas »
    }
    if (FIELD_NOT_A_NAME.has(folded(word[0]))) break; // « MARTIN Paul Bail commercial »
    if (start >= knownEnd && opensNextField(text, start, text.slice(pos, end), knownEnd > pos)) {
      break; // « MARTIN Paul Année de construction : 1970 »
    }
    end = start + word[0].length;
    words += 1;
  }
  const alone = text.slice(pos, end);
  if (end === pos || ["Le", "La", "Les"].includes(alone) || matchAt(FIRM_NEXT, text, end)) {
    return null;
  }
  const mixedCase = alone !== alone.toUpperCase();
  if (words === 1 && mixedCase && !hasFirstName(alone) && matchAt(SENTENCE_NEXT, text, end)) {
    return null;
  }
  return end;
}

/** Comme `personEnd`, avec le contexte du champ ; `whole` : le texte entier est la valeur du champ. */
function fieldPeopleEnd(
  text: string,
  pos: number,
  heldBy: FieldHolder,
  whole: boolean,
): number | null {
  let end = fieldNameEnd(text, pos);
  if (end === null) return null;
  if (heldBy === "maybe-organization" && !matchAt(CIVILITY_AT, text, pos)) {
    if (!isPersonName(text.slice(pos, end))) return null;
  }
  for (;;) {
    const alias = matchAt(ALIAS, text, end);
    let after = alias ? onePerson(text, matchEnd(alias), true) : null;
    if (after === null) {
      const link: RegExpExecArray | null =
        matchAt(FIELD_LINK, text, end) ?? matchAt(SEPARATOR, text, end);
      // Dans une phrase, la virgule passe à autre chose (« Propriétaire : MARTIN Paul, Lyon »).
      if (link && link[0].includes(",") && !whole) {
        after = onePerson(text, matchEnd(link), false, true, true);
      } else if (link) {
        // Ce qu'un texte sans champ reconnaît part aussi (« Paul MARTIN et Eva ROY, notaires »).
        after = fieldNameEnd(text, matchEnd(link)) ?? onePerson(text, matchEnd(link));
      }
    }
    if (after === null) return end;
    end = after;
  }
}

const fieldLine: Handler = (text, match) => {
  const before = skipSpacesBack(text, match.index);
  const start = matchEnd(match);
  if (match[3].includes("\n")) {
    // Deux lignes voisines ne forment pas toujours un couple (menu, titres) : le nom doit être reconnaissable.
    if (before > 0 && !"\r\n".includes(text[before - 1])) return null;
    const end = personEnd(text, start, true, true);
    if (end === null || ROLE_NOT_A_NAME.has(firstWord(text.slice(start, end)))) return null;
    return matchAt(FIRM_NEXT, text, end) ? null : [start, end, A_PERSON];
  }
  if (before > 0 && !FIELD_LINE_BEFORE.includes(text[before - 1])) return null;
  const end = fieldPeopleEnd(text, start, holder(match), false);
  if (end === null) return null;
  // Seul sur sa ligne, le libellé prendrait la ligne suivante pour sa valeur à la prochaine lecture.
  const replacement = matchAt(LINE_END, text, end) ? ` : ${A_PERSON}` : "";
  return [match.index + match[1].length, end, replacement];
};

/** La valeur d'un champ de personne, sans le nom qu'elle donne. */
function withoutFieldName(value: string, heldBy: FieldHolder): string {
  const start = FIELD_VALUE_LEAD.exec(value)?.[0].length ?? 0;
  const end = fieldPeopleEnd(value, start, heldBy, true);
  return end === null ? value : `${value.slice(0, start)}${A_PERSON}${value.slice(end)}`;
}

const role: Handler = (text, match) => {
  const civil = matchAt(PERSON_CIV, text, matchEnd(match));
  if (civil) {
    if (!acceptable(civil[0], "civ")) return null;
  } else {
    // Sans civilité : « Le saisi, Paul ROY », « propriétaire : DUPONT Pierre ».
    const bare = matchAt(PERSON_BARE, text, matchEnd(match));
    if (!bare || !acceptable(bare[0], "bare")) return null;
    if (ROLE_NOT_A_NAME.has(firstWord(bare[0]))) return null;
  }
  const end = personEnd(text, matchEnd(match));
  if (end === null) return null;
  return [match.index + match[1].length + match[2].length, end, ""];
};

const lease: Handler = (text, match) => {
  const start = matchEnd(match);
  const end = personEnd(text, start, true);
  if (end === null) return null;
  return [start, end, "un locataire"];
};

const leaseHolder: Handler = (text, match) => {
  // Une civilité suit la règle générale. Sans elle, le nom commence par un prénom : pas « Chez Paul ».
  const start = matchEnd(match);
  const first = matchAt(PERSON_SINGLE, text, start);
  if (!first || !FIRST_NAME_SET.has(first[0].split(/[\s-]/, 1)[0])) return null;
  const end = fieldPeopleEnd(text, start, "maybe-organization", false);
  if (end === null) return null;
  return [start - match[1].length, end, " d'un locataire"];
};

const ownerAt: Handler = (text, match) => {
  const tail = matchAt(OWNER_AT_TAIL, text, matchEnd(match));
  if (!tail) return null;
  const start = matchEnd(tail);
  const end = personEnd(text, start, true, true);
  if (end === null) return null;
  return [start, end, "un particulier"];
};

const property: Handler = (text, match) => {
  const end = personEnd(text, matchEnd(match), true, true);
  if (end === null) return null;
  return [match.index + match[1].length, end, " d'un particulier"];
};

/** Fin d'un ou plusieurs noms en capitales (« MARTIN et DURAND ») commençant en `pos`. */
function capitalsEnd(text: string, pos: number): number | null {
  let end: number | null = null;
  for (let name = matchAt(PERSON_CAPITALS, text, pos); name; ) {
    if (!acceptable(name[0], "single") || isPart(name[0])) break;
    end = matchEnd(name);
    const link = matchAt(AND_OF, text, end);
    name = link ? matchAt(PERSON_CAPITALS, text, matchEnd(link)) : null;
  }
  return end;
}

const heirs: Handler = (text, match) => {
  let end = personEnd(text, matchEnd(match), true, true);
  // « Une succession de BUREAUX » : des pièces qui se suivent.
  const inARow = wordBefore(text, skipSpacesBack(text, match.index)).toLowerCase() === "une";
  const link = match[2].trim();
  if (end === null && !inARow && link !== link.toUpperCase()) {
    end = capitalsEnd(text, matchEnd(match));
  }
  if (end === null) return null;
  return [match.index + match[1].length, end, " du défunt"];
};

const associate: Handler = (text, match) => {
  const end = personEnd(text, matchEnd(match), true, true);
  if (end === null) return null;
  return [match.index + match[1].length, end, " d'un particulier"];
};

// « Idéal famille Deux chambres » : la suite de l'annonce, sauf après un article (« la famille Dernier »).
const AD_WORDS = new Set(
  "Deux Dernier Derniers Dernière Dernières Duplex Depuis Devant Dessous Dessus".split(" "),
);
const FAMILY_DETERMINERS = new Set("la une cette ma ta sa notre votre leur".split(" "));

function isAdText(text: string, match: RegExpExecArray, name: string): boolean {
  if (match[1].toLowerCase() !== "famille" || match[2].trim()) return false;
  if (!AD_WORDS.has(name.split(/\s/, 1)[0])) return false;
  const before = wordBefore(text, skipSpacesBack(text, match.index)).toLowerCase();
  return !FAMILY_DETERMINERS.has(before);
}

const family: Handler = (text, match) => {
  const name = matchAt(PERSON_SINGLE, text, matchEnd(match));
  if (!name || !acceptable(name[0], "single")) return null;
  if (isAdText(text, match, name[0])) return null;
  const before = text.slice(Math.max(0, match.index - NAMED_PLACE_WINDOW), match.index);
  if (match[1] === "Famille" && NAMED_PLACE_BEFORE.test(before)) return null;
  return [match.index + match[1].length, matchEnd(name), ""];
};

const consorts: Handler = (text, match) => {
  const first = matchAt(PERSON_SINGLE, text, matchEnd(match));
  if (!first || !acceptable(first[0], "single")) return null;
  let end = matchEnd(first);
  for (;;) {
    const separator = matchAt(LIST_SEPARATOR, text, end);
    const following = separator ? matchAt(PERSON_SINGLE, text, matchEnd(separator)) : null;
    if (!following || !acceptable(following[0], "single")) break;
    end = matchEnd(following);
  }
  return [match.index + match[1].length, end, ""];
};

const marital: Handler = (text, match) => {
  const link = matchAt(MARITAL_LINK, text, matchEnd(match));
  if (!link) return null;
  const end = onePerson(text, matchEnd(link), true);
  if (end === null) return null;
  const word = match[1];
  if (["née", "nee"].includes(word.toLowerCase())) {
    // « , née DURAND » : le mot lui-même n'a plus d'objet.
    let start = match.index;
    while (start > 0 && " \t ".includes(text[start - 1])) start -= 1;
    if (start > 0 && text[start - 1] === ",") start -= 1;
    return [start, end, ""];
  }
  return [match.index + word.length, end, ""];
};

const birth: Handler = (text, match) => {
  const place = matchAt(PLACE, text, matchEnd(match));
  return [withLeadingSeparator(text, match.index), place ? matchEnd(place) : matchEnd(match), ""];
};

function skipSeparators(text: string, pos: number): number {
  const separator = matchAt(ADDRESS_SEPARATOR, text, pos);
  return separator ? matchEnd(separator) : pos;
}

/** Fin de l'adresse qui suit « demeurant » : jeton par jeton, sans manger la suite de la phrase. */
function addressEnd(text: string, pos: number): number | null {
  let cursor = pos;
  const filler = matchAt(ADDRESS_FILLER, text, skipSeparators(text, cursor));
  if (filler) cursor = matchEnd(filler);
  let end: number | null = null;
  for (let count = 0; count < MAX_ADDRESS_TOKENS; count += 1) {
    cursor = skipSeparators(text, cursor);
    const token = matchAt(ADDRESS_TOKEN, text, cursor);
    if (token) {
      cursor = matchEnd(token);
      end = cursor;
      continue;
    }
    const connector = matchAt(ADDRESS_CONNECTOR, text, cursor);
    if (connector) {
      cursor = matchEnd(connector); // n'est conservé que si un jeton d'adresse le suit
      continue;
    }
    break;
  }
  return end;
}

function clauseWindow(text: string, index: number): string {
  const before = text.slice(Math.max(0, index - 60), index);
  const boundary = Math.max(
    before.lastIndexOf("."),
    before.lastIndexOf(";"),
    before.lastIndexOf("\n"),
  );
  return before.slice(boundary + 1);
}

/** « demeurant » doit qualifier quelqu'un : pas en début de phrase. */
function hasSubject(text: string, index: number): boolean {
  const before = text.slice(0, index).trimEnd();
  return before !== "" && !".:;!?".includes(before[before.length - 1]);
}

const residence: Handler = (text, match) => {
  const start = withLeadingSeparator(text, match.index);
  if (!hasSubject(text, start) || PROFESSIONAL.test(clauseWindow(text, start))) return null;
  const end = addressEnd(text, matchEnd(match));
  if (end === null) return null;
  return [start, end, ""];
};

const RULES: ReadonlyArray<readonly [RegExp, Handler]> = [
  [REQUETE, requete],
  [OCCUPIED, occupied],
  [FIELD_LINE, fieldLine],
  [TENANT, tenant],
  [ROLE, role],
  [LEASE, lease],
  [LEASE_HOLDER, leaseHolder],
  [OWNER_AT, ownerAt],
  [PROPERTY, property],
  [HEIRS, heirs],
  [CONSORTS, consorts],
  [ASSOCIATE, associate],
  [FAMILY, family],
  [MARITAL, marital],
  [AGAINST, against],
  [PRESENCE, presence],
  [BIRTH, birth],
  [RESIDENCE, residence],
  // En dernier : les formules ci-dessus donnent un rôle plus précis que « un particulier ».
  [CIVILITY, civility],
];

/** Remplace par un rôle générique le nom d'une personne physique dans un texte libre. */
export function redactPersonalText(text: string): string;
export function redactPersonalText(text: string | null | undefined): string | null | undefined;
export function redactPersonalText(text: string | null | undefined): string | null | undefined {
  if (typeof text !== "string" || !text || !QUICK.test(text)) return text;
  let result = text;
  for (const [pattern, handler] of RULES) result = substitute(result, pattern, handler);
  return result;
}

// Un objet qui décrit un champ : son libellé, et ce qui porte la valeur (« {"label": "Locataire", "value": "MARTIN"} »).
const FIELD_LABEL_KEYS = ["label", "key", "field"];
const FIELD_VALUE_KEYS = new Set(["value", "nom", "prenom", "name"]);

/**
 * Applique le filtre à toutes les chaînes d'une valeur JSON (liste, objet, chaîne). `heldBy` : la valeur est
 * celle d'un champ qui désigne une personne (`fieldHolder`).
 */
export function redactPersonalData<T>(value: T, depth = 0, heldBy: FieldHolder | null = null): T {
  if (depth > 12) return value;
  if (typeof value === "string") {
    return redactPersonalText(heldBy ? withoutFieldName(value, heldBy) : value) as T;
  }
  if (Array.isArray(value)) {
    const pair = value.length === 2 ? fieldHolder(value[0]) : null;
    return value.map((item, index) =>
      redactPersonalData(item, depth + 1, heldBy ?? (index === 1 ? pair : null)),
    ) as T;
  }
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const labelled = FIELD_LABEL_KEYS.map((key) => fieldHolder(record[key])).find(Boolean) ?? null;
    const told = heldBy ?? labelled;
    return Object.fromEntries(
      Object.entries(record).map(([key, item]) => [
        key,
        redactPersonalData(
          item,
          depth + 1,
          fieldHolder(key) ?? (FIELD_VALUE_KEYS.has(key) ? told : null),
        ),
      ]),
    ) as T;
  }
  return value;
}

const SALE_TEXT_FIELDS = [
  "title",
  "description",
  "source_description",
  "llm_display_description",
  "about_description",
  "risk_notes",
  "investment_summary",
  "surface_evidence",
] as const;
// Mêmes clés que `SALE_TEXT_COLUMNS` et `PAYLOAD_TEXT_KEYS` du miroir Python (plus `observations`, filtrée
// par `redact_storage_row`) ; un test compare les deux listes. `source_blocks_by_source`, `risks` et
// `about_description` n'existent que dans le modèle de lecture TypeScript.
const SALE_JSON_FIELDS = [
  "source_blocks",
  "source_blocks_by_source",
  "risks",
  "llm_display_source_constraints",
  "source_conflicts",
  "llm_extraction",
  "llm_fact_extraction",
  "observations",
] as const;

/**
 * Filtre les textes libres d'une fiche avant qu'elle ne quitte le serveur (rapports partagés,
 * exports), libellés des pièces compris : un nom de fichier devient « Pièce jointe ». La lecture directe du catalogue par le navigateur n'y passe pas : elle est protégée
 * par les données stockées, filtrées à la collecte.
 */
export function redactSaleTexts<T extends object>(sale: T): T {
  const record: Record<string, unknown> = { ...(sale as Record<string, unknown>) };
  for (const field of SALE_TEXT_FIELDS) {
    const value = record[field];
    if (typeof value === "string") record[field] = redactPersonalText(value);
  }
  for (const field of SALE_JSON_FIELDS) {
    const value = record[field];
    if (value && typeof value === "object") record[field] = redactPersonalData(value);
  }
  for (const field of SALE_DOCUMENT_FIELDS) {
    const value = record[field];
    if (Array.isArray(value)) record[field] = value.map(redactDocumentLabels);
  }
  return record as T;
}

// Listes de pièces : `documents` (libellé dans `label` ou `name`) et `documents_rich`.
const SALE_DOCUMENT_FIELDS = ["documents", "documents_rich"] as const;
const DOCUMENT_LABEL_KEYS = ["label", "name"] as const;
const FILE_NAME_WORD = new RegExp(String.raw`[^\s«»"()]+${FILE_EXTENSION}(?![\p{L}\d_])`, "giu");

/** Libellé d'une pièce : « Pièce jointe » quand il reprend le nom du fichier, sinon le texte filtré. */
export function redactDocumentLabel(label: string, url: unknown): string {
  return isFileNameLabel(label, url) ? GENERIC_DOCUMENT_LABEL : redactPersonalText(label);
}

/** Remplace dans un texte chaque mot qui est un nom de fichier ; une adresse complète reste telle quelle. */
export function redactFileNames(text: string): string {
  return text.replace(FILE_NAME_WORD, (word) =>
    word.includes("://") ? word : GENERIC_DOCUMENT_LABEL,
  );
}

function redactDocumentLabels(document: unknown): unknown {
  if (!document || typeof document !== "object" || Array.isArray(document)) return document;
  const record: Record<string, unknown> = { ...(document as Record<string, unknown>) };
  for (const key of DOCUMENT_LABEL_KEYS) {
    const value = record[key];
    if (typeof value === "string") record[key] = redactDocumentLabel(value, record.url);
  }
  return record;
}
