import { describe, expect, it } from "vitest";
import { lawyerFirmDomain } from "@/lib/information-agent/firm-domain";
import { recipientOppositionKeys } from "@/lib/information-agent/opposition-keys";

const place = { bar: "Bordeaux", city: "Mérignac" };
const domainOf = (name: string | null, email: string, role: string | null = "lawyer") =>
  lawyerFirmDomain({ role, name, place, email });

describe("domaine propre au nom du cabinet", () => {
  it.each([
    ["SELARL Dupont", "contact@dupont-avocats.fr"],
    ["SCP DUPONT & Associés", "marie.durand@cabinet-dupont.com"],
    ["Maître Dupont", "jean@dupont.fr"],
    ["Cabinet Dupont", "contact@dupontavocats.fr"],
    ["AARPI Dupont Avocats", "contact@cabinetdupont.fr"],
    ["Me Géraud", "contact@geraud-durand.co.uk"],
    ["Me Martin", "contact@martin-avocats.fr"],
    ["Me Denis", "contact@denis-avocats.fr"],
    ["Me Roche", "contact@roche-avocats.fr"],
    ["Me Pierre", "contact@pierre-avocats.fr"],
    ["Me Étienne", "contact@etienne-avocats.fr"],
    ["Me Barthélemy", "contact@barthelemy-avocats.fr"],
  ])("%s, %s : identifié", (name, email) => {
    expect(domainOf(name, email)).toBe(email.split("@")[1]);
  });

  it.each([
    ["mot contenu dans un autre", "Me Martin", "contact@martinez-avocats.fr"],
    ["mot accolé à un mot inconnu", "Me Dupont", "contact@dupontimmo.fr"],
    ["mot d'un sous-domaine", "Me Dupont", "contact@dupont.hebergeur-fictif.fr"],
    ["sous-domaine du cabinet", "Me Dupont", "contact@mail.dupont-avocats.fr"],
    ["autre nom", "Me Dupont", "contact@durand-avocats.fr"],
    ["mot seulement dans la partie locale", "Me Dupont", "dupont@cabinet-fictif.fr"],
    ["messagerie grand public", "Me Orange", "contact@orange.fr"],
    ["messagerie de profession", "Me Dupont", "dupont@dupont.avocat.fr"],
    ["domaine du notariat", "Me Dupont", "dupont@dupont.notaires.fr"],
    ["opérateur de ventes", "Me Agorastore", "contact@agorastore.fr"],
    ["Ordre", "Me Dupont", "contact@ordre-dupont.fr"],
    ["barreau", "Me Dupont", "contact@barreau-dupont.fr"],
    ["ville du barreau", "Cabinet Bordeaux", "contact@bordeaux-avocats.fr"],
    ["ville de la vente", "Cabinet Mérignac", "contact@merignac-avocats.fr"],
    ["ville d'un autre barreau", "Cabinet Lyon", "contact@lyon-avocats.fr"],
    ["autre nom d'un barreau", "Cabinet Vichy", "contact@vichy-avocats.fr"],
    ["région", "Cabinet Provence", "contact@provence-avocats.fr"],
    ["ancienne région", "Cabinet Alsace", "contact@alsace-avocats.fr"],
    ["département", "Cabinet Vendée", "contact@vendee-avocats.fr"],
    ["source", "Licitor", "contact@licitor.fr"],
    ["source", "Me Avoventes", "contact@avoventes.fr"],
    ["source", "Vench", "contact@vench.fr"],
    ["mot générique", "Cabinet Juridique", "contact@juridique-avocats.fr"],
    ["nom trop court", "Me Roy", "contact@roy-avocats.fr"],
    ["nom de deux mots", "Me Jean Dupont", "contact@dupont-avocats.fr"],
    ["aucun nom", null, "contact@dupont-avocats.fr"],
    ["forme d'exercice seule", "SELARL", "contact@selarl.fr"],
  ])("%s : jamais", (_label, name, email) => {
    expect(domainOf(name, email)).toBeNull();
  });

  it.each([
    "notaire",
    "notaires",
    "huissier",
    "commissaire",
    "immobilier",
    "immo",
    "mairie",
    "syndic",
    "agence",
    "expert",
    "geometre",
  ])("autre métier dans le domaine, %s : jamais", (profession) => {
    expect(domainOf("Me Martin", `contact@martin-${profession}.fr`)).toBeNull();
    expect(domainOf("Me Martin", `contact@${profession}-martin.fr`)).toBeNull();
  });

  it.each(["notary", "commissaire_de_justice", "organizer", "manager"])(
    "rôle établi %s : jamais",
    (role) => {
      expect(domainOf("Me Dupont", "contact@dupont-avocats.fr", role)).toBeNull();
    },
  );

  it.each(["source_contact", null])("rôle non établi (%s) : mêmes règles que l'avocat", (role) => {
    expect(domainOf("SELARL Dupont", "jean@dupont-avocats.fr", role)).toBe("dupont-avocats.fr");
    for (const email of [
      "dupont@gmail.com",
      "dupont@dupont.avocat.fr",
      "dupont@dupont.notaires.fr",
      "contact@barreau-dupont.fr",
      "contact@dupont-immobilier.fr",
    ]) {
      expect(domainOf("SELARL Dupont", email, role)).toBeNull();
    }
  });
});

