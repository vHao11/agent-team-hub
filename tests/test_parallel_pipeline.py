from __future__ import annotations

import copy

import pytest
from sqlalchemy import event

from conftest import assert_error, auth, operation, success
from teamhub import db as m
from test_pipeline import control, definition, item_command, item_context, new_pipeline, read_pipeline, review_step, submit_step


def parallel_definition():
    value = definition()
    first, second = value["steps"]
    first["depends_on"] = []
    second["depends_on"] = []
    value["steps"].append({"key": "join", "name": "汇合验收", "team_role": "testing",
                           "reviewer_role": "reviewer", "acceptance_spec": ["汇总两个分支"],
                           "required_artifact_kinds": ["document"], "depends_on": ["implement", "test"]})
    return value


def publish(api, value):
    draft = success(api.post('/api/v1/workflow-templates', headers=auth(), json={
        "operation_id": operation(), "name": "并行流程", "definition": value}))
    validation = success(api.post(f"/api/v1/workflow-templates/{draft['id']}/validate", headers=auth()))
    assert validation["valid"], validation
    return success(api.post(f"/api/v1/workflow-templates/{draft['id']}/publish", headers=auth(), json={
        "operation_id": operation(), "expected_revision": draft["draft_revision"]}))


def complete_step(api, view, index, person, kind):
    success(item_command(api, view["steps"][index], view["pipeline"], 'accept', person))
    view = read_pipeline(api, view)
    success(item_command(api, view["steps"][index], view["pipeline"], 'start', person))
    view = read_pipeline(api, view)
    delivery = success(submit_step(api, view["steps"][index], view["pipeline"], person, kind))
    view = read_pipeline(api, view)
    success(review_step(api, view["steps"][index], view["pipeline"], delivery))
    return read_pipeline(api, view), delivery


@pytest.mark.parametrize('parents', [['missing'], ['implement'], ['test', 'test'], ['join']])
def test_invalid_dependency_graph_cannot_be_published(api, parents):
    value = parallel_definition()
    value['steps'][0]['depends_on'] = parents
    draft = success(api.post('/api/v1/workflow-templates', headers=auth(), json={
        'operation_id': operation(), 'name': '非法依赖', 'definition': value}))
    assert not success(api.post(f"/api/v1/workflow-templates/{draft['id']}/validate", headers=auth()))['valid']
    assert_error(api.post(f"/api/v1/workflow-templates/{draft['id']}/publish", headers=auth(), json={
        'operation_id': operation(), 'expected_revision': draft['draft_revision']}), 422, 'INVALID_WORKFLOW')


def test_parallel_join_and_cross_step_rollback_preserve_independent_branch(api):
    version = publish(api, parallel_definition())
    view = success(control(api, new_pipeline(api, version), 'start'))
    assert [step['state'] for step in view['steps']] == ['awaiting_accept', 'awaiting_accept', 'waiting']
    view, first = complete_step(api, view, 0, 'chen', 'report')
    assert view['steps'][2]['item'] is None
    view, second = complete_step(api, view, 1, 'xu', 'document')
    assert view['steps'][2]['state'] == 'awaiting_accept'
    sources = view['steps'][2]['attempt']['input_snapshot']['upstream_deliveries']
    assert {source['delivery_id'] for source in sources} == {first['id'], second['id']}
    view, _ = complete_step(api, view, 2, 'xu', 'document')
    assert view['pipeline']['status'] == 'completed'
    old = copy.deepcopy(view)
    operation_id = operation()
    body = {'operation_id': operation_id, 'expected_version': view['pipeline']['version'], 'reason': '补充实施'}
    path = f"/api/v1/pipelines/{view['pipeline']['id']}/steps/implement/rollback"
    assert_error(api.post(path, headers=auth('xu'), json=body), 403, 'FORBIDDEN')
    view = success(api.post(path, headers=auth(), json=body))
    assert success(api.post(path, headers=auth(), json=body)) == view
    assert view['pipeline']['status'] == 'active'
    assert view['pipeline']['generation'] == old['pipeline']['generation'] + 1
    assert view['steps'][0]['attempt']['ordinal'] == 2
    assert view['steps'][0]['item']['id'] != old['steps'][0]['item']['id']
    assert view['steps'][1]['item']['id'] == old['steps'][1]['item']['id']
    assert view['steps'][1]['state'] == 'completed'
    assert view['steps'][2]['item'] is None and len(view['steps'][2]['attempts']) == 1
    stale = success(api.get(f"/api/v1/work-items/{old['steps'][0]['item']['id']}", headers=auth()))
    assert not stale['pipeline_context']['current'] and not stale['allowed_actions']
    view, new_first = complete_step(api, view, 0, 'chen', 'report')
    assert view['steps'][2]['attempt']['ordinal'] == 2
    sources = view['steps'][2]['attempt']['input_snapshot']['upstream_deliveries']
    assert {source['delivery_id'] for source in sources} == {new_first['id'], second['id']}
    view, _ = complete_step(api, view, 2, 'xu', 'document')
    assert view['pipeline']['status'] == 'completed'


