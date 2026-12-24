/**
 * Le corps d'une requête en texte, compté en octets pendant la lecture : `null` dès qu'il dépasse
 * `maxBytes` (longueur annoncée ou lue), sans lire la suite. Un corps absent vaut "".
 */
export async function readBoundedText(request: Request, maxBytes: number): Promise<string | null> {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) return null;
  if (!request.body) return "";

  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let totalBytes = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    totalBytes += value.byteLength;
    if (totalBytes > maxBytes) {
      // La taille est la réponse utile, même si le client s'est déjà déconnecté.
      await reader.cancel().catch(() => undefined);
      return null;
    }
    text += decoder.decode(value, { stream: true });
  }
}
