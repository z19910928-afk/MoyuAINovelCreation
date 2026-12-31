#!/usr/bin/env python3
"""Start Moyu from the project root with ``python server.py``."""

import sys

from backend import server as service
from backend.moyu_service_lock import DatabaseInUse

if __name__ == "__main__":
    from backend import moyu_studio_ext
    moyu_studio_ext.install(service)
    try:
        service.main()
    except DatabaseInUse as exc:
        raise SystemExit(str(exc)) from None
else:
    # Keep existing callers on the same mutable service module.
    sys.modules[__name__] = service
