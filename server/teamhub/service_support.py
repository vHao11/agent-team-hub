from datetime import datetime, timezone
from uuid import uuid4

from sqlalchemy import select

from . import db as m


def now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def uid(prefix: str) -> str:
    return f"{prefix}_{uuid4().hex[:20]}"


class DomainError(Exception):
    def __init__(self, code: str, message: str, status: int = 400, details=None):
        super().__init__(message)
        self.code, self.message, self.status, self.details = code, message, status, details


def require(condition, code, message, status=400, details=None):
    if not condition:
        raise DomainError(code, message, status, details)


def row(connection, table, identifier, column="id"):
    result = connection.execute(select(table).where(table.c[column] == identifier)).mappings().first()
    if result is None:
        raise DomainError("NOT_FOUND", f"找不到记录：{identifier}", 404)
    return dict(result)


def rows(connection, statement):
    return [dict(value) for value in connection.execute(statement).mappings()]


def review_feedback(review, source_attempt_id):
    feedback = {"review_id": review["id"], "delivery_id": review["delivery_id"],
                "reviewer_id": review["reviewer_id"], "reason": review["reason"]}
    if source_attempt_id:
        feedback["source_attempt_id"] = source_attempt_id
    return feedback


def check_version(item, payload):
    require(payload.get("expected_version") == item["version"], "VERSION_CONFLICT",
            "事项已被更新，请刷新后再操作。", 409, {"current_version": item["version"]})


def change_item(connection, item, **changes):
    changes.update(version=item["version"] + 1, updated_at=now())
    result = connection.execute(m.work_items.update().where(
        m.work_items.c.id == item["id"], m.work_items.c.version == item["version"]
    ).values(**changes))
    require(result.rowcount == 1, "VERSION_CONFLICT", "事项已变化，请刷新。", 409)
    return row(connection, m.work_items, item["id"])


def assigned(actor, item):
    return item["assignee_id"] == actor["id"] and actor["team_id"] == item["owner_team_id"]


def requester(actor, item):
    return actor["id"] in (item["requester_id"], item["reviewer_id"])


def require_assigned(actor, item):
    require(assigned(actor, item), "FORBIDDEN", "此操作由当前事项负责人执行。", 403)


def require_open_dependencies(connection, item):
    prerequisites = rows(connection, select(m.work_items).join(
        m.dependencies, m.dependencies.c.depends_on_id == m.work_items.c.id
    ).where(m.dependencies.c.work_item_id == item["id"], m.work_items.c.status != "done"))
    require(not prerequisites, "DEPENDENCY_BLOCKED", "前置交付尚未验收完成。", 409,
            {"items": [{"id": x["id"], "number": x["number"], "title": x["title"]} for x in prerequisites]})
