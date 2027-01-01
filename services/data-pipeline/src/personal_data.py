"""Filtre déterministe des noms de personnes physiques dans les textes d'annonces.

Les annonces judiciaires nomment parfois un occupant, un locataire, un propriétaire ou un
créancier particulier (« occupés par Monsieur X suivant bail », « À la requête de Madame Y, née le
… à …, demeurant … »). Ces données n'ont rien à faire dans un texte affiché : ce module remplace le
nom, la date et le lieu de naissance et l'adresse personnelle par un rôle générique.

Les règles sont décrites par les cas de `tests/fixtures/personal_data_filter_cases.json`, partagés
avec le miroir TypeScript `src/lib/personal-data-filter.ts`. Toute évolution se fait des deux côtés,
avec les mêmes cas.

- Un nom sans civilité n'est retiré qu'après une formule : « occupé(e)(s) par », « habité(e)(s)
  par », « locataire », « bail consenti à », « loué à », « à la requête de », « appartenant à »,
  « propriété de », « né(e) le … », « demeurant / domicilié / résidant », « époux / épouse »,
  « divorcé(e) », « veuf / veuve », « née », « consorts », « hoirs », « héritiers de », « succession de »,
  « contre », « à l'encontre de », « en présence de », « représenté(e)(s) par ».
- Une civilité de particulier suivie d'un nom est retirée partout, même sans formule (« Lors de la
  visite, Mme Martin nous a indiqué… » devient « Lors de la visite, un particulier nous a indiqué… » ;
  « Un particulier » en début de phrase). Civilités : Monsieur, Madame, Mademoiselle, Messieurs,
  Mesdames, M., MM., Mme(s), Mlle, Melle, Mr, avec ou sans point, et « M. et Mme ». Sont épargnés :
  « Me », « Maître », « Maitre » (avocats, notaires, commissaires de justice), un titre (« M. le
  Maire », « Madame la Présidente », « Monsieur le juge de l'exécution »), une voie ou un bâtiment
  (« rue Madame », « bâtiment M. Escalier B »), un « M » sans point (« lot M ») et un « M. » qui suit un
  prénom de la liste (initiale : « Maître Jean M. DUPONT »).
- Il ne retire jamais une commune, une rue, un tribunal, une étude notariale ni une société (SCI,
  SARL…) : un nom n'est reconnu qu'après une civilité (Monsieur, Mme, M.…) ou sous la forme
  « Prénom NOM », « J.-P. NOM » ou « NOM Prénom » (« DUPONT Pierre » : le prénom doit figurer dans la
  liste `_FIRST_NAMES`, sans quoi « EDF Collectivités » ou « BNP Paribas » seraient pris pour des
  noms). Un sigle à points (« S.A.R.L. LES ORMEAUX ») est une société, pas des initiales.
- Après un rôle (« le débiteur », « propriétaire », « vendeur »… suivi de `:`, d'une virgule ou
  d'un espace), le nom est retiré avec ou sans civilité (« Le saisi, Paul ROY, occupe… »), sauf si
  le mot qui suit est « Me », « Maître » ou un nom de bien (« propriétaire Local COMMERCIAL »).
- « À la requête de : Madame X » (deux-points) et « À la requête de la Mme X » sont reconnus.
- Le statut n'est jamais déduit : « occupé(e)(s) par <nom> » et « habité(e)(s) par <nom> » deviennent
  toujours « un occupant ». « Un locataire » n'apparaît que si la formule source le dit (« loué à <nom> »,
  « bail consenti à <nom> », « locataire <nom> » : on remplace le nom, pas le rôle). « contre <nom> » et
  « représentée par <nom> » deviennent « … un particulier » ; « à l'encontre de <nom> » et « en présence
  de <nom> », « … d'un particulier ».
- Après « loué à » et « bail consenti à », un « Prénom Nom » en casse mixte (deux ou trois mots) est reconnu ;
  après « occupé par », « habité par », « héritiers de », « propriété de », « appartenant à », « associé de »,
  « contre », « à l'encontre de », « en présence de » et « représenté par », il l'est aussi, mais seulement
  s'il contient un prénom de la liste (« Pierre Martin » ; pas « Orange Business »).
- Après « bail … au profit de » (sauf un bail commercial ou professionnel, dont le preneur peut être une enseigne), le
  nom est retiré s'il commence par un prénom de la liste (« Pierre MARTIN » ; pas « Chez Pierre »).
- « la famille Martin » et « l'indivision DUPONT » perdent leur nom, le mot reste ; pas « rue de la Famille
  Lambert » ni « la Sainte Famille ».
- Après « héritiers de » et « succession de », un nom seul est reconnu s'il est en capitales dans une phrase qui
  ne l'est pas (« la succession de MARTIN » ; pas « UNE SUCCESSION DE TERRASSES » ni « une succession de BUREAUX »).
- Champ et valeur : quand le libellé désigne une personne (`field_holder` : « Locataire », « Nom du débiteur »),
  sa valeur est lue avec ce contexte, où un nom seul ou d'un prénom hors liste suffit (« MARTIN », « Kylian Duvallier » ;
  dans le doute, le mot est pris pour un nom). `redact_personal_data` reconnaît le champ dans une clé, un couple
  `[libellé, valeur]` ou un objet `{label, value}` : la valeur devient « Un particulier ». Écrit en ligne en début de
  phrase (« Locataire : MARTIN »), le nom part et le libellé reste, suivi de « Un particulier » en fin de ligne ; la
  rubrique suivante (« Étage : 2 ») n'est pas un nom ; sur la ligne qui suit le libellé, il faut un
  prénom de la liste. Restent : statut ou bail (« Libre »), société, administration, professionnel de la vente.
  Un vendeur, un propriétaire, un bailleur ou un créancier est souvent un organisme : le nom n'y est retiré qu'avec
  une civilité ou un prénom de la liste (« Vendeur : MARTIN Paul »). « Vendeur : Vilogia » reste, et un nom seul
  (« Vendeur : MARTIN ») ou d'un prénom hors liste aussi : c'est accepté.
- « Civilité NOM Prénom » (« Monsieur DUPONT Jean-Claude »), « M. et Mme NOM », « M. J.-P. NOM » et un prénom
  absent de la liste après une civilité (« Mr. Kylian N'DIAYE ») sont reconnus.
"""

from __future__ import annotations

import re
from collections.abc import Callable
from typing import Any

from src.french_dates import MONTH_PATTERN
from src.rejected_listings import persistable_observations, persistable_payload
from src.text_folding import strip_accents

