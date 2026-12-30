import type { Metadata } from "next";
import { BreadcrumbJsonLd } from "@/components/BreadcrumbJsonLd";
import { DepartmentAlertProposal } from "@/components/DepartmentAlertProposal";
import { PointMap } from "@/components/PointMap";
import { PublicTribunalActivitySection } from "@/components/PublicTribunalActivity";
import { TribunalJudicialActivityExplorer } from "@/components/TribunalJudicialActivityExplorer";
import { FRANCE_SHAPE, tribunalPlace } from "@/lib/department-points.server";
import { serverEnv } from "@/lib/env";
import { pageMetadata } from "@/lib/page-metadata";
import { loadPublicTribunalActivity } from "@/lib/public-tribunal-activity.server";
import { loadAmbiguousTribunalCodes } from "@/lib/tribunal-ambiguity.server";

// The page is rendered ahead of time and then refreshed by Next.js. Without an explicit value a
// render made during an outage (empty list, no figures) would be kept until the next deploy.
// 5 minutes: same delay as PUBLIC_TRIBUNAL_ACTIVITY_FAILURE_RETRY_MS (a test checks it; Next.js
// wants a literal here). The courts themselves stay cached for an hour in the data cache.
export const revalidate = 300;

export async function generateMetadata(): Promise<Metadata> {
  const activity = await loadPublicTribunalActivity();
  // The adjudication prices (Licitor results) are announced only once the statistics are open.
  const adjudication = serverEnv().adjudicationPriceStatisticsEnabled;
  return {
    ...pageMetadata({
      path: "/tribunaux",
      title: "Ventes judiciaires à venir par tribunal",
      description: adjudication
        ? "Ventes judiciaires à venir, prochaines audiences et mises à prix tribunal par tribunal ; prix d’adjudication et résultats avec l’offre Analyse, pour les tribunaux à l’historique suffisant."
        : "Ventes judiciaires à venir, prochaine audience et mise à prix médiane des biens annoncés, tribunal judiciaire par tribunal judiciaire.",
    }),
    // Without any court to list the page has nothing of its own to offer a search engine. A read
    // error says nothing about the courts: the page stays indexable, and the short `revalidate`
    // above keeps that render from lasting.
    robots:
      activity.status === "ok" && activity.items.length === 0
        ? { index: false, follow: true }
        : { index: true, follow: true },
  };
}

export default async function Page() {
  const activity = await loadPublicTribunalActivity();
  const publicActivity = activity.status === "ok" ? activity.items : [];
  const adjudication = serverEnv().adjudicationPriceStatisticsEnabled;
  const ambiguousCodes = await loadAmbiguousTribunalCodes(publicActivity);
  return (
    <>
      <BreadcrumbJsonLd trail={[{ name: "Tribunaux", path: "/tribunaux" }]} />
      <TribunalJudicialActivityExplorer
        adjudicationStatisticsEnabled={adjudication}
        map={
          <PointMap
            shape={FRANCE_SHAPE}
            sales={publicActivity.flatMap((activity) => {
              const place = tribunalPlace(activity);
              return place ? [place] : [];
            })}
            className="text-brand-navy/30 [--map-height:16rem]"
          />
        }
        publicActivity={
          <>
            <PublicTribunalActivitySection
              items={publicActivity}
              ambiguousCodes={ambiguousCodes}
              adjudicationStatisticsEnabled={adjudication}
            />
            <DepartmentAlertProposal className="on-dark bg-brand-navy-soft px-(--page-gutter) py-12 lg:py-16" />
          </>
        }
      />
    </>
  );
}
