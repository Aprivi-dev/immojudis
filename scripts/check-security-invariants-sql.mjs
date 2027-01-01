// Lecture du texte SQL des migrations, commune aux contrôles de check-security-invariants.mjs.

/**
 * Retire les commentaires SQL, et eux seuls : une chaîne entre apostrophes est gardée telle quelle (« '--' »
 * n'ouvre pas un commentaire), un corps entre dollars est du code dont on retire aussi les commentaires, et sa
 * fin est cherchée par sa balise (un « -- » dans une chaîne dynamique ne cache pas ce qui suit la balise).
 * Le code, hors des chaînes, est rendu en minuscules : une instruction écrite en majuscules se lit comme les
 * autres. Les chaînes gardent leur casse (messages, valeurs comparées).
 */
export function stripSqlComments(text) {
  const token = /'|--|\/\*|\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/g;
  let out = "";
  let index = 0;
  while (index < text.length) {
    token.lastIndex = index;
    const match = token.exec(text);
    if (!match) {
      out += text.slice(index).toLowerCase();
      break;
    }
    out += text.slice(index, match.index).toLowerCase();
    if (match[0] === "'") {
      // E'...' : la barre oblique inverse protège le caractère suivant.
      const escaped = /(?:^|[^A-Za-z0-9_])[eE]$/.test(
        text.slice(Math.max(0, match.index - 2), match.index),
      );
      let end = match.index + 1;
      while (end < text.length) {
        if (escaped && text[end] === "\\") end += 2;
        else if (text[end] !== "'") end += 1;
        else if (text[end + 1] === "'") end += 2;
        else break;
      }
      end = Math.min(end + 1, text.length);
      out += text.slice(match.index, end);
      index = end;
    } else if (match[0] === "--") {
      const end = text.indexOf("\n", match.index);
      index = end < 0 ? text.length : end;
    } else if (match[0] === "/*") {
      let depth = 1;
      let end = match.index + 2;
      while (end < text.length && depth > 0) {
        if (text.startsWith("/*", end)) {
          depth += 1;
          end += 2;
        } else if (text.startsWith("*/", end)) {
          depth -= 1;
          end += 2;
        } else {
          end += 1;
        }
      }
      out += " ";
      index = end;
    } else {
      const bodyStart = match.index + match[0].length;
      const close = text.indexOf(match[0], bodyStart);
      if (close < 0) {
        // Corps non fermé : tout est gardé (rien n'est caché).
        out += text.slice(match.index);
        break;
      }
      out +=
        match[0].toLowerCase() +
        stripSqlComments(text.slice(bodyStart, close)) +
        match[0].toLowerCase();
      index = close + match[0].length;
    }
  }
  return out;
}

// Une seule forme pour tout le SQL lu : commentaires retirés, code en minuscules, identifiants sans guillemets,
// aucun espace autour du point d'un nom qualifié (« public . auction_sales », « "public"."auction_sales" »).
export const stripSql = (text) =>
  stripSqlComments(text)
    .replace(/"([A-Za-z_][A-Za-z0-9_$]*)"/g, (_quoted, identifier) => identifier.toLowerCase())
    .replace(/\b([A-Za-z_][A-Za-z0-9_$]*)\s*\.\s*(?=[A-Za-z_])/g, "$1.");

/**
 * Le même texte, où le contenu de chaque chaîne entre apostrophes est remplacé par des espaces (les positions
 * sont gardées) : un mot-clé cherché dans ce texte est du code, pas une valeur. Un corps entre dollars est du
 * code, lu de la même façon.
 */
export function maskSqlStrings(text) {
  const token = /'|\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/g;
  let out = "";
  let index = 0;
  while (index < text.length) {
    token.lastIndex = index;
    const match = token.exec(text);
    if (!match) {
      out += text.slice(index);
      break;
    }
    out += text.slice(index, match.index);
    if (match[0] === "'") {
      const escaped = /(?:^|[^A-Za-z0-9_])[eE]$/.test(
        text.slice(Math.max(0, match.index - 2), match.index),
      );
      let end = match.index + 1;
      while (end < text.length) {
        if (escaped && text[end] === "\\") end += 2;
        else if (text[end] !== "'") end += 1;
        else if (text[end + 1] === "'") end += 2;
        else break;
      }
      end = Math.min(end, text.length);
      out += `'${" ".repeat(end - match.index - 1)}${end < text.length ? "'" : ""}`;
      index = end + 1;
    } else {
      const bodyStart = match.index + match[0].length;
      const close = text.indexOf(match[0], bodyStart);
      if (close < 0) {
        out += text.slice(match.index);
        break;
      }
      out += match[0] + maskSqlStrings(text.slice(bodyStart, close)) + match[0];
      index = close + match[0].length;
    }
  }
  return out;
}
