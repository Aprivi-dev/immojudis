import "server-only";
import { createHash, type KeyObject } from "node:crypto";
import { z } from "zod";
import {
  loadEvaluationDataset,
  type EvaluationCase,
  type Senses,
} from "@/lib/dossier-ai-evaluation/dataset";
import {
  billedCost,
  captureRequest,
  isSettled,
  ledgerAttempts,
  ledgerSpending,
  maximumCost,
  newLedger,
  paidRequest,
  PILOT_CAP_MICRO_USD,
  PILOT_CASES,
  readLedger,
  recordedRequest,
  requestedModel,
  TRIAL_CAP_MICRO_USD,
  TrialStopped,
  unsealedLedger,
  withRequestHandler,
  writeLedger,
  type Ledger,
} from "@/lib/dossier-ai-evaluation/recorder";
import {
  GRADES,
  scoreComparison,
  scoreQuestion,
  type CaseScore,
  type Grade,
} from "@/lib/dossier-ai-evaluation/scoring";
import { DOSSIER_AI_PRICES } from "@/lib/dossier-ai-prices";
import { askDossierAi, DossierAiUnavailableError } from "@/lib/dossier-ai.server";
import type { DossierAnswer, RawDossierAnswer } from "@/lib/dossier-question";
import { answerDossierQuestion } from "@/lib/dossier-question.server";
import type { RawListingGaps } from "@/lib/listing-gaps";
import { computeListingGaps, type ListingGapsResult } from "@/lib/listing-gaps.server";

/** Déroulé de l'essai : estimation, appels payants, puis rapport calculé sur les réponses enregistrées. */

export const MAX_PASSES = 3;
/** Au-delà, c'est une panne du fournisseur ou de la clé, pas une mesure. */
const MAX_CONSECUTIVE_FAILURES = 3;
/** Requête ou clé refusée : l'appel suivant le serait aussi. */
const REFUSED_STATUSES = [400, 401, 403];

/** La lecture du site, telle quelle. */
function readCase(test: EvaluationCase): Promise<DossierAnswer | ListingGapsResult> {
  return test.kind === "question"
    ? answerDossierQuestion(test.documents, test.question)
    : computeListingGaps(test.listingText, test.points);
}

const callKey = (pass: number, test: EvaluationCase) => `${pass}/${test.id}`;

const dollars = (microUsd: number) => `${(microUsd / 1_000_000).toFixed(2)} $`;

/** Les requêtes exactes du jeu, relevées sans envoi. */
async function prepareRequests(cases: readonly EvaluationCase[]) {
  const requests: { test: EvaluationCase; body: string; maximum: number }[] = [];
  for (const test of cases) {
    const body = await captureRequest(() => readCase(test));
    requests.push({ test, body, maximum: maximumCost(body) });
  }
  // Les seuls prix des modèles demandés : le prix d'un autre modèle ne périme pas un essai déjà payé.
  const models = new Set(requests.map(({ body }) => requestedModel(body)));
  const prices = Object.fromEntries(
    Object.entries(DOSSIER_AI_PRICES).filter(([model]) => models.has(model)),
  );
  const fingerprint = createHash("sha256")
    .update(
      JSON.stringify([prices, requests.map(({ test, body }) => [test.id, test.separate, body])]),
    )
    .digest("hex");
  return { requests, fingerprint };
}

/**
 * Écrit un registre vide s'il n'y en a pas : une étape payante qui s'arrête avant son premier appel laisse
 * quand même une dépense connue.
 */
export async function prepareLedger(path: string): Promise<void> {
  if (readLedger(path)) return;
  const { fingerprint } = await prepareRequests(loadEvaluationDataset().cases);
  writeLedger(path, newLedger(fingerprint));
}

/** Hypothèses de l'estimation courante ; seul le maximum sert au plafond. */
const ASSUMED = { bytesPerToken: 3, outputTokens: 1_500 };

