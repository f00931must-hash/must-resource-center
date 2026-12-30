"""Install pinned reader dependencies once per container, then start the reader."""
from importlib.metadata import PackageNotFoundError, version
from pathlib import Path
import runpy
import subprocess
import sys

root = Path(__file__).resolve().parent
required = {"smbprotocol": "1.18.0", "websockets": "15.0.1"}
try:
    ready = all(version(name) == expected for name, expected in required.items())
except PackageNotFoundError:
    ready = False
if not ready:
    subprocess.run([sys.executable, "-m", "pip", "install", "--disable-pip-version-check", "--no-cache-dir",
                    *[name + "==" + expected for name, expected in required.items()]], check=True)
if len(sys.argv) == 1:
    sys.argv.append("serve")
runpy.run_path(str(root / "nas_catalog_reader.py"), run_name="__main__")
