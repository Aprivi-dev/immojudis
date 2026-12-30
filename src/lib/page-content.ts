import coveragePage from "@/content/pages/couverture-et-fraicheur.json";
import changelogPage from "@/content/pages/nouveautes.json";

/**
 * Pages éditoriales rédigées en JSON dans `src/content/pages/` (même principe que les articles de
 * `src/content/resources/`) : le texte vit dans le fichier, la page ne fait que l'afficher.
 * Chaque fichier passe par `readPageContent`, qui refuse une forme inattendue : un fichier mal
 * formé fait échouer le build au lieu d'afficher une page tronquée.
 */

interface PageLink {
  label: string;
  /** Page du site (chemin commençant par `/`). */
  href: string;
}

interface PageSection {
  id: string;
  title: string;
  paragraphs: string[];
  bullets?: string[];
  links?: PageLink[];
}

/** Une ligne datée d'un journal (page « Nouveautés »), de la plus récente à la plus ancienne. */
interface PageEntry {
  /** `AAAA-MM-JJ`, au plus tard `updatedAt` de la page. */
  date: string;
  title: string;
  text: string;
  /** Page du site concernée par la nouveauté. */
  href?: string;
}

interface PageSource {
  label: string;
  /** Adresse `https://` ou page du site. */
  url: string;
}

export interface PageContent {
  /** Chemin canonique de la page, égal au dossier de sa route dans `src/app/`. */
  path: string;
  /** Dernier changement réel du contenu (`AAAA-MM-JJ`) : date affichée et `lastmod` du sitemap. */
  updatedAt: string;
  title: string;
  /** Description sous le titre, reprise en meta description. */
  description: string;
  intro?: string[];
  sections?: PageSection[];
  entries?: PageEntry[];
  sources?: PageSource[];
}

/** Ancre du bloc « Sources et repères utiles » (`PageContentView`) : aucune section ne peut la prendre. */
export const SOURCES_BLOCK_ID = "sources-et-reperes";

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const ID_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const PATH_PATTERN = /^(\/[a-z0-9]+(-[a-z0-9]+)*)+$/;

type JsonObject = Record<string, unknown>;

