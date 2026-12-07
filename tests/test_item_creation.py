import pytest

from conftest import assert_error, auth, command, create_item, create_run, get_item, operation, success


def test_project_configuration_and_internal_scope(api):
    payload = {"operation_id": operation(), "name": "组内任务", "scope": "internal", "description": "组内事项"}
    assert_error(api.post('/api/v1/projects', headers=auth('chen'), json=payload), 403)
    project = success(api.post('/api/v1/projects', headers=auth(), json=payload))
    assert project['scope'] == 'internal'
    assert project['id'] in {p['id'] for p in success(api.get('/api/v1/bootstrap', headers=auth()))['projects']}

    invalid = {"operation_id": operation(), "title": "跨组", "project_id": project['id'],
               "target_team_id": "team-clearing", "acceptance_spec": ["完成"]}
    assert_error(api.post('/api/v1/work-items', headers=auth(), json=invalid), 422, 'INVALID_TARGET')
    item = create_item(api, project_id=project['id'], target='team-trading', assignee_id='u-lin')
    assert item['pending_target_team_id'] == 'team-trading'
    item = success(command(api, item, 'accept', person='lin'))
    assert_error(command(api, item, 'transfer-requests', person='lin', target_team_id='team-qa', reason='转交'), 422, 'INVALID_TARGET')

    updated = success(api.put(f"/api/v1/projects/{project['id']}", headers=auth(), json={
        "operation_id": operation(), "name": "团队协作", "scope": "flexible", "description": "允许跨组"}))
    assert updated['scope'] == 'flexible'
    assert create_item(api, project_id=project['id'])['pending_target_team_id'] == 'team-clearing'


def test_direct_assignment_decline_and_reassign(api):
    member = success(api.post('/api/v1/users', headers=auth(), json={
        'operation_id': operation(), 'name': '同组其他成员', 'team_id': 'team-clearing', 'role': 'member'}))
    other = {'Authorization': f"Bearer {member['token']}"}
    item = create_item(api, title='指定执行人验证', assignee_id='u-chen')
    assert item['owner_team_id'] == 'team-trading' and item['assignee_id'] is None
    assert item['requested_assignee_id'] == 'u-chen'
    mine = success(api.get('/api/v1/work-items', headers=auth('chen'), params={
        'view': 'personal', 'q': item['title'], 'include_summary': True}))
    assert mine['total'] == 1 and mine['summary']['mine'] == 1
    detail = success(api.get(f"/api/v1/work-items/{item['id']}", headers=other))
    assert 'accept' not in detail['allowed_actions'] and 'decline' not in detail['allowed_actions']
    body = {'operation_id': operation(), 'expected_version': item['version'], 'assignee_id': member['user']['id']}
    assert_error(api.post(f"/api/v1/work-items/{item['id']}/accept", headers=other, json=body), 403)
    assert_error(api.post(f"/api/v1/work-items/{item['id']}/decline", headers=other, json={
        'operation_id': operation(), 'expected_version': item['version'], 'reason': '不应代为退回'}), 403)
    assert_error(command(api, item, 'accept', assignee_id=member['user']['id']), 422, 'INVALID_ASSIGNEE')
    assert_error(command(api, item, 'decline', reason='   '), 422)
    declined = success(command(api, item, 'decline', reason='缺少原始数据'))
    assert declined['pending_target_team_id'] is None and declined['requested_assignee_id'] is None
    assert declined['next_action'] == '缺少原始数据'
    detail = success(api.get(f"/api/v1/work-items/{item['id']}", headers=auth()))
    assert 'reassign' in detail['allowed_actions']
    assert any(event['type'] == 'work_item.decline' and event['payload']['summary'] == '缺少原始数据' for event in detail['events'])
    assert_error(command(api, declined, 'reassign', target_team_id='team-qa', assignee_id='u-xu'), 403)
    reassigned = success(command(api, declined, 'reassign', person='lin', target_team_id='team-qa', assignee_id='u-xu'))
    assert reassigned['requested_assignee_id'] == 'u-xu' and reassigned['pending_target_team_id'] == 'team-qa'
    accepted = success(command(api, reassigned, 'accept', person='xu'))
    assert accepted['assignee_id'] == 'u-xu' and accepted['requested_assignee_id'] is None
    assert accepted['owner_team_id'] == 'team-qa'


def test_assignee_must_belong_to_target_team(api):
    body = {'operation_id': operation(), 'title': '错误指派', 'project_id': 'proj-interface',
            'target_team_id': 'team-clearing', 'assignee_id': 'u-xu', 'acceptance_spec': ['完成']}
    assert_error(api.post('/api/v1/work-items', headers=auth(), json=body), 422, 'INVALID_ASSIGNEE')


def test_input_materials_survive_and_reach_run_snapshot(api):
    upload = success(api.post('/api/v1/artifacts', headers=auth(), files={
        'file': ('input.png', b'screenshot-content', 'image/png')}))
    materials = [{'label': '截图', 'url': upload['url'], 'kind': 'document'},
                 {'label': '需求文档', 'url': 'https://example.com/spec', 'kind': 'link'}]
    item = create_item(api, assignee_id='u-chen', input_artifacts=materials)
    detail = success(api.get(f"/api/v1/work-items/{item['id']}", headers=auth('chen')))
    assert detail['item']['input_artifacts'] == materials
    assert api.get(f"/api/v1/artifacts/{upload['id']}", headers=auth('chen')).content == b'screenshot-content'
    accepted = success(command(api, item, 'accept'))
    run = success(create_run(api, accepted))
    assert run['input_snapshot']['input_artifacts'] == materials


@pytest.mark.parametrize('url', ['file:///tmp/private.txt', '/tmp/private.txt', 'artifact://missing', 'javascript:alert(1)'])
def test_invalid_input_material_is_rejected(api, url):
    body = {'operation_id': operation(), 'title': '无效原材料', 'project_id': 'proj-interface',
            'target_team_id': 'team-clearing', 'acceptance_spec': ['完成'],
            'input_artifacts': [{'label': '材料', 'url': url}]}
    assert_error(api.post('/api/v1/work-items', headers=auth(), json=body), (400, 404, 422))
