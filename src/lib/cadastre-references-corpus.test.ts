import { describe, expect, it } from "vitest";
import { listingCadastralReferences } from "@/lib/cadastre-analysis";

/** Phrases d'annonces et la liste exacte des parcelles du bien ; vide : aucune n'est sûre. */
const CORPUS: [text: string, references: string[]][] = [
  ["Maison cadastrée section AB n° 12.", ["AB 12"]],
  ["Maison mitoyenne cadastrée section AB n° 12.", ["AB 12"]],
  ["Ancien corps de ferme cadastré section AB n° 12.", ["AB 12"]],
  ["Parcelle cadastrée n° 12 de la section AB", ["AB 12"]],
  ["Parcelles cadastrées n° 12", []],
  ["Parcelles cadastrées section ZD n° 323 et 328, lieudit Le Bourg", ["ZD 323", "ZD 328"]],
  ["Cadastrée section AB n° 12 et 13 lieudit Le Bourg", ["AB 12", "AB 13"]],
  ["Maison cadastrée section AB n° 12, 10 lieudit Le Bourg", ["AB 12"]],
  ["Maison cadastrée section AB n° 12 et 2 (deux) garages", ["AB 12"]],
  ["Maison cadastrée section AB n° 12, 120 (cent vingt) mètres carrés", ["AB 12"]],
  ["Maison cadastrée section AB n° 12 - 75 (Paris)", ["AB 12"]],
  ["1) Maison cadastrée AB 12 ; 2) Terrain cadastré AC 5", ["AB 12", "AC 5"]],
  ["Maison (cadastrée section AB n° 12 et 13) avec jardin", ["AB 12", "AB 13"]],
  ["Maison (cadastrée section AB n° 12 et 13).", ["AB 12", "AB 13"]],
  ["Désignation : cadastrée section AB n° 12 - 3. Occupation : libre", ["AB 12"]],
  ["Maison cadastrée section AB n° 12 et le n° 13", ["AB 12", "AB 13"]],
  ["Maison cadastrée section AB n° 12 et du n° 13", ["AB 12", "AB 13"]],
  ["Maison cadastrée section AB n° 12, au n° 13 rue Foch", ["AB 12"]],
  ["Cadastré section AB n° 12 (anciennement cadastré section A n° 345)", ["AB 12"]],
  ["Maison mitoyenne de la parcelle AB 15, cadastrée section AB n° 12", ["AB 12"]],
  [
    "Servitude sur la parcelle voisine, section AB n° 15. Maison cadastrée section AC n° 3.",
    ["AC 3"],
  ],
  ["Passage sur la parcelle voisine, cadastrée section AB n° 15", []],
  ["Terrain issu de la division de la parcelle AB n° 5", []],
  ["Terrain jouxtant la parcelle AB n° 5", []],
  ["Servitude de passage sur la parcelle cadastrée section AB n° 15", []],
  ["Tribunal judiciaire, section B n° 2024/123", []],
  ["Tribunal judiciaire de Bordeaux, section B n° 2", []],
  ["Vente au tribunal judiciaire d'une maison cadastrée section AB n° 12", ["AB 12"]],
  ["Cadastré AB 12 pour 5a 20ca, AB 13 pour 3a", ["AB 12", "AB 13"]],
  ["Cadastré section AB n° 12 (520 m²) et n° 13 (300 m²)", ["AB 12", "AB 13"]],
  ["Cadastré section AB n° 12 pour 5 a 20 ca et section AC n° 7 pour 3 a", ["AB 12", "AC 7"]],
  ["Cadastré section AB n° 12 d'une contenance de 520 m², 10 rue Foch", ["AB 12"]],
  ["Cadastré section AB n° 12, 1 520 m², mise à prix 45 000 €", ["AB 12"]],
  ["Maison, 10 rue Foch, cadastrée section AB n° 12 et 13, 10 rue Foch", ["AB 12", "AB 13"]],
  ["Sections AM n°346 et AN n°12, le tout pour 10 a", ["AM 346", "AN 12"]],
  [
    "Cadastre : Section N° Lieudit Surface AB 12 Le Bourg 00 ha 05 a 20 ca AB 13 Le Pré 00 ha 01 a 10 ca",
    ["AB 12", "AB 13"],
  ],
  ["Maison sur une parcelle de 450 m², plan cadastral disponible", []],
  ["Immeubles cadastrés 12 rue Foch", []],
];

describe("références lues dans des annonces", () => {
  it.each(CORPUS)("« %s »", (source_description, expected) => {
    const references = listingCadastralReferences({
      title: null,
      source_description,
      surface_evidence: null,
      source_blocks: null,
      source_blocks_by_source: null,
    });
    expect(references.map(({ section, number }) => `${section} ${number}`).sort()).toEqual(
      expected,
    );
  });
});
