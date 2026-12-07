from __future__ import annotations

import hashlib
import json
import secrets
from pathlib import PurePosixPath
from urllib.parse import urlparse

from sqlalchemy import func, select

from . import db as m
from .capability_catalog import CapabilityCatalog
from .ledger_queries import LedgerQueries
from .run_service import ACTIVE_RUNS, RUN_STATES, TERMINAL_RUNS, RunService
from .service_support import (
    DomainError, assigned, change_item, check_version, now, require, require_assigned,
    require_open_dependencies, requester, row, rows, uid,
)
from .workflow_service import Workflows


def token_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def public_user(value):
    return {key: value[key] for key in ("id", "name", "team_id", "role")}


class Hub:
    """Public service entry point and transaction boundary for business commands."""

    def __init__(self, database: m.Database, demo=False):
        self.db, self.demo = database, demo
        self.workflows = Workflows(self)
        self.ledger = LedgerQueries(database, self.workflows)
        self.catalog = CapabilityCatalog(database, self.mutate, self.emit)
        self.runs = RunService(database, self.workflows, self.catalog, self.mutate, self.emit)

    def actor(self, token):
        require(bool(token), "UNAUTHORIZED", "请先登录工作空间。", 401)
        with self.db.read() as connection:
            found = connection.execute(select(m.users).where(
                m.users.c.token_hash == token_hash(token), m.users.c.active.is_(True)
            )).mappings().first()
        require(found is not None, "UNAUTHORIZED", "连接令牌无效或已停用。", 401)
        return public_user(dict(found))

    def bootstrap(self, actor):
        with self.db.read() as connection:
            return {
                "me": actor, "teams": rows(connection, select(m.teams)),
                "users": [public_user(x) for x in rows(connection, select(m.users))],
                "projects": rows(connection, select(m.projects)), "demo_mode": self.demo,
            }

    def emit(self, connection, kind, entity_id, actor, payload=None):
        connection.execute(m.events.insert().values(
            type=kind, entity_id=entity_id, actor_id=actor["id"], payload=payload or {}, created_at=now()
        ))

    def mutate(self, actor, scope, payload, callback):
        operation = payload.get("operation_id")
        require(isinstance(operation, str) and 4 <= len(operation) <= 200, "OPERATION_ID_REQUIRED", "操作需要稳定的 operation_id。")
        fingerprint = hashlib.sha256(json.dumps(
            {"scope": scope, "payload": payload}, sort_keys=True, ensure_ascii=False, separators=(",", ":")
        ).encode()).hexdigest()
        with self.db.write() as connection:
            previous = connection.execute(select(m.operation_receipts).where(
                m.operation_receipts.c.actor_id == actor["id"], m.operation_receipts.c.operation_id == operation
            )).mappings().first()
            if previous:
                require(previous["fingerprint"] == fingerprint, "IDEMPOTENCY_CONFLICT", "同一个操作编号不能用于不同内容。", 409)
                return previous["response"]
            # The command, its events and the receipt share this transaction.
            result = callback(connection)
            connection.execute(m.operation_receipts.insert().values(
                actor_id=actor["id"], operation_id=operation, fingerprint=fingerprint, response=result, created_at=now()
            ))
            return result

    check_version = staticmethod(check_version)
    change_item = staticmethod(change_item)
    assigned = staticmethod(assigned)
    requester = staticmethod(requester)
    require_assigned = staticmethod(require_assigned)
    require_open_dependencies = staticmethod(require_open_dependencies)

    def validate_project_target(self, connection, project_id, requesting_team_id, target_team_id):
        project = row(connection, m.projects, project_id)
        row(connection, m.teams, target_team_id)
        require(project["scope"] != "internal" or target_team_id == requesting_team_id,
                "INVALID_TARGET", "组内协作项目只能指派给发起人的团队。", 422)

    def validate_requested_assignee(self, connection, target_team_id, assignee_id):
        if assignee_id:
            member = row(connection, m.users, assignee_id)
            require(member["active"] and member["team_id"] == target_team_id,
                    "INVALID_ASSIGNEE", "指定执行人必须是接收团队的有效成员。", 422)

    def validate_artifacts(self, connection, artifacts):
        for artifact in artifacts:
            parsed = urlparse(artifact["url"])
            if parsed.scheme == "artifact":
                require(bool(parsed.netloc) and not parsed.path and not parsed.query and not parsed.fragment,
                        "INVALID_ARTIFACT", "附件引用无效。")
                row(connection, m.artifacts, parsed.netloc)
            else:
                require(parsed.scheme in ("http", "https") and bool(parsed.netloc),
                        "INVALID_ARTIFACT", "材料需要 HTTP 链接或已上传附件，本机路径不可共享。")

    def list_items(self, actor, *, q="", status="", team_id="", view="all", limit=50, offset=0,
                   include_summary=False, include_pending_assignee=False):
        return self.ledger.list_items(actor, q=q, status=status, team_id=team_id, view=view, limit=limit, offset=offset,
                                      include_summary=include_summary, include_pending_assignee=include_pending_assignee)

    def allowed_actions(self, actor, item):
        return self.ledger.allowed_actions(actor, item)

    def detail(self, actor, identifier):
        return self.ledger.detail(actor, identifier)

    def create_item(self, actor, payload):
        def create(connection):
            self.validate_project_target(connection, payload["project_id"], actor["team_id"], payload["target_team_id"])
            return self.create_item_in_tx(connection, actor, payload)
        return self.mutate(actor, "work-items/create", payload, create)

    def create_item_in_tx(self, connection, requester, payload, event_actor=None):
        row(connection, m.projects, payload["project_id"])
        row(connection, m.teams, payload["target_team_id"])
        self.validate_requested_assignee(connection, payload["target_team_id"], payload.get("assignee_id"))
        self.validate_artifacts(connection, payload.get("input_artifacts", []))
        reviewer = payload.get("reviewer_id") or requester["id"]
        row(connection, m.users, reviewer)
        counter = connection.execute(select(func.count()).select_from(m.work_items)).scalar_one()
        value = dict(
            id=uid("wi"), number=f"TH-{1001 + counter}", title=payload["title"].strip(),
            description=payload.get("description", ""), project_id=payload["project_id"],
            requesting_team_id=requester["team_id"], requester_id=requester["id"],
            owner_team_id=requester["team_id"], pending_target_team_id=payload["target_team_id"],
            assignee_id=None, requested_assignee_id=payload.get("assignee_id"), reviewer_id=reviewer,
            status="open", priority=payload.get("priority", "normal"),
            due_at=payload.get("due_at"), acceptance_spec=payload["acceptance_spec"],
            input_artifacts=payload.get("input_artifacts", []),
            blocked_reason=None, waiting_on=None, next_action=None, version=1, spec_revision=1,
            current_delivery_id=None, assignment_generation=1, created_at=now(), updated_at=now(),
        )
        connection.execute(m.work_items.insert().values(**value))
        self.emit(connection, "work_item.created", value["id"], event_actor or requester, {"title": value["title"], "number": value["number"]})
        return value

    def command(self, actor, identifier, action, payload):
        def apply(connection):
            item = row(connection, m.work_items, identifier)
            self.check_version(item, payload)
            context = self.workflows.guard(connection, item, payload, action)
            require(item["status"] not in ("done", "cancelled"), "INVALID_STATE", "此事项已经结束。", 409)
            changes = {}
            if action in ("accept", "accept-transfer"):
                valid = item["status"] == "open" if action == "accept" else item["status"] in ("accepted", "active")
                require(valid and item["pending_target_team_id"], "INVALID_STATE", "当前没有可接收的请求。", 409)
                require(item["pending_target_team_id"] == actor["team_id"], "FORBIDDEN", "只有待接收团队可以接单。", 403)
                if action == "accept" and item["requested_assignee_id"]:
                    require(actor["id"] == item["requested_assignee_id"], "FORBIDDEN", "此请求已直接指派给其他执行人。", 403)
                    require(not payload.get("assignee_id") or payload["assignee_id"] == actor["id"],
                            "INVALID_ASSIGNEE", "直接指派的请求只能由指定执行人接收。", 422)
                owner = row(connection, m.users, payload.get("assignee_id") or actor["id"])
                require(owner["team_id"] == actor["team_id"] and owner["active"], "INVALID_ASSIGNEE", "负责人必须属于承接团队。")
                if context:
                    require(owner["id"] != item["reviewer_id"], "INDEPENDENT_REVIEW_REQUIRED", "处理人与验收人必须是不同账号。", 422)
                    require(action == "accept-transfer" or not context["requested_assignee_id"] or owner["id"] == context["requested_assignee_id"],
                            "INVALID_ASSIGNEE", "此步骤已指定处理人，请选择指定成员。", 422)
                if action == "accept-transfer":
                    active = self.runs.has_active(connection, identifier)
                    require(not active, "ACTIVE_RUN_EXISTS", "请先确认原执行已停止，再接受转交。", 409)
                changes = dict(owner_team_id=actor["team_id"], pending_target_team_id=None, requested_assignee_id=None, assignee_id=owner["id"],
                               status="accepted", assignment_generation=item["assignment_generation"] + 1)
            elif action == "decline":
                require(item["status"] == "open" and item["pending_target_team_id"] == actor["team_id"], "FORBIDDEN", "只能拒绝发给本组的待接单请求。", 403)
                require(not item["requested_assignee_id"] or item["requested_assignee_id"] == actor["id"],
                        "FORBIDDEN", "此请求已直接指派给其他执行人。", 403)
                require(bool(payload.get("reason", "").strip()), "REASON_REQUIRED", "请填写拒绝原因。")
                changes = {"pending_target_team_id": None, "requested_assignee_id": None, "next_action": payload["reason"]}
            elif action == "reassign":
                require(not context, "INVALID_STATE", "流水线步骤请在流水线中重新指派。", 409)
                require(self.requester(actor, item), "FORBIDDEN", "只有请求方可以重新指派。", 403)
                require(item["status"] == "open" and not item["pending_target_team_id"],
                        "INVALID_STATE", "只能重新指派已退回的请求。", 409)
                self.validate_project_target(connection, item["project_id"], item["requesting_team_id"], payload["target_team_id"])
                self.validate_requested_assignee(connection, payload["target_team_id"], payload.get("assignee_id"))
                changes = {"pending_target_team_id": payload["target_team_id"],
                           "requested_assignee_id": payload.get("assignee_id"), "next_action": None,
                           "assignment_generation": item["assignment_generation"] + 1}
            elif action == "start":
                self.require_assigned(actor, item)
                require(item["status"] == "accepted", "INVALID_STATE", "只能开始已接单事项。", 409)
                self.require_open_dependencies(connection, item)
                changes = {"status": "active"}
            elif action == "cancel":
                require(self.requester(actor, item) or self.assigned(actor, item), "FORBIDDEN", "只有请求方或负责人可以取消。", 403)
                require(bool(payload.get("reason", "").strip()), "REASON_REQUIRED", "请填写取消原因。")
                changes = {"status": "cancelled", "pending_target_team_id": None, "requested_assignee_id": None, "next_action": payload["reason"]}
                self.runs.cancel_active(connection, identifier, actor)
            elif action == "transfer-requests":
                self.require_assigned(actor, item)
                require(item["status"] in ("accepted", "active"), "INVALID_STATE", "待验收事项请先处理验收。", 409)
                target = row(connection, m.teams, payload["target_team_id"])
                self.validate_project_target(connection, item["project_id"], item["requesting_team_id"], target["id"])
                require(target["id"] != item["owner_team_id"], "INVALID_TARGET", "请选择其他承接组。")
                require(bool(payload.get("reason", "").strip()), "REASON_REQUIRED", "请填写转交原因。")
                changes = {"pending_target_team_id": target["id"], "next_action": payload["reason"]}
            elif action == "progress":
                require(actor["team_id"] == item["owner_team_id"] or self.requester(actor, item), "FORBIDDEN", "当前成员不能更新此事项进展。", 403)
                require(bool(payload.get("summary", "").strip()), "SUMMARY_REQUIRED", "请填写进展摘要。")
                connection.execute(m.progress.insert().values(
                    id=uid("pr"), work_item_id=identifier, summary=payload["summary"],
                    blocked_reason=payload.get("blocked_reason"), waiting_on=payload.get("waiting_on"),
                    next_action=payload.get("next_action"), author_id=actor["id"], created_at=now()
                ))
                changes = {key: payload[key] or None for key in ("blocked_reason", "waiting_on", "next_action") if key in payload}
            elif action == "spec":
                require(self.requester(actor, item), "FORBIDDEN", "交付范围由请求方调整。", 403)
                require(bool(payload.get("acceptance_spec")), "ACCEPTANCE_REQUIRED", "至少需要一条验收条件。")
                require(bool(payload.get("reason", "").strip()), "REASON_REQUIRED", "请说明变更原因。")
                changes = {"acceptance_spec": payload["acceptance_spec"], "spec_revision": item["spec_revision"] + 1, "current_delivery_id": None}
                if "description" in payload:
                    changes["description"] = payload["description"]
                if item["status"] == "review":
                    changes["status"] = "active"
            elif action == "dependencies":
                require(self.requester(actor, item) or self.assigned(actor, item), "FORBIDDEN", "只有请求方或负责人可以维护依赖。", 403)
                require(item["status"] in ("open", "accepted"), "INVALID_STATE", "开工后不追加阻塞依赖，请通过新协作事项约定。", 409)
                target = payload["depends_on_id"]
                row(connection, m.work_items, target)
                require(target != identifier, "DEPENDENCY_CYCLE", "事项不能依赖自己。", 409)
                graph = {}
                for dep in rows(connection, select(m.dependencies)):
                    graph.setdefault(dep["work_item_id"], []).append(dep["depends_on_id"])
                frontier, visited = [target], set()
                while frontier:
                    current = frontier.pop()
                    require(current != identifier, "DEPENDENCY_CYCLE", "依赖关系会形成循环。", 409)
                    if current not in visited:
                        visited.add(current)
                        frontier.extend(graph.get(current, []))
                existing = connection.execute(select(m.dependencies).where(
                    m.dependencies.c.work_item_id == identifier, m.dependencies.c.depends_on_id == target)).first()
                if not existing:
                    connection.execute(m.dependencies.insert().values(work_item_id=identifier, depends_on_id=target))
            else:
                raise DomainError("UNKNOWN_ACTION", "不支持的事项操作。", 404)
            updated = self.change_item(connection, item, **changes)
            self.emit(connection, f"work_item.{action.replace('-', '_')}", identifier, actor,
                      {"version": updated["version"], "summary": payload.get("summary") or payload.get("reason") or ""})
            if context:
                if action == "spec":
                    self.workflows.new_attempt(connection, context, actor, payload["reason"])
                else:
                    connection.execute(m.pipelines.update().where(m.pipelines.c.id == context["pipeline_id"]).values(
                        version=m.pipelines.c.version + 1, updated_at=now()))
            return updated
        return self.mutate(actor, f"work-items/{identifier}/{action}", payload, apply)

    def submit(self, actor, identifier, payload):
        def apply(connection):
            item = row(connection, m.work_items, identifier)
            self.require_assigned(actor, item)
            self.check_version(item, payload)
            context = self.workflows.guard(connection, item, payload, "deliveries")
            require(item["status"] in ("active", "review"), "INVALID_STATE", "开始处理后才能提交交付。", 409)
            require(payload["spec_revision"] == item["spec_revision"], "SPEC_REVISION_CONFLICT", "验收条件已更新，请按当前范围重新提交。", 409)
            require(bool(payload["artifacts"]), "ARTIFACT_REQUIRED", "请至少附上一份双方可读的交付材料。")
            if context:
                supplied = {artifact.get("kind", "document") for artifact in payload["artifacts"]}
                missing = [kind for kind in context["required_artifact_kinds"] if kind not in supplied]
                require(not missing, "REQUIRED_ARTIFACT_MISSING", "缺少步骤要求的材料类型。", 422, {"missing": missing})
            self.validate_artifacts(connection, payload["artifacts"])
            for run_id in payload.get("run_ids", []):
                linked_run = row(connection, m.runs, run_id)
                require(linked_run["work_item_id"] == identifier, "INVALID_RUN", "执行记录不属于此事项。")
                if context:
                    require(linked_run["pipeline_attempt_id"] == context["attempt_id"], "STALE_PIPELINE_ATTEMPT", "执行记录不属于当前流程轮次。", 409)
            active = self.runs.has_active(connection, identifier)
            require(not active, "RUN_NOT_FINISHED", "请先确认关联执行的结果或停止状态，再提交交付。", 409)
            sequence = connection.execute(select(func.count()).select_from(m.deliveries).where(m.deliveries.c.work_item_id == identifier)).scalar_one() + 1
            value = dict(
                id=uid("del"), work_item_id=identifier, sequence=sequence,
                spec_revision=item["spec_revision"], summary=payload["summary"],
                artifacts=payload["artifacts"], run_ids=payload.get("run_ids", []), submitted_by=actor["id"], created_at=now(),
                pipeline_attempt_id=context["attempt_id"] if context else None,
            )
            connection.execute(m.deliveries.insert().values(**value))
            self.change_item(connection, item, status="review", current_delivery_id=value["id"],
                             blocked_reason=None, waiting_on=None, next_action="等待请求方验收")
            self.emit(connection, "delivery.submitted", value["id"], actor, {"work_item_id": identifier, "sequence": sequence, "summary": value["summary"]})
            if context:
                connection.execute(m.pipelines.update().where(m.pipelines.c.id == context["pipeline_id"]).values(
                    version=m.pipelines.c.version + 1, updated_at=now()))
            return value
        return self.mutate(actor, f"work-items/{identifier}/deliveries", payload, apply)

    def review(self, actor, delivery_id, payload):
        def apply(connection):
            delivery = row(connection, m.deliveries, delivery_id)
            item = row(connection, m.work_items, delivery["work_item_id"])
            require(actor["id"] == item["reviewer_id"], "FORBIDDEN", "只有此事项指定的验收人可以验收。", 403)
            self.check_version(item, payload)
            context = self.workflows.guard(connection, item, payload, "review")
            if context:
                require(item["assignee_id"] != actor["id"], "INDEPENDENT_REVIEW_REQUIRED", "验收人与处理人必须是不同账号。", 422)
                require(delivery["pipeline_attempt_id"] == context["attempt_id"], "STALE_PIPELINE_ATTEMPT", "交付不属于当前流程轮次。", 409)
            require(item["status"] == "review" and item["current_delivery_id"] == delivery_id,
                    "STALE_DELIVERY", "此交付已经不是当前待验收版本。", 409)
            require(delivery["spec_revision"] == item["spec_revision"], "SPEC_REVISION_CONFLICT", "此交付不对应当前验收条件。", 409)
            decision = payload["decision"]
            require(decision in ("approve", "request_changes"), "INVALID_DECISION", "无效的验收决定。")
            if decision == "request_changes":
                require(bool(payload.get("reason", "").strip()), "REASON_REQUIRED", "请说明需要补充或修改的内容。")
            value = dict(id=uid("rev"), delivery_id=delivery_id, decision=decision, reason=payload.get("reason", ""),
                         reviewer_id=actor["id"], created_at=now())
            connection.execute(m.reviews.insert().values(**value))
            result = self.change_item(connection, item, status="done" if decision == "approve" else "active",
                                      next_action=None if decision == "approve" else payload["reason"])
            self.emit(connection, f"delivery.{decision}", delivery_id, actor,
                      {"work_item_id": item["id"], "reason": value["reason"], "sequence": delivery["sequence"]})
            if context:
                if decision == "request_changes":
                    self.workflows.new_attempt(connection, context, actor, value["reason"], review=value)
                else:
                    connection.execute(m.pipelines.update().where(m.pipelines.c.id == context["pipeline_id"]).values(
                        version=m.pipelines.c.version + 1, updated_at=now()))
                    self.workflows.activate_next(connection, row(connection, m.pipelines, context["pipeline_id"]), actor)
            return result
        return self.mutate(actor, f"deliveries/{delivery_id}/reviews", payload, apply)

    def bind(self, actor, identifier, payload):
        def apply(connection):
            item = row(connection, m.work_items, identifier)
            context = self.workflows.context(connection, item["id"])
            pending_pipeline_team = bool(context and item["pending_target_team_id"] == actor["team_id"])
            require(self.assigned(actor, item) or self.requester(actor, item) or pending_pipeline_team,
                    "FORBIDDEN", "只有负责人、请求方或待接收团队可以关联本地工作。", 403)
            self.workflows.guard(connection, item, payload, "bindings")
            found = connection.execute(select(m.bindings).where(
                m.bindings.c.work_item_id == identifier, m.bindings.c.user_id == actor["id"],
                m.bindings.c.client_instance_id == payload["client_instance_id"], m.bindings.c.harness == payload["harness"]
            )).mappings().first()
            values = {key: payload[key] for key in ("client_instance_id", "harness", "workspace_ref", "local_todo_id", "session_id") if key in payload}
            values["updated_at"] = now()
            if found:
                connection.execute(m.bindings.update().where(m.bindings.c.id == found["id"]).values(**values))
                identifier_binding = found["id"]
            else:
                identifier_binding = uid("binding")
                connection.execute(m.bindings.insert().values(
                    id=identifier_binding, work_item_id=identifier, user_id=actor["id"], created_at=now(), **values
                ))
            self.emit(connection, "binding.linked", identifier_binding, actor, {"work_item_id": identifier})
            return row(connection, m.bindings, identifier_binding)
        return self.mutate(actor, f"work-items/{identifier}/bindings", payload, apply)

    def create_run(self, actor, identifier, payload):
        return self.runs.create_run(actor, identifier, payload)

    def get_run(self, identifier):
        return self.runs.get_run(identifier)

    def run_event(self, actor, identifier, payload):
        return self.runs.run_event(actor, identifier, payload)

    def cancel_run(self, actor, identifier, payload):
        return self.runs.cancel_run(actor, identifier, payload)

    def mark_stale_runs(self, stale_seconds=120):
        return self.runs.mark_stale_runs(stale_seconds)

    def event_feed(self, after=0, limit=100):
        return self.ledger.event_feed(after, limit)

    def list_capabilities(self, q="", kind=""):
        return self.catalog.list_capabilities(q, kind)

    def capability(self, identifier, *, summary=False):
        return self.catalog.capability(identifier, summary=summary)

    def release(self, identifier, version):
        return self.catalog.release(identifier, version)

    def create_capability(self, actor, payload):
        return self.catalog.create_capability(actor, payload)

    def publish_release(self, actor, identifier, payload):
        return self.catalog.publish_release(actor, identifier, payload)

    def toolset(self, team_id):
        return self.catalog.toolset(team_id)

    def set_toolset(self, actor, team_id, payload):
        return self.catalog.set_toolset(actor, team_id, payload)

    def resolve_releases(self, connection, choices):
        return self.catalog.resolve_releases(connection, choices)

    def create_team(self, actor, payload):
        def apply(connection):
            require(actor["role"] == "admin", "FORBIDDEN", "只有管理员可以创建团队。", 403)
            value = {"id": uid("team"), "name": payload["name"]}
            connection.execute(m.teams.insert().values(**value))
            self.emit(connection, "team.created", value["id"], actor, {"name": value["name"]})
            return value
        return self.mutate(actor, "teams/create", payload, apply)

    def create_project(self, actor, payload):
        def apply(connection):
            require(actor["role"] == "admin", "FORBIDDEN", "只有管理员可以配置协作项目。", 403)
            value = {"id": uid("proj"), "name": payload["name"],
                     "description": payload.get("description", ""), "scope": payload.get("scope", "flexible")}
            connection.execute(m.projects.insert().values(**value))
            self.emit(connection, "project.created", value["id"], actor, {"name": value["name"], "scope": value["scope"]})
            return value
        return self.mutate(actor, "projects/create", payload, apply)

    def update_project(self, actor, identifier, payload):
        def apply(connection):
            require(actor["role"] == "admin", "FORBIDDEN", "只有管理员可以配置协作项目。", 403)
            row(connection, m.projects, identifier)
            changes = {key: payload[key] for key in ("name", "description", "scope") if key in payload}
            connection.execute(m.projects.update().where(m.projects.c.id == identifier).values(**changes))
            self.emit(connection, "project.updated", identifier, actor, changes)
            return row(connection, m.projects, identifier)
        return self.mutate(actor, f"projects/{identifier}/update", payload, apply)

    def create_user(self, actor, payload):
        def apply(connection):
            require(actor["role"] == "admin", "FORBIDDEN", "只有管理员可以添加成员。", 403)
            row(connection, m.teams, payload["team_id"])
            token = secrets.token_urlsafe(36)
            value = dict(id=uid("user"), name=payload["name"], team_id=payload["team_id"], role=payload.get("role", "member"), active=True, token_hash=token_hash(token))
            connection.execute(m.users.insert().values(**value))
            self.emit(connection, "member.created", value["id"], actor, {"name": value["name"], "team_id": value["team_id"]})
            return {"user": public_user(value), "token": token}
        return self.mutate(actor, "users/create", payload, apply)
