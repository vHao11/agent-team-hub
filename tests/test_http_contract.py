from jsonschema import Draft202012Validator

from conftest import active_item, assert_error, auth, create_run, operation, success
from teamhub import db as m, schemas as s
from test_pipeline import control, new_pipeline, published


def content_schema(spec, path, method='get', status='200', media='application/json'):
    return spec['paths'][f'/api/v1{path}'][method]['responses'][status]['content'][media]['schema']


def validate(spec, schema, value):
    Draft202012Validator({**schema, 'components': spec['components']}).validate(value)


def test_openapi_describes_v1_json_binary_and_command_bodies(api):
    spec = success(api.get('/openapi.json'))
    paths = {path: operations for path, operations in spec['paths'].items() if path.startswith('/api/v1/')}
    downloads = {
        '/api/v1/capabilities/{identifier}/releases/{version}/download': 'application/zip',
        '/api/v1/artifacts/{identifier}': 'application/octet-stream',
    }
    assert downloads.keys() <= paths.keys()
    for path, operations in paths.items():
        for operation_spec in operations.values():
            content = operation_spec['responses']['200']['content']
            if path in downloads:
                assert content == {downloads[path]: {'schema': {'type': 'string', 'format': 'binary'}}}
            else:
                assert content['application/json']['schema']

    command = paths['/api/v1/work-items/{identifier}/{action}']['post']
    action_schemas = command['x-teamhub-action-schemas']
    assert action_schemas == {
        action: {'$ref': f'#/components/schemas/{model.__name__}'} for action, model in s.COMMANDS.items()
    }
    body_schemas = command['requestBody']['content']['application/json']['schema']['anyOf']
    assert {ref['$ref'] for ref in body_schemas} == {ref['$ref'] for ref in action_schemas.values()}
    validate(spec, action_schemas['reassign'], {
        'operation_id': operation(), 'expected_version': 1, 'target_team_id': 'team-qa',
    })

    path = '/api/v1/work-items/any'
    unknown = assert_error(api.post(f'{path}/unsupported', headers=auth(), json={}), 404, 'UNKNOWN_ACTION')
    bad = assert_error(api.post(f'{path}/start', headers=auth(), json={'operation_id': operation()}),
                       422, 'VALIDATION_ERROR')
    assert set(unknown['error']) == {'code', 'message'}
    assert [detail['field'] for detail in bad['error']['details']] == ['expected_version']
    error_schema = content_schema(spec, '/work-items/{identifier}/{action}', 'post', 'default')
    validate(spec, error_schema, unknown)
    validate(spec, error_schema, bad)


def test_legacy_and_opt_in_reads_match_hub_payloads_and_openapi(api):
    hub = api.app.state.hub
    actor = hub.actor('demo-chen')
    draft, version = published(api)
    view = success(control(api, new_pipeline(api, version, assignees={'implement': actor['id']}), 'start'))
    item_id = view['steps'][0]['item']['id']
    capability = next(item for item in hub.list_capabilities()['items'] if item['latest_version'])
    capability_id, release_version = capability['id'], capability['latest_version']
    spec = success(api.get('/openapi.json'))
    cases = [
        ('/work-items', '/work-items', hub.list_items(actor)),
        ('/work-items?view=personal&include_summary=true&include_pending_assignee=true', '/work-items',
         hub.list_items(actor, view='personal', include_summary=True, include_pending_assignee=True)),
        (f'/work-items/{item_id}', '/work-items/{identifier}', hub.detail(actor, item_id)),
        (f'/workflow-templates/{draft["id"]}', '/workflow-templates/{identifier}', hub.workflows.get_template(draft['id'])),
        ('/pipelines', '/pipelines', hub.workflows.list_pipelines(actor)),
        ('/pipelines?view=summary&limit=1', '/pipelines', hub.workflows.list_pipeline_summaries(limit=1, offset=0)),
        ('/pipelines?view=summary&limit=1&offset=10', '/pipelines',
         {'items': [], 'total': 1, 'limit': 1, 'offset': 10}),
        (f'/capabilities/{capability_id}', '/capabilities/{identifier}', hub.capability(capability_id)),
        (f'/capabilities/{capability_id}?view=summary', '/capabilities/{identifier}', hub.capability(capability_id, summary=True)),
        (f'/capabilities/{capability_id}/releases/{release_version}', '/capabilities/{identifier}/releases/{version}',
         hub.release(capability_id, release_version)),
        ('/events?limit=2', '/events', hub.event_feed(limit=2)),
    ]
    for path, template, legacy_payload in cases:
        value = success(api.get(f'/api/v1{path}', headers=auth('chen')))
        assert value == legacy_payload, path
        validate(spec, content_schema(spec, template), value)


def test_legacy_receipt_and_run_snapshot_keep_omitted_and_extra_fields(api):
    database = api.app.state.database
    body = {'operation_id': operation(), 'title': '旧回执', 'project_id': 'proj-interface',
            'target_team_id': 'team-clearing', 'acceptance_spec': ['验证兼容性']}
    path = '/api/v1/work-items'
    old_receipt = success(api.post(path, headers=auth(), json=body))
    old_receipt.pop('input_artifacts')
    old_receipt.pop('requested_assignee_id')
    with database.write() as connection:
        connection.execute(m.operation_receipts.update().where(
            m.operation_receipts.c.actor_id == 'u-lin',
            m.operation_receipts.c.operation_id == body['operation_id'],
        ).values(response=old_receipt))
    assert success(api.post(path, headers=auth(), json=body)) == old_receipt

    item = active_item(api)
    run = success(create_run(api, item))
    snapshot = run['input_snapshot']
    snapshot.pop('input_artifacts')
    snapshot['provider_metadata'] = {'labels': ['legacy'], 'priority': None}
    with database.write() as connection:
        connection.execute(m.runs.update().where(m.runs.c.id == run['id']).values(input_snapshot=snapshot))

    spec = success(api.get('/openapi.json'))
    validate(spec, content_schema(spec, '/work-items', 'post'), old_receipt)
    value = success(api.get(f'/api/v1/runs/{run["id"]}', headers=auth()))
    assert value == run
    assert value['pipeline_attempt_id'] is None
    assert 'pipeline_attempt_id' not in value['input_snapshot']
    validate(spec, content_schema(spec, '/runs/{identifier}'), value)
    detail = success(api.get(f'/api/v1/work-items/{item["id"]}', headers=auth()))
    assert detail['runs'] == [run]
    validate(spec, content_schema(spec, '/work-items/{identifier}'), detail)
