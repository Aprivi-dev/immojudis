import { readFileSync } from "node:fs";
import path from "node:path";
import { inflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { DEPARTMENTS } from "./department-pages";
import { OBSERVATORY_DATA_PATH } from "./observatory";
import { departmentAdjudications } from "./observatory-departments";

/** Fichiers du lot, lus dans leurs en-têtes : nom → contenu. */
function readZip(zip: Buffer): Map<string, string> {
  const files = new Map<string, string>();
  for (let at = 0; zip.readUInt32LE(at) === 0x04034b50; ) {
    const nameAt = at + 30;
    const dataAt = nameAt + zip.readUInt16LE(at + 26) + zip.readUInt16LE(at + 28);
    const end = dataAt + zip.readUInt32LE(at + 18);
    const name = zip.toString("utf8", nameAt, nameAt + zip.readUInt16LE(at + 26));
    files.set(name, inflateRawSync(zip.subarray(dataAt, end)).toString("utf8"));
    at = end;
  }
  return files;
}

describe("lot de données de l'observatoire", () => {
  const files = readZip(readFileSync(path.join(process.cwd(), "public", OBSERVATORY_DATA_PATH)));

  it("écrit les départements comme leur code officiel (« 02 », « 2A », « 971 »)", () => {
    const series = [...files].filter(([name]) => name.includes("departement"));
    expect(series).toHaveLength(2);
    for (const [, csv] of series) {
      const codes = csv
        .trim()
        .split(/\r?\n/)
        .slice(1)
        .map((line) => line.split(",")[0]);
      expect(codes.filter((code) => !/^(\d{2}|2[AB]|97\d)$/.test(code))).toEqual([]);
    }
  });

  it("donne aux pages de département les mêmes nombres que le fichier publié", () => {
    const csv = files.get("adjudications_departement_annee_2014_2024.csv")!;
    const [header, ...rows] = csv
      .trim()
      .split(/\r?\n/)
      .map((line) => line.split(","));
    const years = header.slice(1).map(Number);
    const published = new Map(
      rows.map(([code, ...counts]) => [
        code,
        years.map((year, index) => ({ year, count: Number(counts[index]) })),
      ]),
    );
    expect(published.size).toBe(97);
    for (const { code } of DEPARTMENTS) {
      expect(departmentAdjudications(code), code).toEqual(published.get(code) ?? null);
    }
  });

  it("ne contient aucun chemin absolu dans ses scripts", () => {
    const scripts = [...files].filter(([name]) => name.endsWith(".py"));
    expect(scripts).toHaveLength(7);
    for (const [name, script] of scripts) expect(script, name).not.toMatch(/["']\/\w/);
  });

  it("n'annonce que des fichiers présents", () => {
    expect(files.get("LISEZMOI.txt")).toContain("Le PDF de l'étude se télécharge sur la page");
    expect([...files.keys()].some((name) => name.endsWith(".pdf"))).toBe(false);
  });
});
