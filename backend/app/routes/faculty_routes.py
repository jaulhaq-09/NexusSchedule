from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session
from typing import List
import json

from app.database.db import SessionLocal
from app.models.faculty import Faculty
from app.schemas.faculty_schema import FacultyCreate, FacultyUpdate, FacultyOut
from app.models.user import User
from app.models.department import Department
from app.models.saved_timetable import SavedTimetable
from app.models.saved_faculty_tt import SavedFacultyTT
from app.models.additional_class import AdditionalClass
from app.models.subject import Subject
from app.models.teaching_assignment import TeachingAssignment
from app.models.faculty_availability import FacultyAvailability
from sqlalchemy import and_, or_, func
from app.routes.auth_routes import require_admin, get_current_user, require_editor, in_scope
from app.services.schedule_validation_service import lock_workspace_schedule
from app.services.resource_lock_service import lock_workspace_resource

router = APIRouter()


def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def _department_for_write(db: Session, department_id, user: User):
    if user.role == "coordinator":
        return user.department_id
    if department_id is None:
        return None
    department = db.query(Department).filter(
        Department.id == department_id,
        Department.workspace_id == user.workspace_id,
        Department.is_active.is_(True),
    ).first()
    if not department:
        raise HTTPException(400, "Department is outside your workspace or inactive")
    return department_id


def _faculty_is_referenced(db: Session, faculty: Faculty, workspace_id: int) -> bool:
    checks = (
        db.query(SavedFacultyTT.id).filter(SavedFacultyTT.workspace_id == workspace_id, SavedFacultyTT.faculty_id == faculty.id).first(),
        db.query(AdditionalClass.id).filter(AdditionalClass.workspace_id == workspace_id, AdditionalClass.faculty_id == faculty.id).first(),
        db.query(TeachingAssignment.id).filter(TeachingAssignment.workspace_id == workspace_id, TeachingAssignment.faculty_id == faculty.id).first(),
        db.query(Subject.id).filter(Subject.workspace_id == workspace_id, Subject.coordinator_faculty_id == faculty.id).first(),
    )
    if any(checks):
        return True
    for row in db.query(SavedTimetable).filter(SavedTimetable.workspace_id == workspace_id).all():
        try:
            entries = json.loads(row.timetable_data) if isinstance(row.timetable_data, str) else row.timetable_data
        except Exception:
            return True
        for entry in entries or []:
            units = [entry.get("batchA") or {}, entry.get("batchB") or {}] if entry.get("isBatchSplit") else [entry]
            for unit in units:
                raw_ids = unit.get("faculty_ids") or ([unit.get("faculty_id", unit.get("facultyId"))]
                                                       if unit.get("faculty_id", unit.get("facultyId")) is not None else [])
                if any(str(value) == str(faculty.id) for value in raw_ids):
                    return True
                if (faculty.department_id is None or row.department_id in (None, faculty.department_id)) and faculty.name.casefold() in {
                    name.strip().casefold() for name in (unit.get("facultyName") or "").split("/")
                }:
                    return True
    return False


@router.post("/faculty", response_model=FacultyOut)
def create_faculty(data: FacultyCreate, db: Session = Depends(get_db), _a: User = Depends(require_editor)):
    if not data.name.strip():
        raise HTTPException(400, "Faculty name is required")
    lock_workspace_resource(db, 741928, _a.workspace_id)
    email = (data.email or "").strip().lower()
    if email and db.query(Faculty.id).filter(
        Faculty.workspace_id == _a.workspace_id,
        func.lower(func.trim(Faculty.email)) == email,
    ).first():
        raise HTTPException(409, "A faculty record with this email already exists")
    department_id = _department_for_write(db, data.department_id, _a)
    cluster = _a.cluster if _a.role == "coordinator" else data.cluster
    if department_id is None and cluster is not None:
        raise HTTPException(400, "A cluster cannot be assigned without a department")
    if cluster is not None and cluster < 1:
        raise HTTPException(400, "Cluster must be a positive number")
    faculty = Faculty(
        workspace_id = _a.workspace_id,
        name        = data.name.strip(),
        designation = data.designation.strip() if data.designation else None,
        subjects    = data.subjects.strip()    if data.subjects    else None,
        workload    = data.workload,
        labs        = data.labs.strip()        if data.labs        else None,
        email       = email or None,
        phone       = data.phone.strip()       if data.phone       else None,
        department_id = department_id,
        cluster     = cluster,
    )
    db.add(faculty)
    db.commit()
    db.refresh(faculty)
    return faculty


