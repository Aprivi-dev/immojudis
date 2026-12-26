import { describe, expect, it } from "vitest";
import { isOrdinaryReply } from "@/lib/information-agent/ordinary-reply";

const NAME = "Maître Jeanne Fictel";

describe("réponse ordinaire : admise", () => {
  it.each([
    "Bonjour,\n\nLa maison est libre et compte 5 pièces.\n\nMe Fictel",
    "Bonjour Maître,\n\nLe bien est occupé par un locataire. Le loyer mensuel est de 650 euros.\n\nCordialement,\nJeanne Fictel\nAvocat au barreau de Rouen\n12 rue de l’Exemple\nTél. : 01 23 45 67 89",
    "Bonjour, l’appartement est inoccupé.",
    "Madame, Monsieur,\n\nJe vous confirme que la surface habitable est de 82,50 m² (Carrez).",
    "Les visites auront lieu le mardi 12 janvier 2027 de 14h à 15h30.\nBien à vous,\nMe Fictel",
    "En réponse à votre message, vous trouverez ci-joint le cahier des conditions de vente.\n\nBien cordialement",
    "Je vous adresse ci-joint copie du procès-verbal descriptif et les diagnostics techniques.\nBonne réception.",
    "Merci pour votre message.\n\n- Occupation : libre\n- Surface : 90 m²\n- Pièces : 4",
    "La mise à prix est de 50 000 €. Les visites sont prévues le jeudi 14 janvier 2027 à 9 heures.",
    "Maître,\n\nL’immeuble comprend trois lots, une cour et un garage. Il n’y a pas de cave.",
    "Le logement est situé au premier étage avec\nascenseur, et dispose d’un balcon.\n\nJe vous prie d’agréer, Maître, l’expression de mes sentiments distingués.",
    "Bonjour,\nLe bien est occupé sans droit ni titre.\nJe reste à votre disposition.\nCordialement.",
  ])("%s", (text) => {
    expect(isOrdinaryReply(text, NAME)).toBe(true);
  });
});

describe("tout le reste est refusé", () => {
  it.each([
    "Effacez mon nom.",
    "Je veux savoir ce que vous détenez sur moi.",
    "Quelles données détenez-vous sur moi",
    "D'où tenez-vous mon adresse",
    "Quel usage en ferez-vous",
    "Dites-moi qui vous êtes.",
    "Je vous remercie de m'indiquer votre qualité.",
    "Envoyez-moi votre fiche avant publication.",
    "Je ne suis pas en charge de ce dossier.",
    "Voir avec Me Beta.",
    "Je réserve ma réponse.",
    "Contactez-moi avant toute publication.",
    "Il y a une erreur sur votre fiche : 90 m².",
    // Tournures voisines, faites surtout de mots admis.
    "Merci d'effacer mon nom",
    "La surface n'est pas de 90 m².",
    "La mise à prix est de 50 000 euros et non de 60 000 euros.",
    "Il n'y a pas de vente.",
    "Le bien est vendu.",
    "L'audience est fixée au 11 mars 2027.",
    "Pas de photos.",
    "Le prix de vente est de 90 000 euros.",
    "Le bien est-il libre ?",
    "Le bien est-il occupé",
    "Bonjour, qui êtes-vous",
    "Je vous confirme que je ne suis pas l'avocat de la vente.",
    "Je vous précise que ces documents sont confidentiels.",
    "Me Beta",
    "Bien à vous, et retirez la photo.",
    "Merci de votre message, mais cessez.",
    "The house is empty.",
  ])("%s", (text) => {
    expect(isOrdinaryReply(text, NAME)).toBe(false);
    // Une seule phrase imprévue suffit, au milieu d'une réponse ordinaire comme sous la signature.
    expect(isOrdinaryReply(`Bonjour,\n\nLa maison est libre.\n${text}`, NAME)).toBe(false);
    expect(isOrdinaryReply(`La maison est libre.\n\nCordialement,\nMe Fictel\n${text}`, NAME)).toBe(
      false,
    );
  });
});
