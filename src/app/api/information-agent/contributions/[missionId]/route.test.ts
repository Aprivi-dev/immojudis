import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  MAX_FILE_BYTES,
  MAX_FILES,
  MAX_SUBMISSION_BYTES,
} from "@/lib/information-agent-contribution";
import { INFORMATION_AGENT_QUESTIONS } from "@/lib/information-agent-questions";
import { verifyInformationAgentOptOutToken } from "@/lib/information-agent-signed-link";
import { informationAgentCaseReference } from "@/lib/information-agent/case-reference";
import { QUESTION_FIRST_METADATA } from "@/lib/information-agent/question-first-message";
import { POST } from "./route";

const SECRET = "portal-secret-that-is-at-least-32-characters-long";
const TOKEN = "a".repeat(64);
const MISSION_ID = "22222222-2222-4222-8222-222222222222";

const mocks = vi.hoisted(() => ({ load: vi.fn(), from: vi.fn() }));

vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: { from: mocks.from } }));

vi.mock("@/lib/information-agent-contribution", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/information-agent-contribution")>()),
  loadInformationAgentContribution: mocks.load,
}));

function call() {
  return POST(
    new Request(`https://immojudis.test/api/information-agent/contributions/${MISSION_ID}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: TOKEN }),
    }),
    { params: Promise.resolve({ missionId: MISSION_ID }) },
  );
}

beforeEach(() => {
  mocks.load.mockReset();
  mocks.from.mockReset();
  mocks.load.mockResolvedValue({
    informationCase: { id: "abcdef12-0000-4000-8000-000000000000", subject: "Informations" },
    mission: {
      id: MISSION_ID,
      recipient_email: "Cabinet@Example.test",
      // Le texte rendu ne sert plus : les questions viennent des clés enregistrées avec la mission.
      body_text: "Bonjour,\n\n- Texte libre réécrit par l'administrateur\n\nMerci",
      question_keys: ["visit", "occupancy", "inconnue"],
    },
  });
  vi.stubEnv("INFORMATION_AGENT_PORTAL_SECRET", SECRET);
});

afterEach(() => vi.unstubAllEnvs());

describe("information agent contribution session", () => {
  it("returns the signed objection path of the mission recipient, never an absolute URL", async () => {
    const response = await call();

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    const body = await response.json();
    // Même référence que celle de l'email (« Référence de suivi »).
    expect(body.caseReference).toBe(
      informationAgentCaseReference("abcdef12-0000-4000-8000-000000000000"),
    );
    expect(body.caseReference).toBe("IJ-ABCDEF12");
    expect(body.questions).toEqual([
      INFORMATION_AGENT_QUESTIONS.visit.question,
      INFORMATION_AGENT_QUESTIONS.occupancy.question,
    ]);
    // Les limites affichées et contrôlées par la page sont celles du serveur.
    expect(body).toMatchObject({
      maxFiles: MAX_FILES,
      maxFileBytes: MAX_FILE_BYTES,
      maxSubmissionBytes: MAX_SUBMISSION_BYTES,
    });
    expect(body.optOutPath).toMatch(/^\/api\/information-agent\/opt-out\?e=[\w-]+&t=[a-f0-9]{64}$/);
    const params = new URL(body.optOutPath, "https://immojudis.test").searchParams;
    const email = Buffer.from(params.get("e") ?? "", "base64url").toString("utf8");
    expect(email).toBe("cabinet@example.test");
    expect(verifyInformationAgentOptOutToken(email, params.get("t") ?? "", SECRET)).toBe(true);
    expect(JSON.stringify(body)).not.toContain(TOKEN);
  });

  it.each([
    [
      "la vente citée dans l'email, jamais son objet",
      { title: "Maison", city: "Valmont-sur-Exemple", tribunal: "Tribunal judiciaire de Valmont" },
      "Maison — Valmont-sur-Exemple — Tribunal judiciaire de Valmont",
    ],
    ["l'objet, faute de vente enregistrée", null, "Informations"],
  ])("vente concernée : %s", async (_label, snapshot, expected) => {
    (await mocks.load()).mission.sale_snapshot = snapshot;
    expect(await (await call()).json()).toMatchObject({ saleReference: expected });
  });

  it("ouvre une demande « question en tête » sur ses choix fermés, en lecture seule", async () => {
    const session = await mocks.load();
    session.mission.metadata = QUESTION_FIRST_METADATA;
    const read: Record<string, unknown> = {};
    for (const step of ["select", "eq", "not", "order"]) read[step] = () => read;
    read.limit = async () => ({ data: [{ origin: "Adresse lue dans l’annonce." }], error: null });
    // Ni `insert`, ni `update`, ni `rpc` : ouvrir le lien n'enregistre rien.
    mocks.from.mockReturnValue(read);

    const body = await (await call()).json();

    expect(body.quickQuestions).toEqual(["visit", "occupancy"]);
    expect(body.addressOrigin).toBe("Adresse lue dans l’annonce.");
    expect(mocks.from).toHaveBeenCalledExactlyOnceWith("information_agent_messages");
  });

  it("ouvre le formulaire même si l'origine de l'adresse est illisible, et le journalise", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const session = await mocks.load();
    session.mission.metadata = QUESTION_FIRST_METADATA;
    const read: Record<string, unknown> = {};
    for (const step of ["select", "eq", "not", "order"]) read[step] = () => read;
    read.limit = async () => ({ data: null, error: { code: "57014", message: "a@b.example" } });
    mocks.from.mockReturnValue(read);

    const response = await call();

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({ quickQuestions: ["visit", "occupancy"], addressOrigin: null });
    expect(body.optOutPath).toContain("/api/information-agent/opt-out");
    expect(log).toHaveBeenCalledExactlyOnceWith(
      '{"scope":"information_agent.contribution","code":"address_origin_unreadable","error":"57014"}',
    );
    log.mockRestore();
  });

  it("garde la réponse libre pour toute autre demande, sans autre lecture", async () => {
    expect(await (await call()).json()).toMatchObject({ quickQuestions: [], addressOrigin: null });
    expect(mocks.from).not.toHaveBeenCalled();
  });

  it("answers 503 when the secret is missing, as the deposit itself cannot work without it", async () => {
    vi.stubEnv("INFORMATION_AGENT_PORTAL_SECRET", "");

    const response = await call();

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "Dépôt temporairement indisponible." });
  });

  it("does not leak the objection path when the token is rejected", async () => {
    const { InformationAgentContributionError } =
      await import("@/lib/information-agent-contribution");
    mocks.load.mockRejectedValue(
      new InformationAgentContributionError("Lien de dépôt invalide ou expiré.", 404),
    );

    const response = await call();

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "Lien de dépôt invalide ou expiré." });
  });
});