@router.get("/faculty", response_model=List[FacultyOut])
def get_faculty(db: Session = Depends(get_db), _u: User = Depends(get_current_user)):
    q = db.query(Faculty).filter(Faculty.workspace_id == _u.workspace_id)
    if _u.role != "admin":
        if _u.department_id is None:
            return []
        q = q.filter(or_(Faculty.department_id == _u.department_id, Faculty.department_id.is_(None)))
        if _u.cluster is not None:
            q = q.filter(or_(
                Faculty.cluster == _u.cluster,
                Faculty.cluster.is_(None),
            ))
    return q.order_by(Faculty.name).all()


@router.get("/faculty/{id}", response_model=FacultyOut)
def get_faculty_by_id(id: int, db: Session = Depends(get_db), _u: User = Depends(get_current_user)):
    f = db.query(Faculty).filter(Faculty.id == id, Faculty.workspace_id == _u.workspace_id).first()
    shared_visible = (
        f is not None
        and _u.department_id is not None
        and f.department_id in (None, _u.department_id)
        and f.cluster in (None, _u.cluster)
    )
    if not f or (not shared_visible and not in_scope(_u, f.department_id, f.cluster, f.workspace_id)):
        raise HTTPException(status_code=404, detail="Faculty not found")
    return f


@router.put("/faculty/{id}", response_model=FacultyOut)
def update_faculty(id: int, data: FacultyUpdate, db: Session = Depends(get_db), _a: User = Depends(require_editor)):
    faculty = db.query(Faculty).filter(Faculty.id == id, Faculty.workspace_id == _a.workspace_id).first()
    if not faculty:
        raise HTTPException(status_code=404, detail="Faculty not found")

    if not in_scope(_a, faculty.department_id, faculty.cluster, faculty.workspace_id):
        raise HTTPException(status_code=403, detail="This faculty belongs to another cluster")
    lock_workspace_schedule(db, _a.workspace_id)
    lock_workspace_resource(db, 741928, _a.workspace_id)
    provided = getattr(data, "model_fields_set", getattr(data, "__fields_set__", set()))
    new_department_id = faculty.department_id
    new_cluster = faculty.cluster
    if _a.role == "admin":
        if "department_id" in provided:
            new_department_id = _department_for_write(db, data.department_id, _a)
        if "cluster" in provided:
            new_cluster = data.cluster
        if new_department_id is None:
            new_cluster = None
    if new_cluster is not None and (new_department_id is None or new_cluster < 1):
        raise HTTPException(400, "A positive cluster requires a department")
    identity_changed = (new_department_id, new_cluster) != (faculty.department_id, faculty.cluster)
    name_changed = data.name is not None and data.name.strip().casefold() != faculty.name.strip().casefold()
    if (identity_changed or name_changed) and _faculty_is_referenced(db, faculty, _a.workspace_id):
        raise HTTPException(409, "Cannot rename or move faculty while saved schedules or assignments reference them")
    email = (data.email or "").strip().lower() if data.email is not None else faculty.email
    if email and db.query(Faculty.id).filter(
        Faculty.workspace_id == _a.workspace_id,
        func.lower(func.trim(Faculty.email)) == email,
        Faculty.id != faculty.id,
    ).first():
        raise HTTPException(409, "A faculty record with this email already exists")
    if data.name        is not None:
        if not data.name.strip():
            raise HTTPException(400, "Faculty name cannot be empty")
        faculty.name = data.name.strip()
    if data.designation is not None: faculty.designation = data.designation.strip()
    if data.subjects    is not None: faculty.subjects    = data.subjects.strip()
    if data.workload    is not None: faculty.workload    = data.workload
    if data.labs        is not None: faculty.labs        = data.labs.strip()
    if data.email       is not None: faculty.email       = email or None
    if data.phone       is not None: faculty.phone       = data.phone.strip() or None
    if _a.role == "admin":
        faculty.department_id = new_department_id
        faculty.cluster = new_cluster

    if _a.role == "admin" and ("department_id" in provided or "cluster" in provided):
        db.query(User).filter(
            User.faculty_id == faculty.id,
            User.workspace_id == _a.workspace_id,
            User.role == "faculty",
        ).update({
            User.department_id: faculty.department_id,
            User.cluster: faculty.cluster,
        })

    db.commit()
    db.refresh(faculty)
    return faculty


