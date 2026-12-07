"""Exercise migrations against independent snapshots of released schemas."""
from contextlib import closing
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.exc import SQLAlchemyError

from teamhub import db as m
from teamhub.app import create_app


FIXTURES = Path(__file__).parent / 'fixtures'


def v1_workspace(path):
    path.mkdir()
    with closing(sqlite3.connect(path / 'teamhub.db')) as connection, connection:
        connection.executescript((FIXTURES / 'teamhub-v1-schema.sql').read_text(encoding='utf-8'))
        connection.execute('INSERT INTO schema_versions (version) VALUES (1)')
    return path


def v2_workspace(tmp_path):
    data = tmp_path / 'v2-workspace'
    data.mkdir()
    (data / 'artifacts').mkdir()
    (data / 'artifacts' / 'old-artifact').write_bytes(b'legacy evidence')
    with closing(sqlite3.connect(data / 'teamhub.db')) as connection, connection:
        connection.execute('PRAGMA foreign_keys=ON')
        for name in ('teamhub-v2-schema.sql', 'teamhub-v2-records.sql'):
            connection.executescript((FIXTURES / name).read_text(encoding='utf-8'))
    return data


def describe_schema(path):
    with closing(sqlite3.connect(path / 'teamhub.db')) as connection:
        assert connection.execute('PRAGMA integrity_check').fetchone() == ('ok',)
        assert connection.execute('PRAGMA foreign_key_check').fetchall() == []
        tables = connection.execute(
            "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").fetchall()
        result = {}
        for (name,) in tables:
            columns = connection.execute('''SELECT name, type, "notnull", dflt_value, pk, hidden
                FROM pragma_table_xinfo(?) ORDER BY name''', (name,)).fetchall()
            references = connection.execute('''SELECT seq, "table", "from", "to", on_update, on_delete, match
                FROM pragma_foreign_key_list(?) ORDER BY 1, 2, 3, 4''', (name,)).fetchall()
            indexes = {
                (index, unique, origin, partial): connection.execute('''SELECT name, "desc", coll, key
                    FROM pragma_index_xinfo(?) ORDER BY seqno''', (index,)).fetchall()
                for index, unique, origin, partial in connection.execute(
                    'SELECT name, "unique", origin, partial FROM pragma_index_list(?)', (name,))
            }
            result[name] = (columns, references, indexes)
        return result


def test_v1_to_v2_ddl_matches_the_released_schema(tmp_path):
    version1 = v1_workspace(tmp_path / 'v1')
    released_v2 = v2_workspace(tmp_path)
    engine = create_engine(f'sqlite:///{version1 / "teamhub.db"}')
    try:
        with engine.connect() as connection:
            connection.exec_driver_sql('BEGIN IMMEDIATE')
            m.migrate_1_to_2(connection)
            connection.commit()
    finally:
        engine.dispose()
    assert describe_schema(version1) == describe_schema(released_v2)


def test_fresh_and_upgraded_v3_databases_match(tmp_path):
    fresh = tmp_path / 'fresh'
    version1 = v1_workspace(tmp_path / 'v1')
    version2 = v2_workspace(tmp_path)
    for workspace in (fresh, version1, version2):
        m.Database(workspace).close()
        with closing(sqlite3.connect(workspace / 'teamhub.db')) as connection:
            assert connection.execute('SELECT version FROM schema_versions').fetchone() == (3,)
    assert describe_schema(fresh) == describe_schema(version1) == describe_schema(version2)


def test_v2_snapshot_migrates_on_copy_without_changing_source(tmp_path):
    data = v2_workspace(tmp_path)
    original_db = (data / 'teamhub.db').read_bytes()
    script = Path(__file__).resolve().parents[1] / 'scripts' / 'verify_existing_snapshot.py'
    result = subprocess.run([sys.executable, str(script), str(data)], capture_output=True, text=True,
                            encoding='utf-8', env={**os.environ, 'PYTHONUTF8': '1'}, timeout=30, check=True)
    evidence = json.loads(result.stdout)
    assert evidence['result'] == 'passed'
    assert (evidence['old_schema'], evidence['new_schema']) == (2, 3)
    assert evidence['artifacts_verified'] == 1 and evidence['existing_rows_verified'] == 14
    assert evidence['production_modified'] is False
    assert (data / 'teamhub.db').read_bytes() == original_db
    with closing(sqlite3.connect(data / 'teamhub.db')) as conn:
        assert conn.execute('SELECT version FROM schema_versions').fetchone() == (2,)
        assert 'scope' not in {column[1] for column in conn.execute('PRAGMA table_info(projects)')}
        assert conn.execute('SELECT name FROM workflow_templates WHERE id = ?', ('template-old',)).fetchone() == ('旧模板',)
    assert (data / 'artifacts' / 'old-artifact').read_bytes() == b'legacy evidence'


def test_upgraded_v2_history_can_be_read_and_reviewed_over_http(tmp_path):
    data = v2_workspace(tmp_path)
    headers = {'Authorization': 'Bearer old-token'}
    with TestClient(create_app(data)) as client:
        response = client.get('/api/v1/pipelines/pipeline-old', headers=headers)
        assert response.status_code == 200, response.text
        view = response.json()
        step = view['steps'][0]
        assert step['attempt']['id'] == 'attempt-old'
        assert step['state'] == 'awaiting_review'
        assert step['item']['input_artifacts'] == []
        assert step['item']['requested_assignee_id'] is None
        assert 'depends_on' not in step['definition']
        run = client.get('/api/v1/runs/run-old', headers=headers).json()
        assert run['input_snapshot']['pipeline_attempt_id'] == 'attempt-old'
        assert 'input_artifacts' not in run['input_snapshot']
        artifact = client.get('/api/v1/artifacts/old-artifact', headers=headers)
        assert artifact.headers['content-type'].startswith('text/plain')
        assert artifact.content == b'legacy evidence'

        response = client.post('/api/v1/deliveries/delivery-old/reviews', headers=headers, json={
            'operation_id': 'approve-upgraded-delivery', 'expected_version': step['item']['version'],
            'decision': 'approve', 'pipeline_attempt_id': 'attempt-old', 'pipeline_generation': 1,
        })
        assert response.status_code == 200, response.text
        assert response.json()['status'] == 'done'
        assert client.get('/api/v1/pipelines/pipeline-old', headers=headers).json()['pipeline']['status'] == 'completed'


def test_failed_v2_to_v3_migration_rolls_back_earlier_ddl(tmp_path):
    data = v2_workspace(tmp_path)
    with closing(sqlite3.connect(data / 'teamhub.db')) as conn, conn:
        conn.execute('ALTER TABLE work_items ADD COLUMN requested_assignee_id VARCHAR')
    with pytest.raises(SQLAlchemyError):
        m.Database(data)
    with closing(sqlite3.connect(data / 'teamhub.db')) as conn:
        assert conn.execute('SELECT version FROM schema_versions').fetchone() == (2,)
        assert 'scope' not in {column[1] for column in conn.execute('PRAGMA table_info(projects)')}
        assert 'input_artifacts' not in {column[1] for column in conn.execute('PRAGMA table_info(work_items)')}
        assert conn.execute('SELECT title FROM work_items WHERE id = ?', ('item-old',)).fetchone() == ('旧事项',)
