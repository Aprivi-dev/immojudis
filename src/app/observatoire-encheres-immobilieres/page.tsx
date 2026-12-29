import type { Metadata } from "next";
import { BreadcrumbJsonLd } from "@/components/BreadcrumbJsonLd";
import { ObservatoryStudy } from "@/components/observatory/ObservatoryStudy";
import { buttonClasses, PageShell } from "@/components/ui/primitives";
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
      <PageShell
        eyebrow={`Étude · Édition de ${label} · ${publisher}`}
        title={OBSERVATORY_TITLE}
        description={
          <>
            <p>
              Combien de ventes aux enchères immobilières en France, à quel prix et où, de 2014 à
              2024, d’après les bases publiques des ventes.
            </p>
            <p className="mt-2 text-sm font-semibold text-foreground">
              Par {author.name}, {author.role} d’{publisher}
            </p>
          </>
        }
        width="narrow"
      >
        <div className="mb-5 flex flex-wrap gap-2 print:hidden">
          <a href={OBSERVATORY_PDF_PATH} className={buttonClasses({ variant: "dark" })}>
            Télécharger l’étude (PDF)
          </a>
          <a href={OBSERVATORY_DATA_PATH} className={buttonClasses()}>
            Données et programme (ZIP)
          </a>
          <a href={`mailto:${pressEmail}`} className={buttonClasses()}>
            Contact presse
          </a>
        </div>
        <ObservatoryStudy study={observatoryStudy()} />
      </PageShell>
    </>
  );
}
