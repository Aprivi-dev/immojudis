#!/usr/bin/env node
// Bloque les outils MCP Supabase qui écrivent (migrations, fonctions edge, secrets, branches,
// projets). Déclaré dans .claude/settings.json avec un matcher sur ces seuls outils, donc valable
// pour tous les agents. Code de sortie 2 = appel bloqué. Test : scripts/bloquer-ecriture-supabase.test.mjs.
//
// Aucune exception. L'entrée est lue jusqu'au bout pour que l'appelant n'ait pas d'erreur d'écriture ; son
// contenu n'est jamais regardé.

process.exitCode = 2; // Vaut aussi si le script se termine sans passer par `block`.

function block() {
  process.stderr.write(
    "Bloqué : interdit : aucun agent n'écrit dans la base ; passez par une migration et la CI.\n",
  );
  process.exit(2);
}

process.stdin.on("end", block).on("error", block).resume();
