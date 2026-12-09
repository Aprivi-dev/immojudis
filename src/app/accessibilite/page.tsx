import type { Metadata } from "next";
import Link from "next/link";
import { BreadcrumbJsonLd } from "@/components/BreadcrumbJsonLd";
import { Card, PageShell } from "@/components/ui/primitives";
import { legalValue, publicLegalPublisher } from "@/lib/legal-documents";
import { pageMetadata } from "@/lib/page-metadata";

const ACCESSIBILITY_STATEMENT_DATE = "9 décembre 2026";

export const metadata: Metadata = pageMetadata({
  path: "/accessibilite",
  title: "Déclaration d’accessibilité",
  description:
    "État d’accessibilité du site Immojudis : non évalué, contenus connus pour ne pas être accessibles, moyen de nous écrire et voies de recours.",
});

/**
 * Contenus dont on sait aujourd'hui qu'ils ne sont pas accessibles (vérification interne du 07/12/2026 :
 * Axe sur 17 pages, clavier, 320 px, lecture du code). La liste se met à jour à chaque correction.
 */
const KNOWN_ISSUES = [
  {
    title: "Focus peu visible dans le calcul du plafond",
    text: "Dans l’outil de calcul de l’enchère plafond, le champ « Montant de l’enchère simulée » et les champs des hypothèses montrent à peine qu’ils sont actifs au clavier : seule la couleur d’une bordure fine change. Une personne qui navigue au clavier peut perdre sa position.",
  },
  {
    title: "Vidéos en boucle sur la page d’accueil",
    text: "Neuf courtes vidéos tournent en boucle sur la page d’accueil, sans bouton pour les mettre en pause. Elles ne s’arrêtent que si votre appareil est réglé pour réduire les animations.",
  },
  {
    title: "Formulaire de contact",
    text: "Rien n’indique que tous les champs sont obligatoires. Après un envoi refusé, le focus clavier n’est pas placé sur le premier champ à corriger : il faut le chercher.",
  },
  {
    title: "Affichage sur un écran très étroit",
    text: "Sur un écran de 320 pixels de large, la liste de tri de la recherche d’annonces peut dépasser de la page et obliger à faire défiler horizontalement. Nos mesures ne concordent pas encore sur ce point : nous le vérifions.",
  },
  {
    title: "Lien caché par la barre du bas sur mobile",
    text: "Sur la fiche d’une vente, sur mobile, la barre fixée en bas de l’écran peut cacher entièrement le lien du pied de page qui a le focus clavier.",
  },
  {
    title: "Observatoire des enchères",
    text: "Sur mobile, les tableaux de l’observatoire qui défilent horizontalement ne peuvent pas être atteints au clavier. Le rapport en PDF est déclaré en anglais : un lecteur d’écran risque de le lire avec une voix anglaise.",
  },
  {
    title: "Contrastes insuffisants",
    text: "Le texte des messages d’erreur a un contraste d’environ 3,6 pour 1 avec le fond, trop faible pour une personne malvoyante. Sur fond sombre, l’élément actif du sommaire d’une fiche et la vignette choisie dans la galerie de photos ont un contour peu visible (contraste d’environ 2,7 pour 1, et 1,5 pour 1 pour l’anneau de la vignette).",
  },
  {
    title: "Cloche des notifications (compte connecté)",
    text: "La touche Échap ferme le panneau des notifications sans ramener le focus sur la cloche, et le nombre de notifications non lues n’est pas annoncé par les lecteurs d’écran.",
  },
] as const;

export default function Page() {
  return (
    <>
      <BreadcrumbJsonLd trail={[{ name: "Déclaration d’accessibilité", path: "/accessibilite" }]} />
      <PageContent />
    </>
  );
}

