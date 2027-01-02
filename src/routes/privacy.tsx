"use client";

import type { ReactNode } from "react";
import { createFileRoute, Link } from "@/lib/router-compat";
import { AnalyticsConsentSwitch } from "@/components/AnalyticsConsentSwitch";
import { AudienceOptOutSwitch } from "@/components/AudienceOptOutSwitch";
import { COURT_REGISTRY_DAILY_CAP_DEFAULT } from "@/lib/information-agent/court-registry-fallback";
import {
  LEGAL_DOCUMENTS,
  legalValue,
  PRIVACY_AUTOPILOT_EFFECTIVE_DATE,
  PRIVACY_AUTOPILOT_RECIPIENTS_EFFECTIVE_DATE,
  publicLegalPublisher,
} from "@/lib/legal-documents";

export const Route = createFileRoute("/privacy")({
  head: () => ({
    meta: [
      { title: "Confidentialité — Immojudis" },
      { name: "description", content: "Politique de confidentialité Immojudis." },
    ],
  }),
  component: PrivacyPage,
});

const processingRows = [
  {
    purpose: "Compte, authentification et sécurité",
    data: "Identité de compte, email, date de confirmation de l’adresse, rôles, sessions, journaux nécessaires à la sécurité ; domaine de l’adresse, comparé à une courte liste de services d’adresses jetables pour l’essai gratuit, qui n’est plus proposé (le résultat n’est pas enregistré)",
    basis: "Exécution du contrat et intérêt légitime à sécuriser le service",
    retention:
      "Tant que le compte existe ; suppression avec le compte. Compteurs qui limitent les demandes répétées : 2 jours, puis suppression à la purge hebdomadaire. Journaux techniques : voir la ligne « Mesure, qualité et exploitation ». Les preuves d’achat et les demandes de droits suivent les durées indiquées à leurs lignes",
  },
  {
    purpose: "Fonctions Découverte et Analyse",
    data: "Favoris (et « Mon dossier » de chaque vente suivie, voir la ligne suivante), alertes, zones, rapports, notes, simulations, exports et espaces collaboratifs ; journal des fonctions utilisées (compte, vente ou tribunal concerné, date), par exemple pour l’historique ou la valeur d’une vente débloquée",
    basis: "Exécution du contrat ou mesures précontractuelles",
    retention:
      "Pendant le compte ; le journal d’usage (quotas et fonctions utilisées) est conservé 24 mois au plus ; il est distinct des événements de parcours par compte, conservés 90 jours (voir plus bas) ; les autres données d’usage expirées sont purgées selon la matrice de conservation",
  },
  {
    purpose: "« Mon dossier » d’une vente suivie (facultatif)",
    data: "Pour chaque vente de vos favoris, ce que vous y enregistrez vous-même, chaque élément étant facultatif : un statut personnel choisi dans une liste fermée (« À surveiller », « Analyse en cours », « Je prépare mon enchère », « Remporté », « Non remporté », « Archivé ») et sa date ; votre enchère plafond en euros et sa date d’enregistrement ; la surface que vous avez lue dans les pièces ; les étapes cochées dans « Préparer mon audience » (visite, pièces, avocat, garantie pour enchérir) ; avec l’offre Analyse ou sur une vente débloquée, vos réponses « Vu » ou « Pas pu voir » aux lignes de « Ma liste pour la visite » qui portent sur le bien et ses abords, sans texte libre et sans aucune réponse sur l’occupation du bien. L’enchère plafond est une donnée financière personnelle. Ces données sont visibles de vous seul : elles ne figurent dans aucun email, aucun rapport ni aucun envoi à un prestataire d’IA, sauf dans la copie de vos données que vous demandez depuis Mes droits ; la surface saisie ne modifie jamais l’annonce : elle ne sert qu’à votre propre calcul de l’enchère plafond ; seul notre hébergeur, Supabase, les stocke. L’équipe n’en voit que des nombres (nombre de dossiers, nombre d’enchères plafond enregistrées par compte), jamais les montants, sauf la personne habilitée qui prépare la copie de vos données que vous avez demandée",
    basis:
      "Exécution du contrat : enregistrer, à votre demande, votre suivi de la vente et l’afficher sur sa fiche et dans vos favoris",
    retention:
      "Tant que la vente est dans vos favoris, et au plus tard 6 mois après la date d’audience : le dossier est alors vidé, la vente restant dans vos favoris ; effacement plus tôt au retrait du favori, à la suppression de la fiche de la vente ou avec le compte. Pour une vente dont l’audience est passée, seuls le statut et l’enchère plafond sont repris dans le résumé « Ventes passées suivies », d’où ils sont effacés eux aussi 6 mois après la date d’audience",
  },
  {
    purpose: "Profil d’investisseur (facultatif)",
    data: "Apport personnel, marge cible, budget de travaux au m² et stratégie (revendre ou louer), chacun facultatif, saisis par vous dans « Mon compte » ; avec l’offre Analyse, vos points à écarter, cochés dans une liste fermée (bien occupé, bien loué, licitation, aucune visite annoncée, travaux importants ou désordres signalés, servitude, amiante), sans texte libre. L’apport, la marge et le budget sont des données financières personnelles. Ces données ne sont visibles que de vous : elles ne figurent dans aucun email, aucune alerte, aucun rapport ni aucun envoi à un prestataire d’IA, et ne sont pas communiquées à des tiers, sauf dans la copie de vos données que vous demandez depuis Mes droits, préparée par une personne habilitée (seul notre hébergeur, Supabase, les stocke)",
    basis:
      "Exécution du contrat : préremplir, à votre demande, le calcul de l’enchère plafond de chaque vente (vous le modifiez ensuite vente par vente) et l’apport du simulateur de financement ; avec l’offre Analyse, rapprocher chaque vente de vos points à écarter, d’après l’annonce et les pièces lues, et, si vous le demandez, filtrer votre recherche. Ce rapprochement est fait à l’affichage, dans votre navigateur : il n’est ni enregistré par Immojudis ni envoyé à nos serveurs, et il ne sert à aucune évaluation de votre personne",
    retention:
      "Tant que le compte existe ; effacement immédiat par le bouton « Effacer mon profil » de « Mon compte » ; suppression avec le compte",
  },
  {
    purpose: "Commande et accès payant",
    data: "Références Stripe, offre, prix, état du paiement et preuve d’acceptation contractuelle",
    basis: "Exécution du contrat et obligations comptables/fiscales",
    retention:
      "Preuves contractuelles et comptables jusqu’à 10 ans ; données carte conservées par Stripe, pas par Immojudis",
  },
  {
    purpose: "Déblocage de vente (offre Découverte)",
    data: "Identifiant de compte, vente débloquée, date du déblocage",
    basis:
      "Exécution du contrat : appliquer l’avantage et sa limite prévus par les conditions générales",
    retention:
      "24 mois au plus après le déblocage, et suppression avec le compte. Si la vente est supprimée du site, le lien avec la vente est coupé : seuls l’identifiant de compte et la date du déblocage sont gardés, dans la même limite de 24 mois, pour que le déblocage reste compté. Un déblocage rendu n’est plus compté, et cette trace est effacée avec la vente : il est rendu quand la vente est retirée ou annulée, ou supprimée sans date connue, sauf si elle est reportée ou adjugée.",
  },
  {
    purpose: "Vente débloquée complétée",
    data: "Email du compte, vente, type d’information ajoutée, date et état de l’envoi, opposition. Un email par jour au plus, sans contenu commercial. L’envoi passe par Resend",
    basis:
      "Exécution du contrat pour une vente achetée ; intérêt légitime à vous informer pour une vente débloquée gratuitement. Arrêt en un clic, par le lien de chaque email",
    retention:
      "Journal d’envoi : 180 jours, puis suppression à la purge hebdomadaire ; opposition : tant que le compte existe ; suppression avec le compte",
  },
  {
    purpose: "Ordre de nos demandes d’information aux professionnels",
    data: "Ventes débloquées et ventes suivies (favoris, « Mon dossier »). Le fait qu’une vente soit débloquée ou suivie peut la faire passer plus tôt dans l’ordre de nos demandes d’information aux professionnels. Ni votre identité ni l’existence de votre compte ne leur sont transmises.",
    basis:
      "Intérêt légitime à compléter d’abord les fiches utilisées. Vous pouvez vous y opposer depuis /mes-droits (demande d’opposition) ou par écrit, à l’adresse de contact indiquée en tête de cette page",
    retention:
      "Aucune conservation propre : l’ordre est recalculé à chaque fois, sans être enregistré",
  },
  {
    purpose: "Alertes email",
    data: "Préférences, consentement horodaté, révocation et historique de livraison",
    basis: "Consentement ; exécution du service pour les messages strictement transactionnels",
    retention: "Jusqu’au retrait du consentement ; notifications clôturées purgées après 6 mois",
  },
  {
    purpose: "Rappels d’audience",
    data: "Consentement daté et versionné (date, version du texte, date de retrait) ; journal d’envoi (vente, type de rappel, date, état). L’email du compte sert à l’envoi, par Resend",
    basis:
      "Consentement (case non pré-cochée), retirable à tout moment en un clic, dans les réglages ou par le lien de désinscription de chaque email",
    retention:
      "Consentement et date de retrait : tant que le compte existe ; journal d’envoi : 180 jours après sa création, puis suppression à la purge hebdomadaire (au plus 187 jours environ), selon la matrice de conservation",
  },
  {
    purpose: "Nouveautés et offres d’Immojudis par email (au plus deux messages par mois)",
    data: "Consentement daté et versionné (date, version du texte, date de retrait). L’email du compte sert à l’envoi, par Resend",
    basis:
      "Consentement (case non pré-cochée, distincte de celles des alertes et des autres emails), retirable à tout moment en un clic, dans les réglages du compte ou par le lien de désinscription de chaque email",
    retention:
      "Consentement et date de retrait : tant que le compte existe ; suppression avec le compte",
  },
  {
    purpose:
      "Message unique de prise en main de votre compte, le lendemain de l’inscription (le déblocage compris dans le compte gratuit, sans contenu commercial)",
    data: "Email du compte, département de votre première alerte (le lien du message ouvre le catalogue sur ce département), état de l’envoi (date, envoyé ou échec) et, le cas échéant, date de votre opposition. L’envoi passe par Resend",
    basis:
      "Intérêt légitime : vous expliquer une fois l’usage du déblocage compris dans votre compte. Jamais envoyé si vous avez déjà débloqué une vente ou si votre compte a accès à toutes les ventes. Vous pouvez vous y opposer en un clic par le lien « Ne plus recevoir ce message », ou en écrivant à",
    basisEndsWithContact: true,
    retention:
      "Journal d’envoi : 24 mois après l’envoi ; opposition : tant que le compte existe ; suppression avec le compte",
  },
  {
    purpose: "Journal des emails envoyés par Immojudis",
    data: "Pour chaque email envoyé par Immojudis (alertes, rappels, messages liés au compte, au paiement, à une demande de droits ou à une mise en relation, échanges avec des professionnels) : date d’envoi, adresse du destinataire, objet, type de message, lien avec votre compte le cas échéant et état de la remise indiqué par notre prestataire d’envoi (envoyé, remis, différé, rebond, plainte, échec). Le contenu du message n’est pas conservé dans ce journal.",
    basis:
      "Intérêt légitime : contrôler la bonne remise des messages, répondre à vos questions sur un email reçu ou non reçu, détecter les abus, prouver l’envoi et, pour un professionnel, respecter le délai entre deux demandes. Vous pouvez vous opposer pour des raisons tenant à votre situation en écrivant à",
    basisEndsWithContact: true,
    retention:
      "90 jours après l’envoi (suppression à la purge hebdomadaire, soit 97 jours au plus) ; suppression avec le compte. Notre prestataire d’envoi conserve de son côté le contenu des messages et ses propres journaux 30 jours.",
  },
  {
    purpose: "Ventes passées suivies",
    data: "Résumé d’une vente suivie dont l’audience est passée : titre, commune (avec département et code postal), tribunal, type de bien, mise à prix, date d’audience, nom de l’avocat tel qu’il est publié, résultat connu, et votre statut et votre enchère plafond enregistrés. Si vous le notez, le prix final de l’adjudication (facultatif, seulement pour une vente marquée « Remporté » ou « Non remporté ») : c’est une donnée financière personnelle, visible de vous seul et jamais envoyée par email",
    basis:
      "Exécution du contrat : garder la trace d’une vente suivie après le retrait de sa fiche du catalogue",
    retention:
      "Tant que la fiche est gardée après la date de la vente, vos favoris en affichent les données clés (nom court, commune, département, type de bien, tribunal, mise à prix, avocat) et votre enchère plafond ; ensuite, résumé conservé 6 mois après la constitution du résumé, puis suppression à la purge hebdomadaire (jusqu’à 7 jours de plus) ; votre statut, votre enchère plafond et le prix final noté sont effacés du résumé 6 mois après la date d’audience ; suppression à tout moment par la personne, depuis « Mes favoris » ; suppression avec le compte",
  },
  {
    purpose: "Prévenir de l’ouverture de l’offre Analyse",
    data: "Identifiant de compte (l’email du compte sert à l’envoi), date et version du texte de consentement, date de retrait",
    basis:
      "Consentement (clic explicite sur « Me prévenir de l’ouverture »), retirable à tout moment",
    retention:
      "Jusqu’à l’envoi de l’email d’ouverture ou au retrait, puis 30 jours ; 12 mois au plus sans ouverture",
  },
  {
    purpose: "Mise en relation avec un avocat",
    data: "Email du compte, vente concernée (titre, localisation, lien de l’annonce), mode de contact préféré et suivi de la demande",
    basis:
      "Mesures précontractuelles et exécution du service demandé ; la transmission à l’avocat n’a lieu qu’après votre confirmation, au vu du récapitulatif",
    retention:
      "Supprimée avec la fiche de la vente concernée, dans les délais indiqués à la ligne « Annonces de ventes et pièces publiques », ou avec le compte ; l’avocat conserve de son côté les éléments reçus, sous sa propre responsabilité",
  },
  {
    purpose: "Publication professionnelle",
    data: "Identité, pièces et demande du professionnel",
    basis: "Mesures précontractuelles et exécution du service",
    retention:
      "Tant que le compte existe ; la demande et les pièces déposées sont supprimées avec le compte",
  },
  {
    purpose: "Annuaire d’avocats",
    data: "Nom, cabinet, barreau, adresse professionnelle, spécialisations, date de serment et langues des avocats inscrits ; pour les avocats référencés, coordonnées et présentation professionnelles",
    basis:
      "Intérêt légitime à informer le public sur les avocats du barreau compétent ; source : annuaire du Conseil national des barreaux (data.gouv.fr, Licence Ouverte 2.0) ; opposition et rectification par email, sans compte",
    retention:
      "Tant que l’avocat figure dans le jeu de données du CNB (mis à jour périodiquement, les fiches disparues sont supprimées) ; fiches référencées : tant que la fiche est publiée",
  },
  {
    purpose: "Annonces de ventes et pièces publiques",
    data: "Informations sur les biens, parfois sur les personnes citées (noms remplacés par leur rôle autant que possible ; en cas d’oubli, écrivez-nous pour demander le retrait). Le nom et les coordonnées professionnelles (adresse, téléphone, adresse e-mail) de l’organisateur de la vente (avocat, notaire, étude ou service), tels qu’ils sont publiés dans l’annonce d’origine (pour une vente notariale, celle d’immobilier.notaires.fr), sont visibles des personnes connectées à un compte, offre Découverte comprise. Une adresse e-mail masquée par le site d’origine n’est jamais affichée, ni le nom et l’adresse e-mail de la personne qui suit la vente au sein d’une étude ou d’un opérateur (négociateur, responsable). Le texte des annonces et le texte tiré de leurs pièces sont lus par un modèle d’IA d’Anthropic, après remplacement automatique des noms de particuliers par leur rôle (un nom peut échapper à ce filtre), pour relever les caractéristiques de la vente, préparer les lectures détaillées des pièces (offre Analyse et ventes débloquées) et indiquer, pour une liste fermée de treize sujets, ce que l’annonce et les pièces signalent, écartent ou laissent en doute",
    basis: "Intérêt légitime à informer le public",
    retention:
      "Fiche consultable jusqu’à la date de la vente, puis supprimée, en principe dans les 24 heures. Par exception, elle est gardée hors du catalogue : 30 jours après la plus tardive des dates connues, si les sources se contredisent ; 30 jours après l’ouverture, pour une vente en ligne dont la fin n’est pas connue ; 180 jours après l’ancienne date, pour une vente reportée sans nouvelle date. Si aucune date de vente n’est connue, la fiche sortie du catalogue est supprimée au plus tôt 30 jours après la dernière fois où un site d’origine affichait la vente. Elle est gardée plus longtemps, sans être affichée, tant que nous n’avons pas pu vérifier que la vente a disparu de ces sites, ou si une date à venir est écrite dans une annonce, une pièce ou une réponse reçue. Sans date à venir, elle est supprimée au plus tard 180 jours après notre dernière lecture de l’annonce. Certaines données sont ensuite archivées ; opposition et demande de retrait par email, sans compte. Chez Anthropic : 30 jours (voir « Destinataires et sous-traitants »)",
  },
  {
    purpose: "Questions sur le dossier et comparaison de l’annonce aux pièces",
    data: "Sur la fiche d’une vente, à la demande d’un compte (offre Analyse, ou vente débloquée) : le texte de la question que vous posez sur les pièces de la vente ; le texte tiré des pièces et le texte de l’annonce, lus par un modèle d’IA d’Anthropic après remplacement automatique des noms de particuliers par leur rôle (un nom peut échapper à ce filtre) ; le résultat de la comparaison entre l’annonce et les pièces, sans lien avec votre compte. N’écrivez aucune donnée personnelle dans une question",
    basis:
      "Exécution du contrat pour le compte qui pose la question ; intérêt légitime à vérifier l’annonce à partir des pièces publiées pour les personnes citées dans ces pièces, qui peuvent s’y opposer (voir « Votre droit de vous opposer à la lecture automatique des pièces ») : une vente exclue de la lecture automatique n’est lue pour aucune question",
    retention:
      "Question et réponse : non conservées par Immojudis au-delà de l’affichage ; compteurs de demandes rattachés au compte et à une empreinte de l’adresse IP, sans le texte ; décompte quotidien des demandes selon leur issue (réponse servie, retenue par nos contrôles, indisponible, refusée), sans compte, sans vente ni texte : 90 jours. Résultat de la comparaison : 180 jours. Chez Anthropic : 30 jours (voir « Destinataires et sous-traitants »)",
  },
  {
    purpose: "Lecture automatique des pièces des ventes",
    data: "Pages des pièces publiées avec l’annonce d’une vente judiciaire (cahier des conditions de vente, procès-verbal descriptif, diagnostics), lues par un modèle d’IA d’Anthropic sans que les noms en soient retirés : identité des parties à la procédure et des occupants qui y figurent, situation d’occupation du bien. Valeurs relevées pour la fiche : surface, terrain, nombre de pièces, occupation, dates de visite. Source : les pièces publiées avec l’annonce",
    basis:
      "Intérêt légitime à compléter la fiche de la vente à partir des pièces publiées avec l’annonce. Vous pouvez vous y opposer à tout moment, pour des raisons tenant à votre situation, en écrivant à",
    basisEndsWithContact: true,
    retention:
      "Celle des pièces, comme pour les annonces de ventes : voir cette ligne. Chez Anthropic : 30 jours (voir « Destinataires et sous-traitants »)",
  },
  {
    purpose: "Photos du bien tirées des pièces des ventes",
    data: "Photos trouvées dans les pièces jointes à l’annonce d’une vente (cahier des conditions de vente, procès-verbal descriptif dressé par un commissaire de justice, anciennement huissier de justice), ajoutées à la galerie de la vente : 12 au plus par vente, sans leurs métadonnées (ni position, ni appareil, ni date de prise de vue). Les photos d’un procès-verbal montrent l’intérieur du bien : des effets personnels, parfois une personne, peuvent y apparaître",
    basis:
      "Intérêt légitime à informer le public sur les ventes à partir des pièces publiées avec l’annonce. Si vous figurez sur une photo, ou si l’on y voit vos effets personnels, vous pouvez en demander le retrait par email, sans compte",
    retention:
      "Tant que la vente est au catalogue : supprimées peu après sa sortie, quand sa date est passée ou qu’elle est reportée, même si la fiche est gardée plus longtemps ; au plus tard à la suppression de la fiche ; suppression aussi quand la pièce n’est plus jointe à l’annonce ; retrait sur demande, au plus tard un mois après sa réception",
  },
  {
    purpose: "Cartographie et géocodage (Mapbox, IGN)",
    data: "Adresse ou lieu saisi pour chercher autour d’un point, position et zoom de la carte, adresse IP et données techniques du navigateur, transmises à Mapbox pour afficher cartes et vignettes. Si Mapbox ne répond pas ou ne trouve pas l’adresse, l’adresse que vous saisissez est transmise à l’API Adresse de la Base Adresse Nationale (service public exploité par l’IGN), avec votre adresse IP. Les cartes cadastrales sont chargées depuis la Géoplateforme de l’IGN (data.geopf.fr), qui reçoit votre adresse IP et la zone affichée.",
    basis:
      "Exécution du service demandé (afficher la carte, chercher autour d’une adresse) et intérêt légitime à proposer une cartographie",
    retention:
      "Pas de conservation propre à ce traitement par Immojudis ; durée de conservation de Mapbox et de l’IGN selon leurs conditions",
  },
  {
    purpose:
      "Professionnels contactés par Immojudis (avocats, notaires, services de l’État, commissaires de justice, gestionnaires, organisateurs de ventes)",
    data: "Nom, fonction si elle est connue, cabinet, étude ou service, adresse professionnelle, source de l’adresse (type, lien et date de relevé) ; nom, fonction et coordonnées de la personne qui répond à sa place ; annonce, questions, messages, réponses, pièces et décisions de validation, prises par un membre de l’équipe ou, pour la publication automatique, par un modèle d’IA ; valeurs transmises et affichées sur la fiche de la vente, sans nom ; pièces transmises jamais diffusées (la fiche indique seulement le type de pièce, la qualité de l’expéditeur, la date de réception et, pour une valeur tirée d’une pièce, la page d’où elle vient) ; réponses et pièces jointes lues par un modèle d’IA d’Anthropic (une pièce est lue par morceaux, dans la limite de 300 pages et d’un plafond de lecture par pièce), après retrait automatique des noms, signatures, numéros de téléphone et adresses e-mail des textes (les photos jointes sont réduites, réenregistrées en JPEG et privées de leurs métadonnées, sans filtre sur leur contenu) ; date du premier relevé de l’adresse ; pour un envoi automatique, trace de l’envoi (date, contrôles passés, empreinte du texte), sans adresse",
    basis:
      "Intérêt légitime à publier des informations exactes sur les ventes ; un outil prépare les messages, et chaque message est validé par un membre de l’équipe, sauf les messages envoyés automatiquement à un professionnel ou à un service qui intervient dans la vente (voir plus bas). Certaines informations d’une réponse par email du professionnel qui suit la vente (avocat poursuivant, notaire, service de l’État, commissaire de justice ou organisateur), pièces jointes comprises, peuvent être publiées sur décision d’un modèle d’IA, sans vérification humaine préalable (voir plus bas) ; les autres informations reçues ne sont publiées qu’après vérification humaine. Les messages ne contiennent aucune offre commerciale. La liste d’opposition (adresse et identité professionnelle) est conservée en application de l’obligation de respecter le droit d’opposition (art. 21 RGPD).",
    retention:
      "Adresse relevée à la collecte de l’annonce et non utilisée pour un envoi : conservée tant que le détail de l’annonce est relu, jamais rafraîchie après la date de la vente, et supprimée au plus tard 28 jours après la dernière consultation de l’annonce (purge hebdomadaire, seuil de 21 jours) ; demande jamais envoyée : 28 jours au plus après sa création ; 12 mois si le professionnel ne répond pas, 24 mois après le dernier échange s’il répond ; si la vente est supprimée du site avant, le contenu de la demande et de la réponse est effacé, et seuls restent l’adresse, l’identité professionnelle (fonction, nom, barreau ou ville), l’état de la demande, ses dates, celle de la réponse et son effet sur le délai avant une nouvelle demande : 90 jours après la réponse ou, sans réponse, 6 mois après la demande (purge hebdomadaire : une semaine de plus au plus), pour respecter les délais annoncés ; cette trace n’est pas gardée pour un greffe ; exception : une réponse qui pouvait être une opposition ou une demande sur ses données, et que nous n’avions pas encore relue, est enregistrée comme une opposition, et son texte est gardé avec les demandes de droits (voir la ligne « Exercice des droits et rétractation ») ; pièces jointes reçues, texte qui en est tiré et informations en attente de relecture : supprimés avec la fiche de la vente, dans les délais indiqués à la ligne « Annonces de ventes et pièces publiques », et au plus tard 12 mois après la demande sans réponse ou 24 mois après le dernier échange ; journal des décisions de publication automatique (information concernée, décision, motif, version de la règle, date, sans le texte du message ni de la pièce) : supprimé avec la fiche de la vente ; adresses invalides (rebond permanent) : 12 mois ; adresse et identité signalées comme « mauvais destinataire » : 24 mois ; information affichée sur une fiche : supprimée avec la fiche, ou plus tôt sur demande de retrait ou opposition ; liste d’opposition : au moins 3 ans après l’opposition, puis tant que l’agent d’information est exploité, avec revue annuelle ; journal de l’envoi automatique, sans adresse : 5 ans ; chez Anthropic : 30 jours (voir « Destinataires et sous-traitants »)",
  },
  {
    purpose: "Formulaire de contact",
    data: "Nom, email, sujet et message saisis dans le formulaire",
    basis: "Intérêt légitime à répondre aux messages reçus",
    retention:
      "12 mois après le dernier échange, puis suppression ; en cas de litige ou de réclamation, le temps de la procédure puis, en archive à accès restreint, 5 ans au plus",
  },
  {
    purpose: "Mesure, qualité et exploitation",
    data: "Événements de parcours du navigateur, agrégés et à valeurs fermées, sans identifiant de personne ni de compte (mesurés avec Vercel Analytics, sans cookie) ; performances, identifiants techniques, erreurs et état des traitements",
    basis: "Intérêt légitime à améliorer, sécuriser et maintenir Immojudis",
    retention:
      "Journaux applicatifs et données techniques : 24 mois au plus, conformément à la matrice de conservation ; données de mesure conservées par Vercel selon sa propre durée",
  },
  {
    purpose: "Mesure du parcours des personnes connectées",
    data: "Identifiant de compte, type d’événement (vente débloquée, quota atteint, valeur de référence servie pour une vente, export vers un calendrier, détail d’un repère « Pépite » servi, clic sur un lien d’un email d’alerte ou de rappel), détail à valeurs fermées, vente concernée et date. Aucun texte libre, aucune adresse IP. L’équipe ne les consulte qu’en chiffres agrégés. Les liens des emails d’alertes et de rappels passent par une adresse d’Immojudis qui note le clic, puis vous envoie vers la vente ou le fichier de calendrier ; un antivirus ou l’aperçu d’une messagerie peut ouvrir le lien et compter comme un clic",
    basis:
      "Intérêt légitime à comprendre quelles fonctions servent et à améliorer le service. L’interrupteur de mesure d’audience de cette page ne couvre pas ces événements : vous pouvez vous y opposer depuis /mes-droits (demande d’opposition) ou par écrit, à l’adresse de contact indiquée en tête de cette page",
    retention:
      "90 jours après l’événement (purge hebdomadaire : au plus environ 97 jours) ; suppression avec le compte. Cette durée est propre à ces événements : le journal d’usage des quotas est conservé 24 mois",
  },
  {
    purpose: "Retours « Utile » ou « Pas pertinent » sur les signaux d’une vente",
    data: "Identifiant de compte, vente, signal concerné (écart au marché, points à vérifier ou repère « Pépite »), réponse « Utile » ou « Pas pertinent », motif choisi dans une liste fermée, date. Aucun texte libre, aucune adresse IP. Sans compte, rien n’est enregistré",
    basis:
      "Intérêt légitime à vérifier que les signaux affichés sont pertinents et à arrêter un repère dont la précision se dégrade. Vous pouvez vous y opposer depuis /mes-droits (demande d’opposition) ou par écrit, à l’adresse de contact indiquée en tête de cette page",
    retention:
      "90 jours après le retour ; suppression avec le compte ; si la vente est supprimée du site, le lien avec la vente est coupé et la ligne est gardée jusqu’à ses 90 jours",
  },
  {
    purpose: "Instantanés d’estimation de marché avant l’audience",
    data: "Type de vente, tribunal, département, type de bien, mise à prix, jour d’audience, estimation de marché et indicateurs de qualité, résultat du repère « Pépite » à cet instant ; pour une vente notariale dont la source a publié le résultat, prix d’adjudication. Ni adresse, ni identifiant de vente en clair, ni donnée de compte : ces informations sont pseudonymisées, mais elles peuvent permettre, par recoupement avec l’annonce publique, de retrouver une vente et donc, parfois, un vendeur particulier. Elles sont traitées comme des données personnelles : pour exercer vos droits sur un instantané, indiquez le lien de l’annonce dans votre demande",
    basis:
      "Intérêt légitime à mesurer la précision des estimations et du repère « Pépite » face aux prix d’adjudication. Vous pouvez vous y opposer depuis /mes-droits (demande d’opposition) ou par écrit, à l’adresse de contact indiquée en tête de cette page",
    retention:
      "36 mois après la date d’audience, puis suppression à la purge hebdomadaire (jusqu’à 7 jours de plus)",
  },
  {
    purpose: "Mesure d’audience par Google Analytics (avec votre accord)",
    data: "Identifiant aléatoire déposé en cookie, pages consultées (adresse nettoyée par le site avant envoi : sans jeton de partage ni code de connexion), quatre étapes si vous les franchissez (compte confirmé, alerte créée, clic vers un achat, paiement réussi) avec le type d’achat (vente à l’unité ou abonnement), sans l’adresse de la page, votre nom, votre email, l’identifiant de votre compte ni le montant payé, provenance de la visite, appareil et navigateur, ville approximative ; aucun signal publicitaire ni recoupement avec un compte Google",
    basis:
      "Consentement, demandé par le bandeau et retirable à tout moment sur cette page ; sans accord, Google Analytics n’est pas chargé",
    retention:
      "Cookies : 13 mois au plus, sans prolongation à chaque visite ; choix d’accord ou de refus : 6 mois au plus dans le navigateur (accord redemandé plus tôt si les données transmises ou leur usage changent) ; données conservées par Google selon la durée réglée dans notre compte Google Analytics",
  },
  {
    purpose: "Repère « Pépite » : contrôle du risque d’inondation d’une vente",
    data: "Coordonnées géographiques d’une vente (jamais celles d’un visiteur ni les données d’un compte), transmises aux services de l’État ; résultat du contrôle conservé pour chaque vente (les coordonnées ne sont pas copiées ; la position n’est gardée que sous la forme d’une empreinte, une pseudonymisation)",
    basis:
      "Intérêt légitime à informer le public sur des ventes publiques avec un repère fiable. Opposition et retrait par email, sans compte",
    retention: "Supprimé avec la vente",
  },
  {
    purpose: "Dossier du terrain d’une vente",
    data: "Références cadastrales, surface et contour des parcelles, urbanisme et risques publics, caractéristiques du bâtiment (année de construction, usage, niveaux, logements, matériaux, emprise au sol, hauteur) tirées de données publiques. Nous n’y enregistrons pas le nom du propriétaire, mais une parcelle peut permettre de le retrouver. Si une pièce de la vente cite la parcelle, nous gardons aussi les numéros de parcelle, la surface écrite, le type et l’adresse de la pièce et la page, sans nom ni phrase",
    basis: "Intérêt légitime à informer les acheteurs ; opposition par email, sans compte",
    retention: "Supprimé avec la fiche de la vente",
  },
  {
    purpose: "Diagnostic de performance énergétique (DPE) publié par l’ADEME",
    data: "Position d’une vente à venir (jamais celle d’un visiteur ni les données d’un compte), transmise à l’ADEME pour rechercher un diagnostic publié. Pour une vente, seul le diagnostic rapproché de son adresse est retenu : numéro, dates, classes énergie et climat, surface, type de bien, étage et, si la vente a plusieurs numéros de rue, celui du diagnostic. L’adresse et la surface cherchées ne sont gardées que sous la forme d’une empreinte, une pseudonymisation. La fiche présente ce diagnostic comme une donnée publique, qui peut concerner un autre logement à cette adresse",
    basis:
      "Intérêt légitime à informer le public sur les ventes à partir de données publiques. Vous pouvez demander la correction ou le retrait de ce diagnostic par email, sans compte",
    retention: "Supprimé avec la vente",
  },
  {
    purpose: "Exercice des droits et rétractation",
    data: "Email, type de demande, message, vérification, décisions et dates de traitement",
    basis: "Obligation légale et défense des droits",
    retention: "Demandes clôturées supprimées après 5 ans",
  },
] as const;