@router.delete("/faculty/{id}")
def delete_faculty(id: int, db: Session = Depends(get_db), _a: User = Depends(require_editor)):
    faculty = db.query(Faculty).filter(Faculty.id == id, Faculty.workspace_id == _a.workspace_id).first()
    if not faculty:
        raise HTTPException(status_code=404, detail="Faculty not found")
    if not in_scope(_a, faculty.department_id, faculty.cluster, faculty.workspace_id):
        raise HTTPException(status_code=403, detail="This faculty belongs to another cluster")
    lock_workspace_schedule(db, _a.workspace_id)
    if _faculty_is_referenced(db, faculty, _a.workspace_id):
        raise HTTPException(409, "Cannot delete faculty referenced by saved schedules, teaching assignments, or additional classes")
    db.query(FacultyAvailability).filter(
        FacultyAvailability.workspace_id == _a.workspace_id,
        FacultyAvailability.faculty_id == faculty.id,
    ).delete(synchronize_session=False)
    # Keep any login for this faculty: just detach it from the deleted record.
    db.query(User).filter(User.faculty_id == id, User.workspace_id == _a.workspace_id).update({User.faculty_id: None})
    db.delete(faculty)
    db.commit()
    return {"message": "Faculty deleted"}

@router.post("/faculty/bulk")
def bulk_import_faculty(data: dict, db: Session = Depends(get_db), _a: User = Depends(require_editor)):
    """Bulk import faculty from OCR"""
    records = data.get("records", [])

    if not records:
        raise HTTPException(400, "No records provided")

    lock_workspace_resource(db, 741928, _a.workspace_id)

    imported = 0
    errors = []
    new_faculty = []
    skipped = []
    seen_emails = {e.lower() for (e,) in db.query(Faculty.email).filter(Faculty.workspace_id == _a.workspace_id).all() if e}

    for idx, record in enumerate(records, start=1):
        try:
            with db.begin_nested():
                name = (record.get("name") or "").strip()
                if not name:
                    errors.append(f"Row {idx}: name is required")
                    continue
                email = (record.get("email") or "").strip().lower() or None
                if email and email in seen_emails:
                    skipped.append(f"{name} ({email}) already exists")
                    continue

                raw_dept = record.get("department_id")
                if raw_dept in (None, ""):
                    req_dept = None
                else:
                    try:
                        req_dept = int(raw_dept)
                    except (TypeError, ValueError):
                        raise ValueError("department_id must be an integer")

                raw_cluster = record.get("cluster")
                if _a.role == "coordinator":
                    cluster = _a.cluster
                elif raw_cluster in (None, ""):
                    cluster = None
                else:
                    try:
                        cluster = int(raw_cluster)
                    except (TypeError, ValueError):
                        raise ValueError("cluster must be an integer")

                department_id = _department_for_write(db, req_dept, _a)
                if cluster is not None and (department_id is None or cluster < 1):
                    raise ValueError("A positive cluster requires a department")

                f_obj = Faculty(
                    workspace_id = _a.workspace_id,
                    name        = name,
                    designation = (record.get("designation") or "").strip() or "",
                    subjects    = (record.get("subjects") or "").strip() or "",
                    workload    = int(record.get("workload") or 0),
                    labs        = (record.get("labs") or "").strip() or "",
                    email       = email,
                    phone       = (record.get("phone") or "").strip() or None,
                    department_id = department_id,
                    cluster     = cluster,
                )
                db.add(f_obj)
                db.flush()
                if email:
                    seen_emails.add(email)
                new_faculty.append(f_obj)
        except HTTPException as exc:
            errors.append(f"{record.get('name', f'Row {idx}')}: {exc.detail}")
        except Exception as e:
            errors.append(f"{record.get('name', f'Row {idx}')}: {str(e)}")

    if new_faculty:
        db.commit()
        imported = len(new_faculty)

    return {"imported": imported, "skipped": skipped, "errors": errors, "total": len(records)}
