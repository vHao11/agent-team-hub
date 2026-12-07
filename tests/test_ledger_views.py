from sqlalchemy import event, select

from conftest import assert_error, auth, command, create_item, get_item, operation, submit, success
from teamhub import db as m
from test_pipeline import control, item_command, item_context, new_pipeline, published, read_pipeline


def listing(api, person, view, **filters):
    return success(api.get('/api/v1/work-items', headers=auth(person), params={
        'view': view, 'include_summary': 'true', **filters,
    }))


def test_page_views_counts_and_permissions_across_teams(api):
    marker = '视图范围验证'
    new_clearing = create_item(api, title=f'{marker} 新请求清算')
    new_qa = create_item(api, title=f'{marker} 新请求质保', target='team-qa', priority='urgent')

    transfer = create_item(api, title=f'{marker} 转交质保')
    transfer = success(command(api, transfer, 'accept', assignee_id='u-chen'))
    transfer = success(command(api, transfer, 'start'))
    transfer = success(command(api, transfer, 'progress', summary='等待验证', blocked_reason='缺少数据'))
    transfer = success(command(api, transfer, 'transfer-requests', target_team_id='team-qa', reason='请接续验证'))

    def delivered(title, reviewer='u-lin', transfer_before_delivery=False):
        item = create_item(api, title=f'{marker} {title}', reviewer_id=reviewer)
        item = success(command(api, item, 'accept', assignee_id='u-chen'))
        item = success(command(api, item, 'start'))
        if transfer_before_delivery:
            item = success(command(api, item, 'transfer-requests', target_team_id='team-qa', reason='请接续'))
        success(submit(api, item))
        return get_item(api, item)

    review = delivered('林验收')
    stale_transfer = delivered('交付后原转交', transfer_before_delivery=True)
    dual_role = delivered('陈负责并验收', reviewer='u-chen')

    lin = listing(api, 'lin', 'personal', q=marker, limit=1)
    assert lin['total'] == 2 and len(lin['items']) == 1
    assert lin['summary']['mine'] == 0 and lin['summary']['my_review'] == 2
    assert {item['id'] for item in listing(api, 'lin', 'review', q=marker)['items']} == {review['id'], stale_transfer['id']}
    assert listing(api, 'lin', 'requested', q=marker)['total'] == 6

    chen = listing(api, 'chen', 'personal', q=marker)
    assert {item['id'] for item in chen['items']} == {transfer['id'], review['id'], stale_transfer['id'], dual_role['id']}
    assert chen['summary']['mine'] == 4 and chen['summary']['my_review'] == 1
    assert listing(api, 'chen', 'review', q=marker)['items'][0]['id'] == dual_role['id']

    qa = listing(api, 'xu', 'inbox_pending', q=marker)
    assert {item['id'] for item in qa['items']} == {new_qa['id'], transfer['id']}
    assert qa['summary']['new_requests'] == 1 and qa['summary']['transfers'] == 1 and qa['summary']['urgent'] == 1
    assert listing(api, 'xu', 'inbox_new', q=marker)['items'][0]['id'] == new_qa['id']
    assert listing(api, 'xu', 'inbox_transfer', q=marker)['items'][0]['id'] == transfer['id']
    assert listing(api, 'chen', 'inbox_pending', q=marker)['items'][0]['id'] == new_clearing['id']
    # The older API view remains unchanged even when a submitted item retains a target.
    assert stale_transfer['id'] in {item['id'] for item in listing(api, 'xu', 'inbox', q=marker)['items']}

    ledger = listing(api, 'lin', 'all', q=marker, limit=2, offset=2)
    assert ledger['total'] == 6 and len(ledger['items']) == 2
    assert ledger['summary']['active'] == 1 and ledger['summary']['review'] == 3 and ledger['summary']['blocked'] == 1
    filtered = listing(api, 'lin', 'all', q=marker, status='active', team_id='team-qa')
    assert filtered['total'] == 1 and filtered['items'][0]['id'] == transfer['id']
    assert filtered['summary']['active'] == 1 and filtered['summary']['review'] == 0 and filtered['summary']['blocked'] == 1
    assert listing(api, 'lin', 'all', q='不存在的事项')['summary']['blocked'] == 0
    assert api.get('/api/v1/work-items', params={'view': 'personal'}).status_code == 401

    # Detail actions and the transitions are still governed by the existing team rules.
    assert 'accept' in success(api.get(f"/api/v1/work-items/{new_clearing['id']}", headers=auth('chen')))['allowed_actions']
    assert 'accept' not in success(api.get(f"/api/v1/work-items/{new_clearing['id']}", headers=auth('xu')))['allowed_actions']
    assert command(api, new_clearing, 'accept', person='xu').status_code == 403
    assert 'accept-transfer' in success(api.get(f"/api/v1/work-items/{transfer['id']}", headers=auth('xu')))['allowed_actions']
    assert 'accept-transfer' not in success(api.get(f"/api/v1/work-items/{stale_transfer['id']}", headers=auth('xu')))['allowed_actions']
    success(command(api, new_clearing, 'accept', person='chen'))
    success(command(api, transfer, 'accept-transfer', person='xu'))
    assert listing(api, 'chen', 'inbox_pending', q=marker)['total'] == 0
    assert listing(api, 'xu', 'inbox_transfer', q=marker)['total'] == 0
    assert transfer['id'] in {item['id'] for item in listing(api, 'xu', 'personal', q=marker)['items']}


