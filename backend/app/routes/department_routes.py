from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session
from typing import Optional
from pydantic import BaseModel
from sqlalchemy import func

from app.database.db import SessionLocal
from app.models.department import Department
from app.models.user import User
from app.routes.auth_routes import require_admin, get_current_user
from app.services.resource_lock_service import lock_workspace_resource

router = APIRouter(tags=["Departments"])


def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


class DepartmentIn(BaseModel):
    name: str
    code: str
    short_name: Optional[str] = None
    hod_name: Optional[str] = None
    hod_email: Optional[str] = None


class DepartmentStatusUpdate(BaseModel):
    is_active: bool


def _out(d: Department):
    return {
        "id": d.id, "name": d.name, "code": d.code, "short_name": d.short_name,
        "hod_name": d.hod_name, "hod_email": d.hod_email, "is_active": d.is_active,
    }


@router.get("/departments")
def list_departments(include_inactive: bool = False, db: Session = Depends(get_db), _u: User = Depends(get_current_user)):
    q = db.query(Department).filter(Department.workspace_id == _u.workspace_id)
    if not (_u.role == "admin" and include_inactive):
        q = q.filter(Department.is_active.is_(True))
    if _u.role != "admin":
        if _u.department_id is None:
            return []
        q = q.filter(Department.id == _u.department_id)
    return [_out(d) for d in q.order_by(Department.code).all()]


@router.post("/departments")
def create_department(data: DepartmentIn, db: Session = Depends(get_db), _a: User = Depends(require_admin)):
    code = data.code.strip().upper()
    if not data.name.strip() or not code:
        raise HTTPException(400, "Name and code are required")
    lock_workspace_resource(db, 741926, _a.workspace_id)
    if db.query(Department).filter(
        Department.workspace_id == _a.workspace_id,
        func.lower(func.trim(Department.code)) == code.casefold(),
    ).first():
        raise HTTPException(409, f"Department code '{code}' already exists")
    d = Department(
        workspace_id=_a.workspace_id,
        name=data.name.strip(), code=code,
        short_name=(data.short_name or "").strip() or None,
        hod_name=(data.hod_name or "").strip() or None,
        hod_email=(data.hod_email or "").strip().lower() or None,
    )
    db.add(d)
    db.commit()
    db.refresh(d)
    return _out(d)


@router.put("/departments/{dept_id}")
def update_department(dept_id: int, data: DepartmentIn, db: Session = Depends(get_db), _a: User = Depends(require_admin)):
    d = db.query(Department).filter(
        Department.id == dept_id, Department.workspace_id == _a.workspace_id,
    ).first()
    if not d:
        raise HTTPException(404, "Department not found")
    code = data.code.strip().upper()
    name = data.name.strip()
    if not name or not code:
        raise HTTPException(400, "Name and code are required")
    lock_workspace_resource(db, 741926, _a.workspace_id)
    clash = db.query(Department).filter(
        Department.workspace_id == _a.workspace_id,
        func.lower(func.trim(Department.code)) == code.casefold(), Department.id != dept_id,
    ).first()
    if clash:
        raise HTTPException(409, f"Department code '{code}' already exists")
    d.name = name
    d.code = code
    d.short_name = (data.short_name or "").strip() or None
    d.hod_name = (data.hod_name or "").strip() or None
    d.hod_email = (data.hod_email or "").strip().lower() or None
    db.commit()
    db.refresh(d)
    return _out(d)


@router.delete("/departments/{dept_id}")
def delete_department(dept_id: int, db: Session = Depends(get_db), _a: User = Depends(require_admin)):
    d = db.query(Department).filter(
        Department.id == dept_id, Department.workspace_id == _a.workspace_id,
    ).first()
    if not d:
        raise HTTPException(404, "Department not found")
    d.is_active = False   # soft delete, so sections and faculty keep their link
    db.commit()
    return {"message": "Department deactivated"}


@router.patch("/departments/{dept_id}/status")
def set_department_status(
    dept_id: int,
    data: DepartmentStatusUpdate,
    db: Session = Depends(get_db),
    _a: User = Depends(require_admin),
):
    department = db.query(Department).filter(
        Department.id == dept_id,
        Department.workspace_id == _a.workspace_id,
    ).first()
    if not department:
        raise HTTPException(404, "Department not found")
    department.is_active = data.is_active
    db.commit()
    db.refresh(department)
    return _out(department)
