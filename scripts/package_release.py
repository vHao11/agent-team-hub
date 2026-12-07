"""Package a reviewed source checkout; never include runtime data or dependencies."""
from __future__ import annotations

import argparse
from email.parser import BytesParser
import hashlib
import io
import json
import re
import subprocess
import sys
import tarfile
import tomllib
import zipfile
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
IGNORED = {'.git', '.venv', 'node_modules', '__pycache__', '.pytest_cache', '.mypy_cache', '.ruff_cache', 'build'}
ROOT_FILES = {'README.md', 'README.en.md', 'CONTRIBUTING.md', 'LICENSE', 'THIRD_PARTY_NOTICES.txt', 'pyproject.toml', 'constraints-tested.txt', '.gitignore'}
ROOT_DIRS = {'server', 'web', 'packages', 'examples', 'docs', 'scripts', 'tests', '.github'}


def include(path):
    relative = path.relative_to(ROOT)
    if path.is_symlink() or not path.is_file():
        return False
    if any(part in IGNORED or part.endswith('.egg-info') or part.startswith('.teamhub') for part in relative.parts):
        return False
    # 界面构建结果是源码发行包的一部分；其他 dist 目录可能包含旧的发行包。
    if 'dist' in relative.parts and relative.parts[:2] != ('web', 'dist'):
        return False
    if path.suffix.lower() in {'.tgz', '.whl', '.pyc', '.pyo', '.db', '.db-wal', '.db-shm', '.sqlite', '.sqlite-wal', '.sqlite-shm',
                       '.sqlite3', '.sqlite3-wal', '.sqlite3-shm', '.log', '.tsbuildinfo'} or path.name.startswith('.env'):
        return False
    if relative.parts[:3] == ('server', 'teamhub', 'static'):
        return False
    return (len(relative.parts) == 1 and relative.name in ROOT_FILES) or relative.parts[0] in ROOT_DIRS


