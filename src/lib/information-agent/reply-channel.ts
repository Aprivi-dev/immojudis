/**
 * `metadata.channel` d'une réponse reçue sans l'adresse à jeton de son dossier, rattachée grâce à son expéditeur
 * authentifié (`information-agent-inbound/tokenless-reply.ts`). L'adresse prouve qui écrit, pas de quelle vente il
 * parle (un avocat peut en suivre plusieurs) : ce canal n'est pas `email`, donc la politique TypeScript, le garde SQL
 * et l'arbitre Python refusent tous les trois la publication automatique. Elle ne prouve pas non plus que l'adresse à
 * jeton fonctionne (`information_agent_roundtrip_reply_proofs`).
 */
export const TOKENLESS_REPLY_CHANNEL = "email_without_token";
