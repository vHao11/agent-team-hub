import re

from sqlalchemy import and_, or_, select

from . import db as m
from .capability_packages import PackageError, validate_release
from .service_support import DomainError, now, require, row, rows, uid


class CapabilityCatalog:
    def __init__(self, database, mutate, emit):
        self.db = database
        self.mutate = mutate
        self.emit = emit

    def list_capabilities(self, q="", kind=""):
        conditions = []
        if q:
            conditions.append(or_(m.capabilities.c.name.contains(q, autoescape=True), m.capabilities.c.description.contains(q, autoescape=True)))
        if kind:
            conditions.append(m.capabilities.c.kind == kind)
        with self.db.read() as connection:
            items = rows(connection, select(m.capabilities).where(*conditions).order_by(m.capabilities.c.created_at.desc()))
            return {"items": items, "total": len(items)}

    def capability(self, identifier, *, summary=False):
        releases = m.releases
        statement = select(releases.c.id, releases.c.capability_id, releases.c.version, releases.c.created_at) if summary else select(releases)
        with self.db.read() as connection:
            connection.exec_driver_sql("BEGIN")
            value = row(connection, m.capabilities, identifier)
            value["releases"] = rows(connection, statement.where(
                releases.c.capability_id == identifier,
            ).order_by(releases.c.created_at.desc()))
            return value

    def release(self, identifier, version):
        with self.db.read() as connection:
            value = connection.execute(select(m.releases).where(
                m.releases.c.capability_id == identifier, m.releases.c.version == version)).mappings().first()
            require(value is not None, "NOT_FOUND", "找不到该能力版本。", 404)
            return dict(value)

    def create_capability(self, actor, payload):
        def create(connection):
            duplicate = connection.execute(select(m.capabilities.c.id).where(m.capabilities.c.slug == payload["slug"])).first()
            require(not duplicate, "SLUG_EXISTS", "此能力标识已存在。", 409)
            value = dict(id=uid("cap"), slug=payload["slug"], name=payload["name"], description=payload.get("description", ""),
                         kind=payload["kind"], owner_team_id=actor["team_id"], tags=payload.get("tags", []), latest_version=None, created_at=now())
            connection.execute(m.capabilities.insert().values(**value))
            self.emit(connection, "capability.created", value["id"], actor, {"name": value["name"]})
            return value
        return self.mutate(actor, "capabilities/create", payload, create)

    def publish_release(self, actor, identifier, payload):
        def create(connection):
            capability = row(connection, m.capabilities, identifier)
            require(actor["team_id"] == capability["owner_team_id"] or actor["role"] == "admin",
                    "FORBIDDEN", "只有维护团队可以发布能力版本。", 403)
            version = payload["version"]
            require(bool(re.fullmatch(r"\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?", version)), "INVALID_VERSION", "请使用语义化版本，例如 1.0.0。")
            existing = connection.execute(select(m.releases.c.id).where(m.releases.c.capability_id == identifier, m.releases.c.version == version)).first()
            require(not existing, "RELEASE_IMMUTABLE", "已发布版本不能覆盖，请发布新版本。", 409)
            files = payload.get("files", {})
            try:
                manifest = validate_release(capability["kind"], version, payload["manifest"], files)
            except PackageError as error:
                raise DomainError(error.code, error.message) from error
            value = dict(id=uid("release"), capability_id=identifier, version=version, manifest=manifest, files=files, created_at=now())
            connection.execute(m.releases.insert().values(**value))
            connection.execute(m.capabilities.update().where(m.capabilities.c.id == identifier).values(latest_version=version))
            self.emit(connection, "capability.published", identifier, actor, {"version": version, "release_id": value["id"]})
            return value
        return self.mutate(actor, f"capabilities/{identifier}/releases", payload, create)

    def toolset(self, team_id):
        with self.db.read() as connection:
            row(connection, m.teams, team_id)
            found = connection.execute(select(m.toolsets).where(m.toolsets.c.team_id == team_id)).mappings().first()
            return dict(found) if found else {"team_id": team_id, "version": 0, "items": []}

    def set_toolset(self, actor, team_id, payload):
        def apply(connection):
            row(connection, m.teams, team_id)
            require(actor["role"] == "admin" or (actor["team_id"] == team_id and actor["role"] == "lead"),
                    "FORBIDDEN", "团队推荐工具集由组长或管理员维护。", 403)
            found = connection.execute(select(m.toolsets).where(m.toolsets.c.team_id == team_id)).mappings().first()
            version = found["version"] if found else 0
            require(version == payload["expected_version"], "VERSION_CONFLICT", "团队工具集已更新，请刷新。", 409, {"current_version": version})
            self.resolve_releases(connection, payload["items"])
            identifiers = [x["capability_id"] for x in payload["items"]]
            require(len(set(identifiers)) == len(identifiers), "DUPLICATE_CAPABILITY", "同一工具集中每个能力只能选择一个版本。")
            value = {"team_id": team_id, "version": version + 1, "items": payload["items"]}
            if found:
                connection.execute(m.toolsets.update().where(m.toolsets.c.team_id == team_id).values(**value))
            else:
                connection.execute(m.toolsets.insert().values(**value))
            self.emit(connection, "toolset.updated", team_id, actor, {"version": value["version"]})
            return value
        return self.mutate(actor, f"team-toolsets/{team_id}", payload, apply)

    def resolve_releases(self, connection, choices):
        capabilities, releases = m.capabilities, m.releases
        resolved = []
        for choice in choices:
            selected = connection.execute(select(
                releases.c.id.label("release_id"), capabilities.c.id.label("capability_id"),
                releases.c.version, capabilities.c.name,
            ).select_from(capabilities.outerjoin(releases, and_(
                releases.c.capability_id == capabilities.c.id, releases.c.version == choice["version"],
            ))).where(
                capabilities.c.id == choice["capability_id"],
            )).mappings().first()
            require(selected is not None, "NOT_FOUND", f"找不到记录：{choice['capability_id']}", 404)
            require(selected["release_id"] is not None, "RELEASE_NOT_FOUND", "找不到指定能力版本。", 404)
            resolved.append(dict(selected))
        return resolved
