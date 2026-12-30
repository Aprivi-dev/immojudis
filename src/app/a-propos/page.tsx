import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { RESOURCES_PATH } from "@/lib/navigation";
import { PageTitle } from "@/components/PageShell";
import { SplitSection } from "@/components/SplitSection";
import { buttonClasses } from "@/components/ui/primitives";
import { Breadcrumb } from "@/components/Breadcrumb";
import { BreadcrumbJsonLd } from "@/components/BreadcrumbJsonLd";
import { COMPANY_DESCRIPTION } from "@/lib/company-description";
import { jsonLdString } from "@/lib/json-ld";
import { pageMetadata } from "@/lib/page-metadata";
import { aboutPageStructuredData } from "@/lib/seo";
import { siteOrigin } from "@/lib/site-url";

export const metadata: Metadata = pageMetadata({
  path: "/a-propos",
  title: "À propos",
  description: COMPANY_DESCRIPTION,
});

const LINK = "font-semibold underline underline-offset-4";

export default function Page() {
  const origin = siteOrigin();
  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: jsonLdString(aboutPageStructuredData(origin)) }}
      />
      <BreadcrumbJsonLd trail={[{ name: "À propos", path: "/a-propos" }]} />
      <PageContent />
    </>
  );
}

function PageContent() {
  return (
    <main id="contenu">
      <header className="flex justify-between gap-x-14 overflow-hidden px-(--page-gutter) pt-4 lg:h-[26rem] lg:pt-6">
        <div className="pb-10">
          <Breadcrumb current="À propos d’Immojudis" />
          <PageTitle className="mt-4 lg:mt-6">À propos d’Immojudis</PageTitle>
          <p className="mt-4 max-w-[60ch] leading-relaxed text-pretty">
            Immojudis rassemble les annonces de ventes immobilières aux enchères, au tribunal, chez
            le notaire ou par l’État, et aide à préparer son enchère.
          </p>
          <div className="mt-6 flex flex-wrap gap-3">
            <Link href="/sales" className={buttonClasses({ variant: "primary", size: "lg" })}>
              Voir les ventes
            </Link>
            <Link href={RESOURCES_PATH} className={buttonClasses({ size: "lg" })}>
              Lire les guides
            </Link>
          </div>
        </div>
        {/* Coupée par le bas de l'en-tête, comme sur une scène. */}
        <Image
          src="/media/landing/justice-goddess.webp"
          alt=""
          width={1600}
          height={2400}
          sizes="22rem"
          className="mr-[4vw] h-auto w-88 shrink-0 self-start max-lg:hidden"
        />
      </header>

      <section aria-label="Transparence" className="px-(--page-gutter) pb-10 leading-relaxed">
        <SplitSection id="editeur" title="Qui édite Immojudis ?">
          <p>
            Immojudis est édité par la société identifiée dans nos{" "}
            <Link href="/legal" className={LINK}>
              mentions légales
            </Link>{" "}
            : dénomination, adresse, directeur de la publication et hébergeur y figurent.
          </p>
        </SplitSection>
        <SplitSection id="donnees" title="D’où viennent les données ?" className="[&_p+p]:mt-5">
          <p>
            Les annonces proviennent de publications publiques et chaque fiche indique sa source.
            Les origines, les rythmes de mise à jour et les limites sont détaillés sur la page{" "}
            <Link href="/couverture" className={LINK}>
              Couverture et fraîcheur des données
            </Link>
            .
          </p>
          <p>
            Ces données sont collectées automatiquement : elles peuvent comporter des erreurs ou des
            retards. Vérifiez-les dans les pièces officielles et signalez-nous toute anomalie via la{" "}
            <Link href="/contact" className={LINK}>
              page contact
            </Link>
            .
          </p>
        </SplitSection>
        <SplitSection
          id="independance"
          title={
            <>
              Indépendance <span className="whitespace-nowrap">vis-à-vis</span> des tribunaux
            </>
          }
        >
          <p>
            Immojudis n’est rattaché à aucun tribunal, barreau, office notarial ni service de
            l’État. Nous n’organisons, ne conduisons et ne garantissons aucune vente, et nous ne
            portons pas d’enchères : seuls l’organisateur de la vente et, au tribunal, un avocat
            inscrit au barreau compétent le font.
          </p>
        </SplitSection>
        <SplitSection id="limites" title="Ce que le site ne fait pas">
          <ul className="divide-y divide-rule border-y border-rule *:py-4">
            <li>Il ne fournit ni conseil juridique, ni conseil financier personnalisé.</li>
            <li>
              Il ne promet aucun gain ni aucun prix final et ne garantit aucune estimation : une
              enchère ou une offre plafond est une hypothèse, pas un résultat.
            </li>
            <li>
              Le repère « Pépite » est un repère calculé automatiquement sur des critères publics :
              ce n’est ni une recommandation d’acheter, ni une garantie de prix ou de résultat.
            </li>
            <li>Il ne remplace ni la lecture des pièces, ni votre avocat.</li>
          </ul>
        </SplitSection>
      </section>
    </main>
  );
}
