import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import {
  isUnreviewedReplyRequest,
  privacyRequestSubjectKind,
  PROFESSIONAL_PRIVACY_SOURCE,
  UNREVIEWED_REPLY_ORIGIN,
} from "./privacy-request-types";

it("une réponse jamais relue se reconnaît à l'origine et à la source écrites par la base", () => {
  const sql = readFileSync(
    "supabase/migrations/20270107000200_keep_information_agent_request_dates.sql",
    "utf8",
  );
  const metadata = JSON.parse(
    sql.match(/insert into public\.data_subject_requests[\s\S]*?'(\{"source"[^']+\})'/)?.[1] ?? "",
  );
  expect(metadata).toEqual({
    source: PROFESSIONAL_PRIVACY_SOURCE,
    origin: UNREVIEWED_REPLY_ORIGIN,
  });
  expect(isUnreviewedReplyRequest(metadata)).toBe(true);
  expect(privacyRequestSubjectKind({ user_id: null, metadata })).toBe(
    "information_agent_professional",
  );
  // Demande déposée par le lien signé : même source, mais la personne l'a faite elle-même.
  expect(isUnreviewedReplyRequest({ source: PROFESSIONAL_PRIVACY_SOURCE })).toBe(false);
});
