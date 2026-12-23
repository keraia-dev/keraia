# SPDX-License-Identifier: Apache-2.0
import sys

# The python3 of macOS is 3.9. It would end with a traceback and 1, and that is the code of a broken bundle.
if sys.version_info < (3, 12):
    print("keraia-verify: no verdict. It needs Python 3.12 or newer, this is " + ".".join(map(str, sys.version_info[:3])), file=sys.stderr)
    sys.exit(3)

from keraia_verify.cli import main  # noqa: E402

sys.exit(main())
