import { describe, expect, it } from "vitest";
import { extractInformationAgentFacts } from "@/lib/information-agent-inbound/fact-extraction";
import { visitSlotsOf } from "@/lib/information-agent-inbound/visit-announcement";

const RECEIVED = "2027-03-01T09:00:00.000Z";

const slots = (text: string, receivedAt: string | null = RECEIVED) => {
  const visit = extractInformationAgentFacts(text, receivedAt).find(
    (fact) => fact.factKey === "visit_information",
  );
  return visit ? (visit.proposedValue.slots ?? null) : undefined;
};

describe("dates de visite annoncées sans ambiguïté", () => {
  it.each([
    ["Visite le 12 mars 2027 de 14h à 16h.", ["2027-03-12 14:00-16:00"]],
    ["La visite aura lieu le vendredi 12 mars 2027 à 14 h 30.", ["2027-03-12 14:30"]],
    ["Visites : 12/03/2027 de 14:00 à 16:00", ["2027-03-12 14:00-16:00"]],
    ["Visite le 12 mars entre 9h30 et 11h", ["2027-03-12 09:30-11:00"]],
    [
      "Les visites sont prévues le 12 mars 2027 de 14h à 16h et le 15 mars 2027 à 10h.",
      ["2027-03-12 14:00-16:00", "2027-03-15 10:00"],
    ],
    [
      "Bonjour,\nVisite le 12 mars 2027 de 14h à 16h.\nL’audience est fixée au 20 avril 2027 à 9h.",
      ["2027-03-12 14:00-16:00"],
    ],
    ["Visite le 12/03 14h-15h", ["2027-03-12 14:00-15:00"]],
    ["Visite le 12/03 14h à 15h", ["2027-03-12 14:00-15:00"]],
    ["La visite est fixée au vendredi 12 mars 2027 à 14h.", ["2027-03-12 14:00"]],
    ...[", ", " et le ", ", puis le ", " ainsi que le ", " et du "].map(
      (link): [string, string[]] => [
        `Visites le 12 mars 2027 à 14h${link}15 mars 2027 à 10h.`,
        ["2027-03-12 14:00", "2027-03-15 10:00"],
      ],
    ),
  ])("« %s »", (text, expected) => {
    expect(slots(text)).toEqual(expected);
  });

  it.each([
    "Bonjour Madame,\nJe vous remercie de votre message.\nVisite le 12 mars 2027 à 14h.\nJe reste à votre disposition pour tout renseignement.\nCordialement,\nJeanne Exemple\nAvocate au barreau de Bordeaux\n12 rue des Exemples, 33000 Bordeaux\nTél. 05.56.00.00.00 - jeanne@exemple.test\nwww.exemple.test",
    "Bonjour Maître Exemple,\nVoici les informations.\nVisite le 12 mars 2027 à 14h.\nBien à vous,\nMe Jeanne EXEMPLE",
    "Visite le 12 mars 2027 à 14h. L’audience d’adjudication aura lieu le mardi 20 avril 2027 à 9h au tribunal judiciaire.",
    "Visite le 12 mars 2027 à 14h. Pour rappel, la vente est fixée au 20/04/2027 à 14h30.",
    "Le bien est occupé. La surface est de 45 m². La mise à prix est de 50 000 euros.\nVisite le 12 mars 2027 à 14h.",
    "Veuillez trouver ci-joint le cahier des conditions de vente.\nVisite le 12 mars 2027 à 14h.\nVeuillez agréer, Madame, l’expression de mes salutations distinguées.",
    "Vous trouverez ci-dessous les informations demandées.\nVisite le 12 mars 2027 à 14h.\nLe bien est libre.",
    "Nous vous informons que le bien est libre de toute occupation. Il s’agit d’un appartement de 3 pièces, d’une surface Carrez d’environ 45,5 m2.\nVisite le 12 mars 2027 à 14h.",
    "Le DPE a été réalisé en 2025, classe F. Visite le 12 mars 2027 à 14h.",
    "Visite le 12 mars 2027 à 14h. Pour rappel, la mise à prix est de 50 000 €. La maison est louée.",
    "Visite le 12 mars 2027 à 14h.\nCordialement,\nCABINET EXEMPLE\nJeanne EXEMPLE, avocate associée\n12 avenue des Exemples\n33000 BORDEAUX\nTéléphone : 05 56 00 00 00\nStandard : 05 56 00 00 01",
    "L’appartement comprend 3 pièces.\nLe cahier des conditions de vente est consultable au greffe.\nVisite le 12 mars 2027 à 14h.",
    "Visite le 12 mars 2027 à 14h.\nCordialement,\nMe Anne Remis\n12 rue Radio\nSIRET 123 456 789 00012 - TVA FR12345678901\nRCS Bordeaux 123 456 789",
    "Visite le 12 mars 2027 à 14h.\n--\nJeanne Exemple\nAvocate au barreau de Bordeaux\nTél. 05 56 00 00 00",
    "Visite le 12 mars 2027 à 14h.\n--\nJeanne Exemple\nStandard : 05 56 00 00 00 - Secrétariat du lundi au vendredi, 9 h - 12 h et 14h à 17h30",
  ])("réponse ordinaire : « %s »", (text) => {
    expect(slots(text)).toEqual(["2027-03-12 14:00"]);
  });

  it("une année absente est la prochaine fois que ce jour vient, s'il est proche", () => {
    expect(slots("Visite le 8 janvier à 10h", "2026-12-20T09:00:00Z")).toEqual([
      "2027-01-08 10:00",
    ]);
    expect(slots("Visite le 20 février à 10h")).toBeNull();
  });

  it.each([
    "Visite le 12 mars 2027",
    "Visite le 12 mars 2027 dans l’après-midi",
    "Visite sur rendez-vous le 12 mars 2027 à 14h",
    "Visite le 12 mars 2027 à 14h. Merci de vous inscrire au préalable.",
    "Visite le 12 mars 2027 à 14h, sous réserve de l’accord de l’occupant",
    "Visite le 12 mars 2027 à 14h si le locataire est présent",
    "Visite le 12 mars 2027 à 14h avec Me Exemple",
    "Visite le 12 mars 2027 à 14h au 06 12 34 56 78",
    "Visite le lundi 12 mars 2027 à 14h",
    "Visite le 12 et le 14 mars 2027 à 14h",
    "Visite le 12 mars 2027 de 10h à 12h et de 14h à 16h",
    "Visite le 30 février 2027 à 14h",
    "Visite le 12 mars 2027 à 3h",
    "Visite le 12 mars 2027 de 16h à 14h",
    "Visite le 12 mars 2026 à 14h",
    "Visite le 12 mars 2027 à 14h. Une seconde le 14 mars 2027 à 10h.",
    "Visite le 12 mars 2027 à 14h. Ou plutôt vendredi.",
    "Il n’y aura plus de visite le 12 mars 2027 à 14h",
  ])("« %s » reste à relire", (text) => {
    expect(slots(text) ?? null).toBeNull();
  });

  it.each([
    // Annulation ou doute.
    "Elle n’aura finalement pas lieu.",
    "Elle n’aura pas lieu.",
    "Cela n’est plus possible.",
    "L’étude ne pourra pas l’assurer.",
    "Elle est suspendue.",
    "La vente est suspendue.",
    "Finalement, c’est impossible.",
    "Impossible en réalité.",
    "L’audience n’aura pas lieu.",
    // Condition.
    "Merci d’écrire à l’étude avant de venir.",
    "Écrivez-nous avant de venir.",
    "Merci de se présenter à l’étude.",
    "Il faut se signaler à l’accueil.",
    "Sur demande.",
    "Sur demande uniquement.",
    "Uniquement pour les acquéreurs munis d’une pièce d’identité.",
    "Réservée aux personnes solvables.",
    "Prévoir des bottes.",
    "Prendre attache avec le cabinet.",
    "Merci de lire le cahier des conditions de vente.",
    // Autre visite.
    "La seconde le 15 mars à 10h avant l’audience.",
    "La deuxième suivra avant la vente.",
    "Une autre le 15 mars à 10h.",
    "Également le 15 mars à 10h, avant la vente.",
    "Puis le 15 mars à 10h.",
    "Le 15 mars à 10h avant l’audience.",
    "Avant l’audience, le 15 mars à 10h.",
    "L’audience est le 20 avril à 9h et le bien se voit le 15 mars à 10h.",
    "Le bien est occupé, ouverture le 15 mars à 10h.",
    "Deux visites sont prévues.",
    // Un mot d'un autre sujet ne met pas de côté une phrase qui dit autre chose.
    "L’occupant refuse l’entrée, le bien est occupé.",
    "Frais de 20 euros par personne.",
    "Pièce d’identité.",
    "La vente est compromise.",
    "La vente reste incertaine.",
    "La vente a eu lieu.",
    "La vente a été réalisée.",
    "Le bien est vendu, la vente est terminée.",
    "Le bail et l’occupation : voir huissier.",
    "Pour le locataire du bien loué.",
    "Le bien est occupé, 15 mars à 10h.",
    "Mise à prix de 50 000 euros, 15 mars à 10h.",
    "Le cahier des conditions de vente est joint, 15 mars à 10h.",
    "Me EXEMPLE ABSENT",
  ])("« Visite le 12 mars 2027 à 14h. » suivi de « %s » reste à relire", (sentence) => {
    for (const text of [
      `Visite le 12 mars 2027 à 14h.\n${sentence}`,
      `Visite le 12 mars 2027 à 14h. ${sentence}\nCordialement`,
      `Visite le 12 mars 2027 à 14h.\nCordialement,\nJeanne Exemple\nPS : ${sentence}`,
      `${sentence}\nVisite le 12 mars 2027 à 14h.`,
    ]) {
      expect(slots(text) ?? null, text).toBeNull();
    }
  });

  it.each([
    "Visite le 12/03 à 14h et 15h",
    "Visite le 12/03 de 14h et 15h",
    "Visite le 12/03 entre 14h à 15h",
    "Visite le 12/03 à 14h ou 15h",
    "Visite le 12/03 à 14h, 15h",
    "Visite le 12/03 à 14h et à 15h",
    "Deux visites sont prévues le 12 mars 2027 à 14h",
    "La visite aura lieu le 12 mars 2027 à 14h ?",
  ])("« %s » reste à relire", (text) => {
    expect(slots(text) ?? null).toBeNull();
  });

  it.each([
    ...[
      "aura lieu le",
      "se tiendra le",
      "sera le",
      "est fixée au",
      "au",
      "le",
      ":",
      "->",
      "-",
      "/",
    ],
    "et de l’appartement le",
  ])("entre deux dates, « %s » reste à relire", (link) => {
    for (const opening of [
      "La visite du",
      "La visite fixée le",
      "La visite prévue le",
      "La visite de la maison le",
    ]) {
      const text = `${opening} 12 mars 2027 à 14h ${link} 15 mars 2027 à 10h.`;
      expect(slots(text) ?? null, text).toBeNull();
    }
  });

  it.each([
    "COMPLET",
    "LISTE COMPLETE",
    "DATE SUPPRIMEE",
    "HORAIRE INEXACT",
    "ERREUR DE DATE",
    "TELEPHONER AU CABINET LA VEILLE",
    "CABINET FERME DU 10 AU 15",
    "Cabinet Du 10 Au 15",
    "Absente",
    "Me EXEMPLE ABSENT",
    "Important",
    "NOUVEL HORAIRE",
    "REMISE",
    "BIEN VENDU",
    "REFUS DU LOCATAIRE",
    "OCCUPANT HOSTILE",
    "PRENDRE ATTACHE AVEC LE CABINET",
    "TOUT EST CHANGE",
    "Visite Repoussée",
    "Ajournement Du Dossier",
    "Affaire Radiée",
    "Brouillon",
    "Projet",
    "Avis Défavorable",
    "Plutôt Jeudi",
  ])("sous la signature, « %s » reste à relire", (line) => {
    const text = `Visite le 12 mars 2027 à 14h.\nCordialement,\nJeanne Exemple\n${line}`;
    expect(slots(text) ?? null).toBeNull();
  });

  it.each([
    "--\nJeanne Exemple\nPS : la visite est annulée",
    "--\nFinalement impossible",
    "--\nVisites du lundi au vendredi, 9 h - 12 h",
    "--\nCabinet fermé du lundi au vendredi",
    "--\nSecrétariat du lundi au vendredi, 9 h - 12 h, mardi 10 h",
    "-- \nLe locataire refuse",
    "Envoyé de mon iPhone\nFinalement le locataire refuse",
    "Envoyé depuis mon mobile\nFinalement le locataire refuse",
    "--\nJeanne Exemple\n\n[Dans notre message]\nRendez-vous à fixer",
  ])("sous le séparateur de signature, « %s » reste à relire", (below) => {
    expect(slots(`Visite le 12 mars 2027 à 14h.\n${below}`) ?? null).toBeNull();
  });

  it.each([
    "Envoyé de mon iPhone",
    "Envoyé depuis mon mobile",
    "Envoyé depuis mon téléphone portable",
    "Envoyé à partir de Outlook pour Android",
    "Envoyé depuis l’application Mail Orange",
    "Sent from my iPhone",
    "Télécharger Outlook pour iOS",
    "Télécharger Outlook pour Android<https://aka.ms/exemple>",
    "Get Outlook for iOS",
  ])("« %s » ne renvoie pas à la relecture", (line) => {
    for (const closing of ["", "Cordialement,\nJeanne Exemple\n", "--\nJeanne Exemple\n"]) {
      const text = `Visite le 12 mars 2027 à 14h.\n${closing}${line}`;
      expect(slots(text), text).toEqual(["2027-03-12 14:00"]);
    }
  });

  it("l'historique cité sous la signature n'est pas lu, et les autres lectures s'arrêtent à la signature", () => {
    const text =
      "Visite le 12 mars 2027 à 14h.\n--\nJeanne Exemple\n\nLe lun. 1 mars 2027 à 10:12, Immojudis a écrit :\nLa visite est-elle annulée ?";
    expect(slots(text)).toEqual(["2027-03-12 14:00"]);
    const facts = extractInformationAgentFacts(
      "Le bien est occupé.\n--\nSurface habitable : 45 m2",
      RECEIVED,
    );
    expect(facts.map((fact) => fact.factKey)).toEqual(["occupancy_status"]);
  });

  it("sans date de réception, aucune date n'est retenue", () => {
    expect(slots("Visite le 12 mars 2027 à 14h", null)).toBeNull();
  });
});

describe("créneaux enregistrés", () => {
  it("lit tous les créneaux ou aucun", () => {
    const value = ["2027-03-12 14:00-16:00", "2027-03-15 10:00"];
    expect(visitSlotsOf({ value: "Visite", slots: value })).toEqual(value);
    for (const slots of [
      [],
      "2027-03-12 14:00",
      [...value, "2027-02-30 10:00"],
      ["2027-03-12 16:00-14:00"],
      ["2027-03-12 25:00"],
      ["2027-03-12 14:00 sur rendez-vous"],
      Array(7).fill("2027-03-12 14:00"),
    ]) {
      expect(visitSlotsOf({ slots })).toBeNull();
    }
    expect(visitSlotsOf({ value: "Visite" })).toBeNull();
  });
});
