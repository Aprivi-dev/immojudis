import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { INFORMATION_AGENT_AI_PROVIDER } from "@/lib/information-agent-ai-provider";

const root = process.cwd();

function read(relativePath: string): string {
  return readFileSync(path.join(root, relativePath), "utf8");
}

describe("prestataire d'IA du pied de message", () => {
  it("nomme Anthropic, dans les termes de la politique de confidentialité", () => {
    expect(INFORMATION_AGENT_AI_PROVIDER).toEqual({
      id: "anthropic",
      name: "Anthropic",
      country: "Anthropic Ireland, Limited, Irlande ; données stockées aux États-Unis",
    });
  });

  it("est celui du pipeline qui lit réellement les réponses", () => {
    expect(read("services/data-pipeline/src/config.py")).toContain(
      `\nANTHROPIC_PROVIDER = "${INFORMATION_AGENT_AI_PROVIDER.id}"\n`,
    );
  });

  it("aucun workflow ne règle un autre fournisseur ni n'en reçoit la clé", () => {
    const directory = path.join(root, ".github/workflows");
    for (const name of readdirSync(directory).filter((file) => file.endsWith(".yml"))) {
      expect(read(`.github/workflows/${name}`), name).not.toMatch(/LLM_PROVIDER|replicate/i);
    }
  });
});