# --- Briques de motifs (identiques dans le miroir TypeScript) -------------------------------------
_UP = "A-ZÀ-ÖØ-ÞŒ"
# Latin étendu A (U+0100–U+017F : « Yılmaz », « Nowakówski ») : lettres d'un nom après sa majuscule.
_LOW = "a-zß-öø-ÿœĀ-ſ"
_L = "A-Za-zÀ-ÖØ-öø-ÿŒœĀ-ſ"
_SP = r"[^\S\r\n]"  # espace sans retour à la ligne
_APOS = "['’]"
# Mots en capitales qui terminent un nom écrit tout en capitales (« DUPONT PIERRE SUIVANT BAIL »).
_STOP_UP = (
    "SUIVANT|SELON|EN|AUX|AU|ET|OU|QUI|DONT|POUR|PAR|SUR|DANS|AVEC|SANS|BAIL|LOCATAIRE|LOCATAIRES"
    "|PROPRIETAIRE|PROPRIÉTAIRE|DEMEURANT|NE|NÉ|NEE|NÉE|DIVORCE|DIVORCÉ|DIVORCEE|DIVORCÉE|EPOUSE|ÉPOUSE"
    "|EPOUX|ÉPOUX|VEUF|VEUVE|OCCUPE|OCCUPÉ|OCCUPES|OCCUPÉS|DEPUIS|ACTUELLEMENT|DOMICILIE|DOMICILIÉ"
)
_NOT_STOP = rf"(?!(?:{_STOP_UP})(?![{_L}]))"
# Élision devant un nom : « d'Angelo », « L'AIGLE », « N'DIAYE », « M'BAPPÉ ».
_ELISION = rf"(?:[dl{_UP}]{_APOS})?"
_CAPW = rf"{_ELISION}[{_UP}][{_LOW}]+(?:[-'’][{_UP}]?[{_LOW}]+)*(?![{_L}])"
_UPW = rf"{_ELISION}[{_UP}]{{2,}}(?:[-'’][{_UP}]{{2,}})*(?![{_L}])"
_TOKEN = rf"(?:{_UPW}|{_CAPW})"
_NOT_SENTENCE_START = rf"(?!(?:Le|La|Les|Un|Une|Il|Elle|Dans|Pour|Sur|Et|Ce|Cette)(?![{_L}]))"
# Mot suivant d'un nom : « Le Gall » est un nom, « Le bien est » commence une phrase.
_NEXT = rf"(?:(?:Le|La|Les){_SP}+{_NOT_STOP}{_TOKEN}|{_NOT_SENTENCE_START}{_NOT_STOP}{_TOKEN})"
_PARTICLE = rf"(?:de{_SP}+la|de|du|des|d{_APOS}|van|von|der|den|ben|el|al|di|da|dos|del|della)"
# Initiale de prénom : « J. », « J.-P. ».
_INITIAL = rf"[{_UP}]\.(?:-[{_UP}]\.)?{_SP}*"
# Prénoms usuels (liste partagée mot pour mot avec `FIRST_NAMES` du miroir TypeScript ; un test compare
# les deux). Sert uniquement à reconnaître « NOM Prénom » (« DUPONT Pierre ») sans civilité : sans
# liste, tout « SIGLE Mot » (« EDF Collectivités », « BNP Paribas ») serait pris pour une personne.
# Un prénom absent de la liste n'est pas reconnu sans civilité ; il l'est après « Monsieur », « Mme »…
_FIRST_NAMES = (
    "Marie Nathalie Isabelle Sylvie Catherine Françoise Martine Christine Monique Valérie "
    "Sandrine Patricia Brigitte Nicole Véronique Annie Jacqueline Stéphanie Céline Chantal "
    "Julie Sophie Anne Laurence Corinne Michèle Dominique Claire Florence Marguerite Danielle "
    "Hélène Pascale Karine Béatrice Christiane Thérèse Odile Fabienne Sabrina Virginie "
    "Aurélie Émilie Laetitia Nadia Samira Fatima Léa Camille Chloé Manon Emma Inès Sarah "
    "Laura Lucie Marine Pauline Mélanie Delphine Agnès Colette Josette Paulette Yvette "
    "Ginette Odette Simone Suzanne Denise Geneviève Évelyne Josiane Régine Maryse Muriel "
    "Cécile Élodie Charlotte Audrey Alice Eva Lina Anaïs Juliette Mathilde Louise Jeanne "
    "Madeleine Yvonne Raymonde Andrée Arlette Bernadette Liliane Gisèle Huguette Nadine Sonia "
    "Amandine Magali Ghislaine Roselyne Rose Maud Élisabeth Lydie Carole Cathy Jessica Élise "
    "Aline Alexandra Angélique Adeline Estelle Gaëlle Armelle Solange Mireille Marlène Noémie "
    "Margaux Clémence Océane Morgane Lisa Anna Clara Zoé Jade Mona Leïla Yasmine Khadija "
    "Aïcha Malika Naima Latifa Samia Houria Karima Rachida Ana Maria Carmen Rosa Isabel "
    "Marion Roxane Justine Johanna Séverine Stella Vanessa Wendy Tiphaine Sylviane Reine Jean "
    "Pierre Michel André Philippe René Louis Alain Jacques Bernard Marcel Daniel Roger Robert "
    "Paul Claude Christian Henri Georges Nicolas François Patrick Gérard Christophe Joseph "
    "Yves Éric Frédéric Laurent Stéphane David Pascal Olivier Thierry Sébastien Julien "
    "Alexandre Maxime Thomas Antoine Mathieu Guillaume Romain Kevin Jérôme Franck Didier "
    "Denis Gilles Serge Bruno Marc Luc Hervé Raymond Lucien Maurice Albert Fernand Gaston "
    "Émile Roland Rémy Rémi Vincent Anthony Benoît Cédric Damien Fabrice Fabien Gaël Grégory "
    "Jonathan Lionel Ludovic Mickaël Nathan Hugo Lucas Théo Enzo Ahmed Mohamed Mohammed Karim "
    "Youssef Rachid Abdel Samir Hassan Omar Ali Mehdi Nabil Saïd Farid Manuel José Antonio "
    "Carlos Miguel João Jorge Luis Paulo Giuseppe Mario Marco Stefano Gabriel Adrien Arnaud "
    "Baptiste Bastien Clément Corentin Dylan Étienne Florian Jordan Léo Loïc Mathis Nolan "
    "Quentin Raphaël Sylvain Tristan Valentin Victor Xavier Yann Yannick Régis Rodolphe "
    "Gilbert Gérald Jocelyn Aimé Auguste Édouard Eugène Félix Léon Armand Alfred Noël Max Sam "
    "Tom Jules Hubert Guy Francis Joël Jacky Jackie Thibault Thibaut Cyril Cyrille Dimitri "
    "Mathias Matthieu Ibrahim Moussa Mamadou Abdelkader Mustapha Brahim Idriss Anis Amine "
    "Bilal Yanis Bertrand Gaétan Géraud Josselin Maël Ronan Tanguy Erwan Gwenaël Hugues "
    "Ludwig Sacha Ulysse Marius Aurélien Pierrick Johan Steven Teddy Stan Rodrigue Léopold "
    "Basile"
)


def _first_name_form_set() -> frozenset[str]:
    forms: set[str] = set()
    for name in _FIRST_NAMES.split(" "):
        plain = strip_accents(name)
        for form in (name, plain):
            forms.add(form)
            forms.add(form.upper())
    return frozenset(forms)


_FIRST_NAME_SET = _first_name_form_set()
_FIRST_NAME_FORMS = "|".join(sorted(_FIRST_NAME_SET, key=lambda form: (-len(form), form)))
# Un ou plusieurs prénoms de la liste, composés avec un trait d'union : « Jean-Pierre », « MARIE-CLAIRE ».
_FIRST_NAME = rf"(?:{_FIRST_NAME_FORMS})(?:-(?:{_FIRST_NAME_FORMS}))*(?![{_L}])"
# Prénom(s) puis NOM(S) en capitales : « Jean-Pierre DUPONT ».
_BARE_FORENAME_FIRST = (
    rf"{_CAPW}(?:{_SP}+{_CAPW}){{0,2}}{_SP}+{_NOT_STOP}{_UPW}"
    rf"(?:{_SP}+(?:{_PARTICLE}{_SP}*)?{_NOT_STOP}{_UPW}){{0,2}}"
)
# NOM(S) en capitales puis prénom(s) de la liste : « DUPONT Pierre », « DE LA FONTAINE Claire »,
# « DUPONT PIERRE ».
_BARE_SURNAME_FIRST = (
    rf"{_NOT_STOP}{_UPW}(?:{_SP}+(?:{_PARTICLE}{_SP}*)?{_NOT_STOP}{_UPW}){{0,2}}"
    rf"{_SP}+{_FIRST_NAME}(?:{_SP}+{_FIRST_NAME}){{0,2}}"
)
# Initiale(s) puis NOM(S) en capitales : « J.-P. DUPONT », « J. DUPONT ».
_BARE_INITIALS = rf"(?:{_INITIAL})+{_NOT_STOP}{_UPW}(?:{_SP}+(?:{_PARTICLE}{_SP}*)?{_NOT_STOP}{_UPW}){{0,2}}"
_BARE = rf"(?:{_BARE_FORENAME_FIRST}|{_BARE_SURNAME_FIRST}|{_BARE_INITIALS})"
_NAMESEQ = rf"(?:{_INITIAL})*{_TOKEN}(?:{_SP}+(?:{_PARTICLE}{_SP}+)?{_NEXT}){{0,4}}"
_NAME_SINGLE = rf"{_TOKEN}(?:{_SP}+(?:{_PARTICLE}{_SP}+)?{_NEXT}){{0,2}}"
# « Pierre Martin » en casse mixte, sans civilité : deux à trois mots, jamais un début de phrase.
# N'est utilisé qu'après « loué à » et « bail consenti à » (`_lease`).
_NAME_MIXED = rf"{_NOT_SENTENCE_START}{_NOT_STOP}{_TOKEN}(?:{_SP}+(?:{_PARTICLE}{_SP}+)?{_NEXT}){{1,2}}"
_CIV = (
    r"(?:(?:Monsieur|Madame|MONSIEUR|MADAME|M\.|Mme)" + _SP + r"+(?:et|ou|ET|OU)" + _SP + r"+)?"
    r"(?:(?:Monsieur|Madame|Mademoiselle|Messieurs|Mesdames|MONSIEUR|MADAME|MADEMOISELLE|MESSIEURS|MESDAMES"
    rf"|Mmes|Mme|MME|Mlle|MLLE|Melle|Mr|MR|MM?){_SP}+|(?:Mmes|Mme|MME|Mlle|MLLE|Melle|Mr|MR|MM?)\.{_SP}*)"
)
_PERSON_CIV = re.compile(rf"{_CIV}{_NAMESEQ}")
_PERSON_BARE = re.compile(_BARE)
_PERSON_SINGLE = re.compile(_NAME_SINGLE)
_PERSON_MIXED = re.compile(_NAME_MIXED)
# Nom en capitales, avec ou sans prénom de la liste : « MARTIN », « LE GALL », « DUPONT DE LA TOUR », « MARTIN Paul ».
# Un autre mot à majuscule appartient à la suite du texte (« MARTIN Maison à Dax »).
_PERSON_CAPITALS = re.compile(
    rf"{_NOT_STOP}{_UPW}(?:{_SP}+(?:(?:{_PARTICLE}|DE{_SP}+LA|DE|DU|DES){_SP}+)?(?:{_NOT_STOP}{_UPW}|{_FIRST_NAME})){{0,3}}"
)
_CIV_PREFIX = re.compile(rf"^{_CIV}")
_ALIAS = re.compile(
    rf"(?:{_SP}*,)?{_SP}*(?:née|épouse|époux|veuve|veuf|divorcée|divorcé)(?![{_L}]){_SP}+"
    rf"(?:(?:de|d{_APOS}|du){_SP}*)?"
)
_SEPARATOR = re.compile(
    rf"(?:{_SP}*,{_SP}*|{_SP}+(?:et|ou|ainsi{_SP}+que){_SP}+(?:(?:de|d{_APOS}){_SP}*)?)(?:(?:son|sa|ses|leurs?)"
    rf"{_SP}+(?:épouse|époux|compagne|compagnon|conjoint|conjointe){_SP}+)?"
)
_AND_OF = re.compile(rf"{_SP}+et{_SP}+(?:(?:de|du|des){_SP}+|d{_APOS}{_SP}*)?")
_LIST_SEPARATOR = re.compile(rf"(?:{_SP}*,{_SP}*|{_SP}+et{_SP}+)")

