import { describe, expect, it } from "vitest";
import {
  decodeHtmlEntities,
  modelTextRejection,
  unprovenFigures,
  unsupportedRiskTerms,
} from "./model-text-checks";

describe("decodeHtmlEntities", () => {
  it("decodes the usual entities once, and leaves the unknown ones as written", () => {
    expect(decodeHtmlEntities("l&#39;acte&nbsp;: A &amp; B &lt;C&gt; &eacute;t&eacute;")).toBe(
      "l'acte\u00a0: A & B <C> été",
    );
    expect(decodeHtmlEntities("&#x2019; &#8239;€")).toBe("’ \u202f€");
    expect(decodeHtmlEntities("&amp;nbsp;")).toBe("&nbsp;");
    expect(decodeHtmlEntities("&inconnue; &#0; &#xD800;")).toBe("&inconnue; &#0; &#xD800;");
    expect(decodeHtmlEntities("sans entité")).toBe("sans entité");
  });
});

describe("unprovenFigures", () => {
  const quote = "un loyer mensuel de 650,00 euros, surface Carrez 48,10 m2, bail du 1er juin 2021";

  it("accepts the same figure written another way", () => {
    expect(unprovenFigures("Loyer de 650 €, 48,1 m², bail du 01/06/2021.", [quote])).toEqual([]);
    expect(unprovenFigures("Mise à prix 50000 EUR.", ["mise à prix : 50.000 €"])).toEqual([]);
    expect(unprovenFigures("Mise à prix 50 000 €.", ["mise à prix : 50\u202f000 euros"])).toEqual(
      [],
    );
    expect(unprovenFigures("Une hausse de 5 %.", ["une hausse de 5 pour cent"])).toEqual([]);
    expect(unprovenFigures("En 2021.", [quote])).toEqual([]);
  });

  it("never takes a figure for another one", () => {
    expect(unprovenFigures("Loyer de 655 €.", [quote])).toEqual(["655"]);
    expect(unprovenFigures("Charges de 200 €.", ["charges de 1 200 €"])).toEqual(["200"]);
    expect(unprovenFigures("Loyer de 650,5 €.", [quote])).toEqual(["650,5"]);
    expect(unprovenFigures("48,10 €.", ["surface de 48,10 m²"])).toEqual(["48,10"]);
    expect(unprovenFigures("Bail du 01/07/2021.", [quote])).toEqual(["01/07/2021"]);
    expect(unprovenFigures("Le 31/02/2021.", ["le 31/02/2021"])).toEqual(["31/02/2021"]);
  });

  it("finds nothing to prove in a text without figures", () => {
    expect(unprovenFigures("Le bien est loué.", [])).toEqual([]);
  });
});

describe("modelTextRejection", () => {
  it("lets a plain statement through", () => {
    expect(modelTextRejection("Le bail se poursuivrait avec l’acquéreur.")).toBeNull();
    expect(modelTextRejection("Le dépôt de garantie est de 650 €.")).toBeNull();
    expect(modelTextRejection("Seul un avocat peut vous conseiller sur ce bail.")).toBeNull();
  });

  it("refuses contacts, links, tags and entities", () => {
    expect(modelTextRejection("Voir https://exemple.fr/vente")).toBe("contact");
    expect(modelTextRejection("Voir le site notaires.fr")).toBe("contact");
    expect(modelTextRejection("Écrire à etude@exemple.fr")).toBe("contact");
    expect(modelTextRejection("Appeler le 06 12 34 56 78")).toBe("contact");
    expect(modelTextRejection("Bail <b>en cours</b>")).toBe("markup");
    expect(modelTextRejection("Bail&nbsp;en cours")).toBe("markup");
  });

  it("refuses the words the site does not use, and what to do with the sale", () => {
    expect(modelTextRejection("Notre conseil : relire le bail.")).toBe("wording");
    expect(modelTextRejection("Il est recommandé de visiter.")).toBe("wording");
    expect(modelTextRejection("Loyer garanti par le bail.")).toBe("wording");
    expect(modelTextRejection("Une décote est probable.")).toBe("wording");
    expect(modelTextRejection("Une bonne affaire malgré le bail.")).toBe("wording");
    expect(modelTextRejection("Mieux vaut ne pas enchérir au-delà.")).toBe("advice");
    expect(modelTextRejection("Le prix à offrir doit en tenir compte.")).toBe("advice");
    expect(modelTextRejection("Contactez l’avocat poursuivant.")).toBe("advice");
    expect(modelTextRejection("Un bien exceptionnel.")).toBe("promotional");
  });

  it("tolerates « exceptionnel » where the document writes it after the same word", () => {
    expect(
      modelTextRejection("Un appel de fonds exceptionnel est voté.", [
        "l'assemblée a voté un appel de fonds exceptionnel de 12 000 €",
      ]),
    ).toBeNull();
  });
});

describe("unsupportedRiskTerms", () => {
  it("lists the risk words that the evidence does not write", () => {
    expect(unsupportedRiskTerms("Amiante et expulsion", ["présence d'amiante"])).toEqual([
      "expulsion",
    ]);
    expect(
      unsupportedRiskTerms("Occupé par un squatteur", ["occupant sans droit ni titre"]),
    ).toEqual([]);
  });
});
