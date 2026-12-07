"""Build the CLI and DSH npm tarballs from a clean staging directory."""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import shutil
import subprocess
from tempfile import TemporaryDirectory


ROOT = Path(__file__).resolve().parents[1]
PACKAGE_INPUTS = {
    'cli': ('bin',),
    'dsh-plugin': ('src', 'cordis.patch.yml', 'README.md'),
}


def build_packages(output):
    npm = 'npm.cmd' if os.name == 'nt' else 'npm'
    with TemporaryDirectory(prefix='teamhub-node-pack-') as temporary:
        stage = Path(temporary)
        shutil.copytree(ROOT / 'packages/client/src', stage / 'client/src')
        tarballs = []
        for name, inputs in PACKAGE_INPUTS.items():
            source = ROOT / 'packages' / name
            package = stage / name
            package.mkdir()
            for entry in ('package.json', 'build.mjs', *inputs):
                if (source / entry).is_dir():
                    shutil.copytree(source / entry, package / entry)
                else:
                    shutil.copy2(source / entry, package / entry)
            pack = subprocess.run([npm, 'pack', '--json', '--pack-destination', str(stage)],
                                  cwd=package, capture_output=True, text=True, encoding='utf-8')
            if pack.returncode:
                raise RuntimeError(pack.stderr.strip() or pack.stdout.strip())
            filename = json.loads(pack.stdout)[0]['filename']
            tarballs.append(stage / filename)

        existing = [tarball.name for tarball in tarballs if (output / tarball.name).exists()]
        if existing:
            raise FileExistsError('Choose a new output directory. Existing tarballs: ' + ', '.join(existing))
        output.mkdir(parents=True, exist_ok=True)
        for tarball in tarballs:
            target = output / tarball.name
            with tarball.open('rb') as source, target.open('xb') as stream:
                shutil.copyfileobj(source, stream)
            print(target)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', required=True, type=Path)
    args = parser.parse_args()
    build_packages(args.output.resolve())


if __name__ == '__main__':
    main()