# Premiers mots qui ne commencent jamais un nom de personne (début de phrase, voies, saints…).
_STOP_FIRST = frozenset(
    "Un Une Ce Cette Ces Dans Pour Sur Et Il Elle Son Sa Ses Aux Au Du De Des Les Rue Avenue Boulevard Place "
    "Impasse Chemin Route Allée Quai Cours Square Passage Saint Sainte Mont Port Grand Grande Val Ville Parc "
    "Résidence Lotissement Bâtiment Hameau Immeuble Copropriété Cabinet Étude Maître Tribunal "
    "Me ME Maitre MAITRE MAÎTRE Mtre".split()
)
_STOP_FIRST_SINGLE = _STOP_FIRST - {"Du", "De", "Des"}
_ORG_RE = re.compile(
    rf"(?<![{_L}])(?:sci|sarl|sas|sasu|eurl|sa|snc|scp|selarl|selas|scm|sccv|sc|société|societe|banque|caisse"
    r"|crédit|credit|syndicat|association|commune|mairie|ville|département|departement|région|region|état|etat"
    r"|trésor|tresor|fonds|compagnie|mutuelle|cabinet|étude|etude|agence|foncière|fonciere|immobilière"
    r"|immobiliere|immobilier|immobiliers|groupe|union|fédération|federation|communauté|communaute|métropole"
    r"|metropole|office|centre"
    r"|établissement|etablissement|hôpital|hopital|copropriété|copropriete|copropriétaires|syndic|tribunal"
    r"|préfecture|prefecture|ministère|ministere|direction|service|services|administration|domaine|domaines"
    r"|finances|publiques|impôts|impots|urssaf|habitat|logement|logements|patrimoine|gestion|résidence"
    rf"|residence|hotel|hôtel|restaurant|pharmacie|garage|france)(?![{_L}])",
    re.IGNORECASE,
)
# Une enseigne au nom d'une personne : « Jean Jaurès Automobiles ». Après une civilité, c'est bien une personne ; au
# singulier, « Résidence » commence souvent son adresse.
_SHOP = rf"(?:Automobiles?|AUTOMOBILES?|Pressing|PRESSING|R[ée]sidences|R[ÉE]SIDENCES)(?![{_L}])"
_SHOP_RE = re.compile(_SHOP)
_SHOP_NEXT = re.compile(rf"{_SP}+{_SHOP}")
_TITLE_RE = re.compile(
    rf"^(?:(?:le|la|les|du|des){_SP}+|l{_APOS})(?:maire|préfet|préfète|prefet|procureur|directeur|directrice"
    r"|président|présidente|president|ministre|juge|syndic|receveur|trésorier|tresorier|comptable|notaire"
    r"|greffier|commissaire|huissier|liquidateur|mandataire|administrateur|gérant|gérante|gerant"
    r"|représentant|responsable|chef|délégué|delegue|conservateur|bâtonnier|secrétaire)"
    rf"(?![{_L}])",
    re.IGNORECASE,
)

_QUICK = re.compile(
    r"occup|locataire|bail|baux|contrats?\s+de\s+location|requête|requete|appartenant|appartien|propriété|propriete|\bné|demeur|domicili"
    r"|résida|residan|époux|épouse|epou|divorc|veuf|veuve|\bnée|consort|hoir|héritier|heritier|succession|loué|loue"
    r"|d[ée]biteur|saisi|propri[ée]taire|vendeur|bailleur|cr[ée]ancier|poursuivant|d[ée]fendeur|demandeur"
    r"|requ[ée]rant|int[ée]ress|indivis|associ[ée]|famille|habit|contre|pr[ée]sence|repr[ée]sent"
    r"|preneu|usufruit|conjoint|d[ée]bitrice|venderesse|bailleresse"
    r"|monsieur|madame|mademoiselle|messieurs|mesdames|mme|mlle|melle|mr|m\.",
    re.IGNORECASE,
)

_DATE = rf"(?:\d{{1,2}}(?:er)?{_SP}+(?:{MONTH_PATTERN}){_SP}+\d{{4}}|\d{{1,2}}[/.\-]\d{{1,2}}[/.\-]\d{{2,4}})"
_PLACE = re.compile(
    rf"{_SP}+(?:à|a|au|en){_SP}+(?:(?:Le|La|Les){_SP}+|L{_APOS})?{_TOKEN}"
    rf"(?:(?:{_SP}+|-)(?:(?:de|du|des|sur|sous|en|lès|aux|la|le|les)(?:{_SP}+|-)|d{_APOS})?"
    rf"{_NOT_STOP}{_NOT_SENTENCE_START}{_TOKEN}){{0,4}}"
    rf"(?:{_SP}+\d{{1,2}}(?:er|e|ème))?(?:{_SP}*\([^)\n]{{1,20}}\))?"
)
_PROFESSIONAL = re.compile(
    rf"(?<![{_L}])(?:ma[iî]tre|me|avocats?|notaires?|huissiers?|scp|selarl|cabinet|étude|etude)(?![{_L}])",
    re.IGNORECASE,
)
_STREET_WORDS = (
    "rue|avenue|av|boulevard|bd|bld|chemin|ch|impasse|imp|route|rte|allée|allee|place|pl|quai|cours|passage"
    "|square|lotissement|résidence|residence|hameau|lieu-dit|lieudit|bâtiment|batiment|bât|bat|appartement"
    "|app|apt|étage|etage|escalier|esc|villa|cité|cite|domaine|faubourg|fg|mail|parvis|sentier|traverse"
    "|zone|zac|cedex|bp|chez|clos|rond-point|esplanade|promenade|ruelle|venelle"
)
_ABBREVIATIONS = "av|bd|bld|bvd|ch|imp|rte|pl|app|apt|esc|fg|bât|bat|st|ste|dr|pr"
_ADDRESS_FILLER = re.compile(rf"(?:ensemble|actuellement|également|egalement|toujours|alors){_SP}+")
_ADDRESS_CONNECTOR = re.compile(rf"(?:de|du|des|la|le|les|sur|sous|en|aux|au|à)(?![{_L}\d])")
_ADDRESS_TOKEN = re.compile(
    rf"(?:\d+(?:[-/]\d+)*(?:er|ère|ème|e|bis|ter|quater|[A-Za-z])?(?![{_L}\d])|[nN]°|[A-Z](?![{_L}\d'’])"
    rf"|(?:{_ABBREVIATIONS})\.|(?:{_STREET_WORDS})(?![{_L}])|{_TOKEN}|\([^)\n]{{1,25}}\))"
)
_ADDRESS_SEPARATOR = re.compile(rf"(?:{_SP}*,{_SP}*|{_SP}+|-)")
_MAX_ADDRESS_TOKENS = 30