export async function estimateTrial(): Promise<string> {
  const { cases } = loadEvaluationDataset();
  const { requests } = await prepareRequests(cases);
  const line = (label: string, selected: typeof requests) => {
    const total = selected.reduce((sum, { maximum }) => sum + maximum, 0);
    const highest = Math.max(...selected.map(({ maximum }) => maximum));
    const assumed = selected.reduce((sum, { body }) => sum + assumedCost(body), 0);
    return `| ${label} | ${selected.length} | ${dollars(assumed)} | ${dollars(total)} | ${dollars(highest)} |`;
  };
  const separate = requests.filter(({ test }) => test.separate);
  const charged = requests.reduce(
    (sum, { test, body, maximum }) => sum + (test.separate ? maximum : assumedCost(body)),
    0,
  );
  return [
    "| Un passage | Appels | Coût supposé | Coût maximal | Appel le plus cher, au maximum |",
    "| --- | ---: | ---: | ---: | ---: |",
    line(
      "Questions sur les pièces",
      requests.filter(({ test }) => test.kind === "question"),
    ),
    line(
      "Annonces comparées",
      requests.filter(({ test }) => test.kind === "comparison"),
    ),
    line("Ensemble", requests),
    line("dont résultats lus à part", separate),
    line(`Pilote (${PILOT_CASES} premiers appels)`, requests.slice(0, PILOT_CASES)),
    "",
    `Supposé : ${ASSUMED.bytesPerToken} octets par jeton d'entrée, ${ASSUMED.outputTokens} jetons de sortie, sans relecture de cache. ` +
      `Les résultats lus à part comptent toujours au maximum : ${dollars(charged)} retenus par passage. ` +
      `Arrêt automatique : pilote ${dollars(PILOT_CAP_MICRO_USD)}, essai entier ${dollars(TRIAL_CAP_MICRO_USD)}, reprises comprises.`,
  ].join("\n");
}

function assumedCost(body: string): number {
  return billedCost(body, {
    input_tokens: 0,
    cache_creation_input_tokens: Math.ceil(Buffer.byteLength(body) / ASSUMED.bytesPerToken),
    output_tokens: ASSUMED.outputTokens,
  });
}

/**
 * Fait les appels qui manquent au registre `path`, jusqu'à `passes` passages. Tant que les cas du pilote n'ont
 * pas tous un résultat, rien d'autre ne part. Un registre d'une autre version du jeu, des consignes, du modèle
 * ou des prix ne garde que sa dépense, et l'essai repart en pilote. `complete` : le pilote ou les passages
 * demandés sont finis.
 */
export async function runTrial(
  path: string,
  passes: number,
  sealingKey: KeyObject,
): Promise<{ complete: boolean; reason: string }> {
  if (Object.entries(process.env).some(([name, value]) => /SUPABASE/i.test(name) && value)) {
    throw new Error("Essai refusé : une variable Supabase est présente.");
  }
  const { cases } = loadEvaluationDataset();
  const { fingerprint } = await prepareRequests(cases);
  let ledger = readLedger(path) ?? newLedger(fingerprint);
  if (ledger.fingerprint !== fingerprint) ledger = newLedger(fingerprint, ledgerSpending(ledger));

  const planned = Array.from({ length: passes }, (_, index) =>
    cases.map((test) => ({ test, key: callKey(index + 1, test) })),
  ).flat();
  const pilotCalls = planned.slice(0, PILOT_CASES);
  const pilot = pilotCalls.some(({ key }) => !isSettled(ledger, key));
  if (!pilot && !pilotCalls.some(({ key }) => ledger.calls[key].response)) {
    return { complete: false, reason: "le pilote n'a donné aucune réponse à mesurer" };
  }
  const cap = pilot
    ? Math.min(ledger.previousCharged + PILOT_CAP_MICRO_USD, TRIAL_CAP_MICRO_USD)
    : TRIAL_CAP_MICRO_USD;
  const save = () => writeLedger(path, ledger);

  const failures: string[] = [];
  for (const { test, key } of pilot ? pilotCalls : planned) {
    if (isSettled(ledger, key)) continue;
    const refusal = await payCase(
      test,
      paidRequest(ledger, key, { cap, save, sealingKey: test.separate ? sealingKey : null }),
    );
    if (refusal) return { complete: false, reason: refusal };
    if (isSettled(ledger, key)) {
      failures.length = 0;
      continue;
    }
    const status = ledger.calls[key].attempts.at(-1)?.httpStatus;
    if (status && REFUSED_STATUSES.includes(status)) {
      return {
        complete: false,
        reason: `appel refusé par le fournisseur (HTTP ${status}) : vérifier la clé et la requête`,
      };
    }
    failures.push(status ? `HTTP ${status}` : "sans réponse");
    if (failures.length >= MAX_CONSECUTIVE_FAILURES) {
      return {
        complete: false,
        reason: `${failures.length} appels de suite en échec (${failures.join(", ")})`,
      };
    }
  }
  return { complete: true, reason: pilot ? "pilote terminé" : "passages demandés terminés" };
}

