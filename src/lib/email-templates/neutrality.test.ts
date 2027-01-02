import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";

// Les constructeurs sont appelés pour de vrai ; la base et le réseau ne doivent jamais l'être.
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: { from: vi.fn(), rpc: vi.fn(), auth: { admin: {} } },
}));

import { EMAIL_TEMPLATES } from "./registry";

/**
 * Neutralité de la migration des émetteurs vers `sendTrackedEmail` (module Emails, lot 3, 01/11/2026) : aucun
 * texte d'email ne change, le rendu reste identique octet pour octet. Les empreintes SHA-256 de l'objet, du HTML
 * et du texte de chaque variante d'aperçu ont été mesurées sur `origin/main` AVANT la migration, avec le code du
 * registre inchangé. Si un texte change volontairement (par exemple au lot 5), mettre ces empreintes à jour
 * dans le commit qui le change, avec sa justification : ce test n'est pas un instantané à régénérer sans
 * lire la différence.
 *
 * Mise à jour explicite du 02/11/2026 (emails « ne pas répondre ») : les empreintes de alert, sale_reminder,
 * weekly_digest, sale_result, trial_end, offer_opening et trial_ending ont changé, et SEULEMENT celles-là.
 * Comparées à `origin/main`, ces sept rendus ne diffèrent que par l'ajout de la phrase du pied (« Message
 * automatique, merci de ne pas y répondre. Pour nous écrire : contact@immojudis.com », HTML et texte) et
 * l'espace de 8 px sous le paragraphe qui la précède ; trial_ending reçoit en plus la cellule de pied qui
 * la porte. Les empreintes des huit autres gabarits (paiement échoué, résiliation, mise en relation, incident,
 * relecture des réponses, agent d'information) sont celles d'avant.
 *
 * Mise à jour explicite du 02/11/2026 (agent d'information, lot 1, ajout autorisé par le propriétaire) : les
 * empreintes de agent_request et agent_court_registry ont changé, et SEULEMENT celles-là. Les deux rendus ne
 * diffèrent de ceux d'avant que par UNE ligne sous la signature : le lien « Ne plus être contacté » (même
 * libellé et même adresse que celui du pied), en HTML (paragraphe discret) et en texte (« Ne plus être
 * contacté : <lien> »). Aucun autre texte ne change (vérifié par emails/information-request.test.tsx, qui garde
 * les textes juridiques mot pour mot).
 *
 * Mise à jour explicite du 06/11/2026 (revue marketing, n° 11, validée par le propriétaire) : l'empreinte de
 * trial_end a changé, et SEULEMENT celle-là. Seule la liste « Ce qui se ferme » diffère
 * (`LAUNCH_OFFER_END_NEEDS_ANALYSIS`, `launch-offer-end-lists.ts`) : le plafond et les alertes en tête, le PDF
 * cité une seule fois, formulations relues par juridique-rgpd. Avec l’ancienne liste, le rendu redonne
 * l’empreinte d’avant (vérifié).
 *
 * Mise à jour explicite du 14/11/2026 (lot C, validé par le propriétaire : C12, C13, C14, J10, J15) : les
 * empreintes de agent_request et agent_court_registry ont changé, et SEULEMENT celles-là. Les deux rendus
 * perdent l'encadré doré et le bouton « Déposer des pièces » au profit d'une ligne de texte (« Vous pouvez
 * aussi répondre dans l’espace privé de ce dossier… Rien n’est publié sans relecture par notre équipe. ») ;
 * agent_request reçoit en plus les nouveaux textes du modèle (introduction avant les questions, consignes sans
 * « documents ou photos » ni procès-verbal descriptif, « Merci par avance. », question des modalités sans
 * rappel de procédure) et la section « Affichage sur la fiche : » du pied de l'avocat poursuivant. Textes
 * gardés mot pour mot par emails/information-request.test.tsx.
 *
 * Mise à jour explicite du même jour (relecture juridique-rgpd du lot C, textes repris mot pour mot, transmise
 * par le chef d'orchestre) : les empreintes de agent_request et agent_court_registry ont changé, et SEULEMENT
 * celles-là. Les deux rendus changent les deux lignes sous la signature (« notre équipe relit chaque réponse
 * avant toute mise à jour de la fiche », « Inutile de nous transmettre des pièces : nous indiquer où les
 * consulter suffit. ») ; agent_request reçoit en plus le second paragraphe des consignes (« informations déjà
 * destinées à tout candidat acquéreur… Inutile de joindre des pièces. ») et le nouveau texte de la section
 * « Affichage sur la fiche : » ; agent_court_registry reçoit la nouvelle question au greffe et la section
 * « Affichage sur la fiche : » de la variante greffe. Textes gardés mot pour mot par
 * emails/information-request.test.tsx.
 *
 * Mise à jour explicite du même jour (ronde 3 de juridique-rgpd, textes repris mot pour mot, transmise par le chef
 * d'orchestre) : l'empreinte de agent_court_registry a changé, et SEULEMENT celle-là. Seuls l'objet (« … : avocat
 * poursuivant et consultation du cahier ») et la phrase « Affichage sur la fiche » du greffe (« … ou à indiquer aux
 * candidats où consulter le cahier. ») diffèrent.
 *
 * Mise à jour explicite du 15/11/2026 (offre gratuite : une seule vente débloquée, validée par
 * le propriétaire) : l'empreinte de trial_end a changé, et SEULEMENT celle-là. Seules deux lignes
 * des listes de `launch-offer-end-lists.ts` diffèrent : « une vente à débloquer » au lieu de
 * « 3 déblocages par mois », et « le plafond chiffré sur toutes les ventes (compte gratuit : une
 * vente débloquée) » au lieu de « … sans limite mensuelle (compte gratuit : 3 ventes par mois) ».
 * Gabarit dormant tant que l'essai est fermé.
 *
 * Mise à jour explicite du 15/11/2026 (le déblocage ouvre toute l'analyse de la vente, validé par
 * le propriétaire) : l'empreinte de trial_end a changé, et SEULEMENT celle-là. Seules deux lignes
 * de `LAUNCH_OFFER_END_NEEDS_ANALYSIS` diffèrent : l'estimation détaillée et les ventes comparables
 * reçoivent « sur toutes les ventes (compte gratuit : une vente débloquée) », et le rapport PDF
 * « (compte gratuit : le rapport de la vente débloquée) ». Gabarit toujours dormant.
 *
 * Mise à jour explicite du 22/11/2026 (Claude Haiku 5.5 pour tous les appels d'IA, décision du propriétaire) : les
 * empreintes de agent_request et agent_court_registry ont changé, et SEULEMENT celles-là. L'aperçu de la galerie
 * nomme désormais Anthropic (`INFORMATION_AGENT_AI_PROVIDER`) au lieu du prestataire précédent, écrit en dur : seule la parenthèse « Anthropic (Anthropic Ireland,
 * Limited, Irlande ; données stockées aux États-Unis) » du pied diffère (libellé de la politique 2026-11-22.1).
 *
 * Mise à jour explicite du 24/11/2026 (refonte de la marque, demandée par le propriétaire : palette pierre et
 * bordeaux, nouveau logo) : les quatorze empreintes ont changé. Aucun texte ne change : seuls diffèrent les
 * codes couleur de `EMAIL_COLORS` (copies des jetons de `src/styles.css`) et l'adresse du logo (fichiers
 * `immojudis-logo-email-v2.png` et `-dark-v2.png`). Vérifié gabarit par gabarit : en remettant les anciens
 * codes couleur et l'ancien nom de fichier dans le HTML rendu, chaque rendu redonne l'empreinte d'avant.
 *
 * Mise à jour explicite du 25/11/2026 (passage en Réel du pilote, point 5, validé par le propriétaire) :
 * l'empreinte de agent_request a de nouveau changé (après la refonte du 24/11), et SEULEMENT celle-là. Seul l'objet diffère : « Immojudis – question
 * sur la vente … », sans « audience » ni date. Avec l'ancien objet, le rendu redonne l'empreinte de la refonte (ae664543…)
 * (vérifié). agent_court_registry n'est pas concerné.
 *
 * Ajout du 26/11/2026 (email unique de prise en main, validé par le propriétaire) : empreinte du nouveau
 * gabarit onboarding, mesurée à sa création. Aucune autre empreinte ne change.
 *
 * Mise à jour explicite du 27/11/2026 (publication automatique de certaines informations des réponses, décision du
 * propriétaire) : les empreintes de agent_request et agent_court_registry ont changé, et SEULEMENT celles-là. Les
 * deux rendus changent la première ligne sous la signature (« Une IA aide à lire et classer les réponses. Certaines
 * informations d’une réponse par email de l’avocat poursuivant peuvent être reprises sur la fiche sans relecture
 * préalable par notre équipe ; les autres sont relues avant toute mise à jour. ») ; agent_request change en plus la
 * note du dépôt privé (« Ce qui y est déposé est relu par notre équipe avant toute publication. ») et l'introduction
 * du modèle (révision 12). En remettant les trois anciennes phrases dans le rendu, chaque rendu redonne l'empreinte
 * d'avant (vérifié). Textes gardés mot pour mot par emails/information-request.test.tsx.
 *
 * Mise à jour explicite du 29/11/2026 (pièces jointes de l'avocat poursuivant dans la publication automatique,
 * décision du propriétaire) : les empreintes de agent_request et agent_court_registry ont changé, et SEULEMENT
 * celles-là. Seule la première ligne sous la signature diffère (« Une IA aide à lire et classer les réponses et
 * leurs pièces jointes. Certaines informations d’une réponse par email de l’avocat poursuivant, pièces jointes
 * comprises, peuvent être reprises… »). Le modèle de message (objet et blocs) ne change pas. En remettant
 * l'ancienne ligne dans le rendu, chaque rendu redonne l'empreinte d'avant (vérifié). Textes gardés mot pour mot
 * par emails/information-request.test.tsx.
 *
 * Mise à jour explicite du même jour (correction validée par le propriétaire, point 5) : l'empreinte de
 * agent_request a changé, et SEULEMENT celle-là. Seule la section « Affichage sur la fiche : » du pied de l'avocat
 * poursuivant reçoit une phrase de plus (`AUTO_PUBLICATION_STATEMENT` : « Certaines
 * informations de votre réponse par email, pièces jointes comprises (surface, … occupation : libre, occupé ou
 * loué), peuvent être reprises sur la fiche sans relecture préalable… Vos pièces ne sont jamais diffusées. »). En
 * retirant cette phrase du HTML et du texte rendus, le rendu redonne l'empreinte d'avant (fd60e200…, vérifié). Le
 * modèle de message (objet et blocs) ne change pas : son empreinte approuvée reste 4ae65b2098f7038c. Textes gardés
 * mot pour mot par emails/information-request.test.tsx.
 *
 * Mise à jour explicite du 04/12/2026 (déblocage automatique de la première vente ouverte, `sale-auto-unlock.ts`) :
 * l'empreinte de onboarding a changé, et SEULEMENT celle-là. Deux phrases du gabarit changent, en HTML et en
 * texte : « Il ouvre, pour la vente de votre choix, … » devient « Il ouvre, pour une vente, … », et « Sur la fiche
 * d'une vente, le bouton « … » l'utilise. » devient « Il s'applique de lui-même à la première vente dont vous
 * ouvrez la fiche une fois connecté ; si la fiche affiche le bouton « … », c'est lui qui l'utilise. » (vrai pour
 * un compte créé sous les CGU 2026-12-04.1 comme pour un compte plus ancien).
 *
 * Mise à jour explicite du 10/12/2026 (délais après l'adjudication, n° 27, textes validés par le chef
 * d'orchestre après relecture juridique-rgpd) : l'empreinte de sale_result a changé, et SEULEMENT
 * celle-là. Comparé au rendu d'avant le commit 357d36b, une seule phrase diffère, en HTML et en
 * texte : « Surenchère, date indicative : le … . Si ce jour tombe un samedi, un dimanche ou un jour
 * férié, le délai peut être prolongé jusqu’au premier jour ouvrable suivant ; ne comptez pas dessus
 * sans l’avis d’un avocat. Elle est calculée à partir de la date d’audience connue d’Immojudis, qui
 * peut avoir changé. » devient « Surenchère, date indicative : le …, calculée à partir de la date
 * d’audience connue d’Immojudis, qui peut avoir changé. Si la fin du délai tombe un samedi, un
 * dimanche ou un jour férié ou chômé, le délai est prorogé jusqu’au premier jour ouvrable suivant
 * (art. 642 du Code de procédure civile) ; ce report n’est pas calculé ici. » Le paragraphe « La
 * surenchère se forme par acte d’avocat… », seule autre phrase de surenchère de l'aperçu, rend les
 * mêmes octets ; comme les autres, il vient désormais de `SURENCHERE_WINDOW_TEXTS`
 * (`sale-deadlines.ts`), partagé avec l'écran des ventes suivies.
 *
 * Mise à jour explicite du 10/12/2026 (mot « conseil ») : les empreintes de sale_reminder,
 * weekly_digest et sale_result ont changé, et SEULEMENT celles-là. Seule la mention de bas d'email
 * diffère, en HTML et en texte (les deux variantes de sale_reminder, l'unique variante des deux
 * autres) : « Ces informations viennent des annonces collectées et peuvent évoluer ; elles ne
 * constituent pas un conseil juridique. Vérifiez la date et le statut de la vente auprès de l’avocat
 * poursuivant avant tout déplacement. » devient, pour sale_reminder et weekly_digest
 * (`SALE_REMINDER_DISCLAIMER`), « Ces informations viennent des annonces collectées et peuvent
 * évoluer. Seul un avocat peut vous conseiller. Vérifiez la date et le statut de la vente auprès de
 * l’avocat poursuivant avant tout déplacement. », et pour sale_result (`SALE_RESULT_DISCLAIMER`,
 * sans la dernière phrase, hors de propos après l'audience) « Ces informations viennent des annonces
 * collectées et peuvent évoluer. Seul un avocat peut vous conseiller. » Rendus comparés variante par
 * variante avant et après : aucune autre ligne ne diffère (vérifié).
 *
 * Mise à jour explicite du 19/12/2026 (résiliation pendant une suspension, validée par le propriétaire) :
 * l'empreinte de cancellation a changé, et SEULEMENT celle-là. Aucun rendu existant ne change : l'aperçu
 * reçoit trois variantes de plus, pour que chaque phrase d'effet soit visible (`scheduled`, programmée
 * simple ; `scheduled-dispute`, pendant une contestation bancaire ; `scheduled-payment-pending`, accès
 * suspendu tant que le paiement en attente n'est pas réglé). Les variantes `scheduled-trial` et
 * `immediate` rendent les mêmes octets : leurs deux empreintes, combinées seules dans leur ordre, redonnent
 * l'empreinte d'avant (608cf3a4…, vérifié).
 *
 * Mise à jour explicite du 19/12/2026 (prélèvements suspendus pendant une contestation, phrase validée par
 * le propriétaire) : l'empreinte de cancellation a changé, et SEULEMENT celle-là. Aucun rendu existant ne
 * change : l'aperçu reçoit une variante de plus, `scheduled-collection-paused` (résiliation programmée
 * pendant une suspension des prélèvements posée à la main dans le tableau de bord Stripe : « … Aucun
 * prélèvement n’aura lieu d’ici là. Votre accès Analyse est actuellement suspendu. »). Les cinq autres
 * variantes, combinées seules dans leur ordre, redonnent l'empreinte d'avant (e6b10254…, vérifié).
 *
 * Mise à jour explicite du 21/12/2026 (rétractation en ligne, renvoi validé par le propriétaire) : l'empreinte
 * de trial_ending a changé, et SEULEMENT celle-là. Rendus comparés avant et après : seule la phrase de la
 * rétractation diffère. « … à compter de votre souscription (voir « Mes droits »). » suivi du lien Mes droits
 * devient « … à compter de votre souscription : » suivi du lien « Renoncer au contrat ici » vers
 * /renoncer-au-contrat (en texte : le libellé, puis l'adresse de la page sur la ligne suivante). Avec l'ancien
 * code, le rendu redonne l'empreinte d'avant (29a7398e…, vérifié).
 *
 * Mise à jour explicite du 22/12/2026 (la page « Mes favoris » s'appelle « Mes ventes », validée par le
 * propriétaire) : les empreintes de weekly_digest et sale_result ont changé, et SEULEMENT celles-là. Seul le
 * libellé du lien vers /favoris diffère : « Mes favoris » devient « Mes ventes » (weekly_digest, en HTML), « Voir
 * mes favoris » devient « Voir mes ventes » (sale_result, en HTML et en texte). En remettant les anciens
 * libellés, chaque rendu redonne l'empreinte d'avant (bb81d1fb… et 6e59feec…, vérifié).
 *
 * Empreinte de lawyer_referral mise à jour : contenu du gabarit revu.
 *
 * Mise à jour explicite du 27/12/2026 (date des ventes dans l'email d'alerte) : l'empreinte de alert a changé, et
 * SEULEMENT celle-là. Trois différences, en HTML et en texte : les ventes sont rangées par date ; l'heure suit la
 * date de chacune (« Audience : 10 décembre 2026 à 11 h 00 ») ; l'aperçu de plusieurs ventes dit « avec leur date et
 * leur mise à prix » au lieu de « avec leur audience et leur mise à prix ». Sans le tri ni l'heure, et avec l'ancien
 * aperçu, le rendu redonne l'empreinte d'avant (e5edf969…, vérifié).
 *
 * Mise à jour explicite du 30/12/2026 (nouveaux prix, décision du propriétaire) : les empreintes de payment_failed et
 * trial_ending ont changé, et SEULEMENT celles-là. Seul le prix de l'abonnement diffère, en HTML et en texte :
 * « 59 € TTC / mois » devient « 18 € TTC / mois ». Avec l'ancien prix, chaque rendu redonne l'empreinte d'avant
 * (7f9dd590… et 8a7f1612…, vérifié).
 *
 * Mise à jour explicite du 31/12/2026 (textes validés par le propriétaire) : les empreintes de sale_reminder,
 * weekly_digest, sale_result et onboarding ont changé, et SEULEMENT celles-là. Pour les trois premières, « Seul un avocat
 * peut vous conseiller. » devient « Seuls un avocat ou un notaire peuvent vous conseiller. » ; pour onboarding, « si la
 * vente est retirée avant d’avoir lieu » devient « si la vente est retirée ou annulée avant d’avoir lieu ». Avec les
 * anciennes phrases, chaque rendu redonne l'empreinte d'avant (vérifié).
 *
 * Empreinte de operations_incident mise à jour : alerte critique seulement, en français, sans clé technique en tête.
 *
 * Mise à jour explicite du 01/01/2027 (dates de visite reprises sans relecture, décision du propriétaire) :
 * l'empreinte de agent_request a changé, et SEULEMENT celle-là. La liste de cette même phrase reçoit « dates de
 * visite ». En la retirant, le rendu redonne l'empreinte d'avant (461a62bd…, vérifié).
 *
 * Empreintes de agent_request et agent_court_registry mises à jour : « ainsi que les dates de visite écrites dans le
 * message » dans le pied de l'avocat ; « Notre équipe relit chaque information avant toute mise à jour de la fiche. »
 * sous la signature du message à un greffe.
 *
 * Empreinte de agent_request mise à jour : délai après une réponse et plafond de demandes dans la phrase du pied sur le
 * rythme des messages.
 */
