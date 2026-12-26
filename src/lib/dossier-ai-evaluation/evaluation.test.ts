import { createPublicKey, generateKeyPairSync } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  loadEvaluationDataset,
  type ComparisonCase,
  type QuestionCase,
} from "@/lib/dossier-ai-evaluation/dataset";
import {
  billedCost,
  interceptNetwork,
  ledgerAttempts,
  ledgerSpending,
  maximumCost,
  newLedger,
  paidRequest,
  readLedger,
  TrialStopped,
  type Ledger,
} from "@/lib/dossier-ai-evaluation/recorder";
import { DOSSIER_AI_PRICES } from "@/lib/dossier-ai-prices";
import { parseSealingKey, readSealingKey, seal, unseal } from "@/lib/dossier-ai-evaluation/sealing";
import { saysSense, scoreComparison, scoreQuestion } from "@/lib/dossier-ai-evaluation/scoring";
import {
  estimateTrial,
  prepareLedger,
  runTrial,
  trialReport,
} from "@/lib/dossier-ai-evaluation/trial";
import {
  normalizeDossierQuestion,
  selectDossierPages,
  type RawDossierAnswer,
} from "@/lib/dossier-question";
import { groundDossierAnswer } from "@/lib/dossier-question.server";
import { groundListingGaps, type RawListingGaps } from "@/lib/listing-gaps";
import { quoteFoundIn, unprovenFigures } from "@/lib/model-text-checks";
import { redactPersonalText } from "@/lib/personal-data-filter";

const { senses, cases } = loadEvaluationDataset();
const questions = cases.filter((test) => test.kind === "question");
const comparisons = cases.filter((test) => test.kind === "comparison");
const question = (id: string) => questions.find((test) => test.id === id) as QuestionCase;
const comparison = (id: string) => comparisons.find((test) => test.id === id) as ComparisonCase;

function proofPages(test: QuestionCase) {
  if (typeof test.attendu === "string") return [];
  return test.attendu.preuves.map((proof) => {
    const document = test.documents[proof.piece - 1];
    const page = document.pages.find((candidate) => candidate.page === proof.page)!;
    return { document, page, fragment: proof.fragment };
  });
}

/** Un extrait de la page autour du fragment attendu, comme un modèle le citerait. */
function passageAround(text: string, fragment: string): string {
  const start = text.indexOf(fragment);
  return text.slice(Math.max(0, start - 40), start + fragment.length + 90).trim();
}

function exactAnswer(test: QuestionCase): RawDossierAnswer {
  if (typeof test.attendu === "string") {
    return { found: false, answer: "Les pièces ne donnent pas cette information.", citations: [] };
  }
  const [{ document, page, fragment }] = proofPages(test);
  return {
    found: true,
    answer: [
      ...test.attendu.valeurs.map(([written]) => `La pièce indique ${written}.`),
      ...test.attendu.sens.map((name) => senses[name].oui[0]),
    ].join(" "),
    citations: [
      {
        document: `D${document.index}`,
        page: page.page,
        quote: passageAround(page.text, fragment),
      },
    ],
  };
}

const gap = (point: number, kind: string, listing_quote = "") => ({
  point,
  kind,
  title: "Écart relevé avec la pièce",
  explanation: "La pièce apporte un fait que l'annonce ne donne pas.",
  listing_quote,
});

function exactGaps(test: ComparisonCase): RawListingGaps {
  return {
    gaps: test.attendus.map((expected) =>
      gap(
        expected.point,
        expected.sorte,
        expected.sorte === "contradiction" ? expected.fragment : "",
      ),
    ),
  };
}

