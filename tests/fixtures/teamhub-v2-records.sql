-- Synthetic records for the released v2 schema.
INSERT INTO schema_versions (version) VALUES (2);
INSERT INTO settings (key, value) VALUES ('mode', '"standard"');
INSERT INTO teams (id, name) VALUES ('team-old', '旧团队');
INSERT INTO users (id, name, team_id, role, token_hash, active) VALUES
    ('user-old', '旧成员', 'team-old', 'admin', '9bdf10a691a1cfda89d9ff66629d1609ab176cec9b6a3146a8929f28937a9fce', 1),
    ('worker-old', '旧执行人', 'team-old', 'member', 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855', 1);
INSERT INTO projects (id, name, description) VALUES ('project-old', '旧项目', '保留');
INSERT INTO artifacts (id, label, content_type, size, uploaded_by, created_at)
    VALUES ('old-artifact', '旧材料', 'text/plain', 15, 'worker-old', '2026-01-01T00:00:00Z');
INSERT INTO work_items (id, number, title, description, project_id, requesting_team_id, requester_id, owner_team_id,
    assignee_id, reviewer_id, status, priority, acceptance_spec, version, spec_revision, current_delivery_id,
    assignment_generation, created_at, updated_at)
    VALUES ('item-old', 'TH-1001', '旧事项', '旧描述', 'project-old', 'team-old', 'user-old', 'team-old',
        'worker-old', 'user-old', 'review', 'normal', '["旧条件"]', 3, 1, 'delivery-old',
        2, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
INSERT INTO workflow_templates (id, name, description, owner_team_id, created_by, draft_revision, created_at, updated_at)
    VALUES ('template-old', '旧模板', '', 'team-old', 'user-old', 2, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
INSERT INTO workflow_versions (id, template_id, version, definition, sha256, published_by, created_at)
    VALUES ('version-old', 'template-old', 1,
        '{"name":"旧模板","description":"","roles":[{"key":"owner","label":"执行组","kind":"team"},{"key":"reviewer","label":"验收人","kind":"reviewer"}],"steps":[{"key":"build","name":"旧步骤","team_role":"owner","reviewer_role":"reviewer","acceptance_spec":["旧条件"],"required_artifact_kinds":["document"]}]}',
        'synthetic-definition-digest', 'user-old', '2026-01-01T00:00:00Z');
INSERT INTO pipelines (id, title, description, project_id, template_version_id, requesting_team_id, created_by,
    role_bindings, status, version, generation, priority, created_at, updated_at)
    VALUES ('pipeline-old', '旧流水线', '', 'project-old', 'version-old', 'team-old', 'user-old',
        '{"owner":"team-old","reviewer":"user-old"}', 'active', 4, 1, 'normal', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
INSERT INTO pipeline_steps (id, pipeline_id, step_key, position, definition, target_team_id, reviewer_id,
    capability_releases, current_attempt_id)
    SELECT 'step-old', 'pipeline-old', 'build', 0, json_extract(definition, '$.steps[0]'), 'team-old', 'user-old',
        '[]', 'attempt-old' FROM workflow_versions WHERE id = 'version-old';
INSERT INTO pipeline_attempts (id, step_id, ordinal, work_item_id, input_snapshot, created_at)
    VALUES ('attempt-old', 'step-old', 1, 'item-old', '{"upstream_deliveries":[]}', '2026-01-01T00:00:00Z');
INSERT INTO runs (id, dispatch_id, work_item_id, client_instance_id, harness, workspace_ref, requested_by, status,
    capability_releases, result_summary, spec_revision, assignment_generation, input_snapshot, sequence,
    pipeline_attempt_id, created_at, last_seen_at)
    VALUES ('run-old', 'dispatch-old', 'item-old', 'machine-old', 'dsh', 'old-workspace', 'worker-old', 'succeeded',
        '[]', '旧执行完成', 1, 2,
        '{"title":"旧事项","description":"旧描述","acceptance_spec":["旧条件"],"spec_revision":1,"capability_releases":[],"pipeline_attempt_id":"attempt-old","pipeline_generation":1,"upstream_deliveries":[]}',
        3, 'attempt-old', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
INSERT INTO deliveries (id, work_item_id, sequence, spec_revision, summary, artifacts, run_ids, submitted_by,
    pipeline_attempt_id, created_at)
    VALUES ('delivery-old', 'item-old', 1, 1, '旧交付',
        '[{"url":"artifact://old-artifact","label":"旧材料","kind":"document"}]', '["run-old"]',
        'worker-old', 'attempt-old', '2026-01-01T00:00:00Z');
