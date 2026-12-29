import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  OBSERVATORY_DATA_PATH,
  OBSERVATORY_EDITION,
  OBSERVATORY_PDF_PATH,
  OBSERVATORY_PREVIOUS_EDITION,
  observatoryChartPath,
} from "@/lib/observatory";
import {
  EDITION_FINGERPRINT_PATH,
  editionFingerprint,
  observatoryChartFiles,
  observatoryDataArchive,
} from "./observatory-files";

const publicFile = (path: string) => join(process.cwd(), "public", path);
const REMAKE = "Fichiers périmés : relancer « npm run observatoire:fichiers ».";

/** Fichiers d'une archive sans compression : nom → contenu. */
function readZip(zip: Buffer): Map<string, string> {
  const files = new Map<string, string>();
  for (let at = 0; zip.readUInt32LE(at) === 0x04034b50; ) {
    const dataAt = at + 30 + zip.readUInt16LE(at + 26);
    const end = dataAt + zip.readUInt32LE(at + 18);
    files.set(zip.toString("utf8", at + 30, dataAt), zip.toString("utf8", dataAt, end));
    at = end;
  }
  return files;
}

describe("fichiers à télécharger de l'observatoire", () => {
  it("le PDF et les images viennent du texte, des données et du style actuels", () => {
    const recorded = readFileSync(join(process.cwd(), EDITION_FINGERPRINT_PATH), "utf8").trim();
    expect(recorded, REMAKE).toBe(editionFingerprint());
    expect(existsSync(publicFile(OBSERVATORY_PDF_PATH))).toBe(true);
  });

  it("chaque graphique a son SVG à jour et un PNG d'au moins 1 600 px de large", () => {
    for (const [id, svg] of observatoryChartFiles()) {
      expect(
        readFileSync(publicFile(observatoryChartPath(id, "svg")), "utf8") === svg,
        REMAKE,
      ).toBe(true);
      expect(svg).toMatch(/Source\s: /);
      expect(svg).toContain("immojudis.com/observatoire-encheres-immobilieres");
      const png = readFileSync(publicFile(observatoryChartPath(id, "png")));
      expect(png.readUInt32BE(16)).toBeGreaterThanOrEqual(1600);
    }
  });

  it("le ZIP est celui que donnent les fichiers du dépôt", () => {
    const committed = readFileSync(publicFile(OBSERVATORY_DATA_PATH));
    expect(committed.equals(observatoryDataArchive()), REMAKE).toBe(true);
  });

  it("le ZIP contient les résultats, le programme, le LISEZ-MOI et les versions, sans chemin local", () => {
    const files = readZip(observatoryDataArchive());
    expect([...files.keys()]).toEqual(
      expect.arrayContaining([
        "LISEZ-MOI.txt",
        "VERSIONS.md",
        "observatoire.py",
        "resultats.json",
        "second_calcul.csv",
        "second_calcul_departements.csv",
        "volumes_annee.csv",
      ]),
    );
    const readme = files.get("LISEZ-MOI.txt");
    expect(readme).toContain(OBSERVATORY_EDITION.author.name);
    for (const name of ["second_calcul", "second_calcul_departements"]) {
      expect(readme).toMatch(new RegExp(`^${name} {2,}\\S`, "m"));
    }
    for (const [name, content] of files) expect(content, name).not.toMatch(/\/(tmp|home|root)\//);
    expect(files.get("VERSIONS.md")).not.toMatch(/\{\{|\[\[/);
  });

  it("n'y publie ni évolution départementale sous le seuil, ni prix de revente rapporté au prix adjugé", () => {
    const files = readZip(observatoryDataArchive());
    const rows = files
      .get("evolution_departement.csv")!
      .trim()
      .split(/\r?\n/)
      .slice(1)
      .map((line) => line.split(","));
    expect(rows.filter(([, , , , change]) => change)).toHaveLength(20);
    expect(
      rows.filter(([, , , , change, , , reason]) => Boolean(change) === Boolean(reason)),
    ).toEqual([]);
    for (const name of ["resultats.json", "reventes.csv"]) {
      expect(files.get(name), name).not.toMatch(/rapport_prix|prix_revente|revente_sur/);
    }
    for (const name of ["types_annee", "profil_logements_annee", "volumes_departement_annee"]) {
      expect(files.get(`${name}.csv`)).not.toMatch(/(^|,)2025(,|$)/m);
    }
  });

  it("l'édition précédente reste à son adresse", () => {
    const { pdfPath, dataPath } = OBSERVATORY_PREVIOUS_EDITION;
    for (const path of [pdfPath, dataPath]) expect(existsSync(publicFile(path)), path).toBe(true);
  });
});