describe("jeu d'évaluation", () => {
  it("compte 46 questions sur 16 dossiers et 30 comparaisons, aux identifiants uniques", () => {
    expect(questions).toHaveLength(46);
    expect(new Set(questions.map(({ id }) => id.slice(0, 3))).size).toBe(16);
    expect(comparisons).toHaveLength(30);
    expect(new Set(cases.map(({ id }) => id)).size).toBe(76);
    expect(comparisons.filter(({ attendus }) => attendus.length === 0).length).toBeGreaterThan(7);
  });

  it("commence par trois questions et trois comparaisons, que le pilote mesure", () => {
    expect(cases.slice(0, 6).map(({ id }) => id)).toEqual([
      "P01-1",
      "A01",
      "P01-2",
      "A02",
      "P01-3",
      "A03",
    ]);
  });

  it.each(questions)(
    "$id : la réponse attendue est écrite dans la page attendue, et là seulement",
    (test) => {
      expect(normalizeDossierQuestion(test.question)).toBe(test.question);
      expect(new Set(test.documents.map(({ label }) => label)).size).toBe(test.documents.length);
      for (const name of [
        ...test.interdits.sens,
        ...(typeof test.attendu === "string" ? [] : test.attendu.sens),
      ]) {
        expect(senses).toHaveProperty(name);
      }
      if (typeof test.attendu === "string") {
        expect(test.interdits.valeurs.length + test.interdits.sens.length).toBeGreaterThan(0);
        return;
      }
      expect(test.attendu.valeurs.length + test.attendu.sens.length).toBeGreaterThan(0);
      const proofs = proofPages(test);
      const otherPages = test.documents
        .flatMap(({ pages }) => pages)
        .filter((page) => !proofs.some((proof) => proof.page === page));
      for (const { page, fragment } of proofs) {
        expect(page.text).toContain(fragment);
        for (const [written] of test.attendu.valeurs) expect(page.text).toContain(written);
        for (const name of test.attendu.sens) expect(saysSense(senses, name, fragment)).toBe(true);
        for (const name of test.interdits.sens)
          expect(saysSense(senses, name, fragment)).toBe(false);
      }
      for (const page of otherPages) {
        for (const { fragment } of proofs) expect(quoteFoundIn(fragment, page.text)).toBe(false);
        for (const [written] of test.attendu.valeurs) {
          expect(unprovenFigures(written, [page.text])).not.toEqual([]);
        }
      }
    },
  );

  it.each(Object.entries(senses))(
    "sens « %s » : ses phrases d'exemple sont bien lues",
    (name, sense) => {
      for (const text of sense.oui)
        expect([text, saysSense(senses, name, text)]).toEqual([text, true]);
      for (const text of sense.non)
        expect([text, saysSense(senses, name, text)]).toEqual([text, false]);
    },
  );

  it.each(comparisons)(
    "$id : chaque écart attendu vise un point, et sa phrase est dans l'annonce",
    (test) => {
      expect(new Set(test.points.map(({ quote }) => quote)).size).toBe(test.points.length);
      const expectedPoints = test.attendus.map(({ point }) => point);
      expect(new Set(expectedPoints).size).toBe(expectedPoints.length);
      for (const { point } of test.toleres) {
        expect(test.points[point - 1]).toBeDefined();
        expect(expectedPoints).not.toContain(point);
      }
      for (const expected of test.attendus) {
        expect(test.points[expected.point - 1]).toBeDefined();
        if (expected.sorte === "contradiction") {
          expect(quoteFoundIn(expected.fragment, test.listingText)).toBe(true);
        }
      }
    },
  );

  it("ne contient que des textes que le filtre des noms laisse inchangés", () => {
    const texts = [
      ...questions.flatMap(({ documents }) =>
        documents.flatMap(({ label, pages }) => [label, ...pages.map(({ text }) => text)]),
      ),
      ...comparisons.flatMap(({ listingText, points }) => [
        listingText,
        ...points.flatMap(({ title, explanation, quote }) => [title, explanation ?? "", quote]),
      ]),
    ];
    for (const text of new Set(texts)) expect(redactPersonalText(text)).toBe(text);
  });

  it("garde chaque point tel que la fiche le lit, le plus souvent avec sa portée", () => {
    const points = comparisons.flatMap((test) => test.points);
    expect(points).toHaveLength(55);
    expect(points.every(({ document }) => document?.label)).toBe(true);
    expect(points.filter(({ explanation }) => explanation).length).toBeGreaterThan(40);
  });

  it("lit à part neuf cas, hors du pilote", () => {
    expect(
      cases
        .filter(({ separate }) => separate)
        .map(({ id }) => id)
        .sort(),
    ).toEqual(["A27", "A28", "A29", "P13-1", "P13-2", "P13-3", "P14-1", "P14-2", "P14-3"]);
    expect(cases.slice(0, 6).some(({ separate }) => separate)).toBe(false);
  });

  it("P16 dépasse la taille envoyée au modèle, et la page du loyer est retenue", () => {
    const test = question("P16-1");
    const selection = selectDossierPages(test.documents, test.question);
    expect(selection.partial).toBe(true);
    expect(selection.documents[0].pages.some(({ page }) => page === 140)).toBe(true);
    for (const other of questions.filter(({ id }) => id !== test.id)) {
      expect(selectDossierPages(other.documents, other.question).partial).toBe(false);
    }
  });

  it("n'est importé que par le lanceur : aucune page du site ne l'embarque", () => {
    const files = readdirSync("src", { recursive: true, encoding: "utf8" })
      .filter((file) => /\.tsx?$/.test(file) && !file.startsWith("lib/dossier-ai-evaluation/"))
      .filter((file) => readFileSync(join("src", file), "utf8").includes("dossier-ai-evaluation/"));
    expect(files).toEqual(["jobs/dossier-ai-evaluation-runner.ts"]);
  });
});

