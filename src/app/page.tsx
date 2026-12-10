import type { Metadata } from "next";
import { HOME_TITLE, homeDescription } from "@/lib/home-seo";
import { pageMetadata } from "@/lib/page-metadata";
import { notaryAndStatePilotsEnabled } from "@/lib/sale-types";
import { organizationStructuredData } from "@/lib/seo";
import { siteOrigin } from "@/lib/site-url";
import { LaunchOfferProvider } from "@/components/LaunchOfferProvider";
import { HomeHero } from "@/components/home/HomeHero";
import { HomeIntro } from "@/components/home/HomeIntro";
import { HomeMotion } from "@/components/home/HomeMotion";
import { HomeOffers } from "@/components/home/HomeOffers";
import { HomeDemo } from "@/components/home/HomeDemo";
import { HomeClosing, HomeRules } from "@/components/home/HomeScenes";
import { HomeScrollScenes } from "@/components/home/HomeScrollScenes";
import {
  HomeFaq,
  homeFaqItems,
  HomeGuides,
  HomeObservatory,
  HomeProfiles,
  HomeStats,
} from "@/components/home/HomeSections";
import homeStyles from "@/components/home/HomePage.module.css";
import { loadHomeCatalogueSummary } from "@/lib/home-catalogue-summary.server";
import { loadHomeDepartmentCount } from "@/lib/home-departments.server";
import { openFeeRegimesFromEnv } from "@/lib/fee-regime.server";
import { jsonLdString } from "@/lib/json-ld";
import { readLaunchOfferState } from "@/lib/launch-offer.server";
import { analysisOfferDescription } from "@/lib/offer-comparison";
import { unlockHighlightsText } from "@/lib/sale-unlocks";

// Titre et description propres à l'accueil (voir `home-seo.ts`) ; calculés au rendu, comme la page,
// pour que les notaires et l'État ne soient cités que lorsque ces ventes sont au catalogue.
export function generateMetadata(): Metadata {
  return {
    ...pageMetadata({
      path: "/",
      title: { absolute: HOME_TITLE },
      description: homeDescription(notaryAndStatePilotsEnabled()),
    }),
    // Balise de vérification de la fiche d'établissement, lue par le service de vérification sur
    // l'accueil seulement ; invisible à l'écran (balise <meta> du <head>).
    other: {
      "business-profile-verification": "Dr3s7mnf96xf2M1qOcJIm3CL4hjYUITe7uBFaQZuxQ4",
    },
  };
}

// La page est générée à l'avance puis rafraîchie par Next.js : sans valeur explicite, un rendu fait
// pendant une panne (ligne de chiffres absente) resterait jusqu'au prochain déploiement.
// Une heure (30/10/2026, écritures ISR du forfait Vercel) : les chiffres de l'accueil bougent peu d'une
// heure à l'autre ; Next.js veut ici un littéral.
export const revalidate = 3600;

export default async function Page() {
  const [summary, departments, launchOffer] = await Promise.all([
    loadHomeCatalogueSummary(),
    loadHomeDepartmentCount(),
    readLaunchOfferState(),
  ]);
  // L'état de l'essai à l'inscription, lu dans la base avec la page (rafraîchie toutes les 5 minutes) :
  // le HTML serveur, la FAQ et ses données structurées disent la même chose que l'écran. Une lecture en
  // erreur (`degraded`) n'est pas un « essai fermé » : état non lu, textes vrais dans les deux cas.
  const trialOpen = launchOffer.degraded ? undefined : launchOffer.active;
  // Le terme du plafond des cartes d'offres suit l'interrupteur par régime (CEILING_FEE_REGIMES_OPEN).
  const openFeeRegimes = openFeeRegimesFromEnv();
  const origin = siteOrigin();
  const structuredData = organizationStructuredData(origin);
  const faqStructuredData = {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: homeFaqItems({ trialOpen, openFeeRegimes }).map((item) => ({
      "@type": "Question",
      name: item.question,
      acceptedAnswer: { "@type": "Answer", text: item.answer },
    })),
  };
  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: jsonLdString(structuredData),
        }}
      />
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: jsonLdString(faqStructuredData),
        }}
      />
      <LaunchOfferProvider initialActive={trialOpen}>
        <main id="contenu" className={homeStyles.page}>
          <HomeIntro />
          <HomeHero summary={summary} departments={departments} openFeeRegimes={openFeeRegimes} />
          <HomeStats summary={summary} departments={departments} />
          {/* Accueil du 09/12/2026 : la promesse, la démonstration, la preuve du besoin (observatoire),
              le chemin jusqu'à l'audience, les trois profils, puis les guides, les offres, les
              questions et le dernier écran. */}
          <HomeDemo />
          <HomeObservatory />
          <HomeRules />
          <HomeProfiles />
          <HomeGuides />
          <HomeOffers
            unlockHighlights={unlockHighlightsText(openFeeRegimes)}
            ceilingFeature={analysisOfferDescription(openFeeRegimes)}
          />
          <HomeFaq trialOpen={trialOpen} openFeeRegimes={openFeeRegimes} />
          <HomeClosing summary={summary} departments={departments} />
          <HomeMotion />
          <HomeScrollScenes />
        </main>
      </LaunchOfferProvider>
    </>
  );
}
