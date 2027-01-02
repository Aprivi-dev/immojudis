import { readFileSync } from "node:fs";
import { beforeEach, expect, it, vi } from "vitest";
import { createFakeSupabase, type FakeSupabase } from "@/test/fake-supabase";

const mocks = vi.hoisted(() => ({ db: null as unknown as FakeSupabase }));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: { from: (table: string) => mocks.db.client.from(table) },
}));

import { listAdminInformationAgentMissions } from "@/lib/information-agent";
import { EMPTIED_MISSION_BODY } from "@/lib/information-agent/schemas";

const ADMIN = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CASE = "33333333-3333-4333-8333-333333333333";

async function listed(errorCode?: string) {
  mocks.db = createFakeSupabase(
    {
      information_agent_missions: [
        {
          id: "mission-1",
          user_id: ADMIN,
          case_id: CASE,
          status: "sent",
          recipient_email: "cabinet@example.test",
          subject: "Objet",
          body_text: "Corps",
          question_keys: [],
          missing_information: [],
          metadata: {},
        },
        // Vente supprimée, envoi jamais tranché : ni affichée, ni comptée.
        {
          id: "mission-emptied",
          user_id: ADMIN,
          sale_id: null,
          case_id: null,
          status: "failed",
          recipient_email: "cabinet@example.test",
          subject: "Demande vidée",
          body_text: EMPTIED_MISSION_BODY,
          question_keys: ["removed"],
          missing_information: [],
          metadata: { send_outcome: "unverified" },
        },
      ],
      information_agent_thank_yous: [
        { case_id: CASE, status: "skipped", reason: "nothing_useful", sent_at: null },
      ],
    },
    errorCode
      ? {
          results: {
            information_agent_thank_yous: {
              data: null,
              error: { code: errorCode, message: "illisible" },
              count: null,
            },
          },
        }
      : {},
  );
  const { missions, total } = await listAdminInformationAgentMissions({
    auth: { isAdmin: true, userId: ADMIN } as never,
  });
  expect(total).toBe(1);
  return missions.map(({ id, thankYou }) => ({ id, thankYou }));
}

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

it("la liste des envois porte l'état du remerciement", async () => {
  expect(await listed()).toEqual([
    { id: "mission-1", thankYou: { status: "skipped", reason: "nothing_useful", sentAt: null } },
  ]);
});

it.each([
  ["PGRST205", "table absente"],
  ["42P01", "table absente"],
  ["57014", "lecture en échec"],
])("%s (%s) : la liste reste affichée, sans cette mention", async (code) => {
  expect(await listed(code)).toEqual([{ id: "mission-1", thankYou: null }]);
});

it("une demande vidée se reconnaît au même texte qu'en base", () => {
  const sql = readFileSync(
    "supabase/migrations/20270107000200_keep_information_agent_request_dates.sql",
    "utf8",
  );
  const body = sql.match(
    /function app_private\.information_agent_emptied_body\(\)[\s\S]*?select '([^']+)'::text/,
  );
  expect(body?.[1]).toBe(EMPTIED_MISSION_BODY);
});