def test_rollback_rejects_live_execution_without_changing_flow(api):
    view = success(control(api, new_pipeline(api, publish(api, parallel_definition())), 'start'))
    success(item_command(api, view['steps'][0], view['pipeline'], 'accept', 'chen'))
    view = read_pipeline(api, view)
    step = view['steps'][0]
    success(api.post(f"/api/v1/work-items/{step['item']['id']}/runs", headers=auth('chen'), json={
        'operation_id': operation(), 'expected_version': step['item']['version'], 'client_instance_id': 'test-machine',
        'harness': 'test', 'workspace_ref': 'test', **item_context(step, view['pipeline'])}))
    view = read_pipeline(api, view)
    response = api.post(f"/api/v1/pipelines/{view['pipeline']['id']}/steps/implement/rollback", headers=auth(), json={
        'operation_id': operation(), 'expected_version': view['pipeline']['version'], 'reason': '回退'})
    assert_error(response, 409, 'RUN_NOT_FINISHED')
    assert read_pipeline(api, view) == view


@pytest.mark.parametrize('count', [1, 10])
def test_pipeline_summary_reads_a_page_in_bounded_queries_and_preserves_full_views(api, count):
    version = publish(api, parallel_definition())
    for index in range(count):
        view = success(control(api, new_pipeline(api, version, title=f'并行摘要 {index}'), 'start'))
    if count == 10:
        step = view['steps'][0]
        success(item_command(api, step, view['pipeline'], 'decline', 'chen', reason='待重新安排'))
        view = read_pipeline(api, view)
        success(api.post(f"/api/v1/pipelines/{view['pipeline']['id']}/steps/test/rollback", headers=auth(), json={
            'operation_id': operation(), 'expected_version': view['pipeline']['version'], 'reason': '需要复核',
        }))
    legacy = api.get('/api/v1/pipelines', headers=auth())
    full = success(legacy)
    by_id = {entry['pipeline']['id']: entry for entry in full['items']}
    assert set(full) == {'items'} and len(by_id) == count
    assert all('attempts' in step and 'definition' in step for entry in by_id.values() for step in entry['steps'])
    if count == 10:
        changed = by_id[view['pipeline']['id']]
        assert changed['steps'][0]['state'] == 'declined' and len(changed['steps'][1]['attempts']) == 2
        assert success(api.get(f"/api/v1/pipelines/{view['pipeline']['id']}", headers=auth())) == changed

    reads = []
    engine = api.app.state.database.engine

    def count_selects(_connection, _cursor, statement, _parameters, _context, _executemany):
        if statement.lstrip().startswith('SELECT') and 'FROM users' not in statement:
            reads.append(statement)

    event.listen(engine, 'before_cursor_execute', count_selects)
    try:
        response = api.get('/api/v1/pipelines', params={'view': 'summary', 'limit': count}, headers=auth())
    finally:
        event.remove(engine, 'before_cursor_execute', count_selects)
    page = success(response)
    assert page['total'] == page['limit'] == count and page['offset'] == 0
    expected_order = sorted(by_id, key=lambda identifier: (by_id[identifier]['pipeline']['updated_at'], identifier), reverse=True)
    assert [entry['pipeline']['id'] for entry in page['items']] == expected_order
    assert 1 <= len(reads) <= 5 and all('input_snapshot' not in query for query in reads)
    assert len(response.content) < len(legacy.content)
    for entry in page['items']:
        detail = by_id[entry['pipeline']['id']]
        assert entry['template_version'] == {'name': version['definition']['name'], 'version': version['version']}
        assert entry['steps'] == [
            {key: step[key] for key in ('id', 'step_key', 'position', 'state')} | {'name': step['definition']['name']}
            for step in detail['steps']
        ]


def test_pipeline_summary_uses_one_snapshot_and_stable_paging(api):
    version = publish(api, parallel_definition())
    flows = [success(control(api, new_pipeline(api, version, title=f'并行分页 {n}'), 'start')) for n in range(3)]
    database = api.app.state.database
    pipeline_ids = [flow['pipeline']['id'] for flow in flows]
    with database.write() as connection:
        connection.execute(m.pipelines.update().where(m.pipelines.c.id.in_(pipeline_ids)).values(
            updated_at='2026-11-18T00:00:00.000Z'))
    first_id, second_id, third_id = sorted(pipeline_ids, reverse=True)
    first = next(flow for flow in flows if flow['pipeline']['id'] == first_id)
    item_id = first['steps'][0]['item']['id']
    changed = False

    def after_page(_connection, _cursor, statement, _parameters, _context, _executemany):
        nonlocal changed
        if not changed and 'ORDER BY pipelines.updated_at' in statement:
            changed = True
            with database.write() as writer:
                writer.execute(m.work_items.update().where(m.work_items.c.id == item_id).values(status='active'))

    def summary_page(offset):
        return success(api.get('/api/v1/pipelines', params={'view': 'summary', 'limit': 1, 'offset': offset}, headers=auth()))

    event.listen(database.engine, 'after_cursor_execute', after_page)
    try:
        page = summary_page(0)
    finally:
        event.remove(database.engine, 'after_cursor_execute', after_page)
    assert changed and page['total'] == 3
    assert page['items'][0]['pipeline']['id'] == first_id
    assert page['items'][0]['steps'][0]['state'] == 'awaiting_accept'
    assert summary_page(0)['items'][0]['steps'][0]['state'] == 'working'
    assert summary_page(1)['items'][0]['pipeline']['id'] == second_id
    assert summary_page(2)['items'][0]['pipeline']['id'] == third_id
    assert summary_page(3) == {'items': [], 'total': 3, 'limit': 1, 'offset': 3}
    assert api.get('/api/v1/pipelines', params={'view': 'summary'}).status_code == 401
