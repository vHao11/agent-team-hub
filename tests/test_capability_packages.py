import hashlib
import io
import json
import os
import subprocess
import sys
import zipfile
from pathlib import Path

import pytest
from sqlalchemy import event

from conftest import active_item, assert_error, auth, create_run, operation, success


def create(api, slug, kind='skill'):
    return success(api.post('/api/v1/capabilities', headers=auth('lin'), json={
        'operation_id': operation(), 'slug': slug, 'name': slug, 'kind': kind,
        'description': '隔离测试工具', 'tags': [],
    }))


def publish(api, capability, files, *, entry='SKILL.md', version='1.0.0', person='lin'):
    return api.post(f'/api/v1/capabilities/{capability["id"]}/releases', headers=auth(person), json={
        'operation_id': operation(), 'version': version,
        'manifest': {'kind': capability['kind'], 'version': version, 'entry': entry,
                     'file_sha256': {'forged': 'not trusted'}}, 'files': files,
    })


def test_capability_version_summary_excludes_package_content_and_preserves_legacy_reads(api):
    packages = [(create(api, 'large-package', 'workflow'), 65536), (create(api, 'small-package', 'workflow'), 1)]
    summary_sizes = []
    for capability, size in packages:
        published = [success(publish(
            api, capability, {'guide.md': 'x' * size}, entry='guide.md', version=f'1.0.{n}',
        )) for n in range(4)]
        path = f"/api/v1/capabilities/{capability['id']}"
        engine = api.app.state.database.engine
        queries = []

        def track_releases(_connection, _cursor, statement, _parameters, _context, _executemany):
            if 'FROM releases' in statement:
                queries.append(statement)

        event.listen(engine, 'before_cursor_execute', track_releases)
        try:
            result = api.get(path, params={'view': 'summary'}, headers=auth('chen'))
        finally:
            event.remove(engine, 'before_cursor_execute', track_releases)
        summary = success(result)
        assert len(queries) == 1 and 'releases.files' not in queries[0] and 'releases.manifest' not in queries[0]
        assert summary['latest_version'] == '1.0.3'
        assert {version['id']: version for version in summary['releases']} == {
            version['id']: {field: version[field] for field in ('id', 'capability_id', 'version', 'created_at')}
            for version in published
        }
        dates = [version['created_at'] for version in summary['releases']]
        assert dates == sorted(dates, reverse=True)
        summary_sizes.append(len(result.content))
        legacy = success(api.get(path, headers=auth('chen')))['releases']
        assert {version['id']: version for version in legacy} == {version['id']: version for version in published}
        assert success(api.get(f'{path}/releases/1.0.0', headers=auth('chen'))) == published[0]
    assert summary_sizes[0] == summary_sizes[1]


def test_run_pin_reads_release_identity_without_loading_its_files(api):
    capability = create(api, 'run-pin', 'workflow')
    version = success(publish(api, capability, {'guide.md': 'x' * 65536}, entry='guide.md'))
    item = active_item(api)
    engine = api.app.state.database.engine
    release_queries = []

    def track_releases(_connection, _cursor, statement, _parameters, _context, _executemany):
        if 'SELECT' in statement and 'releases.' in statement:
            release_queries.append(statement)

    event.listen(engine, 'before_cursor_execute', track_releases)
    try:
        result = success(create_run(api, item, capabilities=[{'capability_id': capability['id'], 'version': version['version']}]))
    finally:
        event.remove(engine, 'before_cursor_execute', track_releases)
    assert result['capability_releases'] == [{
        'release_id': version['id'], 'capability_id': capability['id'], 'version': version['version'], 'name': capability['name'],
    }]
    assert release_queries and all('releases.files' not in sql and 'releases.manifest' not in sql for sql in release_queries)


def test_two_members_receive_identical_skill_and_plugin_files(api):
    skill = create(api, 'portable-review')
    plugin = create(api, 'portable-plugin', 'plugin')
    packages = [
        (skill, {'SKILL.md': '---\nname: portable-review\ndescription: review\n---\n复核输入。\n',
                 'references/check.md': '中文\nline 2\n'}, 'SKILL.md'),
        (plugin, {'package.json': json.dumps({'name': 'portable-plugin', 'version': '1.0.0',
                   'main': './lib/index.mjs', 'dsh': {'bundle': {'patch': './cordis.patch.yml'}},
                   'dependencies': {'example': '^1.0.0'}, 'engines': {'dsh': '0.2.2-rc.1'}}),
                  'lib/index.mjs': 'export default 42;\n', 'cordis.patch.yml': '- insert: []\n'}, 'lib/index.mjs'),
    ]
    for capability, files, entry in packages:
        published = success(publish(api, capability, files, entry=entry))
        expected = {path: hashlib.sha256(content.encode()).hexdigest() for path, content in files.items()}
        assert published['manifest']['file_sha256'] == expected
        url = f'/api/v1/capabilities/{capability["id"]}/releases/1.0.0/download'
        assert_error(api.get(url), 401)
        response = api.get(url, headers=auth('chen'))
        assert response.status_code == 200
        with zipfile.ZipFile(io.BytesIO(response.content)) as archive:
            assert set(archive.namelist()) == set(files) | {'TEAMHUB-SHA256SUMS.txt'}
            for path, content in files.items():
                assert archive.read(path) == content.encode()
                assert f'{expected[path]}  {path}\n' in archive.read('TEAMHUB-SHA256SUMS.txt').decode()
        assert_error(publish(api, capability, files, entry=entry, person='xu'), 403)
        assert_error(publish(api, capability, files, entry=entry), 409, 'RELEASE_IMMUTABLE')