_NO_BEFORE = rf"(?<![{_L}\d])"
# « À LA REQUETE DE : Madame X » (deux-points) et « à la requête de la Mme X » (article devant la
# civilité) : le « la » n'est consommé que devant une civilité.
_REQUETE = re.compile(
    rf"{_NO_BEFORE}([àa]{_SP}+la{_SP}+requ[êe]te)({_SP}+(?:des|de|du|d{_APOS}))(?:{_SP}*:)?{_SP}*"
    rf"(?:(?:la|le){_SP}+(?={_CIV}))?",
    re.IGNORECASE,
)
_OCCUPIED = re.compile(rf"{_NO_BEFORE}(?:occup|habit)[ée](?:e|s|es)?{_SP}+par(?:{_SP}*:{_SP}*|{_SP}+)", re.IGNORECASE)
# Poursuites et procès-verbal : « contre <nom> », « représentée par <nom> » ; « à l'encontre de <nom> »,
# « en présence de <nom> » (« de » devient « d'un particulier »).
_AGAINST = re.compile(rf"{_NO_BEFORE}(?:contre|repr[ée]sent[ée](?:e|s|es)?{_SP}+par){_SP}+", re.IGNORECASE)
_PRESENCE = re.compile(
    rf"{_NO_BEFORE}([àa]{_SP}+l{_APOS}encontre|en{_SP}+pr[ée]sence)({_SP}+(?:des|de|du)|{_SP}+d{_APOS}){_SP}*",
    re.IGNORECASE,
)
# Toute civilité, même sans formule : le nom qui la suit est vérifié par `_civility`.
_CIVILITY = re.compile(rf"{_NO_BEFORE}{_CIV}")
# « M DUPONT » sans point : trop ambigu sans formule (« lot M », « type M Duplex »).
_BARE_M = re.compile(rf"MM?{_SP}")
_DOTTED_M = re.compile(r"MM?\.")
# Voies et bâtiments dont le nom commence par une civilité : « rue Madame », « bâtiment M. Escalier B ».
_PLACE_WORDS = frozenset(
    (
        "rue avenue av boulevard bd chemin impasse route allée allee place quai cours passage square "
        "résidence residence lotissement hameau bâtiment batiment bât bat villa cité cite faubourg "
        "esplanade promenade parc escalier école ecole collège college lycée lycee"
    ).split()
)
_LETTER = re.compile(rf"[{_L}]")
# « le locataire en place, Madame X » : le qualificatif reste, le nom part.
_ROLE_QUALIFIER = rf"(?:{_SP}+(?:en{_SP}+place|en{_SP}+titre|actuel(?:le)?s?|principa(?:l|le|ux|les)))?"
_TENANT = re.compile(
    rf"{_NO_BEFORE}(locataires?)({_ROLE_QUALIFIER})({_SP}*[:,\-–]{_SP}*|{_SP}+)", re.IGNORECASE
)
_LEASE = re.compile(
    rf"{_NO_BEFORE}(?:bail(?:{_SP}+[{_L}'’-]+){{0,4}}?{_SP}+consenti(?:e|s|es)?{_SP}+(?:à|a|au|aux)"
    rf"|lou[ée](?:e|s|es)?{_SP}+(?:à|a)){_SP}+",
    re.IGNORECASE,
)
# « bail d'habitation du 1er mars 2020 au profit de <nom> » ; pas un bail commercial ou professionnel : le preneur peut
# être une enseigne qui porte un nom de personne.
_SP_OR_NEW_LINE = rf"(?:{_SP}*\r?\n{_SP}*|{_SP}+)"
_LEASE_WORD = rf"{_SP}+(?!commercia|professionnel)[^\s.,;:]+"
_LEASE_HOLDER = re.compile(
    rf"{_NO_BEFORE}(?:bail|baux|contrats?{_SP}+de{_SP}+location)(?:{_LEASE_WORD}){{0,8}}?"
    # « bail d'habitation, signé le 1er mars 2020, au profit de »
    rf"(?:,{_SP}+(?:sign[ée]|conclu|consenti|dat[ée])s?(?:{_LEASE_WORD}){{0,6}}?,)?"
    rf"{_SP_OR_NEW_LINE}au{_SP}+(?:profit|b[ée]n[ée]fice)({_SP}+(?:de{_SP_OR_NEW_LINE}|d{_APOS}))",
    re.IGNORECASE,
)
_OWNER_AT = re.compile(rf"{_NO_BEFORE}appartien(?:t|nent)|{_NO_BEFORE}appartenant", re.IGNORECASE)
_OWNER_AT_TAIL = re.compile(rf"{_SP}+(?:à|a|aux){_SP}+", re.IGNORECASE)
_PROPERTY = re.compile(
    rf"{_NO_BEFORE}(propri[ée]t[ée])({_SP}+(?:des|de|du)|{_SP}+d{_APOS}){_SP}*", re.IGNORECASE
)
_HEIRS = re.compile(
    rf"{_NO_BEFORE}(h[ée]ritiers?|succession)({_SP}+(?:de|d{_APOS}|du){_SP}*)"
    rf"(?:(?:feu|d[ée]funt|regrett[ée]){_SP}+)?",
    re.IGNORECASE,
)
_CONSORTS = re.compile(rf"{_NO_BEFORE}(consorts?|hoirs?){_SP}+", re.IGNORECASE)
# « l'associé de Madame NOM » : le nom part, « de » devient « d'un particulier ».
_ASSOCIATE = re.compile(rf"{_NO_BEFORE}(associ[ée](?:e|s|es)?)({_SP}+(?:de|d{_APOS}|du){_SP}*)", re.IGNORECASE)
# « la famille Martin », « l'indivision DUPONT » : le nom part, le mot reste.
_FAMILY = re.compile(
    rf"{_NO_BEFORE}(famille|indivision)(?![{_L}])({_SP}+(?:(?:de|du|des){_SP}+|d{_APOS}{_SP}*)?)", re.IGNORECASE
)
# « rue de la Famille Lambert », « la Sainte Famille Nantes » : un lieu, lu juste avant le mot. Seulement les voies dont
# le nom n'a pas d'autre sens : « droit de passage de la Famille Martin », « à la place de la Famille Martin ».
_NAMED_PLACE_BEFORE = re.compile(
    rf"(?<![{_L}])(?:(?:rue|avenue|boulevard|impasse|quartier){_SP}de{_SP}la{_SP}|(?:sainte|ste)[ -])\Z",
    re.IGNORECASE,
)
_NAMED_PLACE_WINDOW = 24
_MARITAL = re.compile(
    rf"{_NO_BEFORE}([ée]pouses?|[ée]poux|veuf|veuve|divorc[ée]e?s?|n[ée]e)(?![{_L}])", re.IGNORECASE
)
_ROLE = re.compile(
    rf"{_NO_BEFORE}(débiteurs?|saisis?|saisies?|occupants?|occupantes?|propriétaires?|vendeurs?|bailleurs?"
    rf"|créanciers?|poursuivants?|défendeurs?|demandeurs?|requérants?|intéressés?|indivisaires?"
    rf"|copropriétaires?)({_ROLE_QUALIFIER})({_SP}*[:,]{_SP}*|{_SP}+)",
    re.IGNORECASE,
)
_FIELD_ENDING = r"(?:\([a-z]{1,4}\)){0,2}s?"  # « Locataire(s) », « Occupant(e)s »
# Libellé d'un champ qui désigne une personne : « Locataire », « Nom du débiteur saisi », « Ancien propriétaire ».
# « Avocat poursuivant », « Loyer du locataire » ou « Saisie » (la procédure) n'en sont pas. Groupe `org` :
# les champs où l'on trouve souvent un organisme.
_PERSON_FIELD = (
    rf"(?:(?:noms?|identit[ée])(?:{_SP}+et{_SP}+pr[ée]noms?)?{_SP}+(?:(?:du|des|de{_SP}+la|de){_SP}+|de{_SP}+l{_APOS})?)?"
    rf"(?:(?:le|la|les){_SP}+|l{_APOS})?(?:(?:anciens?|anciennes?){_SP}+)?"
    r"(?:(?P<org>(?:co|nue?s?-)?propri[ée]taires?|vende(?:urs?|resses?)|baill(?:eurs?|eresses?)"
    r"|cr[ée]anci(?:ers?|[èe]res?)|poursuivant(?:es|e|s)?|demande(?:urs?|resses?)|requ[ée]rant(?:es|e|s)?)"
    r"|locataires?|preneu(?:rs?|ses?)|occupant(?:es|e|s)?|usufruiti(?:ers?|[èe]res?)"
    rf"|indivisaires?|d[ée]bit(?:eurs?|rices?)|(?:partie|personne)s?(?:\(s\))?{_SP}+saisies?|saisis?"
    r"|d[ée]fende(?:urs?|resses?)|h[ée]riti(?:ers?|[èe]res?)|[ée]poux|[ée]pouses?|conjoint(?:es|e|s)?)"
    rf"{_FIELD_ENDING}(?:{_SP}+(?:saisis?|poursuivants?|occupants?|indivis|en{_SP}+place|en{_SP}+titre|actuel(?:le)?s?"
    rf"|principa(?:l|le|ux|les)){_FIELD_ENDING})?"
)
_PERSON_FIELD_NAME = re.compile(_PERSON_FIELD, re.IGNORECASE)
# Clés construites par un collecteur : « detail_locataire », « operator_vendeur », « occupant_e ».
_FIELD_KEY_PREFIX = re.compile(r"^(?:detail|operator|critere) ")
_FIELD_KEY_ENDING = re.compile(r" (es|e|s)$")
# En ligne : « Locataire : … », ou le libellé seul sur sa ligne et la valeur sur la suivante.
_FIELD_LINE = re.compile(
    rf"{_NO_BEFORE}({_PERSON_FIELD})({_SP}*:{_SP}*|{_SP}*(?::{_SP}*)?\r?\n{_SP}*)(?=[^\s])", re.IGNORECASE
)
_FIELD_LINE_BEFORE = "\n\r.;:,|•·/([{«\"!?-–—"
# Fin de ligne après un nom ; la naissance et l'adresse qui la précèdent partent avec les règles suivantes.
_LINE_END = re.compile(
    rf"{_SP}*(?:,{_SP}*)?(?:(?:n[ée]|demeurant|domicili|r[ée]sid)[^\r\n.]{{0,200}})?[\r\n]", re.IGNORECASE
)
_FIELD_VALUE_LEAD = re.compile(rf"[\s\-–•«\"(]*(?:(?:[Ss]uccession|SUCCESSION){_SP}+(?:(?:de|DE){_SP}+)?)?")
_FIELD_NAME = re.compile(_NAMESEQ)
_FIELD_LINK = re.compile(rf"{_SP}*[/;&+]{_SP}*")
_WORD = re.compile(r"\S+")
# La rubrique suivante sur la même ligne : « Année de construction : », « DPE : ». En capitales (« CHAUFFAGE : »), elle
# ressemble à un nom : elle n'est lue qu'après un nom déjà reconnu.
_NEXT_FIELD = re.compile(
    rf"(?:[{_UP}][{_LOW}'’-]+(?:{_SP}+(?!loyer|bail|depuis)[{_LOW}'’-]+){{0,4}}|[{_UP}]{{2,5}}){_SP}*:"
)
_NEXT_FIELD_CAPITALS = re.compile(rf"[{_UP}]{{2,}}(?:{_SP}+[{_UP}'’-]+){{0,4}}{_SP}*:")
_NAME_PARTICLES = frozenset("le la les de du des d l el al ben da di dos del van von den der".split())
# Ce qui suit un nom et en fait une enseigne ou un professionnel : « Martin et Fils », « MARTIN Paul, notaire ».
_FIRM_NEXT = re.compile(
    rf"(?:{_SP}*[,(]{_SP}*|{_SP}+)(?:(?:et|ET|&){_SP}+(?:Fils|FILS|Cie|CIE|[Aa]ssociés|ASSOCI[ÉE]S)"
    r"|SARL|SAS|SASU|EURL|SCI|SNC|SA|SCP|SELARL|[Ii]mmobilier|IMMOBILIER|[Aa]vocate?s?|[Nn]otaires?|[Hh]uissiers?"
    r"|[Cc]ommissaires?|[Mm]andataires?|[Ll]iquidat(?:eur|rice)s?|[Aa]dministrat(?:eur|rice)s?|[Ss]yndic)"
    rf"(?![{_L}])|{_SP}+{_SHOP}"
)
# Un mot en casse mixte suivi d'une minuscule commence une phrase (« Paie son loyer »), sauf devant ces mots.
_SENTENCE_NEXT = re.compile(
    rf"{_SP}+(?!(?:depuis|suivant|selon|avec|sans|et|ou|en|par|loué|occup|bail|né|née|demeurant)(?![{_L}]))[{_LOW}]"
)
_MARITAL_LINK = re.compile(rf"{_SP}+(?:(?:de|d{_APOS}|du){_SP}*)?")
# Ces deux motifs commencent par leur mot-clé : un préfixe d'espaces non ancré (`SP*,?SP*`) serait
# quadratique sur une longue suite d'espaces. L'espace et la virgule qui précèdent le mot-clé sont
# rattachés ensuite, en remontant (`_with_leading_separator`).
_BIRTH = re.compile(
    rf"(?<![{_L}])n[ée](?:e|\(e\))?(?![{_L}]){_SP}+(?:le{_SP}+{_DATE}|en{_SP}+\d{{4}})",
    re.IGNORECASE,
)
_RESIDENCE = re.compile(
    rf"{_NO_BEFORE}(?:demeurant|demeurante|demeurants|domicili[ée](?:e|s|es)?"
    rf"|r[ée]sidant|r[ée]sidante)(?![{_L}])",
    re.IGNORECASE,
)
_SP_CHAR = re.compile(_SP)
_MAX_FIELD_NAME = 60  # au-delà, une phrase et non un libellé

