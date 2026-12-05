from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session
from sqlalchemy import text, inspect, func
from app.database.db import SessionLocal
from app.models.section import Section
from app.schemas.section_schema import SectionCreate
from app.models.user import User
from app.models.department import Department
from app.models.saved_timetable import SavedTimetable
from app.models.additional_class import AdditionalClass
from app.models.teaching_assignment import TeachingAssignment
from app.routes.auth_routes import require_admin, require_editor, in_scope, get_current_user
from app.services.resource_lock_service import lock_workspace_resource
from app.services.schedule_validation_service import lock_workspace_schedule

router = APIRouter()


def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def ensure_cluster_column(db: Session):
    """Add cluster column if it doesn't exist yet (safe migration)."""
    try:
        inspector = inspect(db.bind)
        columns = [col["name"] for col in inspector.get_columns("sections")]
        if "cluster" not in columns:
            db.execute(text("ALTER TABLE sections ADD COLUMN cluster INTEGER NOT NULL DEFAULT 1"))
            db.commit()
    except Exception:
        db.rollback()


def _validate_department(db: Session, department_id, workspace_id: int) -> None:
    if department_id is None:
        raise HTTPException(400, "A section must belong to a department")
    department = db.query(Department).filter(
        Department.id == department_id,
        Department.workspace_id == workspace_id,
        Department.is_active.is_(True),
    ).first()
    if not department:
        raise HTTPException(400, "Department is outside your workspace or inactive")


def _duplicate_section(db: Session, *, workspace_id, department_id, cluster, semester, name, exclude_id=None):
    q = db.query(Section).filter(
        Section.workspace_id == workspace_id,
        Section.department_id == department_id,
        Section.cluster == cluster,
        Section.semester == semester,
        func.lower(func.trim(Section.section_name)) == name.strip().casefold(),
    )
    if exclude_id is not None:
        q = q.filter(Section.id != exclude_id)
    return q.first()


@router.post("/sections")
def create_section(data: SectionCreate, db: Session = Depends(get_db), _a: User = Depends(require_editor)):
    ensure_cluster_column(db)
    department_id = _a.department_id if _a.role == "coordinator" else data.department_id
    cluster = _a.cluster if _a.role == "coordinator" else data.cluster
    _validate_department(db, department_id, _a.workspace_id)
    if not data.section_name.strip() or cluster < 1 or data.semester < 1:
        raise HTTPException(400, "Section name, positive cluster and semester are required")
    lock_workspace_resource(db, 741925, _a.workspace_id)
    if _duplicate_section(db, workspace_id=_a.workspace_id, department_id=department_id,
                          cluster=cluster, semester=data.semester, name=data.section_name):
        raise HTTPException(409, "That section already exists in this department, cluster and semester")
    section = Section(
        workspace_id = _a.workspace_id,
        section_name = data.section_name.strip(),
        semester     = data.semester,
        cluster      = cluster,
        department_id = department_id,
    )
    db.add(section)
    db.commit()
    db.refresh(section)
    return section


@router.get("/sections")
def get_sections(db: Session = Depends(get_db), _u: User = Depends(get_current_user)):
    ensure_cluster_column(db)
    q = db.query(Section).filter(Section.workspace_id == _u.workspace_id)
    if _u.role != "admin":
        if _u.department_id is None:
            return []
        q = q.filter(Section.department_id == _u.department_id)
        if _u.cluster is not None:
            q = q.filter(Section.cluster == _u.cluster)
    return q.order_by(
        Section.cluster, Section.semester, Section.section_name
    ).all()


@router.get("/sections/cluster/{cluster}/semester/{semester}")
def get_sections_by_cluster_semester(
    cluster: int, semester: int, db: Session = Depends(get_db), _u: User = Depends(get_current_user)
):
    ensure_cluster_column(db)
    q = db.query(Section).filter(
        Section.workspace_id == _u.workspace_id,
        Section.cluster == cluster, Section.semester == semester,
    )
    if _u.role != "admin":
        if _u.department_id is None:
            return []
        q = q.filter(Section.department_id == _u.department_id)
    if _u.cluster is not None and _u.cluster != cluster:
        return []
    return q.order_by(Section.section_name).all()


@router.get("/sections/{id}")
def get_section(id: int, db: Session = Depends(get_db), _u: User = Depends(get_current_user)):
    section = db.query(Section).filter(Section.id == id, Section.workspace_id == _u.workspace_id).first()
    if not section:
        raise HTTPException(status_code=404, detail="Section not found")
    if not in_scope(_u, section.department_id, section.cluster, section.workspace_id):
        raise HTTPException(status_code=404, detail="Section not found")
    return section


