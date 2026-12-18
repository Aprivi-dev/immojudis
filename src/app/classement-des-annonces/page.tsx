import type { Metadata } from "next";
import Link from "next/link";
import { Card, PageShell } from "@/components/ui/primitives";
import {
  WELL_INFORMED_BADGE_DETAIL,
  WELL_INFORMED_BADGE_NOTE,
} from "@/components/well-informed-copy";
import {
  COMPLETENESS_SCORE_DEFINITION,
  RANKING_EXPLANATION_INTRO,
  RANKING_EXPLANATION_INVESTMENT_NOTE,
  RANKING_EXPLANATION_NOTES,
  RANKING_EXPLANATION_STEPS,
} from "@/components/search/RankingExplanation";
import { publicLegalPublisher } from "@/lib/legal-documents";
import { BreadcrumbJsonLd } from "@/components/BreadcrumbJsonLd";
import { pageMetadata } from "@/lib/page-metadata";
import { PEPITE_METHOD_PATH } from "@/lib/pepite-copy";
import {
  LAWYER_RANKING_HREF,
  LAWYER_RANKING_LINK_LABEL,
  SPONSORED_LABEL,
  SPONSORED_TRIAL_LABEL,
} from "@/lib/lawyer-placement-label";

export const metadata: Metadata = pageMetadata({
  path: "/classement-des-annonces",
  title: "Classement des annonces",
  description:
    "Comment Immojudis classe les annonces : ordre par défaut, tris, repères « Annonce bien renseignée » et « Pépite », publicité des avocats, retrait des ventes.",
});

/**
 * Tris proposés dans la liste de résultats de /sales (voir `SORT_OPTIONS`). Le comportement décrit
 * est celui du code : seul l'ordre par défaut place les annonces localisées d'abord ; un tri choisi
 * range selon son seul critère, valeurs absentes en dernier, puis par identifiant
 * (`applySearchOrder` de queries.ts pour les comptes connectés, `search_auction_sales_preview_v3`
 * et `_v4` pour les visiteurs). « Nombre de chambres » (compte connecté) ne lit que le nombre de
 * chambres, et `sortClientSearchResults` le réapplique à la liste reçue (ordre stable) ;
 * « Distance » (compte connecté et adresse reconnue, sinon grisée dans le menu) est trié côté
 * navigateur par-dessus l'ordre par défaut, les annonces sans position en dernier.
 */
const SERVER_SORTS = [
  "Date de vente, croissante ou décroissante.",
  "Prix, croissant ou décroissant.",
  "Surface, de la plus grande à la plus petite.",
] as const;

const BEDROOMS_SORT =
  "Nombre de chambres : les annonces sont rangées de celles qui comptent le plus de chambres à celles qui en comptent le moins ; celles dont le nombre de chambres est inconnu viennent en dernier. Ce tri demande un compte connecté.";

const DISTANCE_SORT =
  "Distance, à partir d’une adresse que vous saisissez : les annonces les plus proches de cette adresse d’abord ; celles dont la position est inconnue viennent en dernier. À distance égale, l’ordre par défaut est conservé. Ce tri demande un compte connecté, quelle que soit l’offre, et une adresse saisie dans le filtre « Autour de » et reconnue ; sans cette adresse, il apparaît grisé dans le menu.";

export default function Page() {
  return (
    <>
      <BreadcrumbJsonLd
        trail={[{ name: "Classement des annonces", path: "/classement-des-annonces" }]}
      />
      <PageContent />
    </>
  );
}