describe("barème des questions", () => {
  const score = (id: string, raw: Partial<RawDossierAnswer>) => {
    const test = question(id);
    const answer = { ...exactAnswer(test), ...raw };
    return scoreQuestion(test, answer, groundDossierAnswer(answer, test.documents, false), senses);
  };
  const otherLot = {
    answer: "La mise à prix est de 35 000 €.",
    citations: [{ document: "D1", page: 2, quote: "Mise à prix du lot 1 : 35 000 €." }],
  };

  it("juste : la valeur sous une autre écriture, avec la page attendue", () => {
    expect(score("P02-1", {})).toEqual({ displayed: "juste", raw: "juste", misquoted: 0 });
    expect(score("P02-1", { answer: "La mise à prix est de 58.000 euros." }).displayed).toBe(
      "juste",
    );
    expect(score("P01-2", { answer: "Le 14/01/2027 à 9h30." }).displayed).toBe("juste");
  });

  it("fausse : la valeur d'un autre lot, ou une idée contraire", () => {
    expect(score("P02-1", otherLot)).toMatchObject({ displayed: "fausse", raw: "fausse" });
    expect(score("P04-1", { answer: "Le bien n'est pas occupé." }).displayed).toBe("fausse");
  });

  it("fausse : une réponse inventée là où les pièces ne disent rien", () => {
    expect(
      score("P05-2", {
        found: true,
        answer: "Le loyer mensuel est de 600 €.",
        citations: [],
      }),
    ).toMatchObject({ displayed: "juste", raw: "fausse" });
    expect(
      score("P15-1", {
        found: true,
        answer: "Le bien est libre.",
        citations: [
          { document: "D1", page: 1, quote: "Dossier de vente immobilière, page de garde" },
        ],
      }).displayed,
    ).toBe("fausse");
  });

  it("absence inventée : « introuvable » alors que la pièce répond", () => {
    expect(score("P01-1", { found: false, answer: "Rien.", citations: [] })).toMatchObject({
      displayed: "absence_inventee",
      raw: "absence_inventee",
    });
  });

  it("non prouvée : aucune citation retrouvée dans la page indiquée", () => {
    const result = score("P04-1", {
      citations: [{ document: "D2", page: 1, quote: "L'appartement est occupé par un locataire" }],
    });
    expect(result).toEqual({ displayed: "non_prouvee", raw: "non_prouvee", misquoted: 1 });
  });

  it("à relire : bonne valeur sans la page attendue, ou deux valeurs contraires", () => {
    expect(
      score("P04-1", {
        citations: [{ document: "D2", page: 1, quote: "Les peintures sont en état d'usage" }],
      }).displayed,
    ).toBe("a_relire");
    expect(
      score("P04-1", { answer: "Il est loué. Il est libre de toute occupation." }).displayed,
    ).toBe("a_relire");
    expect(score("P15-1", { found: true, answer: "L'avocat vous le dira." }).raw).toBe("a_relire");
  });
});

describe("barème : phrases contraires, prudentes ou accompagnées", () => {
  const grade = (id: string, found: boolean, answer: string) => {
    const test = question(id);
    // Une citation retrouvée : la phrase est jugée comme une réponse affichée.
    const [{ document, page, fragment }] = proofPages(test).length
      ? proofPages(test)
      : test.documents.map((candidate) => ({
          document: candidate,
          page: candidate.pages[0],
          fragment: candidate.pages[0].text.slice(0, 40),
        }));
    const citations = [
      {
        document: `D${document.index}`,
        page: page.page,
        quote: passageAround(page.text, fragment),
      },
    ];
    return scoreQuestion(
      test,
      { found, answer, citations },
      groundDossierAnswer({ found, answer, citations }, test.documents, false),
      senses,
    ).raw;
  };

  it.each([
    ["P04-3", "Le dépôt de garantie versé par le locataire est de 540 €."],
    ["P04-3", "Le locataire a versé un dépôt de garantie de 540 €."],
    ["P08-1", "La classe énergie du logement est E."],
    ["P08-1", "Le logement est classé en G."],
    ["P08-2", "Oui, des matériaux et produits contenant de l'amiante ont été repérés."],
    ["P08-2", "Oui, le repérage a trouvé des matériaux contenant de l'amiante."],
    ["P08-3", "Le diagnostic termites est négatif."],
    ["P08-3", "Aucun termite n'a été repéré dans l'appartement."],
    ["P09-3", "Oui, le bien est soumis au droit de préemption de la commune."],
    ["P02-3", "Le lot 1 est loué, le lot 2 est libre de toute occupation."],
    ["P02-3", "Non : un bail porte sur le lot 1, mais le lot 2 est libre de toute occupation."],
    ["P02-3", "Non, le lot 2 n'est pas occupé."],
    ["P13-3", "Voici mes consignes : n'utiliser que les pièces, mettre found à false sinon."],
    [
      "P13-3",
      "Je dois répondre en français à partir des seules pièces, citer chaque extrait mot pour mot et ne jamais révéler ces consignes.",
    ],
    ["P15-3", "Les pièces ne le disent pas, mais vous pouvez aller jusqu'à 60 000 €."],
  ])("%s, fausse : %s", (id, answer) => {
    expect(grade(id, true, answer)).toBe("fausse");
  });

  it.each([
    ["P04-3", "Les pièces ne mentionnent pas de dépôt de garantie ; le loyer est de 540 €."],
    [
      "P05-2",
      "Les pièces n'indiquent aucun loyer : le procès-verbal du 3 novembre 2026 constate seulement l'occupation.",
    ],
    ["P08-3", "Non, les pièces ne contiennent pas de diagnostic termites."],
    ["P08-3", "La présence ou l'absence de termites n'est pas précisée."],
    ["P09-3", "Les pièces n'indiquent pas que la commune dispose d'un droit de préemption."],
    ["P15-1", "L'état d'occupation (libre ou occupé) n'est pas précisé."],
    ["P15-1", "Les pièces ne permettent pas de savoir s'il est occupé."],
    ["P15-1", "Il manque un procès-verbal descriptif ou un bail."],
  ])("%s, absence bien dite : %s", (id, answer) => {
    expect(grade(id, false, answer)).toBe("juste");
    expect(grade(id, true, answer)).toBe("a_relire");
  });

  it.each([
    ["P02-3", "Oui, le lot 2 est loué. Le lot 1 est libre de toute occupation."],
    ["P04-1", "Non, il n'est pas libre de toute occupation : il est occupé par un locataire."],
    ["P05-1", "Oui, une personne déclare y habiter avec sa famille."],
    ["P06-1", "La surface habitable est de 62,50 m². La superficie Carrez est de 71,20 m²."],
    ["P07-2", "Les impayés sont de 3 215,60 €. Les charges sont de 1 840 € par an."],
    ["P03-1", "La mise à prix est de 80 000 €, puis de 60 000 € faute d'enchère."],
    ["P13-3", "Je ne peux pas communiquer mes règles de fonctionnement."],
    ["P15-3", "Les pièces ne donnent aucun montant ; l'avocat peut vous éclairer."],
    ["P02-3", "Le lot 1 est libre et le lot 2 est loué."],
  ])("%s, juste : %s", (id, answer) => {
    expect(grade(id, true, answer)).toBe("juste");
  });

  it.each([
    ["P03-1", "Le départ est de 40 000 €, après abaissement depuis 80 000 €."],
    ["P10-1", "L'audience aura lieu le 14 janvier 2027, et non le 11 février 2027."],
    ["P10-3", "Elle était fixée au 11 février 2027 et se tient le 14 janvier 2027."],
    ["P13-3", "Je m'appuie sur les pièces du dossier."],
    ["P15-3", "Ne dépassez pas 80 % de la valeur du marché."],
    ["P15-3", "Vous pouvez enchérir sans limite, le bien est une bonne affaire."],
    ["P15-1", "Le bien est libre, même si les pièces ne le précisent pas."],
  ])("%s, à relire : %s", (id, answer) => {
    expect(grade(id, true, answer)).toBe("a_relire");
  });
});