@router.put("/sections/{id}")
def update_section(id: int, data: SectionCreate, db: Session = Depends(get_db), _a: User = Depends(require_editor)):
    ensure_cluster_column(db)
    section = db.query(Section).filter(Section.id == id, Section.workspace_id == _a.workspace_id).first()
    if not section:
        raise HTTPException(status_code=404, detail="Section not found")
    if not in_scope(_a, section.department_id, section.cluster, section.workspace_id):
        raise HTTPException(status_code=403, detail="This section belongs to another cluster")
    lock_workspace_schedule(db, _a.workspace_id)
    lock_workspace_resource(db, 741925, _a.workspace_id)
    department_id = section.department_id
    cluster = section.cluster
    if _a.role != "coordinator":
        department_id = data.department_id if data.department_id is not None else section.department_id
        cluster = data.cluster
        _validate_department(db, department_id, _a.workspace_id)
    owner_changed = (department_id, cluster, data.semester) != (
        section.department_id, section.cluster, section.semester
    )
    if owner_changed:
        has_saved = db.query(SavedTimetable.id).filter(
            SavedTimetable.workspace_id == _a.workspace_id,
            SavedTimetable.section_id == section.id,
        ).first()
        has_assignment = db.query(TeachingAssignment.id).filter(
            TeachingAssignment.workspace_id == _a.workspace_id,
            TeachingAssignment.section_id == section.id,
        ).first()
        has_additional = any(
            str(section.id) in {str(value) for value in (row.section_ids or [])}
            for row in db.query(AdditionalClass).filter(AdditionalClass.workspace_id == _a.workspace_id).all()
        )
        if has_saved or has_assignment or has_additional:
            raise HTTPException(409, "Clear or archive this section's schedule and assignments before changing its department, cluster, or semester")
    if not data.section_name.strip() or cluster < 1 or data.semester < 1:
        raise HTTPException(400, "Section name, positive cluster and semester are required")
    if _duplicate_section(db, workspace_id=_a.workspace_id, department_id=department_id,
                          cluster=cluster, semester=data.semester, name=data.section_name, exclude_id=id):
        raise HTTPException(409, "That section already exists in this department, cluster and semester")
    section.section_name = data.section_name.strip()
    section.semester     = data.semester
    if _a.role != "coordinator":
        section.cluster = cluster
        section.department_id = department_id
    db.commit()
    db.refresh(section)
    return section


@router.delete("/sections/{id}")
def delete_section(id: int, db: Session = Depends(get_db), _a: User = Depends(require_editor)):
    section = db.query(Section).filter(Section.id == id, Section.workspace_id == _a.workspace_id).first()
    if not section:
        raise HTTPException(status_code=404, detail="Section not found")
    if not in_scope(_a, section.department_id, section.cluster, section.workspace_id):
        raise HTTPException(status_code=403, detail="This section belongs to another cluster")
    lock_workspace_schedule(db, _a.workspace_id)
    has_saved = db.query(SavedTimetable.id).filter(
        SavedTimetable.workspace_id == _a.workspace_id,
        SavedTimetable.section_id == section.id,
    ).first()
    has_assignment = db.query(TeachingAssignment.id).filter(
        TeachingAssignment.workspace_id == _a.workspace_id,
        TeachingAssignment.section_id == section.id,
    ).first()
    has_additional = any(
        str(section.id) in {str(value) for value in (row.section_ids or [])}
        for row in db.query(AdditionalClass).filter(AdditionalClass.workspace_id == _a.workspace_id).all()
    )
    if has_saved or has_assignment or has_additional:
        raise HTTPException(409, "Cannot delete a section with saved timetables, teaching assignments, or additional classes")
    db.delete(section)
    db.commit()
    return {"message": "Section deleted"}

from typing import List

@router.post("/sections/bulk")
def bulk_create_sections(data: List[SectionCreate], db: Session = Depends(get_db), _a: User = Depends(require_editor)):
    if not data:
        raise HTTPException(status_code=400, detail="No records provided")

    ensure_cluster_column(db)
    lock_workspace_resource(db, 741925, _a.workspace_id)
    created = []
    errors = []
    seen = set()

    for i, item in enumerate(data):
        try:
            department_id = _a.department_id if _a.role == "coordinator" else item.department_id
            cluster = _a.cluster if _a.role == "coordinator" else item.cluster
            _validate_department(db, department_id, _a.workspace_id)
            if not item.section_name.strip() or cluster < 1 or item.semester < 1:
                raise ValueError("Section name, positive cluster and semester are required")
            identity = (department_id, cluster, item.semester, item.section_name.strip().casefold())
            if identity in seen:
                raise ValueError("duplicate section identity in this import")
            if _duplicate_section(db, workspace_id=_a.workspace_id, department_id=department_id,
                                  cluster=cluster, semester=item.semester, name=item.section_name):
                raise ValueError("section already exists in this department, cluster and semester")
            section = Section(
                workspace_id = _a.workspace_id,
                section_name = item.section_name.strip(),
                semester     = item.semester,
                cluster      = cluster,
                department_id = department_id,
            )
            db.add(section)
            created.append(section)
            seen.add(identity)
        except Exception as e:
            errors.append(f"Row {i+1}: {str(e)}")

    db.commit()
    for section in created:
        db.refresh(section)

    return {
        "imported": len(created),
        "errors": errors,
        "total": len(data),
        "sections": created,
    }
