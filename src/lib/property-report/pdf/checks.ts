import { dedupeNormalizedStrings, normalizeText } from "@/lib/analysis-text";
import type { PdfCell } from "@/lib/block-pdf";
import { upperFirst } from "@/lib/format";
import { asRecord, textValue } from "@/lib/guards";
import type { ReportWording } from "../report-wording";
import { records, texts } from "./reading";
import { lowerWord, sentence, withoutClueCount, worksSummary } from "./writing";

/**
 * Les points à vérifier d'un rapport enregistré, en une seule liste : la préparation de la vente, les
 * points juridiques et les consignes de chaque analyse, réunis par sujet. L'état le plus défavorable
 * et la priorité la plus haute l'emportent ; une consigne n'est écrite qu'une fois. Un point dont ni la
 * clé ni le libellé ne disent le sujet garde sa propre ligne ; aucun ne disparaît, ni sa priorité.
 */
export const CHECKS_TITLE = "Points à vérifier dans les pièces";

export type ReportCheck = {
  subject: string;
  state: ReportCheckState;
  priority: ReportCheckPriority;
  findings: string[];
  actions: string[];
};
/** Du plus défavorable au plus favorable. */
export type ReportCheckState = "missing" | "verify" | "found";
type ReportCheckPriority = "high" | "medium" | "low";

/** Un état, comme il s'écrit dans un tableau. */
export const STATE_CELLS = {
  missing: { text: "Manquant", mark: "full" },
  verify: { text: "À vérifier", mark: "half" },
  found: { text: "Trouvé", mark: "empty" },
} as const satisfies Record<ReportCheckState, PdfCell>;

const STATES: readonly ReportCheckState[] = ["missing", "verify", "found"];
const PRIORITIES: readonly ReportCheckPriority[] = ["high", "medium", "low"];

type Point = {
  key: string;
  label: string;
  state: ReportCheckState;
  priority: ReportCheckPriority;
  finding: string | null;
  action: string | null;
};

type Subject = {
  label: string;
  keys: RegExp;
  /** Autres noms exacts du sujet, pour un risque relevé ou un point enregistré sans clé. */
  labels?: string[];
  /** Libellés exacts des risques rangés ici : plus précis que le sujet, ils restent écrits. */
  risks?: string[];
  /** Ce que l'analyse du sujet conclut, en plus de ses points. */
  conclusions?: unknown[];
  actions?: string[];
};

/** Ce qu'une ligne ajoute à ses points ; sans sujet, tout peut manquer. */
type Conclusions = Partial<Pick<Subject, "labels" | "conclusions" | "actions">>;

