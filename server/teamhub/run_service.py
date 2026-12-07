from datetime import datetime, timedelta, timezone

from sqlalchemy import select

from . import db as m
from .service_support import (
    change_item, check_version, now, require, require_assigned, require_open_dependencies,
    requester, review_feedback, row, rows, uid,
)


ACTIVE_RUNS = ("queued", "starting", "running", "waiting_input", "cancel_requested", "unknown")
TERMINAL_RUNS = ("succeeded", "failed", "cancelled")
RUN_STATES = (*ACTIVE_RUNS, *TERMINAL_RUNS)


class RunService:
    def __init__(self, database, workflows, catalog, mutate, emit):
        self.db = database
        self.workflows = workflows
        self.catalog = catalog
        self.mutate = mutate
        self.emit = emit

    def has_active(self, connection, work_item_id):
        return connection.execute(select(m.runs.c.id).where(
            m.runs.c.work_item_id == work_item_id, m.runs.c.status.in_(ACTIVE_RUNS)
        )).first() is not None

    def cancel_active(self, connection, work_item_id, actor):
        active_runs = rows(connection, select(m.runs).where(
            m.runs.c.work_item_id == work_item_id, m.runs.c.status.in_(ACTIVE_RUNS)
        ))
        for run in active_runs:
            self.request_cancel(connection, run, actor)

    def request_cancel(self, connection, run, actor):
        connection.execute(m.runs.update().where(m.runs.c.id == run["id"]).values(status="cancel_requested"))
        self.emit(connection, "run.cancel_requested", run["id"], actor, {"work_item_id": run["work_item_id"]})

    def create_run(self, actor, identifier, payload):
        def apply(connection):
            item = row(connection, m.work_items, identifier)
            require_assigned(actor, item)
            check_version(item, payload)
            context = self.workflows.guard(connection, item, payload, "runs")
            require(item["status"] in ("accepted", "active"), "INVALID_STATE", "当前事项不能启动新执行。", 409)
            require(not item["pending_target_team_id"], "TRANSFER_PENDING", "存在待接收转交，请先处理交接。", 409)
            require_open_dependencies(connection, item)
            require(not self.has_active(connection, identifier), "ACTIVE_RUN_EXISTS", "已有未确认结束的执行，请先核对当前执行。", 409)
            choices = payload.get("capabilities")
            if context:
                pinned = context["capability_releases"] or []
                if choices is not None:
                    selected = self.catalog.resolve_releases(connection, choices)
                    require(selected == pinned, "CAPABILITY_VERSION_CONFLICT", "运行必须使用步骤固定的能力版本。", 409)
            elif choices is None:
                toolset = connection.execute(select(m.toolsets).where(m.toolsets.c.team_id == item["owner_team_id"])).mappings().first()
                choices = toolset["items"] if toolset else []
                pinned = self.catalog.resolve_releases(connection, choices)
            else:
                pinned = self.catalog.resolve_releases(connection, choices)
            value = dict(
                id=uid("run"), dispatch_id=uid("dispatch"), work_item_id=identifier,
                client_instance_id=payload["client_instance_id"], harness=payload["harness"], workspace_ref=payload["workspace_ref"],
                requested_by=actor["id"], status="queued", external_session_id=payload.get("external_session_id"),
                external_run_id=None, capability_releases=pinned, result_summary="", spec_revision=item["spec_revision"],
                assignment_generation=item["assignment_generation"], input_snapshot={
                    "title": item["title"], "description": item["description"], "acceptance_spec": item["acceptance_spec"],
                    "input_artifacts": item["input_artifacts"],
                    "spec_revision": item["spec_revision"], "capability_releases": pinned,
                    **({"pipeline_attempt_id": context["attempt_id"], "pipeline_generation": context["generation"],
                        "upstream_deliveries": context["input_snapshot"]["upstream_deliveries"]} if context else {}),
                }, sequence=0, created_at=now(), last_seen_at=now(),
                pipeline_attempt_id=context["attempt_id"] if context else None,
            )
            feedback = context["input_snapshot"].get("review_feedback") if context else None
            if feedback is None and item["current_delivery_id"]:
                # Ordinary items and pre-upgrade rework attempts have no frozen review field.
                review = connection.execute(select(m.reviews, m.deliveries.c.pipeline_attempt_id).join(m.deliveries).where(
                    m.reviews.c.delivery_id == item["current_delivery_id"], m.reviews.c.decision == "request_changes",
                    m.deliveries.c.spec_revision == item["spec_revision"],
                )).mappings().one_or_none()
                if review:
                    feedback = review_feedback(review, review["pipeline_attempt_id"])
            if feedback is not None:
                value["input_snapshot"]["review_feedback"] = feedback
            connection.execute(m.runs.insert().values(**value))
            if item["status"] == "accepted":
                change_item(connection, item, status="active")
            if context:
                connection.execute(m.pipelines.update().where(m.pipelines.c.id == context["pipeline_id"]).values(
                    version=m.pipelines.c.version + 1, updated_at=now()))
            self.emit(connection, "run.queued", value["id"], actor, {"work_item_id": identifier, "dispatch_id": value["dispatch_id"]})
            return value
        return self.mutate(actor, f"work-items/{identifier}/runs", payload, apply)

    def get_run(self, identifier):
        with self.db.read() as connection:
            return row(connection, m.runs, identifier)

    def run_event(self, actor, identifier, payload):
        def apply(connection):
            value = row(connection, m.runs, identifier)
            require(value["requested_by"] == actor["id"], "FORBIDDEN", "只有执行登记人可以回报运行状态。", 403)
            require(value["client_instance_id"] == payload["client_instance_id"], "INSTANCE_MISMATCH", "回报来自不同客户端实例。", 403)
            require(payload["status"] in RUN_STATES, "INVALID_STATUS", "无效运行状态。")
            if payload["sequence"] <= value["sequence"]:
                return value
            if value["status"] in TERMINAL_RUNS:
                require(payload["status"] == value["status"], "RUN_TERMINAL", "执行已经结束，不能重新进入运行状态。", 409)
                return value
            next_status = payload["status"]
            # Late heartbeat must not erase a cancellation request.
            if value["status"] == "cancel_requested" and next_status not in TERMINAL_RUNS:
                next_status = "cancel_requested"
            changes = dict(status=next_status, sequence=payload["sequence"], last_seen_at=now())
            for key in ("external_session_id", "external_run_id"):
                if key in payload:
                    changes[key] = payload[key]
            if "summary" in payload:
                changes["result_summary"] = payload["summary"]
            connection.execute(m.runs.update().where(m.runs.c.id == identifier).values(**changes))
            self.emit(connection, f"run.{next_status}", identifier, actor,
                      {"work_item_id": value["work_item_id"], "sequence": payload["sequence"], "summary": changes.get("result_summary", "")})
            # Execution reports are evidence only. Never mutate work_items here.
            return row(connection, m.runs, identifier)
        return self.mutate(actor, f"runs/{identifier}/events", payload, apply)

    def cancel_run(self, actor, identifier, payload):
        def apply(connection):
            value = row(connection, m.runs, identifier)
            item = row(connection, m.work_items, value["work_item_id"])
            require(value["requested_by"] == actor["id"] or requester(actor, item), "FORBIDDEN", "当前成员不能停止该执行。", 403)
            if value["status"] not in TERMINAL_RUNS:
                self.request_cancel(connection, value, actor)
            return row(connection, m.runs, identifier)
        return self.mutate(actor, f"runs/{identifier}/cancel", payload, apply)

    def mark_stale_runs(self, stale_seconds=120):
        cutoff = (datetime.now(timezone.utc) - timedelta(seconds=stale_seconds)).isoformat(timespec="milliseconds").replace("+00:00", "Z")
        with self.db.write() as connection:
            old = rows(connection, select(m.runs).where(m.runs.c.status.in_(("starting", "running")), m.runs.c.last_seen_at < cutoff))
            for value in old:
                connection.execute(m.runs.update().where(m.runs.c.id == value["id"]).values(status="unknown"))
                self.emit(connection, "run.unknown", value["id"], {"id": "system"}, {"work_item_id": value["work_item_id"], "reason": "heartbeat_timeout"})
        return len(old)
