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

const VERBS = [
  {
    title: "Centraliser",
    text: "Regrouper les ventes dispersées pour réduire la veille manuelle.",
  },
  {
    title: "Qualifier",
    text: "Mettre en avant les points qui changent vraiment une décision : occupation, frais, risques et preuves.",
  },
  {
    title: "Préparer",
    text: "Aider chaque acheteur à comprendre les conditions de sa vente et à contacter le bon interlocuteur.",
  },
] as const;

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
      <header className="relative overflow-hidden px-(--page-gutter) pt-4 lg:min-h-[clamp(40rem,52vw,50rem)] lg:pt-8 lg:pb-20">
        <Breadcrumb current="À propos d’Immojudis" />
        <PageTitle className="mt-5 max-w-[11.5em] lg:mt-9">
          Rendre les ventes immobilières aux enchères compréhensibles et comparables.
        </PageTitle>
        <p className="mt-7 max-w-[50ch] text-lg leading-relaxed text-pretty">
          Au tribunal, chez le notaire ou auprès de l’État, les démarches ne sont pas les mêmes.
          Immojudis rassemble les annonces référencées, explique le type de vente et aide à préparer
          sa décision. Une vente notariale ou domaniale n’est pas forcément judiciaire.
        </p>
        <div className="mt-8 flex flex-wrap gap-3">
          <Link href={RESOURCES_PATH} className={buttonClasses({ variant: "primary", size: "lg" })}>
            Lire les ressources
          </Link>
          <Link href="/sales" className={buttonClasses({ size: "lg" })}>
            Explorer les ventes
          </Link>
        </div>
        {/* Coupée par le champ suivant, comme sur une scène. */}
        <div className="pointer-events-none mx-auto mt-8 h-[26rem] w-72 lg:absolute lg:top-6 lg:right-[6%] lg:mt-0 lg:h-auto lg:w-[clamp(28rem,38vw,40rem)]">
          <Image
            src="/media/landing/justice-goddess.webp"
            alt=""
            width={1600}
            height={2400}
            sizes="(min-width: 1024px) 38vw, 290px"
            loading="eager"
            fetchPriority="high"
          />
        </div>
      </header>

      <div className="on-dark relative grid gap-x-16 gap-y-12 bg-brand-navy-soft px-(--page-gutter) py-16 lg:grid-cols-3 lg:py-24">
        {VERBS.map((verb) => (
          <section key={verb.title}>
            <h2 className="title-page text-[clamp(44px,4.9vw,80px)]">{verb.title}</h2>
            <p className="mt-5 max-w-[34ch] text-lg leading-relaxed text-pretty text-ink-soft">
              {verb.text}
            </p>
          </section>
        ))}
      </div>

      <section
        aria-label="Transparence"
        className="px-(--page-gutter) pb-10 text-lg leading-relaxed *:first:border-0 lg:pb-14"
      >
        <SplitSection id="editeur" title="Qui édite Immojudis ?">
          <p>
            Immojudis est édité par la société identifiée dans nos{" "}
            <Link href="/legal" className={LINK}>
              mentions légales
            </Link>
            : dénomination, adresse, directeur de la publication et hébergeur y figurent. Nous ne
            les répétons pas ici afin qu’elles restent à un seul endroit, à jour.
          </p>
        </SplitSection>
        <SplitSection id="donnees" title="D’où viennent les données ?" className="[&_p+p]:mt-5">
          <p>
            Les annonces proviennent de publications publiques : sites d’annonces spécialisés,
            annonces des notaires, site des cessions immobilières de l’État. Chaque fiche indique sa
            source. Les valeurs de marché s’appuient sur la base Demande de valeurs foncières (DVF)
            de la DGFiP, publiée sur data.gouv.fr.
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
