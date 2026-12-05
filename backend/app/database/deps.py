"""
Database Dependencies
"""

from fastapi import Depends, Header, HTTPException
from sqlalchemy.orm import Session
from app.database.db import get_db
from app.models.workspace import Workspace
from app.models.user import User
from app.routes.auth_routes import get_current_user


def get_active_workspace(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
    requested_workspace_id: int | None = Header(default=None, alias="X-Workspace-ID"),
) -> Workspace:
    """
    Resolve the workspace from the authenticated account. The optional legacy
    header is accepted only when it matches that account's assigned workspace.
    """
    workspace_id = current_user.workspace_id
    if requested_workspace_id is not None and requested_workspace_id != workspace_id:
        raise HTTPException(403, "Workspace is outside your account scope")

    workspace = db.query(Workspace).filter(
        Workspace.id == workspace_id,
    ).first()

    if workspace:
        if not workspace.is_active:
            raise HTTPException(403, "Workspace is inactive")
        return workspace

    # Auto-create default workspace
    workspace = Workspace(
        id=workspace_id,
        name=f"Workspace {workspace_id}",
        description="Auto-created default workspace",
        is_active=True
    )
    db.add(workspace)
    try:
        db.commit()
        db.refresh(workspace)
        print(f"[INFO] Created workspace {workspace_id}")
    except Exception as e:
        db.rollback()
        print(f"[ERROR] Failed to create workspace: {e}")
        raise HTTPException(500, "Failed to create workspace")

    return workspace
