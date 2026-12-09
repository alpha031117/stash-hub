"""Start the API:  uv run python -m app  [--reload]"""

import sys

import uvicorn

if __name__ == "__main__":
    reload = "--reload" in sys.argv
    uvicorn.run(
        "app.main:app",
        host="127.0.0.1",
        port=8100,
        loop="app.loop:selector_loop",
        reload=reload,
        reload_dirs=["app"] if reload else None,
    )