function PageContent() {
  const publisher = publicLegalPublisher();
  const contactEmail = legalValue(publisher.contactEmail);

  return (
    <PageShell
      eyebrow="Accessibilité"
      title="Déclaration d’accessibilité"
      description="Cette page dit où en est Immojudis sur l’accessibilité de son site aux personnes en situation de handicap : ce qui a été vérifié, ce que nous savons ne pas fonctionner, et comment nous écrire."
      width="narrow"
    >
      <p className="mb-5 text-sm text-ink-soft">
        Déclaration établie le {ACCESSIBILITY_STATEMENT_DATE}. Elle porte sur le site immojudis.com.
      </p>

      <div className="grid gap-6">
        <Card as="section" aria-labelledby="etat">
          <h2 id="etat" className="font-display text-2xl font-semibold">
            État de conformité : non évalué
          </h2>
          <p className="mt-2 leading-relaxed text-ink-soft">
            Aucun audit complet n’a été réalisé à ce jour. Le site n’a pas été évalué au regard du
            RGAA, le référentiel général d’amélioration de l’accessibilité (version 4.1.2), qui
            décline les règles internationales WCAG. Immojudis ne peut donc affirmer ni que le site
            est conforme, ni qu’il l’est partiellement.
          </p>
          <p className="mt-3 leading-relaxed text-ink-soft">
            Quelques vérifications existent déjà : la langue de la page est déclarée, un lien permet
            de passer directement au contenu, et la plupart des fenêtres et des onglets suivent les
            modèles d’interaction recommandés (WAI-ARIA). Elles ne remplacent pas un audit : elles
            ne couvrent qu’une partie des critères.
          </p>
        </Card>

        <Card as="section" aria-labelledby="contenus">
          <h2 id="contenus" className="font-display text-2xl font-semibold">
            Contenus que nous savons non accessibles
          </h2>
          <p className="mt-2 leading-relaxed text-ink-soft">
            Voici les défauts relevés lors de notre vérification interne du 7 décembre 2026 : test
            automatique de 17 pages, navigation au clavier, affichage sur un écran de 320 pixels et
            lecture du code. Leur correction est prévue, et cette liste sera mise à jour à chaque
            correction. Elle n’est pas complète, puisqu’aucun audit complet n’a eu lieu.
          </p>
          <ul className="mt-4 grid gap-4">
            {KNOWN_ISSUES.map((issue) => (
              <li key={issue.title}>
                <h3 className="font-semibold">{issue.title}</h3>
                <p className="mt-1 leading-relaxed text-ink-soft">{issue.text}</p>
              </li>
            ))}
          </ul>
          <h3 className="mt-6 font-semibold">Contenus non évalués</h3>
          <p className="mt-1 leading-relaxed text-ink-soft">
            Les cartes interactives et les pièces des dossiers (cahier des conditions de vente,
            procès-verbaux, diagnostics), publiées par les tribunaux ou les professionnels sous
            forme de documents PDF, n’ont pas été évaluées. Ce sont des documents de tiers : ils
            peuvent ne pas être accessibles.
          </p>
        </Card>

        <Card as="section" aria-labelledby="contact">
          <h2 id="contact" className="font-display text-2xl font-semibold">
            Signaler un défaut ou demander une alternative
          </h2>
          <p className="mt-2 leading-relaxed text-ink-soft">
            Si un contenu du site vous est inaccessible, écrivez-nous à {contactEmail} ou depuis la{" "}
            <Link href="/contact" className="font-semibold text-gold-text underline">
              page Contact
            </Link>
            . Indiquez l’adresse de la page, le problème rencontré et, si vous le souhaitez, l’outil
            que vous utilisez (lecteur d’écran, navigation au clavier, agrandissement). Nous
            chercherons une solution, par exemple en vous transmettant l’information sous une autre
            forme.
          </p>
        </Card>

        <Card as="section" aria-labelledby="recours">
          <h2 id="recours" className="font-display text-2xl font-semibold">
            Voies de recours
          </h2>
          <p className="mt-2 leading-relaxed text-ink-soft">
            Cette procédure est à utiliser dans le cas suivant : vous avez signalé au responsable du
            site un défaut d’accessibilité qui vous empêche d’accéder à un contenu ou à un service,
            et vous n’avez pas obtenu de réponse satisfaisante. Vous pouvez alors :
          </p>
          <ul className="mt-3 grid list-disc gap-2 pl-6 text-ink-soft">
            <li>
              écrire un message au{" "}
              <a
                href="https://www.defenseurdesdroits.fr/nous-contacter-355"
                className="font-semibold text-gold-text underline"
                target="_blank"
                rel="noopener noreferrer"
              >
                Défenseur des droits
                <span className="sr-only"> (nouvel onglet)</span>
              </a>{" "}
              ;
            </li>
            <li>
              contacter le{" "}
              <a
                href="https://www.defenseurdesdroits.fr/carte-des-delegues"
                className="font-semibold text-gold-text underline"
                target="_blank"
                rel="noopener noreferrer"
              >
                délégué du Défenseur des droits de votre région
                <span className="sr-only"> (nouvel onglet)</span>
              </a>{" "}
              ;
            </li>
            <li>
              envoyer un courrier, sans affranchissement : Défenseur des droits, Libre réponse
              71120, 75342 Paris CEDEX 07.
            </li>
          </ul>
        </Card>

        <Card as="section" aria-labelledby="references" className="bg-surface-muted">
          <h2 id="references" className="font-display text-xl font-semibold">
            Références
          </h2>
          <ul className="mt-3 grid list-disc gap-2 pl-6 text-ink-soft">
            <li>
              <a
                href="https://accessibilite.numerique.gouv.fr/obligations/declaration-accessibilite/"
                className="font-semibold text-gold-text underline wrap-anywhere"
                target="_blank"
                rel="noopener noreferrer"
              >
                Contenu d’une déclaration d’accessibilité (accessibilite.numerique.gouv.fr)
                <span className="sr-only"> (nouvel onglet)</span>
              </a>
            </li>
            <li>
              <a
                href="https://www.legifrance.gouv.fr/loda/id/JORFTEXT000000809647/"
                className="font-semibold text-gold-text underline"
                target="_blank"
                rel="noopener noreferrer"
              >
                Loi n° 2005-102 du 11 février 2005, article 47 (Légifrance)
                <span className="sr-only"> (nouvel onglet)</span>
              </a>
            </li>
          </ul>
        </Card>
      </div>
    </PageShell>
  );
}
