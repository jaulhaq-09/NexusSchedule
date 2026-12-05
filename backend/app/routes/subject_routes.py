from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session
from sqlalchemy import and_, or_, func
from app.database.db import SessionLocal
from typing import Optional
from app.models.subject import Subject
from app.models.faculty import Faculty
from app.models.section import Section
from app.schemas.subject_schema import SubjectCreate
from app.models.user import User
from app.models.department import Department
from app.routes.auth_routes import require_editor, get_current_user
from app.services.resource_lock_service import lock_workspace_resource
from app.services.resource_reference_service import subject_reference
from app.services.schedule_validation_service import lock_workspace_schedule

router = APIRouter()


def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def _check_owner(subject, user):
    """A coordinator may only change subjects belonging to their own department & cluster
    (shared/Common subjects are read-only for them)."""
    if user.role != "admin":
        if user.department_id is None or subject.department_id != user.department_id:
            raise HTTPException(status_code=403, detail="This subject belongs to another department or is shared")
        if user.cluster is not None and subject.cluster != user.cluster:
            raise HTTPException(status_code=403, detail="This subject belongs to another cluster or is department-shared")


def _check_visible(subject, user):
    if subject.workspace_id != user.workspace_id:
        raise HTTPException(status_code=404, detail="Subject not found")
    if user.role != "admin":
        if user.department_id is None or subject.department_id not in (None, user.department_id):
            raise HTTPException(status_code=404, detail="Subject not found")
        if user.cluster is not None and subject.cluster not in (None, user.cluster):
            raise HTTPException(status_code=404, detail="Subject not found")


def _validate_scope(db, department_id, cluster, user):
    if user.role != "admin":
        return user.department_id, user.cluster
    if department_id is None:
        if cluster is not None:
            raise HTTPException(400, "A cluster cannot be assigned without a department")
        return None, None
    department = db.query(Department).filter(
        Department.id == department_id,
        Department.workspace_id == user.workspace_id,
        Department.is_active.is_(True),
    ).first()
    if not department:
        raise HTTPException(400, "Department is outside your workspace or inactive")
    if cluster is not None and cluster < 1:
        raise HTTPException(400, "Cluster must be a positive number")
    return department_id, cluster


def _duplicate_code(db, code, workspace_id, department_id, cluster=None, exclude_id=None):
    q = db.query(Subject).filter(
        Subject.workspace_id == workspace_id,
        func.upper(func.trim(Subject.subject_code)) == code.strip().upper(),
    )
    if department_id is not None:
        if cluster is not None:
            q = q.filter(or_(
                Subject.department_id.is_(None),
                and_(Subject.department_id == department_id, or_(Subject.cluster.is_(None), Subject.cluster == cluster)),
            ))
        else:
            q = q.filter(or_(Subject.department_id == department_id, Subject.department_id.is_(None)))
    if exclude_id is not None:
        q = q.filter(Subject.id != exclude_id)
    return q.first()


def _duplicate_name(db, name, workspace_id, department_id, cluster=None, exclude_id=None):
    q = db.query(Subject).filter(
        Subject.workspace_id == workspace_id,
        func.lower(func.trim(Subject.subject_name)) == name.strip().casefold(),
    )
    if department_id is not None:
        if cluster is not None:
            q = q.filter(or_(
                Subject.department_id.is_(None),
                and_(Subject.department_id == department_id, or_(Subject.cluster.is_(None), Subject.cluster == cluster)),
            ))
        else:
            q = q.filter(or_(Subject.department_id == department_id, Subject.department_id.is_(None)))
    if exclude_id is not None:
        q = q.filter(Subject.id != exclude_id)
    return q.first()


@router.post("/subjects")
def create_subject(data: SubjectCreate, db: Session = Depends(get_db), _a: User = Depends(require_editor)):
    if not data.subject_name.strip() or not data.subject_code.strip():
        raise HTTPException(400, "Subject name and code are required")
    department_id, cluster = _validate_scope(db, data.department_id, data.cluster, _a)
    lock_workspace_resource(db, 741922, _a.workspace_id)
    code = data.subject_code.strip().upper()
    existing = _duplicate_code(db, code, _a.workspace_id, department_id, cluster)
    if existing:
        raise HTTPException(status_code=409, detail=f"Subject code '{code}' already exists in this scope")
    if _duplicate_name(db, data.subject_name, _a.workspace_id, department_id, cluster):
        raise HTTPException(409, "A subject with this name already exists in this scope or is shared")

    hours_per_week = 4 if data.hours_per_week is None else data.hours_per_week
    if hours_per_week < 0:
        raise HTTPException(400, "hours_per_week cannot be negative")

    subject = Subject(
        subject_name    = data.subject_name.strip(),
        subject_code    = code,
        hours_per_week  = hours_per_week,
        subject_type    = data.subject_type or "THEORY",
        course_category = data.course_category,
        semester        = data.semester,
        department_id   = department_id,
        cluster         = cluster,
        workspace_id    = _a.workspace_id,
    )
    db.add(subject)
    db.commit()
    db.refresh(subject)
    return subject