describe("clé du domaine portée par un avocat connu par un seul mot", () => {
  const keysOf = (name: string, email: string) =>
    recipientOppositionKeys({ role: "lawyer", name, place, email });

  it("adresse nominative : porte la clé du domaine, que toute autre adresse du domaine contrôle", () => {
    const opposed = keysOf("SELARL Dupont", "marie@dupont-avocats.fr");
    expect(opposed).toMatchObject({
      identityKeys: ["structure|domain|dupont-avocats.fr"],
      firmDomain: "dupont-avocats.fr",
    });
    for (const [name, email] of [
      ["SELARL Dupont", "contact@dupont-avocats.fr"],
      ["Maître Paul Durand", "paul.durand@dupont-avocats.fr"],
    ]) {
      expect(keysOf(name, email).checkKeys).toContain(opposed.identityKeys[0]);
    }
  });

  it("personne nommée en entier : ses clés seules, comme avant", () => {
    expect(keysOf("Maître Jean Dupont", "jean@dupont-avocats.fr")).toMatchObject({
      identityKeys: ["lawyer|bordeaux|dupont jean"],
      firmDomain: null,
      firmPersonKeyPattern: null,
    });
  });
});

describe("clés de personne qui peuvent désigner un cabinet connu par un seul mot", () => {
  const matches = (bar: string | null, key: string) => {
    const { firmPersonKeyPattern } = recipientOppositionKeys({
      role: "lawyer",
      name: "SELARL Dupont",
      place: { bar, city: null },
      email: "contact@dupont-avocats.fr",
    });
    return new RegExp(firmPersonKeyPattern!).test(key);
  };

  it.each([
    ["Bordeaux", "lawyer|bordeaux|dupont jean", true],
    ["Bordeaux", "lawyer|bordeaux|albert dupont jean", true],
    ["Bordeaux", "lawyer|bordeaux|albert dupont", true],
    ["Bordeaux", "lawyer|lyon|dupont jean", false],
    ["Bordeaux", "lawyer|bordeaux|dupontel jean", false],
    ["Bordeaux", "notary|bordeaux|dupont jean", false],
    ["Paris", "lawyer|hauts de seine|dupont jean", true],
    ["Ville fictive", "lawyer|lyon|dupont jean", true],
    [null, "lawyer|lyon|dupont jean", true],
    [null, "lawyer|lyon|durand jean", false],
  ])("barreau %s, clé %s : %s", (bar, key, expected) => {
    expect(matches(bar, key)).toBe(expected);
  });
});
