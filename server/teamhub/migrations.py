"""Historical SQLite migrations, independent of the active table metadata."""

# Schema 2 shipped with these workflow tables and indexes.
V2_STATEMENTS = (
    """CREATE TABLE IF NOT EXISTS workflow_templates (
    id VARCHAR NOT NULL,
    name VARCHAR NOT NULL,
    description TEXT NOT NULL,
    owner_team_id VARCHAR NOT NULL,
    created_by VARCHAR NOT NULL,
    draft JSON,
    draft_revision INTEGER NOT NULL,
    created_at VARCHAR NOT NULL,
    updated_at VARCHAR NOT NULL,
    PRIMARY KEY (id),
    FOREIGN KEY(owner_team_id) REFERENCES teams (id),
    FOREIGN KEY(created_by) REFERENCES users (id)
)""",
    """CREATE TABLE IF NOT EXISTS workflow_versions (
    id VARCHAR NOT NULL,
    template_id VARCHAR NOT NULL,
    version INTEGER NOT NULL,
    definition JSON NOT NULL,
    sha256 VARCHAR NOT NULL,
    published_by VARCHAR NOT NULL,
    created_at VARCHAR NOT NULL,
    PRIMARY KEY (id),
    UNIQUE (template_id, version),
    FOREIGN KEY(template_id) REFERENCES workflow_templates (id),
    FOREIGN KEY(published_by) REFERENCES users (id)
)""",
    """CREATE TABLE IF NOT EXISTS pipelines (
    id VARCHAR NOT NULL,
    title VARCHAR NOT NULL,
    description TEXT NOT NULL,
    project_id VARCHAR NOT NULL,
    template_version_id VARCHAR NOT NULL,
    requesting_team_id VARCHAR NOT NULL,
    created_by VARCHAR NOT NULL,
    role_bindings JSON NOT NULL,
    status VARCHAR NOT NULL,
    version INTEGER NOT NULL,
    generation INTEGER NOT NULL,
    blocked_reason TEXT,
    priority VARCHAR NOT NULL,
    due_at VARCHAR,
    created_at VARCHAR NOT NULL,
    updated_at VARCHAR NOT NULL,
    PRIMARY KEY (id),
    FOREIGN KEY(project_id) REFERENCES projects (id),
    FOREIGN KEY(template_version_id) REFERENCES workflow_versions (id),
    FOREIGN KEY(requesting_team_id) REFERENCES teams (id),
    FOREIGN KEY(created_by) REFERENCES users (id)
)""",
    """CREATE TABLE IF NOT EXISTS pipeline_steps (
    id VARCHAR NOT NULL,
    pipeline_id VARCHAR NOT NULL,
    step_key VARCHAR NOT NULL,
    position INTEGER NOT NULL,
    definition JSON NOT NULL,
    target_team_id VARCHAR NOT NULL,
    reviewer_id VARCHAR NOT NULL,
    requested_assignee_id VARCHAR,
    capability_releases JSON,
    current_attempt_id VARCHAR,
    PRIMARY KEY (id),
    UNIQUE (pipeline_id, step_key),
    UNIQUE (pipeline_id, position),
    FOREIGN KEY(pipeline_id) REFERENCES pipelines (id),
    FOREIGN KEY(target_team_id) REFERENCES teams (id),
    FOREIGN KEY(reviewer_id) REFERENCES users (id),
    FOREIGN KEY(requested_assignee_id) REFERENCES users (id)
)""",
    """CREATE TABLE IF NOT EXISTS pipeline_attempts (
    id VARCHAR NOT NULL,
    step_id VARCHAR NOT NULL,
    ordinal INTEGER NOT NULL,
    work_item_id VARCHAR NOT NULL,
    input_snapshot JSON NOT NULL,
    created_at VARCHAR NOT NULL,
    ended_at VARCHAR,
    PRIMARY KEY (id),
    UNIQUE (step_id, ordinal),
    FOREIGN KEY(step_id) REFERENCES pipeline_steps (id),
    FOREIGN KEY(work_item_id) REFERENCES work_items (id)
)""",
    "CREATE INDEX IF NOT EXISTS ix_pipeline_steps_pipeline ON pipeline_steps (pipeline_id, position)",
    "CREATE INDEX IF NOT EXISTS ix_pipeline_attempts_item ON pipeline_attempts (work_item_id)",
    "ALTER TABLE deliveries ADD COLUMN pipeline_attempt_id VARCHAR",
    "ALTER TABLE runs ADD COLUMN pipeline_attempt_id VARCHAR",
    "ALTER TABLE artifacts ADD COLUMN sha256 VARCHAR",
)


def migrate_1_to_2(connection):
    for statement in V2_STATEMENTS:
        connection.exec_driver_sql(statement)


def migrate_2_to_3(connection):
    connection.exec_driver_sql("ALTER TABLE projects ADD COLUMN scope VARCHAR NOT NULL DEFAULT 'flexible'")
    connection.exec_driver_sql("ALTER TABLE work_items ADD COLUMN requested_assignee_id VARCHAR REFERENCES users(id)")
    connection.exec_driver_sql("ALTER TABLE work_items ADD COLUMN input_artifacts JSON NOT NULL DEFAULT '[]'")

