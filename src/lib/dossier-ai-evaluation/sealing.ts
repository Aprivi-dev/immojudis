import "server-only";
import {
  constants,
  createCipheriv,
  createDecipheriv,
  createPublicKey,
  privateDecrypt,
  publicEncrypt,
  randomBytes,
  type KeyObject,
} from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DATASET_ROOT } from "@/lib/dossier-ai-evaluation/dataset";

/**
 * Chiffrement des résultats lus à part. Chaque résultat a sa clé AES tirée au hasard, enveloppée par la clé
 * publique du dépôt ; seule la clé privée, gardée hors du dépôt, l'ouvre. Le texte est complété à une taille
 * fixe : la longueur du résultat chiffré ne dit rien de celle de la réponse.
 */
const BLOCK_BYTES = 64 * 1_024;
const MIN_RSA_BITS = 3_072;
const OAEP = { padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" } as const;

export function parseSealingKey(pem: string): KeyObject {
  let key: KeyObject | undefined;
  try {
    // `createPublicKey` accepterait aussi une clé privée : elle n'a rien à faire ici.
    if (pem.trimStart().startsWith("-----BEGIN PUBLIC KEY-----")) key = createPublicKey(pem);
  } catch {
    key = undefined;
  }
  if (
    key?.asymmetricKeyType !== "rsa" ||
    (key.asymmetricKeyDetails?.modulusLength ?? 0) < MIN_RSA_BITS
  ) {
    throw new Error("Essai refusé : la clé publique des résultats lus à part n'est pas valide.");
  }
  return key;
}

export function readSealingKey(): KeyObject {
  return parseSealingKey(
    readFileSync(join(process.cwd(), DATASET_ROOT, "cle-publique.pem"), "utf8"),
  );
}

/** `name` est lié au contenu : un résultat déplacé sous un autre nom ne s'ouvre pas. */
export function seal(publicKey: KeyObject, name: string, value: unknown): string {
  const text = Buffer.from(JSON.stringify(value), "utf8");
  const padded = Buffer.alloc(Math.ceil((text.length + 1) / BLOCK_BYTES) * BLOCK_BYTES, " ");
  text.copy(padded);
  const key = randomBytes(32);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv).setAAD(Buffer.from(name, "utf8"));
  const data = Buffer.concat([cipher.update(padded), cipher.final()]);
  return [publicEncrypt({ key: publicKey, ...OAEP }, key), iv, cipher.getAuthTag(), data]
    .map((part) => part.toString("base64"))
    .join(".");
}

export function unseal(privateKey: KeyObject, name: string, sealed: string): unknown {
  const [wrapped, iv, tag, data] = sealed.split(".").map((part) => Buffer.from(part, "base64"));
  const key = privateDecrypt({ key: privateKey, ...OAEP }, wrapped);
  const decipher = createDecipheriv("aes-256-gcm", key, iv, { authTagLength: 16 })
    .setAAD(Buffer.from(name, "utf8"))
    .setAuthTag(tag);
  return JSON.parse(Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8"));
}