@router.get("/subjects")
def get_subjects(db: Session = Depends(get_db), _u: User = Depends(get_current_user)):
    q = db.query(Subject).filter(Subject.workspace_id == _u.workspace_id)
    if _u.role != "admin":
        if _u.department_id is None:
            return []
        q = q.filter(or_(
            Subject.department_id.is_(None),
            and_(
                Subject.department_id == _u.department_id,
                or_(Subject.cluster.is_(None), Subject.cluster == _u.cluster),
            ),
        ))
    subjects = q.order_by(Subject.subject_name).all()
    faculty_by_id = {f.id: f.name for f in db.query(Faculty).filter(Faculty.workspace_id == _u.workspace_id).all()}
    for s in subjects:
        # Not a DB column — attached in-memory only, purely so it's present
        # in this response. Nothing is persisted here (no db.commit()).
        s.coordinator_name = faculty_by_id.get(s.coordinator_faculty_id)
    return subjects


@router.get("/subjects/{id}")
def get_subject(id: int, db: Session = Depends(get_db), _u: User = Depends(get_current_user)):
    subject = db.query(Subject).filter(Subject.id == id, Subject.workspace_id == _u.workspace_id).first()
    if not subject:
        raise HTTPException(status_code=404, detail="Subject not found")
    _check_visible(subject, _u)
    return subject


@router.put("/subjects/{id}")
def update_subject(id: int, data: SubjectCreate, db: Session = Depends(get_db), _a: User = Depends(require_editor)):
    subject = db.query(Subject).filter(Subject.id == id, Subject.workspace_id == _a.workspace_id).first()
    if not subject:
        raise HTTPException(status_code=404, detail="Subject not found")
    _check_owner(subject, _a)
    if not data.subject_name.strip() or not data.subject_code.strip():
        raise HTTPException(400, "Subject name and code are required")

    lock_workspace_schedule(db, _a.workspace_id)
    # Check duplicate code (excluding self)
    provided_fields = getattr(data, "model_fields_set", getattr(data, "__fields_set__", set()))
    new_department_id = subject.department_id
    new_cluster = subject.cluster
    if _a.role == "admin":
        req_dept = data.department_id if "department_id" in provided_fields else subject.department_id
        req_cluster = data.cluster if "cluster" in provided_fields else (None if req_dept is None else subject.cluster)
        new_department_id, new_cluster = _validate_scope(db, req_dept, req_cluster, _a)
    lock_workspace_resource(db, 741922, _a.workspace_id)
    code = data.subject_code.strip().upper()
    dup = _duplicate_code(db, code, _a.workspace_id, new_department_id, new_cluster, exclude_id=id)
    if dup:
        raise HTTPException(status_code=400, detail=f"Subject code '{data.subject_code}' already used")
    if _duplicate_name(db, data.subject_name, _a.workspace_id, new_department_id, new_cluster, exclude_id=id):
        raise HTTPException(409, "A subject with this name already exists in this scope or is shared")

    new_semester = data.semester if "semester" in provided_fields else subject.semester
    identity_changed = (
        subject.subject_name.strip().casefold() != data.subject_name.strip().casefold()
        or subject.department_id != new_department_id
        or subject.cluster != new_cluster
        or subject.semester != new_semester
    )
    if identity_changed:
        reference = subject_reference(db, subject)
        if reference:
            raise HTTPException(409, f"Cannot rename, move, or change semester while this subject is used by {reference}")

    new_hours = 4 if data.hours_per_week is None else data.hours_per_week
    if new_hours < 0:
        raise HTTPException(400, "hours_per_week cannot be negative")

    subject.subject_name    = data.subject_name.strip()
    subject.subject_code    = code
    subject.hours_per_week  = new_hours
    subject.subject_type    = data.subject_type or "THEORY"
    subject.course_category = data.course_category
    if "semester" in provided_fields:
        subject.semester = data.semester
    if _a.role == "admin":
        subject.department_id = new_department_id
        subject.cluster = new_cluster
    db.commit()
    db.refresh(subject)
    return subject


@router.delete("/subjects/reset-all")
def reset_all_subjects(
    department_id: Optional[int] = None,
    cluster: Optional[int] = None,
    db: Session = Depends(get_db),
    _a: User = Depends(require_editor),
):
    """Reset subjects owned by the caller's department/cluster (or optional admin filters)."""
    q = db.query(Subject).filter(Subject.workspace_id == _a.workspace_id)
    if _a.role != "admin":
        q = q.filter(Subject.department_id == _a.department_id)
        if _a.cluster is not None:
            q = q.filter(Subject.cluster == _a.cluster)
    else:
        if department_id is not None:
            q = q.filter(Subject.department_id == department_id)
        if cluster is not None:
            q = q.filter(Subject.cluster == cluster)
    lock_workspace_schedule(db, _a.workspace_id)
    subjects = q.all()
    for subject in subjects:
        reference = subject_reference(db, subject)
        if reference:
            raise HTTPException(409, f"Cannot reset subjects while '{subject.subject_name}' is used by {reference}")
    deleted = q.delete(synchronize_session=False)
    db.commit()
    return {"message": "All subjects reset", "deleted": deleted}


