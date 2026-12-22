#!/usr/bin/env python3
"""Build a self-contained OpenAI Platform submission ZIP."""

import json
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

ROOT = Path(__file__).resolve().parents[2]
VERSION = json.loads((ROOT / "plugin.json").read_text(encoding="utf-8"))["version"]
OUTPUT = ROOT / "dist" / f"opendeploy-{VERSION}.zip"
FILES = [
    "plugin.json",
    "README.md",
    "assets/logo.png",
    "docs/images/overview.svg",
    "docs/images/workflow.svg",
    "skills/opendeploy/SKILL.md",
    "skills/opendeploy/references/agent-client.md",
    "client/bin/opendeploy.mjs",
    "client/bin/preview.mjs",
    "client/bin/content-policy.mjs",
    "client/bin/project-metadata.mjs",
    "skills/opendeploy/references/project-metadata.md",
    "client/package.json",
    "client/package-lock.json",
    "client/vendor/README.md",
    "client/vendor/buffer-crc32.cjs",
    "client/vendor/buffer-crc32.LICENSE",
    "client/vendor/yazl/index.js",
    "client/vendor/yazl/package.json",
    "client/vendor/yazl/LICENSE",
]


def main() -> None:
    paths = [ROOT / name for name in FILES]

    if any(not path.is_file() or path.is_symlink() for path in paths):
        raise SystemExit("A required file is missing or is a symbolic link.")
    OUTPUT.parent.mkdir(exist_ok=True)
    with ZipFile(OUTPUT, "w", ZIP_DEFLATED) as archive:
        for path in sorted(paths):
            archive.write(path, path.relative_to(ROOT).as_posix())
    print(OUTPUT)


if __name__ == "__main__":
    main()