export function reportChecks(
  analysis: Record<string, unknown>,
  wording: ReportWording,
  ceilingAvailable: boolean,
): ReportCheck[] {
  const legal = asRecord(analysis.legalAttentionAnalysis);
  const preparation = asRecord(analysis.audienceReadinessAnalysis);
  const urbanPlanning = asRecord(analysis.urbanPlanningAnalysis);
  const marketRefusal = textValue(asRecord(analysis.opportunity).marketRefusal);
  const legalPoints = records(legal.items).map((item) => {
    const reason = textValue(item.reason);
    // Un risque cite une pièce : son extrait s'écrit tel quel.
    const quoted = textValue(item.key)?.startsWith("risk_");
    return point(item, legalState(item.status), quoted ? reason : withoutClueCount(reason));
  });
  const steps = records(preparation.checklist);
  // Un plafond trouvé à la préparation, mais que le rapport ne montre plus ; sur un droit partiel, la
  // question est de savoir ce qui est vendu, pas d'en chiffrer un.
  const dropped = steps.filter(
    ({ key, label, status }) =>
      (key === "bid_ceiling" || label === "Enchère plafond" || label === "Offre plafond") &&
      (status === "done" ? !ceilingAvailable : marketRefusal != null),
  );
  const points = [
    ...steps
      // Résumé des points juridiques, qui sont tous dans la liste.
      .filter(({ key, label }) => key !== "legal_review" && label !== "Points juridiques")
      .filter((item) => !dropped.includes(item))
      .map((item) =>
        point(item, preparationState(item.status), worksSummary(textValue(item.detail))),
      ),
    ...(legalPoints.length ? legalPoints : legacyPoints(analysis.legalAttentionPoints)),
    ...records(urbanPlanning.items).map((item) => ({
      ...point(item, "verify", `${textValue(item.label) ?? "Règle relevée"}.`),
      key: "urban_planning",
    })),
  ].filter(({ label, finding, action }) => label || finding || action);

  const printedActions = new Set<string>();
  const check = (label: string, members: Point[], subject: Conclusions = {}): ReportCheck[] => {
    const ordered = [...members].sort((a, b) => STATES.indexOf(a.state) - STATES.indexOf(b.state));
    const ownNames = [label, ...(subject.labels ?? [])].map(normalizeText);
    // Ce que l'analyse conclut, qu'un point peut répéter : une consigne va dans « À faire ».
    const conclusions = texts(subject.conclusions);
    const asked = conclusions.filter((text) => INSTRUCTION.test(text));
    const findings = namedFindings([
      ...ordered.map((item) => ({
        text: item.finding && asked.includes(item.finding) ? null : item.finding,
        name: ownNames.includes(normalizeText(item.label)) ? null : item.label || null,
      })),
      ...conclusions.filter((text) => !asked.includes(text)).map((text) => ({ text, name: null })),
    ]);
    const actions = instructions([
      ...ordered.flatMap(({ action }) => action ?? []),
      ...(subject.actions ?? []),
      ...asked,
    ]).filter((sentence) => {
      const keys = sameInstruction(sentence);
      const printed = keys.some((key) => printedActions.has(key));
      printedActions.add(keys[0]);
      // « Ce point » désigne celui de sa ligne : la consigne se répète d'un point à l'autre.
      return !printed || (members.length > 0 && /\bce point\b/.test(sentence));
    });
    if (!members.length && !findings.length && !actions.length) return [];
    const best = <T>(order: readonly T[], values: T[], none: T) =>
      order.find((value) => values.includes(value)) ?? none;
    return [
      {
        subject: label,
        state: best(
          STATES,
          ordered.map(({ state }) => state),
          "verify",
        ),
        priority: best(
          PRIORITIES,
          ordered.map(({ priority }) => priority),
          "low",
        ),
        findings,
        actions: actions.length ? actions : ["À vérifier dans les pièces."],
      },
    ];
  };

  const subjects = reportSubjects(analysis, wording);
  const subjectOf = ({ key, label }: Point) =>
    subjects.find(({ keys }) => keys.test(key)) ??
    subjects.find((subject) =>
      [subject.label, ...(subject.labels ?? []), ...(subject.risks ?? [])].some(
        (name) => normalizeText(name) === normalizeText(label),
      ),
    );
  const bySubject = subjects.flatMap((subject) =>
    check(
      subject.label,
      points.filter((item) => subjectOf(item) === subject),
      subject,
    ),
  );
  const missingDocuments = texts(legal.missingDocuments);
  const documents = missingDocuments.length
    ? check("Pièces non repérées", [
        {
          key: "missing_documents",
          label: "",
          state: "missing",
          priority: "medium",
          finding: null,
          action: `Récupérer ou confirmer : ${missingDocuments.map(lowerWord).join(", ")}.`,
        },
      ])
    : [];
  const unsorted = points.filter((item) => !subjectOf(item));
  const nameOf = ({ label }: Point) => upperFirst(label || "Autre point");
  const alone = [...new Set(unsorted.map(nameOf))].flatMap((name) =>
    check(
      name,
      unsorted.filter((item) => nameOf(item) === name),
    ),
  );
  const requested = new Set(
    missingDocuments.map((name) => normalizeText(`Récupérer ou confirmer : ${name}.`)),
  );
  const others = check("Autres vérifications", [], {
    actions: [...texts(legal.nextActions), ...texts(preparation.nextActions)].filter(
      (action) =>
        !requested.has(normalizeText(action)) && !dropped.some((item) => item.action === action),
    ),
  });

  const sorted = [...bySubject, ...documents, ...alone, ...others].sort(
    (a, b) => rank(a) - rank(b) || STATES.indexOf(a.state) - STATES.indexOf(b.state),
  );
  return marketRefusal ? [soldRights(marketRefusal), ...sorted] : sorted;
}

/** Ce qu'il faut régler avant tout le reste quand l'annonce mentionne un droit partiel. */
function soldRights(reason: string): ReportCheck {
  return {
    subject: "Droits vendus",
    state: "verify",
    priority: "high",
    findings: [sentence(upperFirst(reason))],
    actions: [
      "Vérifier dans les pièces de la vente quels droits sont vendus (nue-propriété, usufruit ou quote-part).",
    ],
  };
}

/** Une conclusion d'analyse qui est une consigne ; jamais appliqué à un extrait de pièce. */
const INSTRUCTION =
  /^(?:Ne pas (?:fixer|figer)|Ajouter|Anticiper|Chiffrer|Intégrer|Prévoir|Relire|Reporter|Transformer|Vérifier) /;