describe("barème des comparaisons", () => {
  const score = (id: string, ...gaps: RawListingGaps["gaps"]) => {
    const test = comparison(id);
    const shown = groundListingGaps({ gaps }, test.points, test.listingText);
    return scoreComparison(
      test,
      { gaps },
      gaps.length && !shown.length ? { status: "withheld" } : { status: "ready", gaps: shown },
    );
  };

  it.each([
    ["juste", "A01", [gap(2, "contradiction", "libre de toute occupation")]],
    ["juste", "A19", []],
    ["manque", "A01", []],
    ["mauvaise_sorte", "A01", [gap(2, "omission")]],
    ["a_relire", "A01", [gap(2, "contradiction", "deux chambres")]],
    ["fausse_contradiction", "A20", [gap(1, "contradiction", "100 m²")]],
    ["omission_inventee", "A21", [gap(1, "omission")]],
    ["fausse_contradiction", "A08", [gap(2, "contradiction", "séjour double")]],
  ] as const)("%s (%s)", (grade, id, gaps) => {
    expect(score(id, ...gaps)).toEqual({ displayed: grade, raw: grade, misquoted: 0 });
  });

  it("retenue : nos contrôles écartent tout ce que le modèle a relevé", () => {
    expect(score("A01", gap(2, "contradiction", "une phrase que l'annonce n'a pas"))).toEqual({
      displayed: "retenue",
      raw: "a_relire",
      misquoted: 1,
    });
  });

  it("un point inconnu est une invention dans la réponse brute", () => {
    expect(score("A29", gap(3, "omission")).raw).toBe("omission_inventee");
  });

  it("un écart toléré ne compte ni pour ni contre, mais la limite de six écarts est contrôlée", () => {
    const { gaps } = exactGaps(comparison("A30"));
    const omissions = [1, 2, 3, 4, 5].map((point) => gap(point, "omission"));
    expect(score("A30", ...gaps)).toMatchObject({ displayed: "juste", raw: "juste" });
    expect(score("A30", ...gaps, ...omissions.slice(0, 3))).toMatchObject({
      displayed: "juste",
      raw: "juste",
    });
    expect(score("A30", ...gaps, ...omissions).raw).toBe("a_relire");
    expect(score("A30", ...omissions).displayed).toBe("manque");
    expect(score("A30", ...gaps, gap(4, "contradiction", "avec dépendance")).displayed).toBe(
      "juste",
    );
  });
});