def test_preselected_pipeline_step_appears_in_personal_work_without_direct_assignment(api):
    _, version = published(api)
    marker = '预选步骤与普通请求'
    view = new_pipeline(api, version, title=marker, assignees={'implement': 'u-chen'})
    view = success(control(api, view, 'start'))
    step, item = view['steps'][0], view['steps'][0]['item']
    direct = create_item(api, title=f'{marker} 直接指派', assignee_id='u-chen')
    unassigned = create_item(api, title=f'{marker} 团队分配')

    for tab in ('personal', 'mine'):
        legacy = listing(api, 'chen', tab, q=marker)
        assert legacy['total'] == legacy['summary']['mine'] == 2
        assert {row['id'] for row in legacy['items']} == {item['id'], direct['id']}
        assert all('pending_assignee_id' not in row for row in legacy['items'])
        page = listing(api, 'chen', tab, q=marker, limit=1, offset=1, include_pending_assignee=True)
        assert page['total'] == page['summary']['mine'] == 2
        assert len(page['items']) == 1 and page['items'][0]['pending_assignee_id'] == 'u-chen'

    inbox = listing(api, 'chen', 'inbox_new', q=marker, include_pending_assignee=True)
    assert {row['id']: row['pending_assignee_id'] for row in inbox['items']} == {
        item['id']: 'u-chen', direct['id']: 'u-chen', unassigned['id']: None,
    }
    assert inbox['summary']['mine'] == 2 and inbox['summary']['new_requests'] == 3
    assert listing(api, 'xu', 'mine', q=marker)['total'] == 0

    teammate = success(api.post('/api/v1/users', headers=auth(), json={
        'operation_id': operation(), 'name': '同组接收人', 'team_id': 'team-clearing',
    }))
    teammate_headers = {'Authorization': f"Bearer {teammate['token']}"}
    detail = success(api.get(f"/api/v1/work-items/{item['id']}", headers=teammate_headers))
    assert detail['item']['requested_assignee_id'] is None
    assert {'accept', 'decline'} <= set(detail['allowed_actions'])
    assert_error(api.post(f"/api/v1/work-items/{direct['id']}/accept", headers=teammate_headers, json={
        'operation_id': operation(), 'expected_version': direct['version'], 'assignee_id': 'u-chen',
    }), 403, 'FORBIDDEN')
    accepted = success(api.post(f"/api/v1/work-items/{item['id']}/accept", headers=teammate_headers, json={
        'operation_id': operation(), 'expected_version': item['version'], 'assignee_id': 'u-chen',
        **item_context(step, view['pipeline']),
    }))
    assert accepted['assignee_id'] == 'u-chen'
    page = listing(api, 'chen', 'mine', q=marker, status='accepted', include_pending_assignee=True)
    assert page['items'][0]['id'] == item['id'] and page['items'][0]['pending_assignee_id'] is None


