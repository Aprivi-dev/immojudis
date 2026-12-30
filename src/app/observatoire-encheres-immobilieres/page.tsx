import type { Metadata } from "next";
import { Breadcrumb } from "@/components/Breadcrumb";
import { BreadcrumbJsonLd } from "@/components/BreadcrumbJsonLd";
import { ObservatorySkyline } from "@/components/observatory/ObservatoryDrawings";
import { ObservatoryStudy } from "@/components/observatory/ObservatoryStudy";
import { buttonClasses } from "@/components/ui/primitives";
import { jsonLdString } from "@/lib/json-ld";
import {
  OBSERVATORY_DATA_PATH,
  OBSERVATORY_EDITION,
  OBSERVATORY_PATH,
  OBSERVATORY_PDF_PATH,
  OBSERVATORY_TITLE,
  observatoryDatasetStructuredData,
} from "@/lib/observatory";
import { observatoryStudy } from "@/lib/observatory-study.server";
import { pageMetadata } from "@/lib/page-metadata";
import { siteOrigin } from "@/lib/site-url";

export const metadata: Metadata = pageMetadata({
  path: OBSERVATORY_PATH,
  title: OBSERVATORY_TITLE,
  description:
    "Ventes aux enchères immobilières en France : combien d’adjudications de 2014 à 2024, et à quel prix par rapport au prix local ? Étude, méthode et données à télécharger.",
});

/** Texte et chiffres : `src/content/observatoire/`. Choix de l'édition : `observatory.ts`. */
export default function Page() {
  const { author, label, pressEmail, publisher } = OBSERVATORY_EDITION;
  return (
    <>
      <BreadcrumbJsonLd trail={[{ name: OBSERVATORY_TITLE, path: OBSERVATORY_PATH }]} />
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: jsonLdString(observatoryDatasetStructuredData(siteOrigin())),
        }}
      />
      <main id="contenu">
        <header
          data-under-header
          className="on-dark bg-ink-black px-(--page-gutter) pt-28 pb-12 lg:pt-32 lg:pb-16 print:p-0"
        >
          <Breadcrumb current={OBSERVATORY_TITLE} className="print:hidden" />
          <div className="mt-5 grid items-end gap-x-24 gap-y-8 lg:mt-9 lg:grid-cols-[minmax(0,1fr)_28rem] print:m-0 print:block">
            <h1 className="title-page">{OBSERVATORY_TITLE}</h1>
            <div>
              <p className="text-lg leading-relaxed print:text-base">
                Combien de ventes aux enchères immobilières en France, à quel prix et où, de 2014 à
                2024, d’après les bases publiques des ventes.
              </p>
              <p className="mt-4 text-sm font-semibold">
                Par {author.name}, {author.role} d’{publisher}
              </p>
              <p className="mt-1 text-sm text-ink-soft">
                {`Étude · Édition de ${label} · ${publisher}`}
              </p>
              <div className="mt-7 flex flex-wrap gap-2.5 print:hidden">
                <a href={OBSERVATORY_PDF_PATH} className={buttonClasses({ variant: "primary" })}>
                  Télécharger l’étude (PDF)
                </a>
                <a href={OBSERVATORY_DATA_PATH} className={buttonClasses()}>
                  Données et programme (ZIP)
                </a>
                <a href={`mailto:${pressEmail}`} className={buttonClasses()}>
                  Contact presse
                </a>
              </div>
            </div>
          </div>
          <div className="mt-14 lg:mt-18 print:hidden">
            <ObservatorySkyline />
          </div>
        </header>
        <ObservatoryStudy study={observatoryStudy()} />
      </main>
    </>
  );
}
