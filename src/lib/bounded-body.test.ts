import { expect, it } from "vitest";
import { readBoundedText } from "./bounded-body";

/** Une requête dont le corps arrive un octet à la fois : chaque caractère accentué est coupé. */
function byteByByte(bytes: Uint8Array): Request {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
      controller.close();
    },
  });
  return new Request("https://immojudis.test/", {
    method: "POST",
    body,
    duplex: "half",
  } as RequestInit);
}

it("rend intact un texte accentué coupé à chaque octet, et compte ses octets", async () => {
  const text = "Mise à prix réévaluée : 3 000 € 🏠";
  const bytes = new TextEncoder().encode(text);
  expect(await readBoundedText(byteByByte(bytes), bytes.byteLength)).toBe(text);
  expect(await readBoundedText(byteByByte(bytes), bytes.byteLength - 1)).toBeNull();
});