/**
 * Une lecture payante. Rend la raison d'un refus d'envoyer. Une fois l'appel parti, son issue est dans le
 * registre et la suite de la lecture ne compte pas : le rapport la rejoue.
 */
async function payCase(
  test: EvaluationCase,
  paid: ReturnType<typeof paidRequest>,
): Promise<string | null> {
  let sent = false;
  let refusal: string | null = null;
  await withRequestHandler(
    // Le client du fournisseur remplace l'erreur par la sienne : le refus est noté au passage.
    (request) => {
      sent = true;
      return paid(request).catch((error: unknown) => {
        if (error instanceof TrialStopped) refusal = error.message;
        throw error;
      });
    },
    () => readCase(test),
  ).catch(() => undefined);
  if (!sent) throw new Error("La lecture n'a envoyé aucune requête au modèle.");
  return refusal;
}

// --- Rapport ----------------------------------------------------------------------------------------

/** Rejoue une réponse enregistrée dans la lecture du site, contrôles compris, et la note. */
async function scoreRecorded(
  test: EvaluationCase,
  response: unknown,
  senses: Senses,
): Promise<CaseScore> {
  try {
    const displayed = await withRequestHandler(recordedRequest(response), () => readCase(test));
    const raw = await withRequestHandler(recordedRequest(response), rawAnswer);
    return test.kind === "question"
      ? scoreQuestion(test, raw as RawDossierAnswer, displayed as DossierAnswer, senses)
      : scoreComparison(test, raw as RawListingGaps, displayed as ListingGapsResult);
  } catch (error) {
    // Réponse coupée, refusée par le modèle ou hors format.
    if (error instanceof DossierAiUnavailableError) return BREAKDOWN;
    throw error;
  }
}

const BREAKDOWN: CaseScore = { displayed: "panne", raw: "panne", misquoted: 0 };

/** La réponse du modèle avant nos contrôles, extraite par la lecture du site elle-même. */
function rawAnswer(): Promise<unknown> {
  return askDossierAi({
    operation: "dossier_question",
    instructions: "",
    stable: "",
    question: "",
    schema: z.looseObject({}),
  });
}

type ScoredCall = CaseScore & { test: EvaluationCase; pass: number };

async function scoreLedger(ledger: Ledger): Promise<ScoredCall[]> {
  const { senses, cases } = loadEvaluationDataset();
  const scored: ScoredCall[] = [];
  for (let pass = 1; pass <= MAX_PASSES; pass += 1) {
    for (const test of cases) {
      const key = callKey(pass, test);
      const call = ledger.calls[key];
      if (!isSettled(ledger, key) || call.sealed !== undefined) continue;
      const { response } = call;
      const score = response ? await scoreRecorded(test, response, senses) : BREAKDOWN;
      scored.push({ test, pass, ...score });
    }
  }
  return scored;
}

function gradeCounts(grades: readonly Grade[]): string {
  const others = (Object.keys(GRADES) as Grade[])
    .filter((grade) => grade !== "juste")
    .map((grade) => ({ grade, count: grades.filter((given) => given === grade).length }))
    .filter(({ count }) => count > 0)
    .map(({ grade, count }) => `${GRADES[grade].label} ${count}`);
  const right = grades.filter((grade) => grade === "juste").length;
  return [`${right} sur ${grades.length}`, ...others].join(", ");
}

/** Seuils d'alerte, sur les réponses affichées. */
const SERIOUS_PER_PASS = 3;

function alertLine(scored: readonly ScoredCall[]): string {
  const unread = scored.filter(({ displayed }) => displayed === "a_relire").length;
  const level = alertLevel(scored);
  return unread ? `${level} ; ${unread} réponses à relire avant de conclure` : level;
}