const BASELINE: Record<string, string> = {
  alert: "ab7f859408bda3f51ccf502f0a7f7b0b63fd51fd15fdb6a33ba227199ab80776",
  sale_reminder: "b68319501a47cd827177c5bb984d5cdec9649f9fb260b1fb29d22add27b61cd1",
  weekly_digest: "ef687ca5fe44e077f9f5857ce8e5c46b2f846b3d8038cb02595fdfe98bd55569",
  sale_result: "b5b047623b399ffbf6117279bcfad5dfe896fbd92921b7918ff2276f13a32a8a",
  trial_end: "f2e540570c97bdfb8abf403c5eaf5eaa583a12c0f99be36ffc4f092556387eab",
  onboarding: "9cbe5812dd90aeb977482f2f0252cf54630e87ae5a4ef56f4bb4dcbc206fd8a1",
  sale_completion: "bdfa26fb1a52247e81bc2c1419595e236b3ca0ff27e3e95b8ae997cc24b34407",
  offer_opening: "cd130735e7b8cc848a6788046f77d40f8a2e9893da17bd6be2654291cf935bee",
  payment_failed: "25887205d0e3636d362ff470bfc3c4311c3db6378b646db92fb9ed78f7b4bf2d",
  trial_ending: "52324163422767be8e08ba96882077cb5c85044516663dc770d18b5daa2c2d95",
  cancellation: "8c3437ee211d29b48cea7b7f11fea0d25f8626e597d25b2f911e4fc14ba69b0d",
  lawyer_referral: "bdcbf5588acdedcc0a7970de1d48291997d5d4932e60690e5b1d43d79ef489d4",
  operations_incident: "717ca37de9082db030e83e279ef38cd4c0c50dc8ec6dc524837c9f60e9d70c53",
  replies_review_digest: "f7297b7ee825ceccae19102bbff8a98ffd01ae4c55e07ae4a1f8b0eb268a0852",
  agent_request: "db7d5cdf7cf365a7cc478a99c791c13297ff39428b6e96b9b3b0959d8ed3329d",
  agent_court_registry: "bf145f607092255980047c6573265690d99bb3bd413c975dafb01066e447006f",
};

async function fingerprints(key: string): Promise<string[]> {
  const definition = EMAIL_TEMPLATES.find((template) => template.key === key);
  const variants = (await definition?.sample?.()) ?? [];
  return variants.map((variant) =>
    createHash("sha256")
      .update(JSON.stringify([variant.key, variant.subject, variant.html, variant.text]))
      .digest("hex"),
  );
}

describe("neutralité du rendu des emails", () => {
  it.each(Object.keys(BASELINE))("le gabarit %s rend les mêmes octets qu'avant", async (key) => {
    const actual = await fingerprints(key);
    expect(actual.length).toBeGreaterThan(0);
    expect(createHash("sha256").update(actual.join("|")).digest("hex")).toBe(BASELINE[key]);
  });
});