/**
 * Les constats d'une ligne, chacun une fois, précédés du nom de ce qu'ils visent quand ils ne le disent
 * pas : « Amiante, plomb : … ». Un constat identique ou contenu tel quel dans un autre ne laisse que
 * les noms qui manqueraient.
 */
function namedFindings(items: { text: string | null; name: string | null }[]): string[] {
  const groups = new Map<string, { text: string; names: string[] }>();
  for (const { text, name } of items) {
    const key = findingKey(text ?? "");
    const group = groups.get(key) ?? { text: text ?? "", names: [] };
    if (name) group.names.push(name);
    groups.set(key, group);
  }
  const unnamed: string[] = [];
  const findings = [...groups].flatMap(([key, { text, names }]) => {
    const container = [...groups].find(
      ([other]) => key && other !== key && containsSentences(other, key),
    );
    const repeated = !key || container != null;
    const shown = container ? container[0] : repeated ? "" : key;
    const missing = dedupeNormalizedStrings(names).filter((name) => !mentions(shown, name));
    if (repeated) {
      unnamed.push(...missing);
      return [];
    }
    return missing.length ? `${nameList(missing)} : ${text}` : text;
  });
  return unnamed.length
    ? [...findings, `${nameList(dedupeNormalizedStrings(unnamed))}.`]
    : findings;
}

const findingKey = (text: string) => normalizeText(text).replace(/\.$/, "");
const nameList = (names: string[]) => upperFirst(names.map(lowerWord).join(", "));

/** Des phrases entières : « Présence d'amiante » n'est pas dans « Absence de présence d'amiante ». */
function containsSentences(text: string, part: string): boolean {
  const framed = (value: string) => `. ${value.replace(/([.!?…])\s+/g, ". ")}. `;
  return framed(text).includes(framed(part));
}

function mentions(text: string, name: string): boolean {
  const words = (value: string) =>
    ` ${(normalizeText(value).match(/[\p{L}\d]+/gu) ?? []).join(" ")} `;
  return words(text).includes(words(name));
}

/** Sans les consignes dont une autre reprend déjà tous les mots. */
function withoutRepeats(sentences: string[]): string[] {
  const unique = dedupeNormalizedStrings(sentences);
  const words = unique.map((text) => [...new Set(normalizeText(text).match(/[\p{L}\d]+/gu))]);
  return unique.filter(
    (_, index) =>
      !words.some(
        (other) =>
          other.length > words[index].length && words[index].every((word) => other.includes(word)),
      ),
  );
}

/** Les consignes à vérifier d'abord, puis une seule qui demande un report dans la simulation. */
function instructions(sentences: string[]): string[] {
  const kept = withoutRepeats(sentences).filter((sentence, _, all) => {
    const [preferred] = sameInstruction(sentence).filter((key) =>
      all.some((other) => normalizeText(other) === key),
    );
    return preferred === normalizeText(sentence);
  });
  const reports = kept.filter((sentence) => SIMULATION_REPORT.test(sentence));
  return [...kept.filter((sentence) => !reports.includes(sentence)), ...reports.slice(0, 1)];
}

/** La phrase et celles qui disent la même chose, la préférée en premier. */
function sameInstruction(sentence: string): string[] {
  const key = normalizeText(sentence);
  return EQUIVALENT_INSTRUCTIONS.find((group) => group.includes(key)) ?? [key];
}

const EQUIVALENT_INSTRUCTIONS = [
  [
    "Reporter tous les frais spécifiques dans la simulation de plafond.",
    "Ajouter les frais spécifiques trouvés dans les sources à la simulation de plafond.",
  ],
  [
    "Identifier montant, bénéficiaire et forme de paiement exigés avant l'audience.",
    "Identifier le montant de la garantie exigée avant l'audience.",
    "Identifier la garantie exigée avant audience.",
  ],
  [
    "Rechercher DPE, amiante, plomb, termites, gaz et électricité dans les pièces.",
    "Rechercher DPE, amiante, plomb, termites et diagnostics utiles.",
  ],
  [
    "Transformer les travaux repérés en enveloppe basse, médiane et haute avant stratégie d'enchère.",
    "Transformer les travaux repérés en enveloppe basse, médiane et haute avant de fixer votre offre.",
    "Transformer les travaux en enveloppe basse, médiane et haute.",
    "Transformer le risque en budget travaux et délai.",
  ],
].map((group) => group.map(normalizeText));

/** Consignes qui font reporter un montant ou un délai, sans rien vérifier. */
const SIMULATION_REPORT =
  /^(?:Reporter|Ajouter (?:les frais spécifiques|une enveloppe travaux)|Noter tous les frais annoncés|Prévoir une enveloppe|Tester le plafond)\b/;