_Edit = tuple[int, int, str]
_A_PERSON = "Un particulier"
# Qui un champ désigne (`field_holder`).
_PERSON = "personne"
_MAYBE_ORGANIZATION = "personne ou organisme"


def _substitute(text: str, pattern: re.Pattern[str], handler: Callable[[str, re.Match[str]], _Edit | None]) -> str:
    out: list[str] = []
    cursor = 0
    for match in pattern.finditer(text):
        if match.start() < cursor:
            continue
        edit = handler(text, match)
        if edit is None:
            continue
        start, end, replacement = edit
        out.append(text[cursor:start])
        out.append(replacement)
        cursor = end
    out.append(text[cursor:])
    return "".join(out)


def _skip_spaces_back(text: str, index: int) -> int:
    while index > 0 and _SP_CHAR.match(text, index - 1):
        index -= 1
    return index


def _with_leading_separator(text: str, index: int) -> int:
    """Début de `(?:SP*,)?SP*` juste avant `index`, en temps linéaire."""
    start = _skip_spaces_back(text, index)
    if start > 0 and text[start - 1] == ",":
        start = _skip_spaces_back(text, start - 1)
    return start


# --- Reconnaissance d'une personne --------------------------------------------------------------
def _acceptable(span: str, kind: str) -> bool:
    """`kind` : « civ » (après une civilité), « bare » (Prénom NOM) ou « single » (un nom isolé)."""
    # « S.A.R.L. LES ORMEAUX » : sans ses points, le sigle est celui d'une société.
    if _ORG_RE.search(span) or _ORG_RE.search(span.replace(".", "")):
        return False
    if kind == "civ":
        return not _TITLE_RE.match(_CIV_PREFIX.sub("", span, count=1))
    if _SHOP_RE.search(span):
        return False
    if _CIV_PREFIX.match(span):
        return False  # « Madame Le MAIRE » : la civilité écartée ne doit pas devenir un prénom
    first = re.split(r"[\s'’-]", span.strip(), maxsplit=1)[0]
    return first not in (_STOP_FIRST_SINGLE if kind == "single" else _STOP_FIRST)


def _has_first_name(span: str) -> bool:
    """Un mot du nom est un prénom de la liste (« Pierre Martin », « Martin Pierre »)."""
    return any(word in _FIRST_NAME_SET for word in re.split(r"[\s'’-]+", span.strip()))


def _one_person(
    text: str, pos: int, *, single: bool = False, mixed: bool = False, forename: bool = False
) -> int | None:
    match = _PERSON_CIV.match(text, pos)
    if match and _acceptable(match.group(0), "civ"):
        return match.end()
    match = _PERSON_BARE.match(text, pos)
    if match and _acceptable(match.group(0), "bare") and not _SHOP_NEXT.match(text, match.end()):
        return match.end()
    if single:
        match = _PERSON_SINGLE.match(text, pos)
        if match and _acceptable(match.group(0), "single"):
            return match.end()
    if mixed:
        match = _PERSON_MIXED.match(text, pos)
        if match and _acceptable(match.group(0), "bare") and (not forename or _has_first_name(match.group(0))):
            return match.end()
    return None


def _person_end(text: str, pos: int, *, mixed: bool = False, forename: bool = False) -> int | None:
    """Fin d'une ou plusieurs personnes (« M. X et Mme Y, née Z ») commençant en `pos`.

    `mixed` : un « Prénom Nom » en casse mixte est reconnu ; `forename` : à condition qu'un prénom de la liste en
    fasse partie (formules où le texte n'a pas déjà dit qu'il s'agit d'un particulier).
    """
    end = _one_person(text, pos, mixed=mixed, forename=forename)
    if end is None:
        return None
    while True:
        extended = False
        alias = _ALIAS.match(text, end)
        if alias:
            after = _one_person(text, alias.end(), single=True)
            if after is not None:
                end, extended = after, True
        separator = _SEPARATOR.match(text, end)
        if separator:
            after = _one_person(text, separator.end(), mixed=mixed, forename=forename)
            if after is not None:
                end, extended = after, True
        if not extended:
            return end


# --- Règles -------------------------------------------------------------------------------------
def _requete(text: str, match: re.Match[str]) -> _Edit | None:
    end = _person_end(text, match.end())
    if end is None:
        return None
    return match.start() + len(match.group(1)), end, " du créancier poursuivant"


