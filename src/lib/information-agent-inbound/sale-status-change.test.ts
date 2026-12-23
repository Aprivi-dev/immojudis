import { describe, expect, it } from "vitest";
import { detectSaleStatusChange } from "./sale-status-change";

describe("report, renvoi, annulation, radiation, vente amiable", () => {
  it.each([
    "La vente est reportée au 18 mars 2027.",
    "L'audience a été renvoyée au 18 mars.",
    "Reportée au 18 mars.",
    "Renvoyée au jeudi 18 mars.",
    "La vente a été annulée.",
    "Annulée.",
    "La procédure est radiée.",
    "La vente n'aura pas lieu.",
    "Le commandement est caduc.",
    "Le bien a été vendu de gré à gré.",
    "Le débiteur a obtenu l'autorisation de vente amiable.",
    "Le créancier poursuivant s'est désisté : désistement déposé hier.",
    "Je vous informe du report de l'audience.",
    "La vente n'est pas annulée mais reportée au 18 mars.",
    "La vente ne se tiendra pas.",
    "Le bien est retiré de la vente.",
    "Le bien a déjà été vendu.",
    "Un sursis à la vente a été accordé.",
    "Audience renvoyée sine die.",
    "Pour information : renvoi au 3 avril 2027.",
    "L'audience est repoussée au 18 mars 2027.",
    "Pas de vente le 14 janvier.",
    "Il n'y aura pas d'audience.",
    "Le bien a été vendu.",
    "Le bien a trouvé preneur.",
    "L'adjudication a déjà eu lieu.",
    "La vente est retirée à la demande du créancier.",
    "La saisie a fait l'objet d'une mainlevée.",
    "Dossier soldé, le débiteur a payé.",
    "Dossier clos.",
    "Surenchère : nouvelle audience le 18 mars.",
    "Une surenchère a été formée.",
    "La vente n'est pas maintenue.",
    "Nouvelle date d'audience : 18 mars 2027.",
  ])("signale : %s", (text) => {
    expect(detectSaleStatusChange(text)).toBe(true);
  });

  it.each([
    "Aucun report à ce jour.",
    "Le dossier peut être retiré au greffe.",
    "Le cahier des conditions de vente est à retirer au greffe.",
    "Le dossier a été renvoyé par courrier ce matin.",
    "La mainlevée des inscriptions suivra la vente.",
    "Le délai de surenchère est de dix jours.",
    "La vente n'est ni reportée ni annulée.",
    "La vente n'a pas été reportée.",
    "L'audience est maintenue, sauf renvoi.",
    "En cas de report de la vente, je vous préviendrai.",
    "Le renvoi de 2025 est ancien.",
    "La visite est reportée au samedi.",
    "Le report de la visite est confirmé.",
    "L'adjudication aura lieu le 14 janvier 2027.",
    "La radiation des hypothèques suivra la vente.",
    "La surface est de 84 m². Le bien est libre.",
  ])("ne signale pas : %s", (text) => {
    expect(detectSaleStatusChange(text)).toBe(false);
  });
});
