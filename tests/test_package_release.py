"""验证源码发行包不会混入本机状态和旧构建产物。"""
import hashlib
import importlib.util
import io
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile
import zipfile

import pytest


def test_source_release_excludes_local_state_and_stale_packages(tmp_path, monkeypatch):
    script = Path(__file__).resolve().parents[1] / 'scripts' / 'package_release.py'
    spec = importlib.util.spec_from_file_location('package_release_test', script)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    root = tmp_path / 'source'
    files = {
        'pyproject.toml': '[project]\nversion = "0.2.0"\n',
        'README.md': '# 示例\n',
        'web/dist/index.html': '<!doctype html>',
        'web/src/main.tsx': '// 源码\n',
        'packages/dsh-plugin/dist/dsh-team-hub-0.1.0.tgz': '旧插件包',
        'packages/dsh-plugin/dsh-team-hub-0.1.0.tgz': '旧插件包',
        'packages/cli/dist/agent-team-hub-cli-0.1.0.tgz': '旧客户端包',
        'tests/state.sqlite': '本地数据库',
        'tests/state.sqlite-wal': '本地数据库日志',
        'scripts/debug.log': '本地日志',
        'scripts/.env.local': '本地配置',
    }
    for name, content in files.items():
        target = root / name
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(content, encoding='utf-8')
    output = tmp_path / 'release.zip'
    monkeypatch.setattr(module, 'ROOT', root)
    monkeypatch.setattr(sys, 'argv', ['package_release.py', '--output', str(output)])

    module.main()

    with zipfile.ZipFile(output) as archive:
        names = set(archive.namelist())
        assert archive.testzip() is None
        assert 'agent-team-hub/web/dist/index.html' in names
        assert 'agent-team-hub/web/src/main.tsx' in names
        assert not any(name.endswith(('.tgz', '.sqlite', '.sqlite-wal', '.log', '.env.local')) for name in names)
        manifest = json.loads(archive.read('agent-team-hub/RELEASE.json'))
        assert manifest['version'] == '0.2.0'
        assert 'source_dirty' in manifest


def test_release_rejects_a_wheel_missing_a_new_source_module(tmp_path, monkeypatch):
    script = Path(__file__).resolve().parents[1] / 'scripts' / 'package_release.py'
    spec = importlib.util.spec_from_file_location('package_release_missing_test', script)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    root = tmp_path / 'source'
    for name, content in {'pyproject.toml': '[project]\nversion = "0.6.0"\n', 'web/dist/index.html': 'page',
                          'server/teamhub/__init__.py': '', 'server/teamhub/new_module.py': 'new code'}.items():
        file = root / name
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(content, encoding='utf-8')
    wheel = tmp_path / 'old.whl'
    with zipfile.ZipFile(wheel, 'w') as archive:
        archive.writestr('agent_team_hub-0.6.0.dist-info/METADATA', 'Metadata-Version: 2.1\nName: agent-team-hub\nVersion: 0.6.0\n')
        archive.writestr('teamhub/__init__.py', '')
        archive.writestr('teamhub/static/index.html', 'page')
    output = tmp_path / 'release.zip'
    monkeypatch.setattr(module, 'ROOT', root)
    monkeypatch.setattr(sys, 'argv', ['package_release.py', '--output', str(output), '--wheel', str(wheel)])
    with pytest.raises(SystemExit):
        module.main()
    assert not output.exists()


def test_release_marks_an_uncommitted_source_snapshot(tmp_path, monkeypatch):
    script = Path(__file__).resolve().parents[1] / 'scripts' / 'package_release.py'
    spec = importlib.util.spec_from_file_location('package_release_dirty_test', script)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    root = tmp_path / 'source'
    for name, content in {'pyproject.toml': '[project]\nversion = "0.6.0"\n', 'README.md': 'initial',
                          'README.en.md': 'English documentation',
                          'web/dist/index.html': 'page'}.items():
        file = root / name
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(content, encoding='utf-8')
    subprocess.run(['git', 'init', '-q'], cwd=root, check=True)
    subprocess.run(['git', 'add', '.'], cwd=root, check=True)
    subprocess.run(['git', '-c', 'user.name=Release Test', '-c', 'user.email=test@example.invalid',
                    '-c', 'commit.gpgsign=false', 'commit', '-qm', 'baseline'], cwd=root, check=True)
    commit = subprocess.run(['git', 'rev-parse', 'HEAD'], cwd=root, check=True, capture_output=True, text=True).stdout.strip()
    (root / 'README.md').write_text('uncommitted changes', encoding='utf-8')
    output = tmp_path / 'release.zip'
    monkeypatch.setattr(module, 'ROOT', root)
    monkeypatch.setattr(sys, 'argv', ['package_release.py', '--output', str(output)])
    module.main()
    with zipfile.ZipFile(output) as archive:
        manifest = json.loads(archive.read('agent-team-hub/RELEASE.json'))
        assert manifest['source_commit'] == commit
        assert manifest['source_dirty'] is True
        assert archive.read('agent-team-hub/README.md') == b'uncommitted changes'
        assert archive.read('agent-team-hub/README.en.md') == b'English documentation'