def _occupied(text: str, match: re.Match[str]) -> _Edit | None:
    end = _person_end(text, match.end(), mixed=True, forename=True)
    if end is None:
        return None
    # Le statut (locataire, occupant sans titre, ancien locataire…) n'est jamais déduit du voisinage.
    return match.end(), end, "un occupant"


def _against(text: str, match: re.Match[str]) -> _Edit | None:
    end = _person_end(text, match.end(), mixed=True, forename=True)
    if end is None:
        return None
    return match.end(), end, "un particulier"


def _presence(text: str, match: re.Match[str]) -> _Edit | None:
    end = _person_end(text, match.end(), mixed=True, forename=True)
    if end is None:
        return None
    return match.start() + len(match.group(1)), end, " d'un particulier"


def _word_before(text: str, end: int) -> str:
    """Mot qui finit en `end` (lettres seules)."""
    start = end
    while start > 0 and _LETTER.match(text, start - 1):
        start -= 1
    return text[start:end]


def _starts_sentence(text: str, index: int) -> bool:
    """Début de texte, de ligne ou de phrase : le libellé prend une majuscule."""
    before = _skip_spaces_back(text, index)
    return before == 0 or text[before - 1] in ".!?\n\r"


def _civility(text: str, match: re.Match[str]) -> _Edit | None:
    if _BARE_M.match(match.group(0)):
        return None
    before = _skip_spaces_back(text, match.start())
    dotted = before > 0 and text[before - 1] == "."  # « bd. Madame … »
    word = _word_before(text, before - 1 if dotted else before)
    if word.lower() in _PLACE_WORDS:
        return None
    # « Maître Jean M. DUPONT » : après un prénom, « M. » est l'initiale d'un second prénom.
    if not dotted and _DOTTED_M.match(match.group(0)) and word in _FIRST_NAME_SET:
        return None
    end = _person_end(text, match.start())
    if end is None:
        return None
    return match.start(), end, _A_PERSON if _starts_sentence(text, match.start()) else "un particulier"


# Après un rôle sans civilité, ces mots ne commencent pas un nom (avocat, bien décrit en capitales).
_ROLE_NOT_A_NAME = frozenset(
    (
        "me maître maitre mtre appartement maison local locaux lot lots bien biens terrain studio garage "
        "parking cave villa pavillon entrepôt entrepot bâtiment batiment commerce parcelle logement fonds"
    ).split(" ")
)


# Dans un champ de personne, mots (sans accent) qui disent autre chose qu'un nom : statut, bail, rubrique suivante…
_FIELD_NOT_A_NAME = _ROLE_NOT_A_NAME | frozenset(
    (
        "oui non neant aucun aucune sans selon voir inconnu inconnue inconnus vide vides vacant vacante libre libres "
        "loue louee loues louees occupe occupee occupes occupees occupation occupant occupante occupants location "
        "locataire locataires proprietaire proprietaires debiteur debiteurs saisi saisie vendeur vendeurs bailleur "
        "creancier creanciers poursuivant epoux epouse conjoint heritier heritiers indivision consorts hoirs famille "
        "bail baux loyer loyers contrat convention titre droit particulier particuliers professionnel professionnels "
        "personne personnes physique morale prive privee public publique couple enfant enfants etudiant etudiante "
        "retraite retraitee parti partie present presente absent absente actuel actuelle ancien ancienne nouveau en "
        "hors pas ne au par avec pour depuis suivant est a et ou confidentiel confidentielle anonyme divers plusieurs "
        "deux trois quatre squat squatteur squatteurs meuble meublee commercial commerciale habitation precaire verbal "
        "expire resilie conge preavis expulsion charges montant mensuel annuel euros duree date nc nd visite visites "
        "contact tel telephone email adresse prix mise vente audience surface description documents monsieur madame "
        "mademoiselle messieurs mesdames mr mme mlle duplex triplex immeuble chambre piece pieces squatte squattee "
        "squattes squattees tiers indetermine indeterminee debitrice debitrices usufruitier usufruitiere usufruitiers "
        "nu-proprietaire nue-proprietaire nus-proprietaires gerant gerante gardien gardienne expulse expulsee expulses "
        "decede decedee decedes deces heberge hebergee heberges celibataire divorce divorcee etudiants retraites "
        "absents partis actuellement vendu"
    ).split(" ")
)
# Sociétés, administrations et professionnels que `_ORG_RE` ne connaît pas ; seulement dans un champ de personne.
_FIELD_FIRMS = frozenset(
    (
        "bnp paribas lcl cic sncf ratp edf engie enedis ddfip drfip dgfip "
        "onf ccas poste armee telecom assurance assurances etablissements ets "
        "entreprise entreprises scea gaec earl holding invest investissement investissements promotion construction "
        "constructions transports industrie industries distribution boulangerie boucherie coiffure salon bar cafe tabac "
        "brasserie supermarche magasin boutique pizzeria institut fondation diocese eveche paroisse congregation "
        "clinique ecole college lycee universite creche theatre notaire notaires avocat avocats huissier huissiers "
        "mandataire liquidateur chu chr ehpad sdis cci cpam caf carsat msa sdc conseil "
        "collectivite croix-rouge emmaus bank finance"
    ).split(" ")
)


# Après « succession de », des pièces ou des biens qui se suivent, pas un nom.
_SUCCESSIVE_PARTS = _ROLE_NOT_A_NAME | frozenset("pièce piece chambre terrasse salle jardin".split(" "))


def _first_word(name: str) -> str:
    return re.split(r"[\s'’-]", name, maxsplit=1)[0].lower()


def _is_part(name: str) -> bool:
    word = _first_word(name)
    return word in _SUCCESSIVE_PARTS or word.removesuffix("s") in _SUCCESSIVE_PARTS


def field_holder(name: Any) -> str | None:
    """Qui désigne un champ (libellé lu sur la page ou clé d'un collecteur) : une personne, souvent un organisme, ou rien."""
    if not isinstance(name, str) or len(name) > _MAX_FIELD_NAME:
        return None
    words = " ".join(re.sub(r"[_:.\s]+", " ", re.sub(r"[()]", "", name)).split())
    words = _FIELD_KEY_ENDING.sub(r"\1", _FIELD_KEY_PREFIX.sub("", words))
    return _holder(_PERSON_FIELD_NAME.fullmatch(words))


def _holder(field: re.Match[str] | None) -> str | None:
    if field is None:
        return None
    return _MAYBE_ORGANIZATION if field.group("org") else _PERSON


def _is_firm(word: str) -> bool:
    plain = word.replace(".", "")
    return bool(_ORG_RE.search(plain) or _SHOP_RE.search(plain)) or _folded(plain) in _FIELD_FIRMS


def _folded(word: str) -> str:
    return strip_accents(word).lower()


def _opens_next_field(text: str, word: re.Match[str], *, name: str, known: bool) -> bool:
    """`word` ouvre la rubrique suivante ; `name` : le nom lu avant lui, `known` : reconnu sans le champ."""
    if not (_NEXT_FIELD.match(text, word.start()) or (known and _NEXT_FIELD_CAPITALS.match(text, word.start()))):
        return False
    # « Paul Martin : 500 € », « Le Goff : 500 € » : après un prénom seul ou une particule, le mot est le nom de famille.
    parts = re.split(r"[\s'’-]+", name)
    unfinished = parts[-1].lower() in _NAME_PARTICLES or all(part in _FIRST_NAME_SET for part in parts)
    return not unfinished and not _has_first_name(word.group(0))


def _is_person_name(name: str) -> bool:
    """Un prénom de la liste et un autre mot : « Paul Martin », pas « Partenord Habitat » ni « OPH de Saint-Denis »."""
    words = name.split()
    return (
        len(words) > 1
        and _acceptable(name, "bare")
        and not any(_folded(word) in ("saint", "sainte") for word in words)
        and any(all(part in _FIRST_NAME_SET for part in word.split("-")) for word in words)
    )


def _field_name_end(text: str, pos: int) -> int | None:
    """Fin du nom qui commence en `pos`, dans un champ dont on sait qu'il désigne une personne."""
    if _CIVILITY.match(text, pos):
        return _one_person(text, pos)
    name = _FIELD_NAME.match(text, pos)
    if not name or _first_word(name.group(0)) in _ROLE_NOT_A_NAME or name.group(0).split()[0] in _STOP_FIRST_SINGLE:
        return None
    bare = _PERSON_BARE.match(text, pos)
    known_end = bare.end() if bare and _acceptable(bare.group(0), "bare") else pos
    end, words = pos, 0
    for word in _WORD.finditer(text, pos, name.end()):
        if _is_firm(word.group(0)):
            if pos < known_end <= word.start():
                break  # « MARTIN Paul Résidence Les Pins »
            return None  # « MARTIN Immobilier », « BNP Paribas »
        if _folded(word.group(0)) in _FIELD_NOT_A_NAME:
            break  # « MARTIN Paul Bail commercial »
        if word.start() >= known_end and _opens_next_field(text, word, name=text[pos:end], known=known_end > pos):
            break  # « MARTIN Paul Année de construction : 1970 »
        end, words = word.end(), words + 1
    if end == pos or text[pos:end] in ("Le", "La", "Les") or _FIRM_NEXT.match(text, end):
        return None
    alone = text[pos:end]
    if words == 1 and not alone.isupper() and not _has_first_name(alone) and _SENTENCE_NEXT.match(text, end):
        return None
    return end