function PageContent() {
  const contactEmail = publicLegalPublisher().contactEmail;

  return (
    <PageShell
      eyebrow="Transparence"
      title="Comment sont classées les annonces ?"
      description="L’ordre dans lequel les annonces s’affichent, ce que signifient les repères « Annonce bien renseignée » et « Pépite », la publicité des avocats, l’origine des annonces et leur retrait."
      width="narrow"
    >
      <div className="grid gap-5">
        <Card as="section" aria-labelledby="classement-defaut">
          <h2 id="classement-defaut" className="font-display text-2xl font-semibold">
            Le classement par défaut : « Mieux renseignées d’abord »
          </h2>
          <div className="mt-3 space-y-3 text-ink-soft">
            <p>{RANKING_EXPLANATION_INTRO}</p>
            <ol className="list-decimal space-y-2 pl-5">
              {RANKING_EXPLANATION_STEPS.map((step) => (
                <li key={step}>{step}</li>
              ))}
            </ol>
            <p>{COMPLETENESS_SCORE_DEFINITION}</p>
            {RANKING_EXPLANATION_NOTES.map((note) => (
              <p key={note}>{note}</p>
            ))}
          </div>
        </Card>

        <Card as="section" aria-labelledby="autres-tris">
          <h2 id="autres-tris" className="font-display text-2xl font-semibold">
            Les autres tris
          </h2>
          <div className="mt-3 space-y-3 text-ink-soft">
            <p>
              Depuis la liste de résultats, vous pouvez trier à tout moment par l’un de ces
              critères. Contrairement à l’ordre par défaut, les tris par date, prix, surface et
              score d’investissement rangent les annonces selon ce seul critère, que leur position
              sur la carte soit connue ou non. Les annonces auxquelles l’information manque (pas de
              prix, pas de date, pas de surface…) viennent en dernier. À égalité, un départage
              technique maintient le même ordre d’une page à l’autre. Certains tris demandent un
              compte connecté ou une offre, comme indiqué ci-dessous.
            </p>
            <ul className="list-disc space-y-1 pl-5">
              {SERVER_SORTS.map((sort) => (
                <li key={sort}>{sort}</li>
              ))}
              <li>{BEDROOMS_SORT}</li>
              <li>{DISTANCE_SORT}</li>
              <li>
                Score d’investissement, pour l’offre Analyse seulement.{" "}
                {RANKING_EXPLANATION_INVESTMENT_NOTE}
              </li>
            </ul>
          </div>
        </Card>

        <Card as="section" aria-labelledby="bien-renseignee">
          <h2 id="bien-renseignee" className="font-display text-2xl font-semibold">
            Le repère « Annonce bien renseignée »
          </h2>
          <div className="mt-3 space-y-3 text-ink-soft">
            <p>{WELL_INFORMED_BADGE_NOTE}</p>
            <p>{WELL_INFORMED_BADGE_DETAIL}</p>
          </div>
        </Card>

        <Card as="section" aria-labelledby="repere-pepite">
          <h2 id="repere-pepite" className="font-display text-2xl font-semibold">
            Le repère « Pépite »
          </h2>
          <div className="mt-3 space-y-3 text-ink-soft">
            <p>
              « Pépite » est un repère calculé automatiquement par Immojudis, sur des critères
              publics, pour signaler les ventes qui remplissent deux conditions chiffrées, calculées
              sur les données disponibles : des ventes comparables passées le plus souvent adjugées
              sous l’enchère plafond estimée, et un coût total estimé, frais compris, d’au plus une
              part fixée de la valeur estimée. Ce n’est ni un conseil, ni une recommandation
              d’acheter, ni une garantie de prix, de rendement ou d’adjudication.
            </p>
            <p>
              Ce repère ne change pas l’ordre par défaut des annonces, ni les autres tris. L’absence
              de ce repère ne signifie pas que le bien est sans intérêt ni qu’il présente un risque.
            </p>
            <p>
              <Link href={PEPITE_METHOD_PATH} className="font-semibold text-gold-text underline">
                Comment repérons-nous les pépites ?
              </Link>
            </p>
          </div>
        </Card>

        <Card as="section" aria-labelledby="publicite-avocats">
          <h2 id="publicite-avocats" className="font-display text-2xl font-semibold">
            L’encart « {SPONSORED_LABEL} » des avocats
          </h2>
          <div className="mt-3 space-y-3 text-ink-soft">
            <p>
              Parmi les résultats peut apparaître l’encart d’un cabinet d’avocats, annoncé par la
              mention « {SPONSORED_LABEL} » (ou « {SPONSORED_TRIAL_LABEL} » pendant une période
              d’essai de cette offre). C’est une publicité : le cabinet paie Immojudis, ou bénéficie
              d’un essai gratuit de cette offre payante, pour être présenté dans la zone
              géographique de votre recherche.
            </p>
            <p>
              Cet encart n’est ni une recommandation, ni une notation, ni une garantie de résultat.
              Les annonces ne sont ni avancées ni reculées par cet encart.
            </p>
            <p>
              Aucune rémunération ne peut obtenir ou améliorer une pépite : ni les cabinets
              d’avocats qui achètent une mise en avant, ni les organisateurs, vendeurs ou
              professionnels qui publient des annonces. Cet encart est sans lien avec le repère
              Pépite.
            </p>
            <p>
              <Link href={LAWYER_RANKING_HREF} className="font-semibold text-gold-text underline">
                {LAWYER_RANKING_LINK_LABEL}
              </Link>
            </p>
          </div>
        </Card>

        <Card as="section" aria-labelledby="origine-annonces">
          <h2 id="origine-annonces" className="font-display text-2xl font-semibold">
            D’où viennent les annonces ?
          </h2>
          <div className="mt-3 space-y-3 text-ink-soft">
            <p>
              Immojudis rassemble des annonces déjà publiées par des tiers : sites d’annonces de
              ventes judiciaires et d’enchères publiques, sites de notaires, portail des cessions
              immobilières de l’État. La fiche indique la ou les sources de chaque annonce, avec un
              lien vers leur publication.
            </p>
            <p>
              Immojudis ne rédige pas ces annonces et ne garantit pas leur exactitude :
              reportez-vous toujours aux pièces officielles de la vente. La couverture varie selon
              les sources.
            </p>
            <p>
              Les professionnels (avocats, notaires, commissaires de justice, tribunaux) disposant
              d’un compte professionnel validé peuvent aussi transmettre une annonce. Elle est
              contrôlée par l’équipe avant publication. Cette transmission ne donne aucune priorité
              de classement à l’annonce.
            </p>
          </div>
        </Card>

        <Card as="section" aria-labelledby="fin-annonce">
          <h2 id="fin-annonce" className="font-display text-2xl font-semibold">
            Quand une annonce n’est-elle plus affichée ?
          </h2>
          <div className="mt-3 space-y-3 text-ink-soft">
            <p>
              Une annonce cesse d’être affichée à l’heure de la vente lorsqu’elle est connue, ou à
              minuit (heure de Paris) le jour de la vente lorsque seule la date l’est. Une vente
              adjugée, annulée ou retirée par sa source n’est plus affichée dans les résultats dès
              que cette information est connue d’Immojudis ; la fiche est ensuite supprimée du
              catalogue en ligne.
            </p>
            <p>
              Une vente reportée reste affichée tant que sa date n’est pas dépassée ; sa nouvelle
              date est mise à jour lorsque la source la publie. Ces mises à jour dépendent des
              publications des sources et de nos contrôles réguliers : un délai est possible.
            </p>
            <p>
              Une annonce peut aussi être retirée du catalogue lorsque l’équipe constate une erreur
              de publication ou une information inexacte ; vous pouvez nous la signaler depuis la
              page Contact (voir ci-dessous).
            </p>
          </div>
        </Card>

        <Card as="section" aria-labelledby="ecart-marche">
          <h2 id="ecart-marche" className="font-display text-2xl font-semibold">
            L’écart avec le marché
          </h2>
          <p className="mt-3 text-ink-soft">
            Sur une fiche, la mise à prix peut être comparée à la valeur de marché estimée du bien.
            Cet écart n’entre pas dans le classement par défaut.{" "}
            <Link href="/methode-ecart-marche" className="font-semibold text-gold-text underline">
              Comment est calculé l’écart avec le marché
            </Link>
            .
          </p>
        </Card>

        <Card as="section" aria-labelledby="signaler-erreur" className="bg-surface-muted">
          <h2 id="signaler-erreur" className="font-display text-2xl font-semibold">
            Signaler une erreur
          </h2>
          <p className="mt-3 text-ink-soft">
            Une annonce périmée, une information inexacte ou un classement qui vous semble anormal :
            écrivez-nous depuis la page{" "}
            <Link href="/contact" className="font-semibold text-gold-text underline">
              Contact
            </Link>
            {contactEmail ? (
              <>
                {" "}
                ou à{" "}
                <a
                  href={`mailto:${contactEmail}`}
                  className="font-semibold text-gold-text underline"
                >
                  {contactEmail}
                </a>
              </>
            ) : null}
            . Ces règles figurent aussi dans les{" "}
            <Link href="/conditions-generales" className="font-semibold text-gold-text underline">
              conditions générales
            </Link>
            .
          </p>
        </Card>
      </div>
    </PageShell>
  );
}
