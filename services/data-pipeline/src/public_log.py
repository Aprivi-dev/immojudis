"""Journal public d'un essai ou d'un audit sur de vraies ventes : des nombres et des codes, jamais un contenu lu.

Les journaux, résumés et artefacts de GitHub Actions sont publics. Leur rapport est écrit par le programme, sans
extrait ni valeur. Ce module réduit à un type et à une place dans le code quatre autres sorties, dont le texte peut
citer une pièce, une adresse ou une vente : les messages de ``logging``, les avertissements de ``warnings``, l'erreur
qui arrête le programme et celle qui arrête un fil secondaire.

Il ne retient pas ce qu'un module appelé écrit lui-même sur la sortie standard ou d'erreur (``print``, bibliothèque en
C, sous-processus) : le programme qui en appelle un le fait taire, comme ``compare_document_vision`` pour MuPDF.
"""

from __future__ import annotations

import functools
import logging
import sys
import threading
import traceback
from collections.abc import Callable, Iterator, Sequence
from contextlib import contextmanager
from pathlib import Path
from types import TracebackType


class LocationOnlyFormatter(logging.Formatter):
    """Niveau, module, ligne et type d'erreur d'un message ; jamais son texte ni ses arguments."""

    def format(self, record: logging.LogRecord) -> str:
        error = record.exc_info[0] if record.exc_info else None
        return f"{record.levelname} {record.name}:{record.lineno}" + (f" {error.__name__}" if error else "")


def _print_stopped(what: str, error: type[BaseException], trace: TracebackType | None) -> None:
    frames = traceback.extract_tb(trace)
    place = f" ({Path(frames[-1].filename).name}:{frames[-1].lineno})" if frames else ""
    print(f"{what} : {error.__name__}{place}.", file=sys.stderr)


def _thread_stopped(args: threading.ExceptHookArgs) -> None:
    if args.exc_type is not SystemExit:  # sortie normale d'un fil, que Python ne signale pas non plus
        _print_stopped("Fil secondaire arrêté", args.exc_type, args.exc_traceback)


@contextmanager
def _reduced_messages() -> Iterator[None]:
    handler = logging.StreamHandler()
    handler.setFormatter(LocationOnlyFormatter())
    root = logging.getLogger()
    previous_handlers, root.handlers = root.handlers, [handler]
    previous_hook, threading.excepthook = threading.excepthook, _thread_stopped
    logging.captureWarnings(True)
    try:
        yield
    finally:
        logging.captureWarnings(False)
        threading.excepthook = previous_hook
        root.handlers = previous_handlers


def public_log(main: Callable[[Sequence[str] | None], int]) -> Callable[..., int]:
    """``main`` dont les messages, les avertissements et les erreurs sont réduits à leur type et à leur place."""

    @functools.wraps(main)
    def run(argv: Sequence[str] | None = None) -> int:
        with _reduced_messages():
            try:
                return main(argv)
            except (Exception, KeyboardInterrupt) as exc:  # noqa: BLE001 - the traceback would print the message
                _print_stopped("Passage arrêté", type(exc), exc.__traceback__)
                return 130 if isinstance(exc, KeyboardInterrupt) else 1

    return run
