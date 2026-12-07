from sqlalchemy import and_, case, func, or_, select

from . import db as m
from .service_support import assigned, requester, row, rows


class LedgerQueries:
    def __init__(self, database, workflows):
        self.db = database
        self.workflows = workflows

    def list_items(self, actor, *, q="", status="", team_id="", view="all", limit=50, offset=0,
                   include_summary=False, include_pending_assignee=False):
        conditions = []
        steps, attempts = m.pipeline_steps, m.pipeline_attempts
        # A preselected step assignee is visible in the ledger. Command permissions
        # still use the separate work-item and pipeline assignment rules.
        step_assignee = select(steps.c.requested_assignee_id).select_from(
            attempts.join(steps, and_(steps.c.current_attempt_id == attempts.c.id, steps.c.id == attempts.c.step_id))
            .join(m.pipelines, m.pipelines.c.id == steps.c.pipeline_id)
        ).where(
            attempts.c.work_item_id == m.work_items.c.id,
            steps.c.target_team_id == m.work_items.c.pending_target_team_id,
            m.pipelines.c.status.in_(("active", "paused")),
        ).correlate(m.work_items).scalar_subquery()
        pending_assignee = case((
            and_(m.work_items.c.status == "open", m.work_items.c.pending_target_team_id.is_not(None)),
            func.coalesce(m.work_items.c.requested_assignee_id, step_assignee),
        ))
        my_assignment = or_(m.work_items.c.assignee_id == actor["id"],
                            and_(pending_assignee == actor["id"],
                                 m.work_items.c.pending_target_team_id == actor["team_id"]))
        if q:
            conditions.append(or_(m.work_items.c.title.contains(q, autoescape=True), m.work_items.c.number.contains(q, autoescape=True)))
        if status:
            conditions.append(m.work_items.c.status == status)
        if team_id:
            conditions.append(or_(m.work_items.c.owner_team_id == team_id, m.work_items.c.pending_target_team_id == team_id))
        if view == "mine":
            conditions.append(my_assignment)
        elif view == "personal":
            conditions.append(or_(
                my_assignment,
                and_(m.work_items.c.reviewer_id == actor["id"], m.work_items.c.status == "review"),
            ))
        elif view == "requested":
            conditions.append(m.work_items.c.requester_id == actor["id"])
        elif view == "review":
            conditions.extend([m.work_items.c.reviewer_id == actor["id"], m.work_items.c.status == "review"])
        elif view == "inbox":
            conditions.append(m.work_items.c.pending_target_team_id == actor["team_id"])
        elif view in ("inbox_pending", "inbox_new", "inbox_transfer"):
            conditions.append(m.work_items.c.pending_target_team_id == actor["team_id"])
            statuses = {"inbox_pending": ("open", "accepted", "active"),
                        "inbox_new": ("open",), "inbox_transfer": ("accepted", "active")}
            conditions.append(m.work_items.c.status.in_(statuses[view]))
        with self.db.read() as connection:
            if include_summary:
                # Keep the page and its aggregate counts on the same SQLite snapshot.
                connection.exec_driver_sql("BEGIN")
            statement = select(m.work_items).where(*conditions).order_by(m.work_items.c.updated_at.desc(), m.work_items.c.number.desc())
            if include_pending_assignee:
                statement = statement.add_columns(pending_assignee.label("pending_assignee_id"))
            result = {"items": rows(connection, statement.limit(limit).offset(offset)), "limit": limit, "offset": offset}
            if include_summary:
                def count_if(condition):
                    return func.coalesce(func.sum(case((condition, 1), else_=0)), 0)

                counts = connection.execute(select(
                    func.count().label("total"),
                    count_if(my_assignment).label("mine"),
                    count_if(and_(m.work_items.c.reviewer_id == actor["id"], m.work_items.c.status == "review")).label("my_review"),
                    count_if(and_(m.work_items.c.pending_target_team_id == actor["team_id"],
                                  m.work_items.c.status == "open")).label("new_requests"),
                    count_if(and_(m.work_items.c.pending_target_team_id == actor["team_id"],
                                  m.work_items.c.status.in_(("accepted", "active")))).label("transfers"),
                    count_if(m.work_items.c.status == "active").label("active"),
                    count_if(m.work_items.c.status == "review").label("review"),
                    count_if(m.work_items.c.status == "done").label("done"),
                    count_if(m.work_items.c.priority == "urgent").label("urgent"),
                    count_if(and_(m.work_items.c.blocked_reason.is_not(None), m.work_items.c.blocked_reason != "",
                                  m.work_items.c.status.not_in(("done", "cancelled")))).label("blocked"),
                ).select_from(m.work_items).where(*conditions)).mappings().one()
                result["total"] = counts["total"]
                result["summary"] = {key: value for key, value in counts.items() if key != "total"}
            else:
                result["total"] = connection.execute(select(func.count()).select_from(m.work_items).where(*conditions)).scalar_one()
            return result

    def allowed_actions(self, actor, item):
        actions = []
        if (item["status"] == "open" and item["pending_target_team_id"] == actor["team_id"]
                and (not item["requested_assignee_id"] or item["requested_assignee_id"] == actor["id"])):
            actions.extend(["accept", "decline"])
        if item["status"] in ("accepted", "active") and item["pending_target_team_id"] == actor["team_id"]:
            actions.append("accept-transfer")
        if assigned(actor, item):
            if item["status"] == "accepted":
                actions.append("start")
            if item["status"] in ("active", "review"):
                actions.extend(["submit", "deliveries"])
            if item["status"] in ("accepted", "active"):
                actions.append("transfer-requests")
                if not item["pending_target_team_id"]:
                    actions.extend(["run", "runs"])
        if actor["team_id"] == item["owner_team_id"] or requester(actor, item):
            if item["status"] not in ("done", "cancelled"):
                actions.append("progress")
        if actor["id"] == item["reviewer_id"] and item["status"] == "review":
            actions.extend(["approve", "request_changes", "reviews"])
        if requester(actor, item) or assigned(actor, item):
            actions.extend(["bind", "bindings"])
            if item["status"] not in ("done", "cancelled"):
                actions.append("cancel")
            if item["status"] in ("open", "accepted"):
                actions.append("dependencies")
        if requester(actor, item) and item["status"] not in ("done", "cancelled"):
            actions.append("spec")
            if item["status"] == "open" and not item["pending_target_team_id"]:
                actions.append("reassign")
        return actions

    def detail(self, actor, identifier):
        with self.db.read() as connection:
            item = row(connection, m.work_items, identifier)
            deliveries = rows(connection, select(m.deliveries).where(m.deliveries.c.work_item_id == identifier).order_by(m.deliveries.c.sequence.desc()))
            context = self.workflows.context(connection, identifier)
            actions = self.allowed_actions(actor, item)
            if row(connection, m.projects, item["project_id"])["scope"] == "internal":
                actions = [action for action in actions if action != "transfer-requests"]
            if context:
                actions = [action for action in actions if action not in ("cancel", "dependencies", "reassign")]
                if context["pipeline_status"] == "paused":
                    actions = [action for action in actions if action not in ("start", "run", "runs")]
                if not context["current"] or context["pipeline_status"] not in ("active", "paused"):
                    actions = []
            return {
                "item": item, "allowed_actions": actions, "pipeline_context": context,
                "progress": rows(connection, select(m.progress).where(m.progress.c.work_item_id == identifier).order_by(m.progress.c.created_at.desc())),
                "deliveries": deliveries,
                "reviews": rows(connection, select(m.reviews).join(m.deliveries).where(m.deliveries.c.work_item_id == identifier).order_by(m.reviews.c.created_at.desc())),
                "runs": rows(connection, select(m.runs).where(m.runs.c.work_item_id == identifier).order_by(m.runs.c.created_at.desc())),
                "bindings": rows(connection, select(m.bindings).where(m.bindings.c.work_item_id == identifier, m.bindings.c.user_id == actor["id"])),
                "events": rows(connection, select(m.events).where(or_(
                    m.events.c.entity_id == identifier, m.events.c.payload["work_item_id"].as_string() == identifier
                )).order_by(m.events.c.id.desc()).limit(100)),
                "dependencies": rows(connection, select(m.work_items).join(m.dependencies, m.dependencies.c.depends_on_id == m.work_items.c.id).where(m.dependencies.c.work_item_id == identifier)),
            }

    def event_feed(self, after=0, limit=100):
        with self.db.read() as connection:
            found = rows(connection, select(m.events).where(m.events.c.id > after).order_by(m.events.c.id).limit(limit + 1))
            selected = found[:limit]
            return {"events": selected, "next_cursor": selected[-1]["id"] if selected else after, "has_more": len(found) > limit}
