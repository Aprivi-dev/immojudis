"""Client-side limit on every answer awaited from PostgreSQL, for the processes that ask for it.

``statement_timeout`` is enforced by the server and the keepalives (``connection_guards``) only detect a dead peer: a
pooler that keeps acknowledging the probes without ever returning a result leaves the client waiting for hours. In a
process that called ``bound_database_answers``, ``supabase_client.connect`` opens a ``BoundedConnection``: each
exchange (statement, commit, rollback) that lasts longer than the server could legitimately take closes the connection
and raises ``DatabaseCallTimeout``. Closing it makes the server roll back a transaction that was still open and release
the session's advisory locks.

Opt-in per process because some jobs lift the server limit in SQL (DVF import, market trends): they must not be cut.
The limit is the ``statement_timeout_ms`` given to ``connect`` plus a margin, per exchange, whereas the server counts per
statement: before raising a limit with ``SET LOCAL statement_timeout``, or grouping long statements in one exchange
(``executemany``, ``pipeline()``, several statements in one ``execute``), wrap the call in ``longer_answer``, or it can be
cut here while the server still allowed it.
A ``COMMIT`` cut this way has an unknown outcome, as with any lost connection: what follows must be safe to repeat.
"""

from __future__ import annotations

from collections.abc import Callable, Iterator
from contextlib import contextmanager
from typing import Any

import psycopg

from src.stage_watchdog import active_stages
from src.storage.connection_guards import DatabaseCallTimeout

#: Time left to the server's own limit to come back as an error, and to the result to cross the network.
ANSWER_MARGIN_SECONDS = 30.0

_bounded = False


def bound_database_answers() -> None:
    """Bound the connections this process opens from now on. Called by the entry points (``__main__``)."""
    global _bounded
    _bounded = True


class BoundedConnection(psycopg.Connection[Any]):
    """A connection that never waits more than ``answer_seconds`` for one exchange."""

    answer_seconds: float
    _cut: DatabaseCallTimeout | None = None

    def wait(self, gen: Any, *args: Any, timeout: float | None = None, **kwargs: Any) -> Any:
        """psycopg runs every exchange through here; ``timeout`` is only set by its own bounded calls."""
        if timeout is not None:
            return super().wait(gen, *args, timeout=timeout, **kwargs)
        try:
            return super().wait(gen, *args, timeout=self.answer_seconds, **kwargs)
        except psycopg.errors._WaitTimeout as exc:
            # No cancel request: it would go through the same silent peer.
            self.pgconn.finish()
            steps = "; ".join(f"{name} ({elapsed:.0f}s)" for name, elapsed, _thread in active_stages())
            self._cut = DatabaseCallTimeout(
                f"PostgreSQL did not answer within {self.answer_seconds:g}s; connection closed. "
                f"Blocked step(s): {steps or 'none registered'}"
            )
            raise self._cut from exc

    def cursor(self, *args: Any, **kwargs: Any) -> Any:
        """Every statement starts here: after a cut it reports the cause, not « the connection is closed »."""
        if self._cut is not None:
            raise self._cut
        return super().cursor(*args, **kwargs)

    def __exit__(self, exc_type: Any, exc_val: Any, exc_tb: Any) -> None:
        # psycopg leaves the block silently, without a commit, when the connection is already closed: a caller whose
        # body swallowed the cut (optional writes in a savepoint) would take a rolled back transaction for a success.
        if exc_type is None and self._cut is not None:
            raise self._cut
        super().__exit__(exc_type, exc_val, exc_tb)


def connection_opener(default: Callable[..., Any], statement_timeout_ms: int | None) -> Callable[..., Any]:
    """How to open a connection whose server limit is ``statement_timeout_ms``.

    ``default`` in a process that did not ask for the bound, or when the caller lifted the server limit (None or 0).
    """
    if not _bounded or not statement_timeout_ms:
        return default

    def open_bounded(*args: Any, **kwargs: Any) -> BoundedConnection:
        connection = BoundedConnection.connect(*args, **kwargs)
        connection.answer_seconds = statement_timeout_ms / 1000 + ANSWER_MARGIN_SECONDS
        return connection

    return open_bounded


@contextmanager
def longer_answer(connection: Any, seconds: float) -> Iterator[None]:
    """Let a statement whose own server limit is ``seconds`` (a queued lock wait) run that long on ``connection``."""
    if not isinstance(connection, BoundedConnection):
        yield
        return
    previous = connection.answer_seconds
    connection.answer_seconds = seconds + ANSWER_MARGIN_SECONDS
    try:
        yield
    finally:
        connection.answer_seconds = previous
