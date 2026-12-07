import pytest
from sqlalchemy import func, select

from teamhub import db as m
from teamhub.bootstrap import DEMO_REGRESSION_TEMPLATE_NAME, _seed_demo_ledger, ensure_mode, seed_demo
from teamhub.service import Hub


def test_existing_demo_resumes_interrupted_template_seed(tmp_path, monkeypatch):
    database = m.Database(tmp_path)
    try:
        hub = Hub(database, demo=True)
        ensure_mode(database, True)
        _seed_demo_ledger(hub)
        lin = hub.actor("demo-lin")
        item_versions = select(m.work_items.c.id, m.work_items.c.version).order_by(m.work_items.c.id)
        with database.read() as connection:
            items_before = connection.execute(item_versions).all()
        assert not hub.workflows.list_templates()["items"]

        def interrupted(*args):
            raise RuntimeError("interrupted before publication")

        with monkeypatch.context() as patch:
            patch.setattr(hub.workflows, "publish_template", interrupted)
            with pytest.raises(RuntimeError, match="interrupted before publication"):
                seed_demo(hub)
        [draft] = hub.workflows.list_templates()["items"]
        assert draft["versions"] == []
        seed_demo(hub)
        [template] = hub.workflows.list_templates()["items"]
        [version] = template["versions"]
        assert template["id"] == draft["id"] and version["version"] == 1
        assert version["definition"]["name"] == DEMO_REGRESSION_TEMPLATE_NAME
        [step] = version["definition"]["steps"]
        [pin] = step["capabilities"]
        package = hub.catalog.release(pin["capability_id"], pin["version"])
        assert package["manifest"]["id"] == "clearing/log-summary"
        assert {"sample.jsonl", "summarize.py"} <= package["files"].keys()

        # Restarting preserves edits to the seeded template and all historical items.
        edited = hub.workflows.clone_template(lin, template["id"], {"operation_id": "operator-clone"})
        seed_demo(hub)
        assert hub.workflows.get_template(template["id"]) == edited
        with database.read() as connection:
            assert connection.execute(item_versions).all() == items_before
            assert connection.execute(select(func.count()).select_from(m.workflow_templates)).scalar_one() == 1
    finally:
        database.close()
