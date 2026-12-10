"use client";

import { Analytics } from "@vercel/analytics/next";
import { SpeedInsights } from "@vercel/speed-insights/next";
import { audienceBeforeSend } from "@/lib/audience-before-send";

/**
 * Vercel Analytics et Speed Insights, chacun derrière le filtre `audienceBeforeSend`. Chargé d'un
 * seul bloc et à la demande par `AudienceMeasurement` : rien de ceci n'est dans le JavaScript initial.
 */
export function VercelMeasurement() {
  return (
    <>
      <Analytics beforeSend={audienceBeforeSend} />
      <SpeedInsights beforeSend={audienceBeforeSend} />
    </>
  );
}
