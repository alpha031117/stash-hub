"""Event loop for uvicorn and tests.

psycopg's async mode can't run on Windows' default ProactorEventLoop, so the
server always uses a SelectorEventLoop (uvicorn: --loop app.loop:selector_loop).
"""

import asyncio
import selectors


def selector_loop() -> asyncio.AbstractEventLoop:
    return asyncio.SelectorEventLoop(selectors.SelectSelector())