@pytest.mark.parametrize('files,entry,code', [
    ({}, 'SKILL.md', 'EMPTY_PACKAGE'),
    ({'SKILL.md': ''}, 'SKILL.md', 'EMPTY_PACKAGE'),
    ({'other.md': 'x'}, 'SKILL.md', 'ENTRY_NOT_FOUND'),
    ({'SKILL.md': 'x', '../escape': 'x'}, 'SKILL.md', 'INVALID_PACKAGE_PATH'),
    ({'SKILL.md': 'x', 'CON.txt': 'x'}, 'SKILL.md', 'INVALID_PACKAGE_PATH'),
    ({'SKILL.md': 'x', 'A.txt': 'x', 'a.TXT': 'y'}, 'SKILL.md', 'INVALID_PACKAGE_PATH'),
    ({'SKILL.md': 'x', 'file': 'x', 'file/nested': 'y'}, 'SKILL.md', 'INVALID_PACKAGE_PATH'),
    ({'SKILL.md': 'x', '.env.local': 'secret'}, 'SKILL.md', 'EXCLUDED_PACKAGE_FILE'),
    ({'SKILL.md': 'x', '.git/config': 'sensitive'}, 'SKILL.md', 'EXCLUDED_PACKAGE_FILE'),
    ({'SKILL.md': 'x', 'node_modules/package/a.js': 'x'}, 'SKILL.md', 'EXCLUDED_PACKAGE_FILE'),
    ({'SKILL.md': 'x', 'binary': 'a\0b'}, 'SKILL.md', 'INVALID_PACKAGE_FILE'),
    ({'SKILL.md': 'x' * (2 * 1024 * 1024 + 1)}, 'SKILL.md', 'PACKAGE_TOO_LARGE'),
])
def test_invalid_packages_are_rejected(api, files, entry, code):
    capability = create(api, f'bad-{operation()}')
    assert_error(publish(api, capability, files, entry=entry), 400, code)


def test_plugin_requires_local_main_and_declared_patch(api):
    capability = create(api, 'bad-plugin', 'plugin')
    package = {'name': 'bad-plugin', 'version': '1.0.0', 'main': './lib/main.js',
               'dsh': {'bundle': {'patch': './bundle.yml'}}}
    files = {'package.json': json.dumps(package), 'lib/main.js': 'export {}'}
    assert_error(publish(api, capability, files, entry='lib/main.js'), 400, 'ENTRY_NOT_FOUND')
    files['bundle.yml'] = '- insert: []\n'
    package['version'] = '2.0.0'
    files['package.json'] = json.dumps(package)
    assert_error(publish(api, capability, files, entry='lib/main.js'), 400, 'MANIFEST_MISMATCH')


def test_local_packer_excludes_sensitive_files_and_rejects_links(tmp_path):
    source = tmp_path / 'source'
    source.mkdir()
    (source / 'SKILL.md').write_text('example\n', encoding='utf-8')
    (source / '.env').write_text('secret', encoding='utf-8')
    (source / 'node_modules').mkdir()
    (source / 'node_modules' / 'ignored.js').write_text('ignored', encoding='utf-8')
    script = Path(__file__).resolve().parents[1] / 'scripts' / 'pack-capability.py'
    output = tmp_path / 'selected.teamhub.json'
    env = {**os.environ, 'PYTHONUTF8': '1'}
    result = subprocess.run([sys.executable, str(script), str(source), '--output', str(output)], capture_output=True, text=True, encoding='utf-8', env=env)
    assert result.returncode == 0, result.stderr
    document = json.loads(output.read_text(encoding='utf-8'))
    assert document['files'] == {'SKILL.md': (source / 'SKILL.md').read_bytes().decode('utf-8')}
    assert len(document['excluded']) == 2
    link = source / 'link.md'
    try:
        os.symlink(source / 'SKILL.md', link)
    except OSError:
        pytest.skip('此 Windows 环境不允许创建符号链接。')
    result = subprocess.run([sys.executable, str(script), str(source), '--output', str(tmp_path / 'link.teamhub.json')], capture_output=True, text=True, encoding='utf-8', env=env)
    assert result.returncode != 0
    assert '链接' in result.stderr
    assert not (tmp_path / 'link.teamhub.json').exists()