def _field_people_end(text: str, pos: int, holder: str | None, *, whole: bool) -> int | None:
    """Comme `_person_end`, avec le contexte du champ ; `whole` : le texte entier est la valeur du champ."""
    end = _field_name_end(text, pos)
    if end is None:
        return None
    if holder == _MAYBE_ORGANIZATION and not _CIVILITY.match(text, pos) and not _is_person_name(text[pos:end]):
        return None
    while True:
        alias = _ALIAS.match(text, end)
        after = _one_person(text, alias.end(), single=True) if alias else None
        if after is None:
            link = _FIELD_LINK.match(text, end) or _SEPARATOR.match(text, end)
            # Dans une phrase, la virgule passe à autre chose (« Propriétaire : MARTIN Paul, Lyon »).
            if link and "," in link.group(0) and not whole:
                after = _one_person(text, link.end(), mixed=True, forename=True)
            elif link:
                # Ce qu'un texte sans champ reconnaît part aussi (« Paul MARTIN et Eva ROY, notaires »).
                after = _field_name_end(text, link.end()) or _one_person(text, link.end())
        if after is None:
            return end
        end = after


def _field_line(text: str, match: re.Match[str]) -> _Edit | None:
    before = _skip_spaces_back(text, match.start())
    if "\n" in match.group(3):
        # Deux lignes voisines ne forment pas toujours un couple (menu, titres) : le nom doit être reconnaissable.
        if before and text[before - 1] not in "\r\n":
            return None
        end = _person_end(text, match.end(), mixed=True, forename=True)
        if end is None or _first_word(text[match.end() : end]) in _ROLE_NOT_A_NAME or _FIRM_NEXT.match(text, end):
            return None
        return match.end(), end, _A_PERSON
    if before and text[before - 1] not in _FIELD_LINE_BEFORE:
        return None
    end = _field_people_end(text, match.end(), _holder(match), whole=False)
    if end is None:
        return None
    # Seul sur sa ligne, le libellé prendrait la ligne suivante pour sa valeur à la prochaine lecture.
    return match.end(1), end, f" : {_A_PERSON}" if _LINE_END.match(text, end) else ""


def _without_field_name(value: str, holder: str) -> str:
    """La valeur d'un champ de personne, sans le nom qu'elle donne."""
    lead = _FIELD_VALUE_LEAD.match(value)
    start = lead.end() if lead else 0
    end = _field_people_end(value, start, holder, whole=True)
    return value if end is None else f"{value[:start]}{_A_PERSON}{value[end:]}"


def _role(text: str, match: re.Match[str]) -> _Edit | None:
    civil = _PERSON_CIV.match(text, match.end())
    if civil:
        if not _acceptable(civil.group(0), "civ"):
            return None
    else:
        # Sans civilité : « Le saisi, Paul ROY », « propriétaire : DUPONT Pierre ».
        bare = _PERSON_BARE.match(text, match.end())
        if not bare or not _acceptable(bare.group(0), "bare"):
            return None
        if _first_word(bare.group(0)) in _ROLE_NOT_A_NAME:
            return None
    end = _person_end(text, match.end())
    if end is None:
        return None
    return match.start() + len(match.group(1)) + len(match.group(2)), end, ""


def _tenant(text: str, match: re.Match[str]) -> _Edit | None:
    end = _person_end(text, match.end())
    if end is None:
        return None
    return match.start() + len(match.group(1)) + len(match.group(2)), end, ""


def _lease(text: str, match: re.Match[str]) -> _Edit | None:
    end = _person_end(text, match.end(), mixed=True)
    if end is None:
        return None
    return match.end(), end, "un locataire"


def _lease_holder(text: str, match: re.Match[str]) -> _Edit | None:
    # Une civilité suit la règle générale. Sans elle, le nom commence par un prénom : pas « Chez Paul ».
    first = _PERSON_SINGLE.match(text, match.end())
    if not first or re.split(r"[\s-]", first.group(0), maxsplit=1)[0] not in _FIRST_NAME_SET:
        return None
    end = _field_people_end(text, match.end(), _MAYBE_ORGANIZATION, whole=False)
    if end is None:
        return None
    return match.start(1), end, " d'un locataire"


def _owner_at(text: str, match: re.Match[str]) -> _Edit | None:
    tail = _OWNER_AT_TAIL.match(text, match.end())
    if not tail:
        return None
    end = _person_end(text, tail.end(), mixed=True, forename=True)
    if end is None:
        return None
    return tail.end(), end, "un particulier"


def _property(text: str, match: re.Match[str]) -> _Edit | None:
    end = _person_end(text, match.end(), mixed=True, forename=True)
    if end is None:
        return None
    return match.start() + len(match.group(1)), end, " d'un particulier"


def _capitals_end(text: str, pos: int) -> int | None:
    """Fin d'un ou plusieurs noms en capitales (« MARTIN et DURAND ») commençant en `pos`."""
    end: int | None = None
    while name := _PERSON_CAPITALS.match(text, pos):
        if not _acceptable(name.group(0), "single") or _is_part(name.group(0)):
            break
        end = name.end()
        link = _AND_OF.match(text, end)
        if not link:
            break
        pos = link.end()
    return end


def _heirs(text: str, match: re.Match[str]) -> _Edit | None:
    end = _person_end(text, match.end(), mixed=True, forename=True)
    # « Une succession de BUREAUX » : des pièces qui se suivent.
    in_a_row = _word_before(text, _skip_spaces_back(text, match.start())).lower() == "une"
    if end is None and not in_a_row and not match.group(2).strip().isupper():
        end = _capitals_end(text, match.end())
    if end is None:
        return None
    return match.start() + len(match.group(1)), end, " du défunt"


def _associate(text: str, match: re.Match[str]) -> _Edit | None:
    end = _person_end(text, match.end(), mixed=True, forename=True)
    if end is None:
        return None
    return match.start() + len(match.group(1)), end, " d'un particulier"


# « Idéal famille Deux chambres » : la suite de l'annonce, sauf après un article (« la famille Dernier »).
_AD_WORDS = frozenset(
    "Deux Dernier Derniers Dernière Dernières Duplex Depuis Devant Dessous Dessus".split(" ")
)
_FAMILY_DETERMINERS = frozenset("la une cette ma ta sa notre votre leur".split(" "))


def _is_ad_text(text: str, match: re.Match[str], name: str) -> bool:
    if match.group(1).lower() != "famille" or match.group(2).strip() or name.split()[0] not in _AD_WORDS:
        return False
    return _word_before(text, _skip_spaces_back(text, match.start())).lower() not in _FAMILY_DETERMINERS


def _family(text: str, match: re.Match[str]) -> _Edit | None:
    name = _PERSON_SINGLE.match(text, match.end())
    if not name or not _acceptable(name.group(0), "single"):
        return None
    if _is_ad_text(text, match, name.group(0)):
        return None
    before = text[max(0, match.start() - _NAMED_PLACE_WINDOW) : match.start()]
    if match.group(1) == "Famille" and _NAMED_PLACE_BEFORE.search(before):
        return None
    return match.start() + len(match.group(1)), name.end(), ""


def _consorts(text: str, match: re.Match[str]) -> _Edit | None:
    first = _PERSON_SINGLE.match(text, match.end())
    if not first or not _acceptable(first.group(0), "single"):
        return None
    end = first.end()
    while True:
        separator = _LIST_SEPARATOR.match(text, end)
        following = _PERSON_SINGLE.match(text, separator.end()) if separator else None
        if not following or not _acceptable(following.group(0), "single"):
            break
        end = following.end()
    return match.start() + len(match.group(1)), end, ""


def _marital(text: str, match: re.Match[str]) -> _Edit | None:
    link = _MARITAL_LINK.match(text, match.end())
    if not link:
        return None
    end = _one_person(text, link.end(), single=True)
    if end is None:
        return None
    word = match.group(1)
    if word.lower() in ("née", "nee"):
        # « , née DURAND » : le mot lui-même n'a plus d'objet.
        start = match.start()
        while start > 0 and text[start - 1] in " \t\u00a0":
            start -= 1
        if start > 0 and text[start - 1] == ",":
            start -= 1
        return start, end, ""
    return match.start() + len(word), end, ""


