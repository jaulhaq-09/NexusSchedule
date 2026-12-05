from sqlalchemy import text


def lock_workspace_resource(db, namespace: int, workspace_id: int) -> None:
    """Serialize ownership-sensitive writes within a workspace."""
    bind = db.get_bind()
    if bind is not None and bind.dialect.name == "postgresql":
        db.execute(
            text("SELECT pg_advisory_xact_lock(:namespace, :workspace_id)"),
            {"namespace": int(namespace), "workspace_id": int(workspace_id)},
        )