def read_dsh_plugin(path: Path):
    plugin = ROOT / 'packages/dsh-plugin'
    manifest = json.loads((plugin / 'package.json').read_text(encoding='utf-8'))
    name, version = manifest.get('name'), manifest.get('version')
    if name != 'dsh-team-hub' or not isinstance(version, str) or not re.fullmatch(
        r'[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?', version
    ):
        raise ValueError('Invalid DSH plugin name or version in the source manifest.')

    expected = {'package/cordis.patch.yml': plugin / 'cordis.patch.yml'}
    for prefix, directory in (
        ('package/lib', plugin / 'src'),
        ('package/lib/client', ROOT / 'packages/client/src'),
    ):
        expected.update({f'{prefix}/{file.relative_to(directory).as_posix()}': file
                         for file in directory.rglob('*') if file.is_file()})
    if 'package/lib/index.mjs' not in expected:
        raise ValueError('The DSH plugin entry point is missing from the source checkout.')

    contents = path.read_bytes()
    with tarfile.open(fileobj=io.BytesIO(contents), mode='r:gz') as archive:
        files = {member.name: member for member in archive.getmembers() if member.isfile()}
        if 'package/package.json' not in files:
            raise ValueError('The DSH plugin tarball has no package/package.json.')
        with archive.extractfile(files['package/package.json']) as packaged_manifest:
            if json.load(packaged_manifest) != manifest:
                raise ValueError('The DSH plugin manifest does not match the source manifest.')
        missing = expected.keys() - files.keys()
        if missing:
            raise ValueError('DSH plugin is missing current package files: ' + ', '.join(sorted(missing)))
        extra = {name for name in files if name.startswith('package/lib/')} - expected.keys()
        if extra:
            raise ValueError('DSH plugin includes obsolete bundled files: ' + ', '.join(sorted(extra)))
        for archive_name, source in expected.items():
            with archive.extractfile(files[archive_name]) as packaged_file:
                if packaged_file.read() != source.read_bytes():
                    raise ValueError(f'DSH plugin is stale or inconsistent: {archive_name}. Rebuild it with npm pack.')
    return {'name': name, 'version': version, 'path': f'packages/dsh-plugin/dist/{name}-{version}.tgz'}, contents


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', required=True)
    parser.add_argument('--wheel', help='Optional prebuilt wheel to include under distributions/')
    parser.add_argument('--dsh-plugin', type=Path, help='Include this npm tarball to build a Windows DSH installation ZIP')
    arguments = parser.parse_args()
    target = Path(arguments.output).resolve()
    target.parent.mkdir(parents=True, exist_ok=True)
    if target.exists():
        parser.error('Output already exists; choose a new release filename.')
    if not (ROOT / 'web/dist/index.html').is_file():
        parser.error('Build the frontend before packaging: cd web && npm ci && npm run build')
    version = tomllib.loads((ROOT / 'pyproject.toml').read_text(encoding='utf-8'))['project']['version']
    plugin = plugin_contents = None
    if arguments.dsh_plugin is not None:
        try:
            plugin, plugin_contents = read_dsh_plugin(arguments.dsh_plugin)
        except (OSError, ValueError, tarfile.TarError) as error:
            parser.error(str(error))
    wheel = Path(arguments.wheel).resolve() if arguments.wheel else None
    if wheel:
        with zipfile.ZipFile(wheel) as built:
            names = set(built.namelist())
            metadata = [name for name in names if name.endswith('.dist-info/METADATA')]
            if len(metadata) != 1 or BytesParser().parsebytes(built.read(metadata[0])).get('Version') != version:
                parser.error('Wheel version does not match the source project version.')
            source_root = ROOT / 'server/teamhub'
            expected = {'teamhub/' + path.relative_to(source_root).as_posix() for path in source_root.rglob('*')
                        if path.is_file() and not path.is_symlink() and '__pycache__' not in path.parts
                        and path.suffix not in {'.pyc', '.pyo'} and path.relative_to(source_root).parts[0] != 'static'
                        and (path.suffix == '.py' or path.relative_to(source_root).parts[0] == 'sample_content')}
            static_root = ROOT / 'web/dist'
            expected.update('teamhub/static/' + path.relative_to(static_root).as_posix() for path in static_root.rglob('*')
                            if path.is_file() and not path.is_symlink())
            missing = expected - names
            if missing:
                parser.error('Wheel is missing current package files: ' + ', '.join(sorted(missing)))
            for name in names:
                if name.startswith('teamhub/') and not name.endswith('/'):
                    current = (ROOT / 'web/dist' / name.removeprefix('teamhub/static/')) if name.startswith('teamhub/static/') else (ROOT / 'server' / name)
                    if not current.is_file() or current.read_bytes() != built.read(name):
                        parser.error(f'Wheel is stale or inconsistent: {name}. Build it again before packaging.')
    paths = sorted(path for path in ROOT.rglob('*') if include(path))
    tracked = subprocess.run(['git', 'ls-files', '-z'], cwd=ROOT, capture_output=True, text=True)
    if tracked.returncode == 0:
        packaged = {path.relative_to(ROOT).as_posix() for path in paths}
        missing = set(filter(None, tracked.stdout.split('\0'))) - packaged
        if missing:
            parser.error('Tracked files missing from release: ' + ', '.join(sorted(missing)))
    commit = subprocess.run(['git', 'rev-parse', 'HEAD'], cwd=ROOT, capture_output=True, text=True)
    status = subprocess.run(['git', 'status', '--porcelain=v1', '--untracked-files=all'], cwd=ROOT, capture_output=True, text=True)
    manifest = {
        'project': 'agent-team-hub', 'version': version,
        'packaged_at': datetime.now(timezone.utc).isoformat(),
        'source_commit': commit.stdout.strip() if commit.returncode == 0 else None,
        'source_dirty': bool(status.stdout.strip()) if status.returncode == 0 else None,
        'python_build_runtime': sys.version.split()[0],
        'source_files': len(paths),
        'sha256': {path.relative_to(ROOT).as_posix(): hashlib.sha256(path.read_bytes()).hexdigest() for path in paths},
    }
    if plugin:
        manifest['dsh_plugin'] = plugin
        manifest['sha256'][plugin['path']] = hashlib.sha256(plugin_contents).hexdigest()
    with zipfile.ZipFile(target, 'x', compression=zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
        for path in paths:
            archive.write(path, 'agent-team-hub/' + path.relative_to(ROOT).as_posix())
        if wheel:
            archive.write(wheel, 'agent-team-hub/distributions/' + wheel.name)
        if plugin:
            archive.writestr('agent-team-hub/' + plugin['path'], plugin_contents)
        archive.writestr('agent-team-hub/RELEASE.json', json.dumps(manifest, ensure_ascii=False, indent=2))
    print(json.dumps({'file': str(target), 'bytes': target.stat().st_size, 'files': len(paths),
                      'sha256': hashlib.sha256(target.read_bytes()).hexdigest()}, indent=2))


if __name__ == '__main__':
    main()