@router.delete("/subjects/{id}")
def delete_subject(id: int, db: Session = Depends(get_db), _a: User = Depends(require_editor)):
    subject = db.query(Subject).filter(Subject.id == id, Subject.workspace_id == _a.workspace_id).first()
    if not subject:
        raise HTTPException(status_code=404, detail="Subject not found")
    _check_owner(subject, _a)
    lock_workspace_schedule(db, _a.workspace_id)
    reference = subject_reference(db, subject)
    if reference:
        raise HTTPException(409, f"Cannot delete '{subject.subject_name}' while it is used by {reference}")
    db.delete(subject)
    db.commit()
    return {"message": "Subject deleted"}


@router.patch("/subjects/{id}/core")
def toggle_core(id: int, data: dict, db: Session = Depends(get_db), _a: User = Depends(require_editor)):
    """Manually set is_core, overriding whatever the AI last decided."""
    subject = db.query(Subject).filter(Subject.id == id, Subject.workspace_id == _a.workspace_id).first()
    if not subject:
        raise HTTPException(status_code=404, detail="Subject not found")
    _check_owner(subject, _a)
    subject.is_core = bool(data.get("is_core"))
    db.commit()
    db.refresh(subject)
    return {"id": subject.id, "is_core": subject.is_core}

@router.post("/subjects/bulk")
def bulk_create_subjects(payload: dict, db: Session = Depends(get_db), _a: User = Depends(require_editor)):
    data = payload.get("records", [])
    if not data:
        raise HTTPException(status_code=400, detail="No records provided")

    lock_workspace_resource(db, 741922, _a.workspace_id)

    seen_in_batch = set()
    seen_names_in_batch = set()
    created = []
    errors = []

    def _scopes_overlap(d1, c1, d2, c2):
        if d1 is None or d2 is None:
            return True
        if d1 != d2:
            return False
        return c1 is None or c2 is None or c1 == c2

    for i, item in enumerate(data):
        try:
            with db.begin_nested():
                code = (item.get("subject_code") or "").strip().upper()
                raw_dept = item.get("department_id")
                if raw_dept in (None, ""):
                    req_dept = None
                else:
                    try:
                        req_dept = int(raw_dept)
                    except (TypeError, ValueError):
                        errors.append(f"Row {i+1}: department_id must be an integer")
                        continue
                req_cluster = item.get("cluster")
                if req_cluster not in (None, ""):
                    try:
                        req_cluster = int(req_cluster)
                    except (TypeError, ValueError):
                        errors.append(f"Row {i+1}: cluster must be a positive integer")
                        continue
                else:
                    req_cluster = None
                item_department_id, item_cluster = _validate_scope(db, req_dept, req_cluster, _a)
                if not code:
                    errors.append(f"Row {i+1}: subject_code is required")
                    continue
                name = (item.get("subject_name") or "").strip()
                seen_duplicate = any(
                    seen_code == code and _scopes_overlap(seen_dept, seen_cl, item_department_id, item_cluster)
                    for seen_dept, seen_cl, seen_code in seen_in_batch
                )
                if seen_duplicate or _duplicate_code(db, code, _a.workspace_id, item_department_id, item_cluster):
                    errors.append(f"Row {i+1}: Subject code '{code}' already exists in this scope")
                    continue
                if not name:
                    errors.append(f"Row {i+1}: subject_name is required")
                    continue
                name_collision_in_batch = any(
                    seen_name == name.casefold() and _scopes_overlap(seen_dept, seen_cl, item_department_id, item_cluster)
                    for seen_dept, seen_cl, seen_name in seen_names_in_batch
                )
                if name_collision_in_batch or _duplicate_name(db, name, _a.workspace_id, item_department_id, item_cluster):
                    errors.append(f"Row {i+1}: subject name '{name}' already exists in this scope or is shared")
                    continue
                raw_hours = item.get("hours_per_week")
                hours = 4 if raw_hours in (None, "") else int(raw_hours)
                if hours < 0:
                    raise ValueError("hours_per_week cannot be negative")
                raw_sem = item.get("semester")
                sem = None if raw_sem in (None, "") else int(raw_sem)
                subject = Subject(
                    subject_name    = name,
                    subject_code    = code,
                    hours_per_week  = hours,
                    subject_type    = item.get("subject_type") or "THEORY",
                    course_category = item.get("course_category"),
                    semester        = sem,
                    department_id   = item_department_id,
                    cluster         = item_cluster,
                    workspace_id    = _a.workspace_id,
                )
                db.add(subject)
                db.flush()
                created.append(subject)
                seen_in_batch.add((item_department_id, item_cluster, code))
                seen_names_in_batch.add((item_department_id, item_cluster, name.casefold()))
        except HTTPException as exc:
            errors.append(f"Row {i+1}: {exc.detail}")
        except Exception as e:
            errors.append(f"Row {i+1}: {str(e)}")

    db.commit()
    for subject in created:
        db.refresh(subject)

    return {
        "imported": len(created),
        "errors": errors,
        "total": len(data),
        "subjects": created,
    }