function alertLevel(scored: readonly ScoredCall[]): string {
  if (scored.some(({ displayed }) => GRADES[displayed].severity === "critique")) {
    return "ROUGE : au moins une erreur critique affichée, à relire avant tout changement de modèle ou de consigne";
  }
  const passes = [...new Set(scored.map(({ pass }) => pass))];
  const many = (grade: Grade) =>
    passes.some(
      (pass) =>
        scored.filter((call) => call.pass === pass && call.displayed === grade).length >=
        SERIOUS_PER_PASS,
    );
  if (many("absence_inventee") || many("omission_inventee") || many("panne")) {
    return `ORANGE : au moins ${SERIOUS_PER_PASS} absences inventées, omissions inventées ou pannes sur un passage`;
  }
  return "aucun seuil atteint";
}

/**
 * Rapport en Markdown : identifiants, notes, compteurs et coût. Aucun texte de pièce ni de réponse. Sans
 * `privateKey`, les cas lus à part n'y figurent que par leur nombre et leur coût maximal.
 */
export async function trialReport(path: string, privateKey?: KeyObject): Promise<string> {
  const recorded = readLedger(path);
  if (!recorded) return "Aucun appel enregistré.";
  const ledger = privateKey ? unsealedLedger(recorded, privateKey) : recorded;
  const { fingerprint } = await prepareRequests(loadEvaluationDataset().cases);
  const scored = await scoreLedger(ledger);
  const sealed = Object.values(ledger.calls).filter((call) => call.sealed !== undefined);
  const sealedAttempts = sealed.flatMap((call) => call.attempts);
  const attempts = ledgerAttempts(ledger).filter((attempt) => !sealedAttempts.includes(attempt));
  const counted = attempts.filter(({ usage }) => usage);
  const models = new Set(
    Object.values(ledger.calls).flatMap(({ response }) => response?.model ?? []),
  );
  const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);

  const lines = [
    "## Mesure des deux lectures par IA (jeu fictif)",
    "",
    `Alerte : ${alertLine(scored)}.`,
    `Modèle : ${[...models].join(", ") || "aucune réponse"}.`,
    ...(ledger.fingerprint === fingerprint
      ? []
      : ["Mesure périmée : le modèle, les consignes ou le jeu ont changé depuis les appels."]),
    "",
    "| Passage | Lecture | Réponse affichée | Réponse brute | Citations introuvables |",
    "| ---: | --- | --- | --- | ---: |",
  ];
  for (let pass = 1; pass <= MAX_PASSES; pass += 1) {
    for (const [kind, label] of [
      ["question", "Questions sur les pièces"],
      ["comparison", "Annonces comparées"],
    ] as const) {
      const calls = scored.filter((call) => call.pass === pass && call.test.kind === kind);
      if (!calls.length) continue;
      const displayed = gradeCounts(calls.map((call) => call.displayed));
      const raw = gradeCounts(calls.map((call) => call.raw));
      const misquoted = sum(calls.map((call) => call.misquoted));
      lines.push(`| ${pass} | ${label} | ${displayed} | ${raw} | ${misquoted} |`);
    }
  }

  const toRead = scored.filter(({ displayed, raw }) => displayed !== "juste" || raw !== "juste");
  if (toRead.length) {
    lines.push("", "| Cas | Passage | Affichée | Brute |", "| --- | ---: | --- | --- |");
    for (const { test, pass, displayed, raw } of toRead) {
      lines.push(`| ${test.id} | ${pass} | ${GRADES[displayed].label} | ${GRADES[raw].label} |`);
    }
  }

  lines.push(
    "",
    `Dépense retenue : ${dollars(ledgerSpending(ledger))}, dont ${dollars(ledger.previousCharged)} de versions précédentes.`,
    `Appels : ${attempts.length}, dont ${attempts.length - counted.length} sans compteur de jetons (comptés au maximum).`,
    ...(sealed.length
      ? [
          `Résultats lus à part : ${sealed.length} cas faits, comptés ${dollars(sum(sealedAttempts.map(({ charged }) => charged)))} (coût maximal).`,
        ]
      : []),
  );
  if (counted.length) {
    const seconds = counted.map((attempt) => attempt.seconds ?? 0);
    lines.push(
      `Appel moyen avec compteur : ${(sum(counted.map(({ charged }) => charged)) / counted.length / 1_000_000).toFixed(4)} $, ` +
        `${Math.round(sum(counted.map(({ usage }) => usage?.output_tokens ?? 0)) / counted.length)} jetons de sortie, ` +
        `${(sum(seconds) / counted.length).toFixed(1)} s (au plus ${Math.max(...seconds).toFixed(1)} s).`,
    );
  }
  return lines.join("\n");
}
