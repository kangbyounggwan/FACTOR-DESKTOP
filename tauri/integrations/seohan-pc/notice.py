"""Collect notices from the exact worker venv without copying the build environment."""
from importlib import metadata
from pathlib import Path
import sys

target=Path(sys.argv[1])
sections=[target.with_name("NOTICE.txt").read_text(encoding="utf8"),
          "Python "+sys.version.split()[0],(Path(sys.base_prefix)/"LICENSE.txt").read_text(encoding="utf8",errors="replace")]
for line in (Path(__file__).parent/"field/requirements.txt").read_text(encoding="ascii").splitlines():
    name,version=line.split("==")
    dist=metadata.distribution(name)
    if dist.version!=version:raise RuntimeError("Worker environment changed")
    sections.append("--- "+name+" "+version+" ---")
    texts=[p for p in dist.files or [] if p.name.lower().split(".")[0] in ("license","notice","copyright","copying") and ".dist-info" in str(p)]
    for path in texts:
        sections.append(path.locate().read_text(encoding="utf8",errors="replace"))
    if not texts:
        sections.append(str(dist.metadata.get("License-Expression") or dist.metadata.get("License") or dist.metadata.get("Home-page") or name))
target.write_text("\n\n".join(sections),encoding="utf8")