function isRecord(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isText(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

/** `AAAA-MM-JJ` and a real day of the calendar (not 2026-02-30). */
function isDate(value: unknown): value is string {
  if (typeof value !== "string" || !DATE_PATTERN.test(value)) return false;
  const day = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(day.getTime()) && day.toISOString().startsWith(value);
}

/** Une page du site : `/…`, jamais `//hôte` ni `/\hôte` (les navigateurs lisent `\` comme `/`). */
function isSitePath(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.startsWith("/") &&
    !value.startsWith("//") &&
    !value.includes("\\")
  );
}

/** Collects the problems of one object: missing or unexpected keys, wrong values. */
class ShapeErrors {
  readonly messages: string[] = [];

  add(where: string, message: string) {
    this.messages.push(`${where} : ${message}`);
  }

  /** Checks the keys of `value` against `required` and `optional`; false when it is no object. */
  keys(where: string, value: unknown, required: string[], optional: string[] = []): boolean {
    if (!isRecord(value)) {
      this.add(where, "objet attendu");
      return false;
    }
    for (const key of required) {
      if (!(key in value)) this.add(where, `champ « ${key} » manquant`);
    }
    for (const key of Object.keys(value)) {
      if (!required.includes(key) && !optional.includes(key)) {
        this.add(where, `champ « ${key} » inconnu`);
      }
    }
    return true;
  }

  /** Liste de textes non vides, sans doublon : chaque texte sert de clé React à la page. */
  texts(where: string, value: unknown) {
    if (!Array.isArray(value) || value.length === 0) {
      this.add(where, "liste de textes non vide attendue");
      return;
    }
    this.unique(where, value, (item) => item);
    value.forEach((item, index) => {
      if (!isText(item)) this.add(`${where}[${index}]`, "texte non vide attendu");
    });
  }

  /** Signale chaque élément dont la clé (`keyOf`) répète celle d'un élément précédent du bloc. */
  unique(where: string, value: unknown[], keyOf: (item: unknown) => unknown) {
    const seen = new Set<unknown>();
    value.forEach((item, index) => {
      const key = keyOf(item);
      if (typeof key !== "string") return;
      if (seen.has(key)) this.add(`${where}[${index}]`, `« ${key} » en double dans le bloc`);
      seen.add(key);
    });
  }

  list(where: string, value: unknown, check: (item: unknown, where: string) => void) {
    if (!Array.isArray(value) || value.length === 0) {
      this.add(where, "liste non vide attendue");
      return;
    }
    value.forEach((item, index) => check(item, `${where}[${index}]`));
  }
}

function checkLink(errors: ShapeErrors, link: unknown, where: string) {
  if (!errors.keys(where, link, ["label", "href"])) return;
  const { label, href } = link as JsonObject;
  if (!isText(label)) errors.add(`${where}.label`, "texte non vide attendu");
  if (!isSitePath(href)) errors.add(`${where}.href`, "page du site attendue (commence par /)");
}

function checkSections(errors: ShapeErrors, sections: unknown) {
  const ids = new Set<string>();
  errors.list("sections", sections, (section, where) => {
    if (!errors.keys(where, section, ["id", "title", "paragraphs"], ["bullets", "links"])) return;
    const { id, title, paragraphs, bullets, links } = section as JsonObject;
    if (typeof id !== "string" || !ID_PATTERN.test(id)) {
      errors.add(`${where}.id`, "identifiant en minuscules et tirets attendu");
    } else if (ids.has(id)) {
      errors.add(`${where}.id`, `identifiant « ${id} » en double`);
    } else if (id === SOURCES_BLOCK_ID) {
      errors.add(`${where}.id`, `identifiant « ${id} » réservé au bloc des sources`);
    } else {
      ids.add(id);
    }
    if (!isText(title)) errors.add(`${where}.title`, "texte non vide attendu");
    errors.texts(`${where}.paragraphs`, paragraphs);
    if (bullets !== undefined) errors.texts(`${where}.bullets`, bullets);
    if (links !== undefined) {
      errors.list(`${where}.links`, links, (link, at) => checkLink(errors, link, at));
      if (Array.isArray(links)) {
        errors.unique(`${where}.links`, links, (link) => (isRecord(link) ? link.href : undefined));
      }
    }
  });
}

function checkEntries(errors: ShapeErrors, entries: unknown, updatedAt: unknown) {
  let previous: string | null = null;
  errors.list("entries", entries, (entry, where) => {
    if (!errors.keys(where, entry, ["date", "title", "text"], ["href"])) return;
    const { date, title, text, href } = entry as JsonObject;
    if (!isDate(date)) {
      errors.add(`${where}.date`, "date AAAA-MM-JJ attendue");
    } else {
      if (typeof updatedAt === "string" && date > updatedAt) {
        errors.add(`${where}.date`, `postérieure à updatedAt (${updatedAt})`);
      }
      if (previous !== null && date > previous) {
        errors.add(`${where}.date`, "les entrées vont de la plus récente à la plus ancienne");
      }
      previous = date;
    }
    if (!isText(title)) errors.add(`${where}.title`, "texte non vide attendu");
    if (!isText(text)) errors.add(`${where}.text`, "texte non vide attendu");
    if (href !== undefined && !isSitePath(href)) {
      errors.add(`${where}.href`, "page du site attendue (commence par /)");
    }
  });
}

function checkSources(errors: ShapeErrors, sources: unknown) {
  if (Array.isArray(sources)) {
    errors.unique("sources", sources, (source) => (isRecord(source) ? source.url : undefined));
  }
  errors.list("sources", sources, (source, where) => {
    if (!errors.keys(where, source, ["label", "url"])) return;
    const { label, url } = source as JsonObject;
    if (!isText(label)) errors.add(`${where}.label`, "texte non vide attendu");
    if (!(typeof url === "string" && (url.startsWith("https://") || isSitePath(url)))) {
      errors.add(`${where}.url`, "adresse https:// ou page du site attendue");
    }
  });
}

/**
 * Checks that `raw` (a parsed JSON file of `src/content/pages/`) has the shape of `PageContent` and
 * returns it typed. Throws an error that lists every problem, prefixed with `name`.
 */
export function readPageContent(raw: unknown, name: string): PageContent {
  const errors = new ShapeErrors();
  if (
    errors.keys(
      "page",
      raw,
      ["path", "updatedAt", "title", "description"],
      ["intro", "sections", "entries", "sources"],
    )
  ) {
    const page = raw as JsonObject;
    if (typeof page.path !== "string" || !PATH_PATTERN.test(page.path)) {
      errors.add("path", "chemin en minuscules et tirets attendu (ex. /couverture)");
    }
    if (!isDate(page.updatedAt)) errors.add("updatedAt", "date AAAA-MM-JJ attendue");
    if (!isText(page.title)) errors.add("title", "texte non vide attendu");
    if (!isText(page.description)) errors.add("description", "texte non vide attendu");
    if (page.intro !== undefined) errors.texts("intro", page.intro);
    if (page.sections === undefined && page.entries === undefined) {
      errors.add("page", "« sections » ou « entries » attendu");
    }
    if (page.sections !== undefined) checkSections(errors, page.sections);
    if (page.entries !== undefined) checkEntries(errors, page.entries, page.updatedAt);
    if (page.sources !== undefined) checkSources(errors, page.sources);
  }
  if (errors.messages.length > 0) {
    throw new Error(`${name} ne respecte pas PageContent :\n- ${errors.messages.join("\n- ")}`);
  }
  return raw as PageContent;
}

/** Page « Couverture et fraîcheur des données » (`/couverture`). */
export const COVERAGE_PAGE = readPageContent(coveragePage, "couverture-et-fraicheur.json");

/** Page « Nouveautés » (`/nouveautes`). */
export const CHANGELOG_PAGE = readPageContent(changelogPage, "nouveautes.json");

/** Every page of `src/content/pages/`: the sitemap lists them with their `updatedAt`. */
export const CONTENT_PAGES: readonly PageContent[] = [COVERAGE_PAGE, CHANGELOG_PAGE];