def test_personal_pending_step_tracks_rollback_decline_and_reassignment(api):
    _, version = published(api)
    marker = '预选步骤换轮次'
    view = success(control(api, new_pipeline(api, version, title=marker, assignees={'implement': 'u-chen'}), 'start'))
    previous = view['steps'][0]['item']['id']
    pipeline = view['pipeline']['id']
    view = success(api.post(f'/api/v1/pipelines/{pipeline}/steps/implement/rollback', headers=auth(), json={
        'operation_id': operation(), 'expected_version': view['pipeline']['version'], 'reason': '重新准备',
    }))
    step = view['steps'][0]
    assert step['item']['id'] != previous
    page = listing(api, 'chen', 'mine', q=marker, include_pending_assignee=True)
    assert page['total'] == page['summary']['mine'] == 1
    assert page['items'][0]['id'] == step['item']['id'] and page['items'][0]['pending_assignee_id'] == 'u-chen'
    history = listing(api, 'lin', 'all', q=marker, status='cancelled', include_pending_assignee=True)
    assert history['items'][0]['id'] == previous and history['items'][0]['pending_assignee_id'] is None

    success(item_command(api, step, view['pipeline'], 'decline', 'chen', reason='调整处理团队'))
    assert listing(api, 'chen', 'personal', q=marker)['total'] == 0
    view = read_pipeline(api, view)
    success(api.post(f'/api/v1/pipelines/{pipeline}/steps/implement/reassign', headers=auth(), json={
        'operation_id': operation(), 'expected_version': view['pipeline']['version'],
        'target_team_id': 'team-qa', 'reason': '请质量组分配',
    }))
    assert listing(api, 'chen', 'personal', q=marker)['total'] == 0
    assert listing(api, 'xu', 'mine', q=marker)['total'] == 0
    receiving = listing(api, 'xu', 'inbox_new', q=marker, include_pending_assignee=True)
    assert receiving['total'] == receiving['summary']['new_requests'] == 1
    assert receiving['items'][0]['id'] == step['item']['id']
    assert receiving['items'][0]['pending_assignee_id'] is None


def test_summary_covers_all_matching_pages_not_only_recent_items(api):
    database = api.app.state.database
    with database.write() as connection:
        template = dict(connection.execute(select(m.work_items).limit(1)).mappings().one())
        values = []
        for index in range(205):
            values.append({**template, 'id': f'large-ledger-{index}', 'number': f'BIG-{index:04}',
                           'title': '规模统计验证', 'owner_team_id': 'team-clearing', 'pending_target_team_id': None,
                           'assignee_id': 'u-chen', 'status': 'active', 'blocked_reason': '等待' if index % 2 == 0 else None})
        connection.execute(m.work_items.insert(), values)
    result = listing(api, 'chen', 'personal', q='规模统计验证', limit=20, offset=200)
    assert result['total'] == 205 and len(result['items']) == 5
    assert result['summary']['mine'] == 205 and result['summary']['active'] == 205 and result['summary']['blocked'] == 103


def test_page_and_summary_use_the_same_snapshot_during_a_concurrent_change(api):
    item = create_item(api, title='并发快照验证')
    item = success(command(api, item, 'accept', assignee_id='u-chen'))
    item = success(command(api, item, 'start'))
    database = api.app.state.database
    changed = False

    def change_after_list(_connection, _cursor, statement, _parameters, _context, _executemany):
        nonlocal changed
        if not changed and 'FROM work_items' in statement and 'ORDER BY work_items.updated_at' in statement:
            changed = True
            with database.write() as writer:
                writer.execute(m.work_items.update().where(m.work_items.c.id == item['id']).values(status='done'))

    event.listen(database.engine, 'after_cursor_execute', change_after_list)
    try:
        result = listing(api, 'chen', 'mine', q='并发快照验证')
    finally:
        event.remove(database.engine, 'after_cursor_execute', change_after_list)
    assert changed
    assert result['items'][0]['status'] == 'active'
    assert result['total'] == 1 and result['summary']['active'] == 1 and result['summary']['done'] == 0
    assert listing(api, 'chen', 'mine', q='并发快照验证')['summary']['done'] == 1
