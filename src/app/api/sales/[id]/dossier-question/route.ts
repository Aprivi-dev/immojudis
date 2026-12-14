import { z } from "zod";
import {
  bearerTokenFromRequest,
  requireSupabaseAuthContext,
} from "@/integrations/supabase/auth-middleware";
import { PublicApiError } from "@/lib/api-errors";
import { addApiLogFields } from "@/lib/api-observability";
import { apiRoute } from "@/lib/api-route";
import {
  countDossierAiRequest,
  recordDossierQuestionRefusal,
} from "@/lib/dossier-ai-request-outcomes.server";
import {
  DossierAiUnavailableError,
  chargedDossierAiCall,
  dossierAiConfigured,
  dossierAiLogFields,
} from "@/lib/dossier-ai.server";
import {
  normalizeDossierQuestion,
  type DossierAnswer,
  type DossierQuestionAvailability,
} from "@/lib/dossier-question";
import { answerDossierQuestion, getDossierDocuments } from "@/lib/dossier-question.server";
import {
  readSaleThroughDoor,
  resolvePlanEntitlements,
  saleFeatureDoor,
} from "@/lib/entitlements.server";
import { enforceDailyOperationLimits, enforceUserRateLimit } from "@/lib/rate-limit";
import { RATE_LIMIT_POLICIES } from "@/lib/rate-limit-policies";

/** Lecture du dossier par le modèle : jusqu'à 45 s, plus les lectures en base. */
export const maxDuration = 60;

const saleIdSchema = z.string().guid();
const bodySchema = z.object({ question: z.string() });

const UNAVAILABLE_MESSAGE =
  "La réponse n’a pas pu être préparée. Réessayez dans un instant, ou lisez la pièce directement.";

/**
 * « Interroger le dossier » : la zone de question s'affiche-t-elle ? Offre Analyse, ou vente
 * débloquée par le compte (même droit que la lecture des pièces). Les autres comptes connectés
 * apprennent seulement que la fonction existe.
 */
export const GET = apiRoute<{ id: string }>(
  { scope: "dossier-question", fallbackMessage: "Questions sur le dossier indisponibles." },
  async (request, { api, params }): Promise<DossierQuestionAvailability> => {
    const saleId = saleIdSchema.parse(params.id);
    const auth = await requireSupabaseAuthContext(bearerTokenFromRequest(request));
    await enforceUserRateLimit({
      userId: auth.userId,
      bucketKey: "dossier-question",
      ...RATE_LIMIT_POLICIES.compute,
    });
    const door = await saleFeatureDoor(auth, "property.documentReading", saleId);
    await readSaleThroughDoor(auth, saleId, door, "id");
    if (door === null) return { access: "teaser" };
    if (!dossierAiConfigured()) {
      // Sans clé, la zone de question ne s'affiche pas ; la ligne de journal le dit.
      addApiLogFields(api, dossierAiLogFields("not_configured"));
      return { access: "full", available: false, documentCount: 0 };
    }
    const documents = await getDossierDocuments(saleId);
    return { access: "full", available: documents.length > 0, documentCount: documents.length };
  },
);

/**
 * Une question, une réponse qui cite la page. Le droit et la visibilité de la vente sont vérifiés
 * avant toute lecture des pièces ; le plafond journalier borne la dépense (par compte, par adresse,
 * pour tout le site). Rien n'est gardé de la question ni de la réponse.
 *
 * L'issue de la question est comptée, sans le compte ni la vente (`dossier-ai-request-outcomes.server`),
 * à partir de la lecture de la question : une question illisible est comptée avant la lecture de la vente,
 * même introuvable. Un compte non connecté, une question lisible sur une vente introuvable ou un trop grand
 * nombre de questions à la minute ne sont pas comptés.
 */
export const POST = apiRoute<{ id: string }>(
  { scope: "dossier-question", fallbackMessage: UNAVAILABLE_MESSAGE },
  async (request, { params }): Promise<{ result: DossierAnswer }> => {
    const saleId = saleIdSchema.parse(params.id);
    const auth = await requireSupabaseAuthContext(bearerTokenFromRequest(request));
    await enforceUserRateLimit({
      userId: auth.userId,
      bucketKey: "dossier-question.ask",
      limit: 6,
      windowSeconds: 60,
    });
    const question = normalizeDossierQuestion(
      bodySchema.safeParse(await request.json().catch(() => null)).data?.question,
    );
    if (!question) {
      recordDossierQuestionRefusal(auth, "invalid_question");
      throw new PublicApiError("Écrivez une question de 8 à 400 caractères.", 400);
    }

    const door = await saleFeatureDoor(auth, "property.documentReading", saleId);
    await readSaleThroughDoor(auth, saleId, door, "id");
    if (door === null) {
      recordDossierQuestionRefusal(auth, "no_access");
      throw new PublicApiError(
        "Les questions sur le dossier sont comprises dans l’offre Analyse, ou en débloquant cette vente.",
        403,
      );
    }

    const asked = await countDossierAiRequest(auth, "dossier_question", async () => {
      // Répond 503 avec `UNAVAILABLE_MESSAGE` ; la catégorie va au journal.
      if (!dossierAiConfigured()) throw new DossierAiUnavailableError("not_configured");

      const documents = await getDossierDocuments(saleId);
      if (!documents.length) return { outcome: "no_documents" as const };

      const plan = await resolvePlanEntitlements(auth);
      const charge = await enforceDailyOperationLimits({
        request,
        userId: auth.userId,
        operation: "dossierQuestion",
        launchOffer: plan.launchOffer === true,
      });
      // Une panne du modèle répond 503 avec `UNAVAILABLE_MESSAGE` ; si le fournisseur n'a rien produit,
      // le décompte du jour est rendu.
      const answer = await chargedDossierAiCall(charge, () =>
        answerDossierQuestion(documents, question),
      );
      return { outcome: "served" as const, answer };
    });
    if (asked.outcome === "no_documents")
      throw new PublicApiError("Aucune pièce lisible n’est publiée avec cette vente.", 404);
    return { result: asked.answer };
  },
);