def _birth(text: str, match: re.Match[str]) -> _Edit | None:
    place = _PLACE.match(text, match.end())
    return _with_leading_separator(text, match.start()), place.end() if place else match.end(), ""


def _address_end(text: str, pos: int) -> int | None:
    """Fin de l'adresse qui suit « demeurant » : jeton par jeton, sans manger la suite de la phrase."""
    cursor = pos
    filler = _ADDRESS_FILLER.match(text, _skip_separators(text, cursor))
    if filler:
        cursor = filler.end()
    end: int | None = None
    for _ in range(_MAX_ADDRESS_TOKENS):
        cursor = _skip_separators(text, cursor)
        token = _ADDRESS_TOKEN.match(text, cursor)
        if token:
            cursor = token.end()
            end = cursor
            continue
        connector = _ADDRESS_CONNECTOR.match(text, cursor)
        if connector:
            cursor = connector.end()  # n'est conservé que si un jeton d'adresse le suit
            continue
        break
    return end


def _skip_separators(text: str, pos: int) -> int:
    separator = _ADDRESS_SEPARATOR.match(text, pos)
    return separator.end() if separator else pos


def _clause_window(text: str, index: int) -> str:
    before = text[max(0, index - 60) : index]
    boundary = max(before.rfind("."), before.rfind(";"), before.rfind("\n"))
    return before[boundary + 1 :]


def _has_subject(text: str, index: int) -> bool:
    """« demeurant » doit qualifier quelqu'un : pas en début de phrase."""
    before = text[:index].rstrip()
    return bool(before) and before[-1] not in ".:;!?"


def _residence(text: str, match: re.Match[str]) -> _Edit | None:
    start = _with_leading_separator(text, match.start())
    if not _has_subject(text, start) or _PROFESSIONAL.search(_clause_window(text, start)):
        return None
    end = _address_end(text, match.end())
    if end is None:
        return None
    return start, end, ""


_RULES: tuple[tuple[re.Pattern[str], Callable[[str, re.Match[str]], _Edit | None]], ...] = (
    (_REQUETE, _requete),
    (_OCCUPIED, _occupied),
    (_FIELD_LINE, _field_line),
    (_TENANT, _tenant),
    (_ROLE, _role),
    (_LEASE, _lease),
    (_LEASE_HOLDER, _lease_holder),
    (_OWNER_AT, _owner_at),
    (_PROPERTY, _property),
    (_HEIRS, _heirs),
    (_CONSORTS, _consorts),
    (_ASSOCIATE, _associate),
    (_FAMILY, _family),
    (_MARITAL, _marital),
    (_AGAINST, _against),
    (_PRESENCE, _presence),
    (_BIRTH, _birth),
    (_RESIDENCE, _residence),
    # En dernier : les formules ci-dessus donnent un rôle plus précis que « un particulier ».
    (_CIVILITY, _civility),
)


def redact_personal_text(text: str | None) -> str | None:
    """Remplace par un rôle générique le nom d'une personne physique dans un texte libre."""
    if not isinstance(text, str) or not text or not _QUICK.search(text):
        return text
    for pattern, handler in _RULES:
        text = _substitute(text, pattern, handler)
    return text


EMAIL_PLACEHOLDER = "[email masqué]"
_EMAIL = re.compile(r"(?<![\w.%+-])[\w.%+-]+@(?:[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?\.)+[A-Za-z]{2,}(?![\w@])")


def redact_email_addresses(text: str | None) -> str | None:
    """Masque les adresses email d'un texte publié (descriptif de l'annonce).

    Règle à part du filtre des noms : elle ne vaut que pour le descriptif affiché. Les blocs de la source
    gardent les coordonnées de l'avocat qui alimentent le contact (``lawyer_contact``).
    """
    if not isinstance(text, str) or "@" not in text:
        return text
    return _EMAIL.sub(EMAIL_PLACEHOLDER, text)


# Un objet qui décrit un champ : son libellé, et ce qui porte la valeur (« {"label": "Locataire", "value": "MARTIN"} »).
_FIELD_LABEL_KEYS = ("label", "key", "field")
_FIELD_VALUE_KEYS = frozenset({"value", "nom", "prenom", "name"})


def redact_personal_data(value: Any, *, _depth: int = 0, _held_by: str | None = None) -> Any:
    """Applique le filtre à toutes les chaînes d'une valeur JSON (liste, dict, chaîne).

    `_held_by` : la valeur est celle d'un champ qui désigne une personne (`field_holder`).
    """
    if _depth > 12:
        return value
    if isinstance(value, str):
        return redact_personal_text(_without_field_name(value, _held_by) if _held_by else value)
    # Un couple (libellé, valeur) est un tuple en mémoire et devient une liste en JSON.
    if isinstance(value, (list, tuple)):
        pair = field_holder(value[0]) if len(value) == 2 else None
        return [
            redact_personal_data(item, _depth=_depth + 1, _held_by=_held_by or (pair if index == 1 else None))
            for index, item in enumerate(value)
        ]
    if isinstance(value, dict):
        told = _held_by or next(filter(None, (field_holder(value.get(key)) for key in _FIELD_LABEL_KEYS)), None)
        return {
            key: redact_personal_data(
                item, _depth=_depth + 1, _held_by=field_holder(key) or (told if key in _FIELD_VALUE_KEYS else None)
            )
            for key, item in value.items()
        }
    return value


# Colonnes texte d'une ligne `auction_sales` lisibles par un compte connecté.
SALE_TEXT_COLUMNS = ("title", "description", "risk_notes", "investment_summary", "surface_evidence")
# Clés de `raw_payload` qui portent du texte affiché ou produit par l'IA. Les preuves (empreintes,
# citations de surface, analyses de pièces) ne sont pas touchées : leur vérification exige le texte exact.
PAYLOAD_TEXT_KEYS = (
    "description",
    "source_description",
    "llm_display_description",
    "llm_display_source_constraints",
    "source_blocks",
    "source_conflicts",
    "llm_extraction",
    "llm_fact_extraction",
)


# Descriptifs publiés : les adresses email y sont masquées (colonne `description` comprise).
PAYLOAD_EMAIL_KEYS = ("description", "source_description", "llm_display_description")


def redact_payload(payload: Any) -> Any:
    """Filtre les clés texte d'un `raw_payload` ou d'une observation."""
    if not isinstance(payload, dict):
        return payload
    redacted = dict(payload)
    for key in PAYLOAD_TEXT_KEYS:
        if key in redacted:
            redacted[key] = redact_personal_data(redacted[key])
    for key in PAYLOAD_EMAIL_KEYS:
        if isinstance(redacted.get(key), str):
            redacted[key] = redact_email_addresses(redacted[key])
    return redacted


def _redact_columns(row: dict[str, Any]) -> dict[str, Any]:
    """Les colonnes texte d'une vente, filtrées ; ``row`` n'est pas modifiée."""
    redacted = {
        name: redact_personal_text(value) if name in SALE_TEXT_COLUMNS and isinstance(value, str) else value
        for name, value in row.items()
    }
    if isinstance(redacted.get("description"), str):
        redacted["description"] = redact_email_addresses(redacted["description"])
    return redacted


def _redact_reading(value: Any) -> Any:
    """Les faits d'une lecture (``source_readings``) portent les colonnes de la vente, à tout niveau."""
    if isinstance(value, list):
        return [_redact_reading(item) for item in value]
    if not isinstance(value, dict):
        return value
    return _redact_columns({name: _redact_reading(item) for name, item in value.items()})


def _redact_observation(observation: Any) -> Any:
    if not isinstance(observation, dict):
        return observation
    redacted = redact_payload(observation)
    if isinstance(redacted.get("raw_payload"), dict):
        redacted["raw_payload"] = redact_payload(redacted["raw_payload"])
    if "reading" in redacted:
        redacted["reading"] = _redact_reading(redacted["reading"])
    return redacted


def redact_storage_row(row: dict[str, Any]) -> dict[str, Any]:
    """Filtre, en place, une ligne destinée à `auction_sales` (ou à ses copies normalisées).

    Retire aussi les clés techniques du passage de collecte (`rejected_listings.TECHNICAL_KEYS`) de `raw_payload` et des
    observations : elles ne sont jamais écrites en base.
    """
    row.update(_redact_columns(row))
    if isinstance(row.get("raw_payload"), dict):
        row["raw_payload"] = redact_payload(row["raw_payload"])
    if isinstance(row.get("observations"), list):
        row["observations"] = [_redact_observation(item) for item in row["observations"]]
    # Clés techniques du passage (_list_signature, _recently_rejected, _known_unchanged) : jamais en base.
    for column, clean in (("raw_payload", persistable_payload), ("observations", persistable_observations)):
        if column in row:
            row[column] = clean(row[column])
    return row