@pytest.fixture
def windows_release(tmp_path, monkeypatch):
    script = Path(__file__).resolve().parents[1] / 'scripts' / 'package_release.py'
    spec = importlib.util.spec_from_file_location('package_release_windows_test', script)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    root = tmp_path / 'source'
    plugin = root / 'packages/dsh-plugin'
    plugin_manifest = {'name': 'dsh-team-hub', 'version': '0.6.0', 'main': './lib/index.mjs'}
    files = {
        'pyproject.toml': '[project]\nversion = "0.6.0"\n',
        'web/dist/index.html': '<script src="/assets/main.js"></script>',
        'web/dist/assets/main.js': 'console.log("hello");',
        'packages/dsh-plugin/package.json': json.dumps(plugin_manifest),
        'packages/dsh-plugin/cordis.patch.yml': 'services: {}\n',
        'packages/dsh-plugin/src/index.mjs': 'export const name = "team-hub";\n',
        'packages/client/src/auto-dispatch.mjs': 'export const schedulingVersion = 2;\n',
    }
    for name, content in files.items():
        target = root / name
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(content.encode('utf-8'))
    (root / 'scripts').mkdir()
    shutil.copyfile(script.with_name('install-dsh.ps1'), root / 'scripts/install-dsh.ps1')
    packaged = {
        'package/package.json': (plugin / 'package.json').read_bytes(),
        'package/cordis.patch.yml': (plugin / 'cordis.patch.yml').read_bytes(),
        'package/lib/index.mjs': (plugin / 'src/index.mjs').read_bytes(),
        'package/lib/client/auto-dispatch.mjs': (root / 'packages/client/src/auto-dispatch.mjs').read_bytes(),
    }
    tarball = tmp_path / 'staged-plugin.tgz'
    output = tmp_path / 'windows-dsh.zip'
    monkeypatch.setattr(module, 'ROOT', root)
    monkeypatch.setattr(sys, 'argv', ['package_release.py', '--output', str(output), '--dsh-plugin', str(tarball)])
    return module, packaged, tarball, output


def write_tarball(path, files):
    with tarfile.open(path, 'w:gz') as archive:
        for name, data in files.items():
            entry = tarfile.TarInfo(name)
            entry.size = len(data)
            archive.addfile(entry, io.BytesIO(data))


def test_windows_release_includes_verified_dsh_plugin_at_installer_path(windows_release):
    module, files, tarball, output = windows_release
    write_tarball(tarball, files)
    module.main()

    expected = 'packages/dsh-plugin/dist/dsh-team-hub-0.6.0.tgz'
    with zipfile.ZipFile(output) as archive:
        assert archive.testzip() is None
        assert [name for name in archive.namelist() if name.endswith('.tgz')] == [f'agent-team-hub/{expected}']
        assert archive.read(f'agent-team-hub/{expected}') == tarball.read_bytes()
        manifest = json.loads(archive.read('agent-team-hub/RELEASE.json'))
        assert manifest['dsh_plugin'] == {'name': 'dsh-team-hub', 'version': '0.6.0', 'path': expected}
        assert manifest['sha256'][expected] == hashlib.sha256(tarball.read_bytes()).hexdigest()


@pytest.mark.parametrize(('mode', 'message'), [
    ('wrong-name', 'manifest does not match'),
    ('wrong-version', 'manifest does not match'),
    ('missing-file', 'missing current package files'),
    ('stale-client', 'stale or inconsistent'),
])
def test_windows_release_rejects_inconsistent_dsh_plugins(windows_release, mode, message, capsys):
    module, files, tarball, output = windows_release
    if mode.startswith('wrong-'):
        field = mode.removeprefix('wrong-')
        manifest = json.loads(files['package/package.json'])
        manifest[field] = 'other-plugin' if field == 'name' else '0.5.0'
        files['package/package.json'] = json.dumps(manifest).encode('utf-8')
    elif mode == 'missing-file':
        del files['package/lib/client/auto-dispatch.mjs']
    else:
        files['package/lib/client/auto-dispatch.mjs'] = b'export const schedulingVersion = 1;\n'
    write_tarball(tarball, files)

    with pytest.raises(SystemExit):
        module.main()
    assert message in capsys.readouterr().err
    assert not output.exists()


@pytest.mark.skipif(sys.platform != 'win32', reason='需要 Windows PowerShell')
def test_windows_installer_preflight_checks_extracted_package(windows_release, tmp_path):
    module, files, tarball, output = windows_release
    write_tarball(tarball, files)
    module.main()
    destination = tmp_path / 'unpacked'
    with zipfile.ZipFile(output) as archive:
        archive.extractall(destination)
    extracted = destination / 'agent-team-hub'
    command = ['powershell.exe', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
               '-File', str(extracted / 'scripts/install-dsh.ps1'), '-CheckPackage']
    result = subprocess.run(command, cwd=tmp_path, capture_output=True, text=True, timeout=30)
    assert result.returncode == 0, result.stderr
    check = json.loads(result.stdout)
    assert check['release_verified'] is True
    assert check['plugin_version'] == '0.6.0'
    payload = extracted / 'packages/dsh-plugin/dist/dsh-team-hub-0.6.0.tgz'
    for path in (payload, extracted / 'web/dist/assets/main.js'):
        initial = path.read_bytes()
        path.write_bytes(initial + b'changed')
        result = subprocess.run(command, cwd=tmp_path, capture_output=True, text=True, timeout=30)
        assert result.returncode != 0
        assert 'checksum' in result.stderr.lower(), result.stderr
        path.write_bytes(initial)
