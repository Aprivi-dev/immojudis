import { z } from "zod";
import {
  bearerTokenFromRequest,
  requireSupabaseAuthContext,
} from "@/integrations/supabase/auth-middleware";
import { apiRoute } from "@/lib/api-route";
import { ForbiddenError } from "@/lib/api-errors";
import { assertFeatureEntitlementVia, getSaleForDoor } from "@/lib/entitlements.server";
import { assertLandReportAccess } from "@/lib/land-report-access.server";
import { enforceDailyOperationLimits, enforceUserRateLimit } from "@/lib/rate-limit";
import { listingPluZone } from "@/lib/land-report-coherence";
import { landReportToLines, LAND_REPORT_HEADINGS } from "@/lib/land-report-export";
import { propertyFamily } from "@/lib/property-type-family";
import { openLandReport } from "@/lib/sale-land-report.server";
import { createTextPdf } from "@/lib/simple-pdf";

export const maxDuration = 180;
const paramsSchema = z.object({ id: z.string().guid() });
const querySchema = z.object({
  format: z.enum(["json", "pdf"]).default("json"),
  refresh: z.enum(["0", "1"]).default("0"),
});

export const GET = apiRoute<{ id: string }>(
  {
    scope: "land-report.sale",
    fallbackMessage: "L’analyse du PLU et des risques est momentanément indisponible.",
    fallbackStatus: 503,
    versionedApi: true,
  },
  async (request, { api, params }) => {
    const auth = await requireSupabaseAuthContext(bearerTokenFromRequest(request));
    const { id } = paramsSchema.parse(params);
    const query = querySchema.parse(Object.fromEntries(new URL(request.url).searchParams));
    // Les droits sont indépendants : contrôlés ensemble, avant toute lecture de la vente. L'offre, ou
    // le déblocage de cette vente par un compte Découverte, les ouvre tous les trois.
    const [{ plan, door }] = await Promise.all([
      assertLandReportAccess(auth, id),
      query.format === "pdf"
        ? assertFeatureEntitlementVia(
            auth,
            "property.pdfExport",
            "L’export PDF est réservé à l’offre Analyse.",
            { saleId: id },
          )
        : null,
    ]);
    // Une nouvelle interrogation des services de l'État (jusqu'à 180 s) reste à l'offre : le
    // déblocage ouvre le dossier gardé, ou calculé une première fois.
    if (door === "unlock" && query.refresh === "1") {
      throw new ForbiddenError(
        "L’actualisation du dossier du terrain est réservée à l’offre Analyse : le dossier de cette vente reste consultable sans actualisation.",
      );
    }
    // Seule lecture qui contrôle la visibilité de la vente : le dossier est ensuite lu avec le rôle de service.
    const { sale } = await getSaleForDoor(auth, id, door);
    await enforceUserRateLimit({
      userId: auth.userId,
      context: api,
      bucketKey: "land-report",
      limit: 12,
      windowSeconds: 60,
    });
    const { report, summary } = await openLandReport(id, {
      refresh: query.refresh === "1",
      // Seulement quand les services de l'État sont interrogés (jusqu'à 180 s) : lire un dossier prêt ne compte pas.
      spendQuota: async () => {
        await enforceDailyOperationLimits({
          request,
          userId: auth.userId,
          operation: "landReport",
          launchOffer: plan.launchOffer === true,
        });
      },
    });
    if (query.format === "pdf") {
      const address = [sale.address, sale.postal_code, sale.city].filter(Boolean).join(", ");
      const pdf = createTextPdf({
        title: "Immojudis - PLU et risques du bien",
        lines: landReportToLines(report, address, {
          listingZone: listingPluZone(sale.source_description, sale.description),
          landSurfaceM2: sale.land_surface_m2 ?? null,
          propertyFamily: propertyFamily(sale.property_type),
        }),
        headings: LAND_REPORT_HEADINGS,
        footer: "Immojudis - preuves officielles et vérifications, ne vaut pas autorisation.",
      });
      return new Response(new Uint8Array(pdf), {
        headers: {
          "content-type": "application/pdf",
          "content-disposition": `attachment; filename="immojudis-plu-risques-${id}.pdf"`,
        },
      });
    }
    return { report, summary };
  },
);
