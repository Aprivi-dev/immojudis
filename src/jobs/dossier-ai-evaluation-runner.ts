/**
 * Essai des deux lectures par IA de la fiche sur le jeu fictif, lancé à la main depuis GitHub Actions
 * (`.github/workflows/dossier-ai-evaluation-trial.yml`). Construit par `npm run dossier-ai-evaluation:build`.
 *
 *   node .dossier-ai-evaluation-runner/runner.cjs --estimate-only [--output essai.json]
 *   node .dossier-ai-evaluation-runner/runner.cjs --report-only --output essai.json [--private-key cle.pem]
 *   node .dossier-ai-evaluation-runner/runner.cjs --output essai.json [--passes 1|2|3]     (PAYANT)
 *
 * Les deux premières formes ne font aucun appel et n'ont pas besoin de clé du modèle. L'estimation prépare le
 * registre de l'essai s'il n'existe pas. `--private-key` ajoute au rapport les résultats lus à part : sur un
 * poste personnel seulement.
 */
import { createPrivateKey } from "node:crypto";
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { interceptNetwork } from "@/lib/dossier-ai-evaluation/recorder";
import { readSealingKey } from "@/lib/dossier-ai-evaluation/sealing";
import {
  estimateTrial,
  MAX_PASSES,
  prepareLedger,
  runTrial,
  trialReport,
} from "@/lib/dossier-ai-evaluation/trial";

const print = (text: string) => process.stdout.write(`${text}\n`);

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: {
      "estimate-only": { type: "boolean", default: false },
      "report-only": { type: "boolean", default: false },
      output: { type: "string" },
      "private-key": { type: "string" },
      passes: { type: "string", default: String(MAX_PASSES) },
    },
  });
  const passes = Number(values.passes);
  if (!Number.isInteger(passes) || passes < 1 || passes > MAX_PASSES) {
    throw new Error(`--passes : un nombre entier de 1 à ${MAX_PASSES}.`);
  }
  const offline = values["estimate-only"] || values["report-only"];
  if (offline) process.env.ANTHROPIC_API_KEY = "sans-appel";
  else if (!process.env.ANTHROPIC_API_KEY?.trim()) {
    throw new Error("Essai refusé : ANTHROPIC_API_KEY est absente.");
  }

  interceptNetwork();
  // Sans base, chaque lecture du site signale au journal qu'elle n'a pas pu écrire : attendu ici.
  console.warn = console.error = () => {};

  const privateKeyPath = values["private-key"];
  if (privateKeyPath && !values["report-only"]) {
    throw new Error("--private-key ne sert qu'avec --report-only.");
  }
  if (privateKeyPath && process.env.GITHUB_ACTIONS) {
    throw new Error("--private-key : jamais dans GitHub Actions, dont le journal est public.");
  }

  if (values["estimate-only"]) {
    readSealingKey();
    if (values.output) await prepareLedger(values.output);
    print(await estimateTrial());
    return 0;
  }
  if (!values.output) throw new Error("--output : chemin du fichier de l'essai.");
  let complete = true;
  if (!offline) {
    const end = await runTrial(values.output, passes, readSealingKey());
    print(`Fin de l'essai : ${end.reason}.\n`);
    complete = end.complete;
  }
  const privateKey = privateKeyPath
    ? createPrivateKey(readFileSync(privateKeyPath, "utf8"))
    : undefined;
  print(await trialReport(values.output, privateKey));
  return complete ? 0 : 2;
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : "Erreur inconnue"}\n`);
    process.exitCode = 1;
  },
);