export function PrivacyPage({
  courtRegistryDailyCap = COURT_REGISTRY_DAILY_CAP_DEFAULT,
}: {
  /** Plafond quotidien de messages aux greffes par tribunal, lu dans la configuration par la page serveur. */
  courtRegistryDailyCap?: number;
} = {}) {
  const publisher = publicLegalPublisher();

  return (
    <main className="liquid-page min-h-screen px-4 py-10 text-foreground sm:px-6">
      <article className="mx-auto max-w-5xl">
        <header className="glass-shell rounded-lg p-6 sm:p-8">
          <div className="text-[11px] font-semibold uppercase tracking-[0.28em] text-gold">
            Données personnelles
          </div>
          <h1 className="mt-4 font-display text-4xl leading-tight sm:text-5xl">
            Politique de confidentialité
          </h1>
          <p className="mt-4 max-w-3xl text-sm leading-relaxed text-muted-foreground">
            Version {LEGAL_DOCUMENTS.privacy.version}, en vigueur le{" "}
            {LEGAL_DOCUMENTS.privacy.effectiveDate}. Cette page explique quelles données sont
            utilisées, pourquoi, pendant combien de temps et comment exercer vos droits.
          </p>
        </header>

        <div className="mt-6 space-y-4 text-sm leading-relaxed text-muted-foreground">
          <PrivacySection title="Responsable du traitement et contact">
            <p>
              Le responsable du traitement est {legalValue(publisher.entityName)}, situé à{" "}
              {legalValue(publisher.address)}. Pour toute question :{" "}
              {legalValue(publisher.contactEmail)} ou {legalValue(publisher.contactPhone)}. Les{" "}
              <Link to="/legal" className="text-gold underline">
                mentions légales
              </Link>{" "}
              complètent cette identification.
            </p>
          </PrivacySection>

          <PrivacySection title="Traitements, bases juridiques et durées">
            <div
              className="overflow-x-auto"
              tabIndex={0}
              role="region"
              aria-label="Tableau des traitements, bases juridiques et durées de conservation"
            >
              <table className="min-w-[760px] border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-white/15 text-foreground">
                    <th className="px-2 py-3">Finalité</th>
                    <th className="px-2 py-3">Données principales</th>
                    <th className="px-2 py-3">Base juridique</th>
                    <th className="px-2 py-3">Conservation</th>
                  </tr>
                </thead>
                <tbody>
                  {processingRows.map((row) => (
                    <tr key={row.purpose} className="border-b border-white/10 align-top">
                      <td className="px-2 py-3 font-semibold text-foreground">{row.purpose}</td>
                      <td className="px-2 py-3">{row.data}</td>
                      <td className="px-2 py-3">
                        {row.basis}
                        {"basisEndsWithContact" in row ? (
                          <> {legalValue(publisher.contactEmail)}.</>
                        ) : null}
                      </td>
                      <td className="px-2 py-3">{row.retention}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </PrivacySection>

          <PrivacySection title="Professionnels contactés par Immojudis (avocats, notaires, services de l’État, commissaires de justice, gestionnaires, organisateurs de ventes)">
            <p>
              Pour obtenir une information sur une vente, Immojudis peut écrire à l’avocat, au
              notaire, au service de l’État, au commissaire de justice, au gestionnaire ou à
              l’organisateur que l’annonce désigne. Nous utilisons son nom, sa fonction et son
              adresse professionnelle, relevés dans l’annonce publique de la vente, dans une autre
              annonce publique du même professionnel, dans un annuaire professionnel officiel
              (annuaire des avocats du CNB, annuaires de certains barreaux, annuaire des
              commissaires de justice) ou sur le site de son cabinet ou de son étude. Le nom d’un
              avocat peut aussi nous être donné par le greffe du tribunal ou par un professionnel
              qui nous répond. La source et la date de relevé sont indiquées dans chaque demande.
              Nous écrivons d’abord à l’adresse du cabinet, de l’étude ou du service. Si l’annonce
              n’en donne aucune, nous pouvons écrire à la personne qu’elle nomme pour suivre la
              vente, par exemple le négociateur de l’étude ou le responsable de la vente chez
              l’opérateur : son nom et son adresse professionnelle sont alors conservés en interne
              et jamais publiés. Base juridique : intérêt légitime à publier des informations
              exactes sur les ventes. Les messages ne contiennent aucune offre commerciale. Chaque
              message est relu et validé par un membre de l’équipe avant son envoi, sauf les envois
              automatiques décrits ci-dessous. Ces adresses et nos échanges ne servent jamais à
              proposer ou vendre la mise en avant payante d’Immojudis, ni au classement des avocats,
              ni à la mise en relation.
            </p>
            <p className="mt-3">
              Les adresses professionnelles figurant dans les annonces publiées sur Licitor et sur
              Avoventes, dont l’adresse e-mail est masquée par le site, sont relevées
              automatiquement lors de la collecte de l’annonce, avec l’accord écrit de chacun de ces
              sites ; elles sont conservées en interne et jamais publiées. Elles peuvent recevoir
              nos demandes d’information, y compris les envois automatiques décrits ci-dessous, dans
              les mêmes conditions que les autres adresses professionnelles : seule est utilisée
              l’adresse d’un professionnel que l’annonce désigne pour la vente (avocat, notaire,
              commissaire de justice, service ou organisateur) ; chaque demande donne l’information
              prévue par l’article 14 du RGPD (source et date de relevé de l’adresse) ; l’opposition
              décrite ci-dessous s’applique ; l’envoi automatique n’envoie qu’une demande au plus
              par période de 30 jours (ce délai peut être plus court si vous répondez, voir plus
              bas), sans relance. Une adresse relevée à la collecte de l’annonce et non utilisée
              pour un envoi est conservée tant que le détail de l’annonce est relu, jamais
              rafraîchie après la date de la vente, et supprimée au plus tard 28 jours après la
              dernière consultation de l’annonce (purge hebdomadaire, seuil de 21 jours). Même si
              nous ne vous avons jamais écrit, vous pouvez demander si nous avons votre adresse, la
              faire effacer ou vous opposer, en écrivant à {legalValue(publisher.contactEmail)}. Les
              données d’un échange sont conservées 12 mois si vous ne répondez pas, 24 mois après le
              dernier échange si vous répondez. Si la vente est supprimée du site avant, nous
              effaçons le contenu de l’échange. Outre le journal des emails (voir plus bas), nous ne
              gardons que votre adresse, votre identité professionnelle, l’état et les dates de la
              demande et de votre réponse, et l’effet de celle-ci sur le délai avant une nouvelle
              demande, pour respecter ces délais : 90 jours après votre réponse ou, sans réponse, 6
              mois après la demande (une semaine de plus au plus, le temps de la purge
              hebdomadaire). Exception : si votre réponse pouvait être une opposition ou une demande
              sur vos données et que nous ne l’avions pas encore relue, nous l’enregistrons comme
              une opposition et gardons son texte avec les demandes de droits, pour la traiter (voir
              la ligne « Exercice des droits et rétractation » du tableau).
            </p>
            <p className="mt-3">
              Recherche d’une adresse manquante. Si l’annonce ne donne aucune adresse utilisable, un
              outil d’Immojudis peut chercher celle de l’avocat poursuivant à deux endroits
              seulement : une autre annonce publique de moins de six mois, qui porte le même nom et
              le même numéro de téléphone, ou le site du cabinet, si l’annonce le cite. Il lit alors
              quelques pages publiques de ce site, en respectant ses règles d’accès automatisé
              (fichier robots.txt). L’adresse trouvée est conservée en interne, jamais publiée, et
              supprimée dans les mêmes délais que les autres adresses relevées ; chaque demande
              indique où elle a été trouvée. Aucune recherche n’est faite si une opposition est
              enregistrée au nom de l’avocat, et nous n’écrivons jamais à une adresse couverte par
              une opposition.
            </p>
            <p className="mt-3">
              Vos réponses et leurs pièces jointes sont lues par un modèle d’IA d’Anthropic, qui
              aide à les classer et à y repérer les informations sur la vente ; pour certaines de
              ces informations, il décide aussi de leur publication automatique (voir plus bas). Une
              pièce jointe est lue par morceaux, dans la limite de 300 pages et d’un plafond de
              lecture par pièce : une pièce longue peut donc n’être lue qu’en partie. Avant l’envoi,
              les noms, les signatures, les numéros de téléphone et les adresses e-mail sont retirés
              automatiquement des textes ; ce filtre peut laisser passer un nom. Les photos jointes
              sont réduites à 1 600 pixels au plus, réenregistrées en JPEG et privées de leurs
              métadonnées (EXIF, dont la position GPS) ; leur contenu n’est pas filtré. Certains de
              nos premiers messages nommaient un autre prestataire d’IA : les réponses à ces
              messages peuvent aussi être lues par ce modèle d’Anthropic. Le lieu de stockage des
              données, les conditions dans lesquelles Anthropic fait appel à des sous-traitants et
              la durée de conservation sont indiqués dans « Destinataires et sous-traitants ».
            </p>
            <p className="mt-3">
              Les informations qu’un professionnel nous transmet (par exemple la surface, le nombre
              de pièces, l’occupation, la mise à prix ou la date de la vente), dans le corps du
              message ou dans une pièce jointe, peuvent compléter ou corriger la fiche publique de
              la vente, après relecture, ou sans relecture préalable dans le cas de la publication
              automatique décrite plus bas. Ces valeurs sont affichées sans votre nom. Pour une
              information venue du professionnel qui suit la vente (avocat poursuivant, notaire,
              service de l’État, commissaire de justice ou organisateur), la fiche peut indiquer la
              qualité du professionnel ou de la structure contactés et la date du message, et
              rappelle de la vérifier dans le cahier des conditions de vente ou le cahier des
              charges : comme la fiche nomme par ailleurs l’organisateur de la vente, ce
              professionnel peut rester identifiable. Une photo transmise peut aussi être ajoutée à
              la fiche, après relecture par l’équipe. Une pièce transmise, par exemple un cahier des
              conditions de vente, n’est jamais diffusée : le fichier reste interne. La fiche
              indique seulement qu’une pièce de ce type a été transmise, avec la qualité de
              l’expéditeur et la date de réception, et, pour une valeur tirée de cette pièce, la
              page d’où elle vient. Les données personnelles que contient la pièce, par exemple le
              nom de la personne dont le bien est saisi ou celui des créanciers, ne sont ni publiées
              ni affichées. Vous pouvez à tout moment, sans motif, demander le retrait de ce que
              vous nous avez transmis, en répondant à notre message ou en écrivant à{" "}
              {legalValue(publisher.contactEmail)} : nous le retirons alors de la fiche, au plus
              tard un mois après réception de votre demande. Ce qui est affiché disparaît aussi avec
              la fiche, dans les délais indiqués à la ligne « Annonces de ventes et pièces publiques
              ». Nos journaux internes gardent la trace de la valeur publiée, de sa date de
              réception et de la qualité de l’expéditeur (par exemple avocat poursuivant ou
              notaire), sans votre nom ni votre adresse, pour pouvoir répondre de son origine. Le
              journal des publications est supprimé avec la fiche ; l’historique des modifications
              de la fiche est conservé 12 mois après chaque modification. Les durées des pièces
              jointes, des informations en attente de relecture et du journal des décisions de
              publication automatique sont indiquées plus bas (« Publication automatique de
              certaines informations »).
            </p>
            <p className="mt-3">
              Si une autre personne répond à votre place (un collègue, un collaborateur, un agent du
              greffe), nous conservons son nom, sa fonction, ses coordonnées et son message, tels
              qu’elle nous les donne, pour la même raison et pendant la même durée. Son message est
              lu par le même modèle d’IA. Son nom n’est jamais affiché. Pour s’opposer ou exercer
              ses droits, elle peut écrire à {legalValue(publisher.contactEmail)}.
            </p>
            <p className="mt-3">
              Vous pouvez vous opposer à tout moment, sans motif, par le lien « Ne plus être
              contacté » de chaque message ou à {legalValue(publisher.contactEmail)}. Votre
              opposition est enregistrée et vaut pour tous nos canaux. Elle vaut pour votre adresse
              et pour votre identité professionnelle : nous ne vous écrirons pas non plus à une
              autre adresse. Faite depuis l’adresse de contact d’un cabinet, d’une étude ou d’un
              service, elle vaut pour toutes les adresses que nous pouvons rattacher avec certitude
              à cette structure : celles du même nom de domaine, pour un cabinet, une étude ou un
              service doté de son propre nom de domaine, ou, pour une étude notariale, celles du
              même numéro d’office. Elle ne s’étend pas aux autres adresses d’une messagerie
              partagée (par exemple avocat.fr, ou notaires.fr sans numéro d’office). Pour un service
              de l’État, dont les adresses partagent le domaine gouv.fr, elle vaut pour l’adresse du
              service, mais pas pour les adresses nominatives de ses agents : chacun d’eux peut
              s’opposer de la même façon. Elle vaut aussi demande de retrait des informations que
              vous nous avez transmises : nous les retirons de la fiche dans le même délai. Les
              échanges déjà intervenus sont conservés jusqu’au terme indiqué plus haut (12 ou 24
              mois) ou, si elle vient avant, jusqu’à la suppression de la vente, seulement pour
              pouvoir répondre d’une réclamation, puis supprimés. Seules votre adresse, votre
              identité professionnelle et la date de votre opposition sont gardées au-delà, pour ne
              plus vous solliciter. La trace gardée après la suppression d’une vente est effacée dès
              l’enregistrement de votre opposition, ou lorsque nous traitons votre demande
              d’effacement, au plus tard un mois après sa réception. Si vous nous répondez que notre
              message ne vous concernait pas, votre adresse et, si nous la connaissons, votre
              identité professionnelle (fonction, nom, barreau ou ville) sont gardées 24 mois, pour
              qu’aucun message ne vous soit plus préparé automatiquement, et un membre de l’équipe
              vérifiera avant toute nouvelle prise de contact. Pour ne plus du tout être contacté,
              utilisez le lien « Ne plus être contacté ». Vous pouvez aussi demander l’accès, la
              rectification, l’effacement ou la limitation du traitement, et saisir la CNIL. Pour
              exercer ces droits, écrivez à {legalValue(publisher.contactEmail)} ; aucun compte
              n’est nécessaire.
            </p>
            <p className="mt-3">
              Envoi automatique. Depuis le {PRIVACY_AUTOPILOT_EFFECTIVE_DATE}, une partie de nos
              demandes est envoyée automatiquement par un outil d’Immojudis, sans relecture humaine
              avant l’envoi. D’abord réservé à l’avocat poursuivant, cet envoi peut aussi, depuis le{" "}
              {PRIVACY_AUTOPILOT_RECIPIENTS_EFFECTIVE_DATE}, être adressé au notaire, au service de
              l’État, au commissaire de justice, au gestionnaire ou à l’organisateur de la vente et,
              lorsqu’aucun professionnel n’est connu pour une vente judiciaire, au greffe du
              tribunal. Si l’annonce ne donne aucune autre adresse, il peut aussi être adressé à la
              personne qu’elle nomme pour suivre la vente, par exemple un négociateur. Il est ouvert
              progressivement, par type de destinataire. L’adresse utilisée figure dans l’annonce
              publique de la vente, y compris une adresse masquée sur Licitor ou Avoventes, ou vient
              de la recherche d’une adresse manquante (voir plus haut) ou, pour un greffe, de notre
              référentiel des tribunaux. Une adresse de messagerie grand public (par exemple Gmail,
              Orange ou Free) n’est utilisée que si la rubrique de contact de l’annonce donne le nom
              et la profession d’un avocat, d’un notaire ou d’un commissaire de justice. Ne
              reçoivent jamais de message automatique : un contact dont le rôle n’est pas établi et
              une adresse saisie par l’équipe. Le message suit un modèle fixe, qui n’est pas rédigé
              par une IA, et ne pose que des questions d’une liste fermée sur les informations
              absentes de l’annonce. Sauf pour un greffe, l’outil n’envoie une demande que si
              l’adresse a été relevée pour la première fois il y a moins de 30 jours, ou si nous
              vous avons déjà écrit, et au plus une demande par période de 30 jours. Si vous
              répondez et que notre demande l’annonçait, la suivante, au sujet d’une autre vente,
              peut partir au plus tôt 7 jours après votre réponse, dans la limite de trois demandes
              par période de 30 jours. Si notre demande ne l’annonçait pas, ou si votre réponse
              exprime un refus ou une réserve, l’outil n’envoie plus de demande pendant 90 jours
              après votre réponse. Un greffe reçoit au plus un message automatique par période de 7
              jours. Il n’y a jamais de relance. Après deux messages restés sans réponse en 6 mois,
              l’outil n’envoie plus de demande pendant les 6 mois qui suivent le second. Il respecte
              des plafonds quotidiens, n’écrit qu’en semaine aux heures de bureau, et s’arrête de
              lui-même en cas de plainte, de rebonds ou d’oppositions en nombre anormal ; après une
              simple panne technique, il se met en pause et peut reprendre seul. Cet envoi ne
              produit aucun effet juridique à votre égard et ne vous affecte pas de manière
              importante : selon notre analyse, il ne s’agit pas d’une décision automatisée au sens
              de l’article 22 du RGPD. Répondre reste facultatif. Si vous répondez « mauvais
              destinataire », l’outil ne vous écrit plus pendant 24 mois et l’envoi automatique, au
              moins pour votre type de contact ou, si votre adresse a été retrouvée par notre
              recherche, pour les adresses trouvées ainsi, est suspendu jusqu’à vérification par
              l’équipe. Vos réponses et leurs pièces jointes sont lues avec l’aide d’un outil d’IA ;
              certaines informations transmises par le professionnel qui suit la vente, y compris
              dans une pièce jointe, peuvent être publiées sans vérification préalable par un membre
              de l’équipe (voir ci-dessous). L’opposition, les durées de conservation et les droits
              décrits ci-dessus s’appliquent de la même façon.
            </p>
            <p className="mt-3">
              Message de remerciement. Si l’avocat poursuivant répond par email à une demande qui
              annonçait ce message, un outil d’Immojudis peut lui envoyer automatiquement, sans
              relecture humaine avant l’envoi, un seul message de remerciement par demande, en
              principe le jour ouvré suivant. Ce message suit un modèle fixe, qui n’est pas rédigé
              par une IA ; il ne contient ni question ni offre commerciale. Il s’ajoute à la demande
              et ne change pas le délai avant une nouvelle demande. Il n’est pas envoyé après une
              opposition, une demande de retrait ou le signalement d’une erreur de destinataire.
              Base juridique : intérêt légitime à accuser réception de votre réponse et à vous
              permettre de la corriger. L’opposition, les durées de conservation et les droits
              décrits ci-dessus s’appliquent de la même façon.
            </p>
            <p className="mt-3">
              Publication automatique de certaines informations. Certaines informations d’une
              réponse, écrites dans le corps du message ou dans une pièce jointe, peuvent être
              publiées sur la fiche de la vente sans relecture préalable par un membre de l’équipe.
              Une pièce jointe qui n’a pas pu être lue en entier n’est jamais utilisée pour une
              publication automatique : ses informations restent relues par l’équipe. La décision de
              les publier est prise par un modèle d’IA d’Anthropic (Claude Haiku 5.5 à la date de
              cette version), le prestataire qui lit déjà les réponses (voir « Destinataires et
              sous-traitants »), après des contrôles automatiques. Seule est prise en compte une
              réponse par email du professionnel à qui nous avons écrit (avocat poursuivant,
              notaire, service de l’État, commissaire de justice ou organisateur de la vente),
              envoyée depuis l’adresse contactée, ou depuis une autre adresse du même nom de domaine
              si ce domaine est propre à sa structure, et dont l’authenticité est vérifiée
              automatiquement (contrôles DKIM et DMARC). Seules les informations d’une liste fermée
              peuvent être publiées ainsi : la surface, la surface du terrain, le nombre de pièces,
              la mise à prix, l’occupation du bien et les dates de visite (date et heure précises, à
              venir et avant la vente). Une information n’est publiée ainsi que si la fiche ne la
              donne pas encore et si rien ne la contredit ; une date de visite peut s’ajouter à
              celles de la fiche, si elle est écrite dans le corps du message. Parmi les pièces
              jointes, seuls un cahier des conditions de vente ou des conditions de vente peuvent
              servir à une publication automatique. La valeur publiée est celle qui est écrite dans
              votre message ou dans la pièce, sans modification par l’IA ; une date de visite est
              réécrite sous une forme fixe, avec un rappel de la confirmer auprès du contact. La
              pièce elle-même n’est jamais diffusée, et les données personnelles qu’elle contient ne
              sont ni publiées ni affichées (voir plus haut). Les photos, les dépôts dans l’espace
              privé du dossier et les réponses d’un greffe, d’un contact dont le rôle n’est pas
              établi, d’une adresse saisie par l’équipe ou d’un expéditeur d’une autre structure ne
              sont jamais publiés automatiquement : ils restent relus par l’équipe. Chaque décision
              est enregistrée dans un journal. Les pièces jointes reçues, le texte qui en est tiré
              et les informations en attente de relecture sont supprimés avec la fiche de la vente,
              dans les délais indiqués à la ligne « Annonces de ventes et pièces publiques », et au
              plus tard 12 mois après notre demande si le professionnel ne répond pas, ou 24 mois
              après le dernier échange s’il répond. Le journal des décisions de publication
              automatique (information concernée, décision, motif, version de la règle, date, sans
              le texte du message ni de la pièce) est supprimé avec la fiche de la vente, dans les
              mêmes délais. Un membre de l’équipe peut retirer à tout moment une information
              publiée, et la publication automatique peut être arrêtée immédiatement. La réponse à
              un message qui annonçait une relecture par l’équipe reste relue. L’information publiée
              s’affiche comme les autres informations transmises : sans votre nom, avec votre
              qualité (par exemple avocat poursuivant ou notaire) et la date de votre message et,
              pour une information tirée d’une pièce jointe, le type de pièce et la page d’où elle
              vient (voir plus haut). Vous pouvez à tout moment, sans motif, en demander le retrait
              ou la correction, en répondant à notre message ou en écrivant à{" "}
              {legalValue(publisher.contactEmail)} : nous la retirons au plus tard un mois après
              réception de votre demande. Votre opposition, décrite plus haut, vaut aussi demande de
              retrait. Cette décision porte sur une information relative au bien vendu, et non sur
              vous : selon notre analyse, elle ne produit pas d’effet juridique à votre égard et ne
              vous affecte pas de manière importante au sens de l’article 22 du RGPD. Si vous
              estimez le contraire, écrivez-nous : un membre de l’équipe réexaminera la publication.
            </p>
            <p className="mt-3">
              Lorsqu’une vente judiciaire n’indique aucune adresse d’avocat, Immojudis peut écrire à
              l’adresse de contact du greffe du tribunal concerné, tirée de son référentiel des
              tribunaux, après validation par un membre de l’équipe ou, si aucun professionnel n’est
              connu pour la vente, par l’envoi automatique décrit plus haut, pour demander qui est
              l’avocat poursuivant de la vente ou, à défaut, où et selon quelles modalités un
              candidat acquéreur peut consulter le cahier des conditions de vente. Aucune pièce
              n’est demandée au greffe. Nous envoyons au plus un message par vente et, par tribunal,
              au plus {courtRegistryDailyCap} message
              {courtRegistryDailyCap > 1 ? "s" : ""} par jour, sans relance. Un message automatique
              n’est envoyé que si aucun message n’est parti vers ce tribunal dans les 7 jours
              précédents. Base légale : intérêt légitime. Conservation : 12 mois sans réponse, 24
              mois après le dernier échange, ou jusqu’à la suppression de la vente si elle vient
              avant. Opposition : lien dans chaque message ou {legalValue(publisher.contactEmail)}.
            </p>
            <p className="mt-3">
              Si vous écrivez à l’adresse de réponse d’Immojudis sans qu’un dossier soit ouvert,
              nous conservons votre adresse, votre nom, l’objet, la date et un extrait de votre
              message, pour le lire et vous répondre ou enregistrer votre demande. Base : intérêt
              légitime. Conservation : 12 mois si nous vous avions écrit, 21 jours sinon. Droits et
              opposition : {legalValue(publisher.contactEmail)}.
            </p>
            <p className="mt-3">
              L’adresse à laquelle nous écrivons et l’objet du message figurent aussi dans le
              journal des emails (90 jours), qui sert aussi à respecter le délai entre deux
              demandes.
            </p>
          </PrivacySection>

          <PrivacySection title="Personnes citées dans une annonce ou visibles sur une photo">
            <p>
              Les annonces de vente et leurs pièces publiques concernent des biens, mais peuvent
              citer des personnes. Dans les textes affichés, les noms de particuliers sont remplacés
              par leur rôle autant que possible : ce remplacement est automatique et peut laisser
              passer un nom. Si vous êtes cité dans une annonce, en cas d’oubli notamment, écrivez à{" "}
              {legalValue(publisher.contactEmail)} pour demander la rectification ou le retrait,
              sans créer de compte.
            </p>
            <p className="mt-3">
              Ce remplacement vaut aussi pour les textes que nous transmettons à notre prestataire
              d’IA, Anthropic. Il ne vaut pas pour les pages des pièces des ventes judiciaires :
              elles sont lues, sans que les noms en soient retirés, par un modèle d’IA d’Anthropic,
              dont les données sont stockées aux États-Unis, pour en relever la surface,
              l’occupation et les dates de visite (voir « Destinataires et sous-traitants »). Si
              vous y êtes nommé, vous pouvez vous opposer à cette lecture en écrivant à{" "}
              {legalValue(publisher.contactEmail)} (voir ci-dessous).
            </p>
            <p className="mt-3">
              Les photos du bien tirées des pièces d’une vente, notamment du procès-verbal
              descriptif dressé par un commissaire de justice, montrent souvent l’intérieur d’un
              logement. Si vous y figurez, ou si l’on y voit vos effets personnels, écrivez à{" "}
              {legalValue(publisher.contactEmail)} en indiquant le lien de la vente : la photo est
              retirée au plus tard un mois après votre demande, sans que vous ayez à créer de
              compte.
            </p>
            <p className="mt-3">
              Si vous occupez un bien mis en vente, ou si ce bien vous appartient : la fiche peut
              indiquer s’il est libre, occupé ou loué et, si l’annonce ou une pièce le dit, s’il est
              occupé par son propriétaire ou sans droit ni titre. Elle ne donne pas le nom de
              l’occupant : si vous en lisez un, écrivez-nous, nous le retirons. Cette information
              peut être reprise automatiquement de la réponse du professionnel qui suit la vente ou
              d’une pièce qu’il nous a transmise. Vous pouvez demander sa correction ou vous y
              opposer en écrivant à {legalValue(publisher.contactEmail)} ; un membre de l’équipe
              réexamine la demande.
            </p>
          </PrivacySection>

          <PrivacySection
            id="opposition-lecture-pieces"
            title="Votre droit de vous opposer à la lecture automatique des pièces"
          >
            <p>
              Si votre nom figure dans une pièce d’une vente, par exemple comme partie à la
              procédure, vendeur ou occupant, vous pouvez vous opposer à tout moment, pour des
              raisons tenant à votre situation particulière, à la lecture automatique de cette pièce
              et à l’envoi de ses pages ou d’extraits à Anthropic (article 21 du RGPD). Les pièces
              de la vente ne servent alors plus non plus aux questions posées sur le dossier ni à la
              comparaison de l’annonce aux pièces. Les états par sujet, avec leurs phrases citées,
              et la lecture détaillée déjà tirés de ces pièces sont effacés. Les autres informations
              de la fiche tirées de ces pièces sont réexaminées, et retirées si votre demande le
              justifie. Pour exercer ce droit, écrivez à {legalValue(publisher.contactEmail)} en
              indiquant le lien de la vente ; aucun compte n’est nécessaire. Nous cessons alors
              cette lecture, sauf motifs légitimes et impérieux que nous vous indiquerions, et nous
              vous répondons dans un délai d’un mois.
            </p>
          </PrivacySection>

          <PrivacySection title="Données obligatoires et conséquences">
            <p>
              L’email et les informations d’authentification sont nécessaires au compte. Les
              références de paiement et acceptations contractuelles sont nécessaires à l’achat
              Analyse. Les autres informations de profil, alertes ou dossiers sont facultatives,
              mais leur absence peut empêcher la fonctionnalité correspondante. Aucune donnée de
              carte complète n’est transmise à Immojudis.
            </p>
          </PrivacySection>

          <PrivacySection title="Destinataires et sous-traitants">
            <p>
              Les données sont accessibles aux personnes habilitées d’Immojudis et, selon le besoin,
              à Supabase (authentification et base), Vercel (hébergement, journaux et mesure de
              performance), Google (mesure d’audience Google Analytics, uniquement avec votre
              accord), Stripe (paiement), Resend (envoi et réception des courriels), GitHub
              (exécution des traitements automatisés), Mapbox (cartes, vignettes et géocodage),
              l’Institut national de l’information géographique et forestière (IGN : Base Adresse
              Nationale en repli du géocodage, Géoplateforme pour les cartes cadastrales), le
              prestataire d’IA qui lit les annonces et les pièces des ventes, ainsi que les réponses
              et les pièces jointes des professionnels contactés (Anthropic, Irlande, données
              stockées aux États-Unis), le service de rapport d’erreurs lorsqu’il est configuré
              (sans cookie, en-tête, paramètre d’adresse ni contenu de requête), aux avocats
              référencés uniquement lorsqu’une mise en relation est demandée et à l’intermédiaire
              professionnel contacté par Immojudis après validation par un membre de l’équipe ou par
              l’envoi automatique décrit dans « Professionnels contactés par Immojudis ». Dans ce
              dernier cas, seules les informations nécessaires à l’enrichissement du dossier et au
              suivi de la réponse sont transmises. Nos sous-traitants agissent sur nos instructions,
              dans le cadre d’un contrat, sauf Resend pour ses propres données d’usage (voir
              ci-dessous).
            </p>
            <p className="mt-3">
              Resend envoie et reçoit nos courriels. Il conserve le contenu des messages et les
              journaux de remise 30 jours, aux États-Unis. Ce transfert est encadré par les clauses
              contractuelles types adoptées par la Commission européenne (décision (UE) 2021/914 du
              4 juin 2021), intégrées à son accord de sous-traitance. Resend traite aussi, en tant
              que responsable de traitement distinct, certaines données d’usage (adresses
              d’expédition et de destination, journaux d’activité) pour la sécurité de son service
              et la prévention de la fraude, selon sa propre politique de confidentialité. Resend
              est exploité par la société Plus Five Five, Inc., à San Francisco. Seuls les membres
              habilités de l’équipe d’Immojudis consultent le journal et, pour résoudre un problème
              de remise ou répondre à une demande, le contenu d’un message encore conservé par le
              prestataire. Ces consultations sont tracées pendant 6 mois, sans le contenu ni
              l’adresse.
            </p>
            <p className="mt-3">
              Anthropic nous donne accès à ses modèles d’IA. À la date de cette version, Claude
              Haiku 5.5 lit le texte des annonces et le texte tiré de leurs pièces, pour relever les
              caractéristiques de la vente, préparer les lectures détaillées des pièces (offre
              Analyse et ventes débloquées) et indiquer, pour une liste fermée de treize sujets, ce
              que l’annonce et les pièces signalent, écartent ou laissent en doute (voir
              ci-dessous). Il y relève aussi la référence cadastrale du bien, dans des extraits des
              pièces ; nous la vérifions ensuite auprès du cadastre diffusé par l’IGN. Il lit aussi
              les réponses et les pièces jointes des professionnels contactés par Immojudis. Avant
              l’envoi, les noms de particuliers sont remplacés automatiquement par leur rôle dans
              ces textes ; dans les réponses des professionnels, les noms, signatures, numéros de
              téléphone et adresses e-mail sont aussi retirés. Ce filtre automatique peut laisser
              passer un nom : ces textes peuvent donc encore contenir des données personnelles. Les
              photos jointes à une réponse sont réduites à 1 600 pixels au plus, réenregistrées en
              JPEG et privées de leurs métadonnées (EXIF, dont la position GPS) ; leur contenu n’est
              pas filtré.
            </p>
            <p className="mt-3">
              Les treize sujets sont l’amiante, le plomb, les termites ou la mérule, l’électricité,
              le gaz, l’assainissement, la performance énergétique, les désordres, les servitudes,
              l’occupation, la copropriété, le péril ou l’insalubrité, et l’inondation. Le résultat
              est affiché sans relecture humaine aux comptes de l’offre Analyse et pour les ventes
              débloquées ; il sert aussi aux risques et à la note de la fiche. Nous gardons cet
              état, la phrase citée, l’élément et l’endroit qu’elle nomme, la pièce, son adresse, sa
              date et la page, au plus tard jusqu’à la suppression de la fiche ; ils sont remplacés
              à chaque nouvelle lecture. Une phrase reconnue comme parlant d’une personne n’est pas
              gardée ; ce tri est automatique et peut en laisser passer une.
            </p>
            <p className="mt-3">
              Claude Haiku 5.5 et Claude Sonnet 5.5 lisent aussi les pièces publiques des ventes
              judiciaires (cahier des conditions de vente, procès-verbal descriptif, diagnostics)
              pour en relever la surface, le terrain, le nombre de pièces, l’occupation et les dates
              de visite. Pour cette lecture, Anthropic reçoit les pages elles-mêmes : chaque fichier
              PDF est joint directement à la demande, tel qu’il est publié, sans retirer les noms.
              Ces pages peuvent contenir des données personnelles, notamment le nom des parties à la
              procédure (la personne dont le bien est saisi) et celui des occupants.
            </p>
            <p className="mt-3">
              Sur la fiche d’une vente, deux lectures sont faites à la demande d’un compte (offre
              Analyse, ou vente débloquée), par Claude Opus 5.5 à la date de cette version : la
              comparaison du texte de l’annonce avec les points relevés dans les pièces, et la
              réponse aux questions que le compte pose sur les pièces. Anthropic reçoit alors le
              texte de l’annonce, le texte tiré des pièces, après remplacement automatique des noms
              de particuliers par leur rôle (un nom peut échapper à ce filtre), et le texte de la
              question. Immojudis ne conserve ni la question ni la réponse ; le résultat de la
              comparaison est conservé 180 jours, sans lien avec le compte. Les pièces d’une vente
              exclue de la lecture automatique ne sont lues pour aucune question.
            </p>
            <p className="mt-3">
              Selon les conditions commerciales d’Anthropic, notre cocontractant est Anthropic
              Ireland, Limited, à Dublin (Irlande), pour un client établi dans l’Espace économique
              européen. Anthropic indique que les données de ses clients sont stockées aux
              États-Unis, et que leur traitement peut avoir lieu aux États-Unis, en Europe, en Asie
              ou en Australie. Anthropic Ireland fait traiter ces données par ses sous-traitants,
              dans les conditions prévues par l’accord de traitement des données d’Anthropic : un
              contrat avec chacun de ces sous-traitants leur impose des obligations de protection
              des données en substance aussi protectrices que celles d’Anthropic, et Anthropic reste
              responsable envers nous de leurs actes. Cet accord prévoit les clauses contractuelles
              types de la Commission européenne (voir « Transferts hors de l’Espace économique
              européen »). Les conditions commerciales interdisent à Anthropic d’entraîner ses
              modèles sur ces données.
            </p>
            <p className="mt-3">
              Aucun fichier n’est déposé dans le service de stockage de fichiers d’Anthropic :
              textes, pages et photos sont joints à chaque demande. Anthropic supprime alors les
              données reçues et les résultats produits dans les 30 jours. Si ses contrôles
              automatiques les signalent comme contraires à sa politique d’utilisation, il peut
              garder ces données et les résultats jusqu’à 2 ans, et les scores de ces contrôles de
              sécurité jusqu’à 7 ans ; plus longtemps si la loi l’impose. Pour certaines lectures
              longues, nous demandons d’abord à Anthropic de compter la taille du texte : cette
              demande passe par le même service, aux mêmes conditions de conservation. Vous pouvez
              vous opposer à la lecture des pièces : voir « Votre droit de vous opposer à la lecture
              automatique des pièces ».
            </p>
            <p className="mt-3">
              Avant le passage à Anthropic, Replicate (Replicate, LLC, États-Unis) a lu des textes
              et des photos pour Immojudis ; il ne reçoit plus rien.
            </p>
            <p className="mt-3">
              L’adresse, la position, les références cadastrales et le contour des parcelles d’une
              vente (jamais ceux d’un visiteur) sont transmis à l’Institut national de l’information
              géographique et forestière (géocodage ; API Carto, qui donne accès au Géoportail de
              l’urbanisme ; BD TOPO ; photographies aériennes). La position, la commune ou la
              référence cadastrale d’une vente sont transmises au Bureau de recherches géologiques
              et minières (Géorisques). Ces services permettent de retrouver la parcelle et de lire
              l’urbanisme, les servitudes et les risques du bien. La position d’une vente est aussi
              transmise à l’ADEME pour rechercher un diagnostic de performance énergétique publié.
            </p>
            <p className="mt-3">
              Mise en relation avec un avocat. Si vous ne choisissez pas d’avocat, votre demande est
              attribuée à tour de rôle parmi les avocats référencés par Immojudis dans le barreau
              compétent ; une mise en avant payante ne donne aucune priorité. Cet avocat traite
              ensuite votre demande sous sa propre responsabilité. Le récapitulatif affiché avant
              l’envoi vous indique l’avocat destinataire, les données transmises et s’il bénéficie
              d’une mise en avant payante.
            </p>
          </PrivacySection>

          <PrivacySection title="Transferts hors de l’Espace économique européen">
            <p>
              Certains prestataires peuvent traiter des données aux États-Unis ou dans d’autres
              pays, notamment Resend, notre prestataire d’IA (Anthropic), GitHub et Google (Google
              Analytics, uniquement avec votre accord ; Google est certifié au cadre de protection
              des données UE–États-Unis). Pour obtenir une copie des garanties, écrivez à{" "}
              {legalValue(publisher.contactEmail)} ; aucun compte n’est nécessaire. Pour Anthropic,
              notre cocontractant est établi en Irlande, mais les données sont stockées aux
              États-Unis et peuvent être traitées dans d’autres pays. Anthropic : clauses
              contractuelles types de la Commission européenne (décision d’exécution (UE) 2021/914),
              prévues par son avenant relatif au traitement des données.
            </p>
          </PrivacySection>

          <PrivacySection id="cookies" title="Cookies, stockage local et mesure d’audience">
            <p>
              Supabase utilise les éléments strictement nécessaires à la session. Le navigateur peut
              conserver des préférences fonctionnelles, comme des paramètres de simulation ou les
              annonces consultées, ou vos choix sur la mesure d’audience. Le temps de l’onglet, il
              garde aussi la liste des ventes de la page de résultats affichée, pour passer d’une
              fiche à la suivante (30 minutes au plus), et, si vous l’avez activé, l’état du
              masquage des ventes contraires à vos points à écarter, sans les points eux-mêmes. Nous
              mesurons la fréquentation avec Vercel Analytics et Speed Insights, sans cookie et sans
              suivi entre sites, et des événements de parcours agrégés, sans identifiant de
              personne. Lorsque vous êtes connecté, quelques événements de parcours sont en outre
              rattachés à votre compte (voir « Mesure du parcours des personnes connectées » dans le
              tableau), conservés 90 jours. Les données ne servent qu’à des statistiques de notre
              service. Vous pouvez vous opposer à la mesure d’audience depuis cette page (votre
              choix est mémorisé dans ce navigateur) ou en nous écrivant à{" "}
              {legalValue(publisher.contactEmail)}. L’interrupteur ci-dessous ne couvre pas les
              événements liés à votre compte : pour vous opposer à ceux-ci, ainsi qu’aux retours «
              Utile » ou « Pas pertinent » et aux instantanés d’estimation décrits dans le tableau,
              utilisez{" "}
              <Link to="/mes-droits" className="text-gold underline">
                Mes droits
              </Link>{" "}
              (demande d’opposition) ou écrivez à {legalValue(publisher.contactEmail)}.
            </p>
            <AudienceOptOutSwitch />
            <p className="mt-4">
              Avec votre accord seulement, nous utilisons aussi Google Analytics, qui dépose des
              cookies (« _ga » et « _ga_ » suivi de l’identifiant du flux) pour compter les visites,
              comprendre l’usage du site et savoir d’où viennent les inscriptions, les alertes et
              les achats. Google Analytics reçoit alors les pages consultées et quatre étapes, si
              vous les franchissez : compte confirmé, alerte créée, clic vers un achat et paiement
              réussi, avec le type d’achat (vente à l’unité ou abonnement). Chaque étape est
              rattachée à l’identifiant du cookie, comme les pages consultées ; nous n’y joignons ni
              l’adresse de la page, ni votre nom, ni votre email, ni l’identifiant de votre compte,
              ni le montant payé. Le bandeau affiché à la première visite permet d’accepter ou de
              refuser aussi simplement ; sans réponse, rien n’est chargé. Les adresses transmises
              sont nettoyées par le site (ni jeton de partage ni code de connexion) ; les signaux
              Google et la personnalisation publicitaire sont désactivés. Votre choix est mémorisé 6
              mois dans ce navigateur, puis redemandé ; un accord est redemandé plus tôt si les
              données transmises à Google Analytics ou leur usage changent. Vous pouvez modifier
              votre choix à tout moment ci-dessous ou par le lien « Gérer les cookies » du pied de
              page. Retirer votre accord arrête les envois et efface ces cookies. L’opposition à la
              mesure d’audience ci-dessus coupe aussi Google Analytics.
            </p>
            <AnalyticsConsentSwitch />
            <p className="mt-4">
              Immojudis n’active pas de publicité ciblée ni de traceur publicitaire. Toute autre
              finalité non nécessaire soumise au consentement sera désactivée par défaut jusqu’au
              choix de l’utilisateur.
            </p>
          </PrivacySection>

          <PrivacySection title="Décisions automatisées et enrichissements">
            <p>
              Les scores, estimations et synthèses automatisées assistent la lecture d’un dossier,
              mais ne produisent aucune décision juridique ou financière opposable et n’empêchent
              pas l’accès à une vente. Ils doivent être vérifiés à partir des sources affichées et
              des pièces officielles. Un outil détecte les informations manquantes et prépare la
              demande à partir d’un modèle fixe, qui n’est pas rédigé par une IA. Les demandes aux
              professionnels sont validées par un membre de l’équipe, sauf les envois automatiques
              décrits dans la section « Professionnels contactés par Immojudis » ; selon notre
              analyse, ces envois ne produisent aucun effet juridique à l’égard du destinataire et
              ne l’affectent pas de manière importante (article 22 du RGPD). Aucune demande n’est
              lancée directement par un utilisateur Analyse. Une information transmise par un
              professionnel est validée par un membre de l’équipe avant d’apparaître sur la fiche,
              sauf certaines informations d’une réponse par email du professionnel qui suit la
              vente, pièces jointes comprises, publiées sur décision d’un modèle d’IA sans relecture
              préalable (voir « Professionnels contactés par Immojudis ») ; les valeurs et les états
              par sujet relevés automatiquement dans l’annonce et les pièces publiques des ventes
              sont affichés sans relecture préalable, avec leur source, et peuvent être signalés. Le
              message précise qu’une IA aide à lire et classer les réponses, et si des informations
              peuvent être reprises sur la fiche sans relecture préalable ; il reste purement
              informatif et ne contient aucune sollicitation commerciale.
            </p>
          </PrivacySection>

          <PrivacySection title="Vos droits">
            <p>
              Selon votre situation, vous pouvez demander l’accès, la portabilité, la rectification,
              l’effacement, la limitation ou vous opposer à un traitement fondé sur l’intérêt
              légitime. Vous pouvez retirer un consentement à tout moment sans remettre en cause les
              traitements antérieurs. Une demande simple reçoit une réponse au plus tard sous un
              mois ; une prolongation motivée peut être notifiée lorsque la demande est complexe.
            </p>
            <p className="mt-3">
              Le moyen le plus direct est l’espace authentifié{" "}
              <Link to="/mes-droits" className="text-gold underline">
                Mes droits
              </Link>
              , qui établit l’identité du compte sans demander automatiquement une pièce d’identité.
              En cas de doute raisonnable, une vérification complémentaire proportionnée peut être
              demandée. Vous pouvez également saisir la{" "}
              <a
                href="https://www.cnil.fr/fr/plaintes"
                className="text-gold underline"
                target="_blank"
                rel="noreferrer"
              >
                CNIL
              </a>
              .
            </p>
          </PrivacySection>

          <PrivacySection title="Effacement du compte et exceptions">
            <p>
              La suppression du compte entraîne la suppression en cascade des favoris, alertes,
              rapports, notes, journal des emails liés à votre compte et principaux espaces
              personnels. Les données strictement nécessaires à une obligation comptable, à la
              preuve d’un contrat, au traitement d’une demande ou à la défense d’un droit sont
              isolées et conservées jusqu’à l’expiration de leur durée, puis purgées
              automatiquement.
            </p>
          </PrivacySection>
        </div>
      </article>
    </main>
  );
}

function PrivacySection({
  id,
  title,
  children,
}: {
  id?: string;
  title: string;
  children: ReactNode;
}) {
  return (
    <section id={id} className="liquid-panel-soft scroll-mt-24 rounded-lg p-5 sm:p-6">
      <h2 className="text-base font-semibold text-foreground">{title}</h2>
      <div className="mt-3">{children}</div>
    </section>
  );
}