/** Un point trouvé passe après tous les points ouverts, quelle que soit sa priorité. */
function rank({ state, priority }: ReportCheck): number {
  return (state === "found" ? PRIORITIES.length : 0) + PRIORITIES.indexOf(priority);
}

/** Les sujets, dans l'ordre d'une vente ; `keys` : les clés de points que chacun réunit. */
function reportSubjects(analysis: Record<string, unknown>, wording: ReportWording): Subject[] {
  const part = (key: string) => asRecord(analysis[key]);
  const urbanPlanning = part("urbanPlanningAnalysis");
  const uncheckedRules = texts(urbanPlanning.missingChecks);
  return [
    {
      label: "Date de la vente",
      keys: /^audience_(date|missing)$/,
      labels: ["Date d'audience", "Audience", "Date de vente"],
    },
    {
      label: "Visite",
      keys: /^visits$/,
      labels: ["Visite ou accès au bien"],
      actions: texts(part("streetFacadeAnalysis").nextActions).filter(
        (action) => !OPENS_SITE_VIEW.test(action),
      ),
    },
    { label: "Garantie", keys: /^consignation/ },
    { label: "Cahier des conditions", keys: /^conditions/, labels: ["Conditions de vente"] },
    { label: "Procédure", keys: /^procedure_context$/, labels: ["Procédure de saisie"] },
    {
      label: "Frais",
      keys: /^fees_review$/,
      labels: ["Frais particuliers"],
      actions: texts(part("auctionCostAnalysis").nextActions),
    },
    { label: "PV descriptif", keys: /^descriptive_report$/ },
    {
      label: "Occupation",
      keys: /^(occupation_?(risk|confirm_free)?|risk_occupation(_to_confirm)?)$/,
      labels: ["Occupation à confirmer"],
      conclusions: [part("occupancyAnalysis").decisionImpact],
      actions: texts(part("occupancyAnalysis").nextActions),
    },
    {
      label: "Travaux et état",
      keys: /^(risk_)?works_budget$/,
      labels: ["Travaux", "Travaux à chiffrer"],
      conclusions: [part("renovationAnalysis").decisionImpact],
      actions: texts(part("renovationAnalysis").nextActions).filter(
        (action) => !TESTS_WORKS_BUDGET.test(action),
      ),
    },
    {
      label: "Diagnostics",
      keys: /^diagnostics/,
      labels: ["Diagnostics techniques"],
      risks: ["DPE", "Amiante", "Plomb", "Termites"],
      actions: texts(part("dpe").nextActions),
    },
    {
      label: "Cadastre et servitudes",
      keys: /^cadastre_/,
      risks: ["Servitude"],
      actions: texts(part("cadastralAnalysis").nextActions),
    },
    {
      label: "Urbanisme",
      keys: /^urban_planning$/,
      actions: [
        ...(uncheckedRules.length ? [`Contrôler : ${uncheckedRules.join(" ; ")}.`] : []),
        ...texts(urbanPlanning.nextActions).filter(
          (action) => !uncheckedRules.some((rule) => action === `Contrôler : ${rule}.`),
        ),
      ],
    },
    {
      label: wording.ceilingLabel.replace(/ \(simulation\)$/, ""),
      keys: /^bid_ceiling$/,
    },
  ];
}

/** Consignes qui n'ont de sens que dans le site, ou que la réserve sous le plafond remplace. */
const OPENS_SITE_VIEW = /\bvue\b/;
const TESTS_WORKS_BUDGET =
  /^(?:Tester le plafond avec|Comparer votre budget travaux à la fourchette de) \d/;

function point(
  item: Record<string, unknown>,
  state: ReportCheckState,
  finding: string | null,
): Point {
  return {
    key: textValue(item.key) ?? "",
    label: textValue(item.label) ?? "",
    state,
    priority: PRIORITIES.find((priority) => priority === item.priority) ?? "medium",
    finding,
    action: textValue(item.action),
  };
}

/** Rapport qui n'a gardé que ses points d'attention, écrits « libellé : consigne ». */
function legacyPoints(value: unknown): Point[] {
  return texts(value).map((text) => {
    const [label, ...action] = text.split(" : ");
    return point({ label, action: action.join(" : ") }, "verify", null);
  });
}

function preparationState(status: unknown): ReportCheckState {
  return status === "done" ? "found" : status === "to_do" ? "missing" : "verify";
}

function legalState(status: unknown): ReportCheckState {
  return status === "documented" ? "found" : status === "missing" ? "missing" : "verify";
}
