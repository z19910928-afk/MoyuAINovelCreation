#!/usr/bin/env python3
"""Start Moyu from the project root with ``python server.py``."""

import os
import sys

from backend import moyu_auto_backup
from backend import server as service


if __name__ == "__main__":
    from backend import moyu_studio_ext
    moyu_studio_ext.install(service)
    moyu_auto_backup.start_scheduler(os.environ.get("MOYU_DB") or service.DB_PATH)
    service.main()
else:
    # Keep existing callers on the same mutable service module.
    sys.modules[__name__] = service