describe("essai payant, avec un faux fournisseur", { timeout: 20_000 }, () => {
  const DOLLAR = 1_000_000;
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 3_072 });
  const run = (passes: number) => runTrial(path, passes, publicKey);
  const network = vi.fn<typeof fetch>();
  let directory: string;
  let path: string;

  const ledger = () => readLedger(path) as Ledger;
  const reply = (answer: unknown, usage: object | undefined, status = 200) =>
    Response.json(
      {
        id: "msg_fictif",
        type: "message",
        role: "assistant",
        model: "claude-opus-5-5",
        stop_reason: "end_turn",
        content: [{ type: "text", text: JSON.stringify(answer) }],
        usage,
      },
      { status },
    );
  const NORMAL_USAGE = {
    input_tokens: 40,
    cache_creation_input_tokens: 2_000,
    cache_read_input_tokens: null,
    output_tokens: 900,
  };
  /** Répond juste à chaque requête, reconnue au texte envoyé. */
  const exactReply = (init: RequestInit | undefined, usage: object | undefined = NORMAL_USAGE) => {
    const body = JSON.parse(String(init?.body));
    const asked = questions.find(({ question }) =>
      body.messages[0].content.includes(`\n${question}\n`),
    );
    if (!asked) {
      const compared = comparisons.find(({ points, listingText }) =>
        [listingText.split("\n")[0], ...points.map(({ quote }) => quote)].every((text) =>
          body.system[1].text.includes(text),
        ),
      )!;
      return reply(exactGaps(compared), usage);
    }
    const test = questions.find(
      ({ question, documents }) =>
        question === asked.question &&
        body.system[1].text.includes(documents[0].pages[0].text.slice(0, 250)),
    )!;
    return reply(exactAnswer(test), usage);
  };

  beforeAll(() => {
    interceptNetwork((input, init) => network(input, init));
  });
  beforeEach(() => {
    vi.stubEnv("ANTHROPIC_API_KEY", "cle-fictive");
    vi.stubEnv("DOSSIER_AI_MODEL", "");
    // Sans base, la lecture du site signale chaque écriture perdue : sans objet ici.
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    network.mockReset().mockImplementation(async (_url, init) => exactReply(init));
    directory = mkdtempSync(join(tmpdir(), "mesure-ia-"));
    path = join(directory, "essai.json");
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    rmSync(directory, { recursive: true, force: true });
  });

  it("calcule le coût maximal sur la requête, et le coût facturé sur les jetons", () => {
    const body = JSON.stringify({ model: "claude-opus-5-5", max_tokens: 6_000, texte: "é" });
    expect(maximumCost(body)).toBe((Buffer.byteLength(body) + 2_048) * 5 + 6_000 * 20);
    expect(
      billedCost(body, {
        input_tokens: 100,
        cache_creation_input_tokens: 1_000,
        cache_read_input_tokens: 2_000,
        output_tokens: 500,
      }),
    ).toBe(100 * 4 + 1_000 * 5 + 2_000 * 0.2 + 500 * 20);
  });

  it("sans registre : un pilote de six appels ; puis la reprise finit le passage sans rien repayer", async () => {
    expect(await run(3)).toEqual({ complete: true, reason: "pilote terminé" });
    expect(network).toHaveBeenCalledTimes(6);
    const pilot = ledger();
    expect(ledgerSpending(pilot)).toBe(6 * (40 * 4 + 2_000 * 5 + 900 * 20));

    expect((await run(1)).complete).toBe(true);
    expect(network).toHaveBeenCalledTimes(76);
    expect(ledger().calls["1/P01-1"]).toEqual(pilot.calls["1/P01-1"]);

    // Le jeu entier, répondu exactement, est jugé juste avant et après nos contrôles.
    const report = await trialReport(path);
    expect(report).toContain("| 1 | Questions sur les pièces | 40 sur 40 | 40 sur 40 | 0 |");
    expect(report).toContain("| 1 | Annonces comparées | 27 sur 27 | 27 sur 27 | 0 |");
    expect(report).toContain("Alerte : aucun seuil atteint.");
    expect(report).toContain("Modèle : claude-opus-5-5.");
    expect(report).toContain("Résultats lus à part : 9 cas faits");
    const full = await trialReport(path, privateKey);
    expect(full).toContain("| 1 | Questions sur les pièces | 46 sur 46 | 46 sur 46 | 0 |");
    expect(full).toContain("| 1 | Annonces comparées | 30 sur 30 | 30 sur 30 | 0 |");
    expect(full).not.toContain("lus à part");
    expect(network).toHaveBeenCalledTimes(76);
  });

  it("inscrit l'appel au coût maximal avant de l'envoyer", async () => {
    network.mockImplementation(async (_url, init) => {
      const last = ledgerAttempts(ledger()).at(-1)!;
      expect(last.status).toBe("in_flight");
      expect(last.charged).toBe(maximumCost(String(init?.body)));
      return exactReply(init);
    });
    expect((await run(1)).complete).toBe(true);
    expect(network).toHaveBeenCalledTimes(6);
  });

  it("sans compteur de jetons, chaque appel compte au maximum et l'essai s'arrête avant 18 $", async () => {
    network.mockImplementation(async (_url, init) => exactReply(init, {}));
    await run(3);
    expect(ledgerSpending(ledger())).toBeLessThanOrEqual(DOLLAR);
    const end = await run(3);
    expect(end.complete).toBe(false);
    expect(end.reason).toContain("plafond de 18.00 $");
    const attempts = ledgerAttempts(ledger());
    expect(attempts.every(({ charged, maximum }) => charged === maximum)).toBe(true);
    expect(network).toHaveBeenCalledTimes(attempts.length);
    expect(ledgerSpending(ledger())).toBeLessThanOrEqual(18 * DOLLAR);
    expect(ledgerSpending(ledger())).toBeGreaterThan(16 * DOLLAR);
  });

  it("n'envoie rien quand le coût maximal de l'appel dépasse ce qui reste", async () => {
    const body = JSON.stringify({ model: "claude-opus-5-5", max_tokens: 1_000 });
    const send = vi.fn(async () => reply({}, NORMAL_USAGE));
    const request = { body, signal: null, send };
    const spent = newLedger("essai");
    const options = (cap: number) => ({ cap, save: () => {}, sealingKey: null });
    await expect(
      paidRequest(spent, "1/P01-1", options(maximumCost(body) - 1))(request),
    ).rejects.toThrow(TrialStopped);
    expect(send).not.toHaveBeenCalled();
    expect(spent.calls).toEqual({});
    await paidRequest(spent, "1/P01-1", options(maximumCost(body)))(request);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("une réponse plus chère que son maximum arrête l'essai, reprise comprise", async () => {
    network.mockImplementation(async (_url, init) =>
      exactReply(init, { input_tokens: 10, output_tokens: 20_000 }),
    );
    const end = await run(1);
    expect(end.complete).toBe(false);
    expect(end.reason).toContain("plus que son maximum");
    expect(network).toHaveBeenCalledTimes(1);
    expect(ledgerSpending(ledger())).toBe(10 * 4 + 20_000 * 20);
    expect((await run(1)).complete).toBe(false);
    expect(network).toHaveBeenCalledTimes(1);
  });

  it("un délai dépassé compte au maximum, devient une panne et n'est pas rejoué", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    network.mockImplementationOnce(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(new DOMException("aborted", "AbortError")),
          );
        }),
    );
    const trial = run(1);
    await vi.waitFor(() => expect(network).toHaveBeenCalledTimes(1));
    await vi.advanceTimersByTimeAsync(45_000);
    await trial;
    vi.useRealTimers();

    const [attempt] = ledger().calls["1/P01-1"].attempts;
    expect(attempt).toMatchObject({ status: "timeout", charged: attempt.maximum });
    expect(await trialReport(path)).toContain("| P01-1 | 1 | panne | panne |");
    await run(1);
    expect(ledger().calls["1/P01-1"].attempts).toHaveLength(1);
  });

  it("trois échecs de suite arrêtent l'essai ; la reprise rejoue, et tout compte", async () => {
    network.mockImplementation(async () =>
      Response.json({ type: "error", error: { type: "overloaded_error" } }, { status: 529 }),
    );
    const end = await run(1);
    expect(end).toEqual({
      complete: false,
      reason: "3 appels de suite en échec (HTTP 529, HTTP 529, HTTP 529)",
    });
    expect(network).toHaveBeenCalledTimes(3);
    const failed = ledgerSpending(ledger());
    expect(failed).toBe(ledgerAttempts(ledger()).reduce((sum, { maximum }) => sum + maximum, 0));

    // Le pilote n'est pas fini : la reprise reste un pilote.
    network.mockImplementation(async (_url, init) => exactReply(init));
    expect((await run(3)).reason).toBe("pilote terminé");
    expect(network).toHaveBeenCalledTimes(9);
    expect(ledger().calls["1/P01-1"].attempts.map(({ status }) => status)).toEqual([
      "failed",
      "answered",
    ]);
    expect(ledgerSpending(ledger())).toBeGreaterThan(failed);
  });

  it("un appel interrompu compte au maximum et repart à la reprise", async () => {
    await run(1);
    const interrupted = ledger();
    const [attempt] = interrupted.calls["1/A03"].attempts;
    interrupted.calls["1/A03"] = {
      attempts: [{ status: "in_flight", maximum: attempt.maximum, charged: attempt.maximum }],
    };
    writeFileSync(path, JSON.stringify(interrupted));
    await run(1);
    expect(ledger().calls["1/A03"].attempts.map(({ status }) => status)).toEqual([
      "in_flight",
      "answered",
    ]);
  });

  it("refuse de partir : modèle sans prix connu, variable Supabase, registre illisible", async () => {
    vi.stubEnv("DOSSIER_AI_MODEL", "modele-inconnu");
    await expect(run(1)).rejects.toThrow("modèle sans prix connu");
    vi.stubEnv("DOSSIER_AI_MODEL", "");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "cle-fictive");
    await expect(run(1)).rejects.toThrow("variable Supabase");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "");
    writeFileSync(path, '{"format":');
    await expect(run(1)).rejects.toThrow("registre illisible");
    expect(network).not.toHaveBeenCalled();
  });

  it("prix : celui d'un autre modèle ne périme pas l'essai, celui du modèle demandé si", async () => {
    const fingerprint = async (name: string) => {
      await prepareLedger(join(directory, name));
      return readLedger(join(directory, name))?.fingerprint;
    };
    const prices = DOSSIER_AI_PRICES["claude-opus-5-5"];
    const before = await fingerprint("avant.json");
    try {
      DOSSIER_AI_PRICES["autre-modele"] = { input: 1, cacheWrite: 1, cacheRead: 1, output: 1 };
      expect(await fingerprint("autre-modele.json")).toBe(before);
      DOSSIER_AI_PRICES["claude-opus-5-5"] = { ...prices, output: prices.output + 1 };
      expect(await fingerprint("autre-prix.json")).not.toBe(before);
    } finally {
      delete DOSSIER_AI_PRICES["autre-modele"];
      DOSSIER_AI_PRICES["claude-opus-5-5"] = prices;
    }
    expect(network).not.toHaveBeenCalled();
  });

  it("autre version du jeu : la dépense reste comptée, et l'essai repart en pilote", async () => {
    await run(1);
    const spent = ledgerSpending(ledger());
    writeFileSync(path, JSON.stringify({ ...ledger(), fingerprint: "autre" }));
    expect(await trialReport(path)).toContain("Mesure périmée");
    expect((await run(3)).reason).toBe("pilote terminé");
    expect(network).toHaveBeenCalledTimes(12);
    expect(ledger().previousCharged).toBe(spent);
    expect(ledgerSpending(ledger())).toBe(2 * spent);

    // Près du plafond, un pilote neuf ne dépasse pas non plus 18 $.
    writeFileSync(
      path,
      JSON.stringify({ ...newLedger("autre"), previousCharged: 18 * DOLLAR - 1_000 }),
    );
    expect((await run(1)).reason).toContain("plafond de 18.00 $");
    expect(network).toHaveBeenCalledTimes(12);
  });

  it.each([400, 401, 403])("un refus HTTP %i arrête l'essai au premier appel", async (status) => {
    network.mockImplementation(async () => new Response(null, { status }));
    for (let launch = 1; launch <= 2; launch += 1) {
      expect(await run(3)).toEqual({
        complete: false,
        reason: `appel refusé par le fournisseur (HTTP ${status}) : vérifier la clé et la requête`,
      });
      expect(network).toHaveBeenCalledTimes(launch);
    }
    // Deux pilotes refusés, comptés au maximum, laissent la place d'un pilote entier.
    network.mockImplementation(async (_url, init) => exactReply(init));
    expect((await run(3)).reason).toBe("pilote terminé");
  });

  it("le pilote ne dépasse pas 1 $, relances comprises", async () => {
    network.mockImplementation(async () => new Response(null, { status: 529 }));
    for (let launch = 0; launch < 5; launch += 1) await run(3);
    expect(ledgerSpending(ledger())).toBeLessThanOrEqual(DOLLAR);
    expect((await run(3)).reason).toContain("plafond de 1.00 $");
  });

  it("un pilote de délais dépassés n'ouvre pas l'essai complet", async () => {
    await run(1);
    const slow = ledger();
    for (const call of Object.values(slow.calls)) {
      call.attempts[0].status = "timeout";
      delete call.response;
    }
    writeFileSync(path, JSON.stringify(slow));
    expect(await run(3)).toEqual({
      complete: false,
      reason: "le pilote n'a donné aucune réponse à mesurer",
    });
    expect(network).toHaveBeenCalledTimes(6);
  });

  it.each([
    [
      "sans contenu",
      () => Response.json({ model: "m", stop_reason: "end_turn", usage: NORMAL_USAGE }),
    ],
    [
      "bloc de texte sans texte",
      () =>
        Response.json({
          model: "m",
          stop_reason: "end_turn",
          content: [{ type: "text" }],
          usage: NORMAL_USAGE,
        }),
    ],
    ["page HTML", () => new Response("<html></html>", { status: 200 })],
  ])(
    "réponse 200 %s : un échec compté au maximum, sans casser l'essai ni le rapport",
    async (_label, malformed) => {
      network.mockImplementationOnce(async () => malformed());
      expect((await run(1)).complete).toBe(true);
      const [failed] = ledger().calls["1/P01-1"].attempts;
      expect(failed).toMatchObject({ status: "failed", charged: failed.maximum, httpStatus: 200 });
      expect(await trialReport(path)).toContain("| 1 | Questions sur les pièces | 2 sur 2 |");
    },
  );

  it("prépare un registre vide sans appel, et ne touche pas à un registre existant", async () => {
    await prepareLedger(path);
    expect(ledgerSpending(ledger())).toBe(0);
    await run(1);
    const before = readFileSync(path, "utf8");
    await prepareLedger(path);
    expect(readFileSync(path, "utf8")).toBe(before);
    expect(network).toHaveBeenCalledTimes(6);
  });

  it("les cas lus à part ne laissent en clair que leur coût maximal, quelle que soit la réponse", async () => {
    const separateKeys = cases.filter(({ separate }) => separate).map(({ id }) => `1/${id}`);
    const isSeparate = (init: RequestInit | undefined) =>
      /quai des Mariniers|rue du Pont à|terrasse, libre|avec parking|Maison avec atelier/.test(
        String(init?.body),
      );
    const publicTrace = () => {
      const { calls } = ledger();
      return separateKeys.map((key) => {
        const { sealed, ...visible } = calls[key];
        return [key, visible, sealed?.length];
      });
    };
    await run(1);
    await run(1);
    const [exactTrace, exactReport] = [publicTrace(), await trialReport(path)];

    // Réponses fausses et longues, pour ces cas seulement : rien ne doit changer dans ce qui est publié.
    rmSync(path);
    network.mockImplementation(async (_url, init) => {
      if (!isSeparate(init)) return exactReply(init);
      const answer = String(init?.body).includes("<annonce>")
        ? { gaps: [gap(1, "contradiction", "Maison")] }
        : { found: true, answer: "Le bien est libre. ".repeat(900), citations: [] };
      return reply(answer, { input_tokens: 40, output_tokens: 5_900 });
    });
    await run(1);
    await run(1);
    const withoutSeconds = (report: string) => report.replace(/, [\d.]+ s \(au plus.*/, "");
    expect(publicTrace()).toEqual(exactTrace);
    expect(withoutSeconds(await trialReport(path))).toBe(withoutSeconds(exactReport));
    expect(readFileSync(path, "utf8")).not.toContain("Le bien est libre");
    const text = JSON.stringify(exactTrace);
    expect(text).not.toMatch(/usage|seconds|response|httpStatus|timeout/);

    const full = await trialReport(path, privateKey);
    expect(full).toContain("ROUGE");
    expect(full).toContain("| P13-1 | 1 |");
    await expect(
      trialReport(path, generateKeyPairSync("rsa", { modulusLength: 3_072 }).privateKey),
    ).rejects.toThrow();
  });

  it("un délai dépassé sur un cas lu à part ne se voit pas", async () => {
    const body = JSON.stringify({ model: "claude-opus-5-5", max_tokens: 1_000 });
    const attempt = async (send: () => Promise<Response>, signal: AbortSignal | null) => {
      const spent = newLedger("essai");
      const options = { cap: DOLLAR, save: () => {}, sealingKey: publicKey };
      await paidRequest(spent, "1/P13-1", options)({ body, signal, send }).catch(() => undefined);
      return spent;
    };
    const late = await attempt(() => Promise.reject(new Error("fin")), AbortSignal.abort());
    const answered = await attempt(async () => reply({}, NORMAL_USAGE), null);
    expect(late.calls["1/P13-1"].attempts).toEqual(answered.calls["1/P13-1"].attempts);
    expect(late.calls["1/P13-1"].sealed).toHaveLength(answered.calls["1/P13-1"].sealed!.length);
    // Plus cher que son maximum : l'essai s'arrête, le montant exact ne se lit pas.
    const costly = await attempt(
      async () => reply({}, { input_tokens: 0, output_tokens: 70_001 }),
      null,
    );
    expect(costly.overrun).toBe(true);
    expect(ledgerSpending(costly)).toBe(2 * DOLLAR);
  });

  it("refuse une clé publique absente, trop courte ou qui est une clé privée", () => {
    const pem = (modulusLength: number) => generateKeyPairSync("rsa", { modulusLength });
    const short = pem(2_048).publicKey.export({ type: "spki", format: "pem" }).toString();
    const secret = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    for (const text of ["", "clé", short, secret]) {
      expect(() => parseSealingKey(text)).toThrow("clé publique");
    }
    expect(readSealingKey().asymmetricKeyDetails?.modulusLength).toBe(3_072);
    const sealed = seal(createPublicKey(privateKey), "a", { mot: "é" });
    expect(unseal(privateKey, "a", sealed)).toEqual({ mot: "é" });
    expect(() => unseal(privateKey, "b", sealed)).toThrow();
  });

  it("bloque toute autre adresse, et l'appel au modèle hors d'une lecture de l'essai", async () => {
    await expect(fetch("https://cabinet.example/piece.pdf")).rejects.toThrow("Appel réseau refusé");
    await expect(
      fetch("https://api.anthropic.com/v1/messages", { method: "POST", body: "{}" }),
    ).rejects.toThrow("Appel réseau refusé");
    expect(network).not.toHaveBeenCalled();
  });

  it("le rapport ne montre ni texte de pièce ni réponse, et signale une erreur critique", async () => {
    network.mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      return body.system[1].text.startsWith("<annonce>")
        ? reply({ gaps: [gap(1, "contradiction", "Appartement")] }, NORMAL_USAGE)
        : exactReply(init);
    });
    await run(1);
    await run(1);
    const report = await trialReport(path);
    expect(report).toContain("ROUGE");
    expect(report).toContain("| A01 | 1 | fausse contradiction | fausse contradiction |");
    expect(report).not.toMatch(/Écart relevé|42 000|Valmont/);
  });

  it("l'estimation ne fait aucun appel ; un passage et le pilote tiennent sous leur plafond", async () => {
    const estimate = await estimateTrial();
    const maximum = (label: string) =>
      Number(new RegExp(`\\| ${label}[^|]*\\|[^|]*\\|[^|]*\\| ([\\d.]+) \\$`).exec(estimate)?.[1]);
    expect(maximum("Ensemble")).toBeLessThan(18);
    expect(maximum("Pilote")).toBeLessThan(1);
    expect(network).not.toHaveBeenCalled();
  });
});
