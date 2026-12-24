import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { COVERAGE_PAGE } from "@/lib/page-content";

/**
 * Les rythmes annoncés par la page « Couverture et fraîcheur des données » sont ceux du pipeline :
 * un changement d'une constante ci-dessous fait échouer ce test tant que le texte de
 * `src/content/pages/couverture-et-fraicheur.json` ne le reprend pas.
 */
const PIPELINE = join(process.cwd(), "services/data-pipeline/src");

function pipelineConstant(file: string, pattern: RegExp): number {
  const source = readFileSync(join(PIPELINE, file), "utf8");
  const value = pattern.exec(source)?.[1];
  if (value === undefined) throw new Error(`${pattern} introuvable dans ${file}`);
  return Number(value);
}

const INVENTORY_HOURS = pipelineConstant(
  "autonomous_runner.py",
  /^INVENTORY_CADENCE = timedelta\(hours=(\d+)\)$/m,
);
const DETAIL_REREAD_HOURS = pipelineConstant("freshness.py", /^DETAIL_REREAD_HOURS = (\d+)$/m);
const NEAR_SALE_REREAD_HOURS = pipelineConstant(
  "freshness.py",
  /^NEAR_SALE_REREAD_HOURS = (\d+)$/m,
);
const NEAR_SALE_HORIZON_DAYS = pipelineConstant(
  "freshness.py",
  /^NEAR_SALE_HORIZON = timedelta\(days=(\d+)\)$/m,
);
/** Validité d'une vérification HTTP des pièces : passé ce délai, la pièce est à revérifier. */
const DOCUMENT_REVALIDATION_HOURS = pipelineConstant(
  "robots_refusals.py",
  /^HTTP_CHECK_HOURS = (\d+)$/m,
);

const DAYS_IN_WORDS: Record<number, string> = { 7: "sept" };

const frequency = COVERAGE_PAGE.sections?.find((section) => section.id === "frequence");
const bullets = frequency?.bullets ?? [];

function bullet(start: string): string {
  const found = bullets.find((text) => text.startsWith(start));
  if (!found) throw new Error(`puce « ${start}… » absente de la section « frequence »`);
  return found;
}

describe("page Couverture : rythmes du pipeline", () => {
  it("annonce la cadence de l'inventaire des sources", () => {
    expect(bullet("Recherche de nouvelles annonces")).toContain(
      `toutes les ${INVENTORY_HOURS} heures`,
    );
  });

  it("annonce les fenêtres de relecture d'une annonce connue et l'horizon des ventes proches", () => {
    const reread = bullet("Relecture d’une annonce déjà connue");
    expect(reread).toContain(`plus de ${DETAIL_REREAD_HOURS} heures`);
    expect(reread).toContain(`plus de ${NEAR_SALE_REREAD_HOURS} heures`);
    expect(DAYS_IN_WORDS[NEAR_SALE_HORIZON_DAYS], "horizon en toutes lettres").toBeDefined();
    expect(reread).toContain(`dans les ${DAYS_IN_WORDS[NEAR_SALE_HORIZON_DAYS]} jours`);
  });

  it("annonce le délai minimal entre deux vérifications d'une pièce", () => {
    // Le délai appliqué par la file est bien cette constante, pas une autre valeur écrite à côté.
    expect(readFileSync(join(PIPELINE, "pdf_progress.py"), "utf8")).toMatch(
      /^HTTP_REVALIDATION_WINDOW = timedelta\(hours=HTTP_CHECK_HOURS\)$/m,
    );
    expect(bullet("Pièces jointes")).toContain(`${DOCUMENT_REVALIDATION_HOURS} heures`);
  });
});
