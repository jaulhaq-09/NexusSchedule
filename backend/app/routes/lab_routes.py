"""
Enhanced Lab Routes with Batch Support
Location: backend/app/routes/lab_routes.py
"""

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.orm import Session
from typing import List, Optional

from app.database.db import get_db
from app.models.lab import Lab
from app.models.faculty import Faculty
from app.models.room import Room
from app.models.section import Section
from app.models.user import User
from app.models.department import Department
from sqlalchemy import and_, or_, func
from app.routes.auth_routes import require_editor, get_current_user
from app.schemas.lab_schema import LabCreate, LabUpdate, LabResponse, LabWithFaculty
from app.services.resource_lock_service import lock_workspace_resource
from app.services.resource_reference_service import lab_reference
from app.services.schedule_validation_service import lock_workspace_schedule

router = APIRouter(prefix="/labs", tags=["Labs"])


def _matched_faculty(lab_name: str, lab: Lab, db: Session):
    """
    Faculty assignment is fully derived, not stored: a faculty is considered
    assigned to this lab if `lab_name` appears exactly (after trim) among
    the comma-separated entries in that faculty's `labs` field.
    """
    if not lab_name:
        return []
    q = db.query(Faculty).filter(
        Faculty.workspace_id == lab.workspace_id,
        Faculty.labs.isnot(None),
    )
    if lab.department_id is not None:
        q = q.filter(or_(Faculty.department_id == lab.department_id, Faculty.department_id.is_(None)))
    if lab.cluster is not None:
        q = q.filter(or_(Faculty.cluster == lab.cluster, Faculty.cluster.is_(None)))
    all_faculty = q.all()
    matched = []
    for f in all_faculty:
        entries = [e.strip() for e in (f.labs or "").split(",") if e.strip()]
        if lab_name.strip() in entries:
            matched.append(f)
    return matched


def _build(lab: Lab, db: Session) -> LabWithFaculty:
    matched = _matched_faculty(lab.lab_name, lab, db)
    room = db.query(Room).filter(Room.id == lab.room_id, Room.workspace_id == lab.workspace_id).first() if lab.room_id else None
    return LabWithFaculty(
        id=lab.id,
        lab_name=lab.lab_name,
        lab_code=lab.lab_code,
        batch=lab.batch,
        hours_per_week=lab.hours_per_week,
        paired_lab_name=lab.paired_lab_name,
        room_id=lab.room_id,
        department_id=lab.department_id,
        cluster=lab.cluster,
        created_at=lab.created_at,
        updated_at=lab.updated_at,
        faculty_ids=[f.id for f in matched],
        faculty_names=[f.name for f in matched],
        room_name=room.room_name if room else None,
        room_type=room.room_type if room else None,
    )


def _base_name(name: str) -> str:
    return name[:-2] if name.endswith("-A") or name.endswith("-B") else name


def _validate_lab_scope(db, department_id, cluster, user):
    if user.role == "coordinator":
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


def _ensure_lab_identity_available(db, workspace_id, department_id, cluster, lab_name, exclude_id=None):
    name = (lab_name or "").strip()
    if not name:
        raise HTTPException(400, "Lab name is required")
    query = db.query(Lab).filter(
        Lab.workspace_id == workspace_id,
        func.lower(func.trim(Lab.lab_name)) == name.casefold(),
    )
    if department_id is not None:
        if cluster is not None:
            query = query.filter(or_(
                Lab.department_id.is_(None),
                and_(Lab.department_id == department_id, or_(Lab.cluster.is_(None), Lab.cluster == cluster)),
            ))
        else:
            query = query.filter(or_(Lab.department_id == department_id, Lab.department_id.is_(None)))
    if exclude_id is not None:
        query = query.filter(Lab.id != exclude_id)
    if query.first():
        raise HTTPException(409, f"Lab '{name}' already exists in this scope or is shared")


# ═══════════════════════════════════════════════════════════════
# GET /labs/
# ═══════════════════════════════════════════════════════════════
@router.get("/", response_model=List[LabWithFaculty])
def get_all_labs(db: Session = Depends(get_db), _u: User = Depends(get_current_user)):
    q = db.query(Lab).filter(Lab.workspace_id == _u.workspace_id)
    if _u.role != "admin":
        if _u.department_id is None:
            return []
        q = q.filter(or_(
            Lab.department_id.is_(None),
            and_(
                Lab.department_id == _u.department_id,
                or_(Lab.cluster.is_(None), Lab.cluster == _u.cluster),
            ),
        ))
    return [_build(lab, db) for lab in q.all()]


# ═══════════════════════════════════════════════════════════════
# GET /labs/utilization  (MUST be before /{lab_id} below)
# ═══════════════════════════════════════════════════════════════
@router.get("/utilization")
def lab_utilization(db: Session = Depends(get_db), _u: User = Depends(get_current_user)):
    """
    Combines two data sources:
      1. Main generated/saved timetables (SavedTimetable.timetable_data JSON)
      2. Additional/remedial classes (AdditionalClass table) held in LAB rooms
    Expands multi-period spans across configured period slots without N+1 queries.
    """
    import json
    from app.models.saved_timetable import SavedTimetable
    from app.models.additional_class import AdditionalClass
    from app.models.institution_config import InstitutionConfig

    grid = {}

    sections_by_id = {
        s.id: s for s in db.query(Section).filter(Section.workspace_id == _u.workspace_id).all()
    }
    rooms_by_id = {
        r.id: r for r in db.query(Room).filter(Room.workspace_id == _u.workspace_id).all()
    }
    cfg = db.query(InstitutionConfig).filter(InstitutionConfig.workspace_id == _u.workspace_id).first()
    period_labels = []
    label_to_idx = {}
    if cfg and isinstance(cfg.slot_template, list):
        for slot in cfg.slot_template:
            if not isinstance(slot, dict):
                continue
            if str(slot.get("slot_type") or "").upper() == "PERIOD":
                lbl = f"{slot.get('start_time', '')}-{slot.get('end_time', '')}"
                period_labels.append(lbl)
                label_to_idx[lbl.strip()] = len(period_labels) - 1
                if slot.get("label"):
                    label_to_idx[str(slot.get("label")).strip()] = len(period_labels) - 1

    def expand_slots(time_slot: str, span: int) -> list:
        if not time_slot:
            return []
        try:
            count = max(1, int(span or 1))
        except (TypeError, ValueError):
            count = 1
        if count == 1:
            return [time_slot]
        idx = label_to_idx.get(str(time_slot).strip())
        if idx is None:
            return [time_slot]
        return period_labels[idx:idx + count] or [time_slot]

    def add_entry(lab_name, day, time_slot, section_name, subject_name, department_id):
        if not lab_name or not day or not time_slot:
            return
        key = (department_id, lab_name.casefold(), day, time_slot)
        if key not in grid:
            grid[key] = {
                "lab_name": lab_name,
                "department_id": department_id,
                "day": day,
                "time_slot": time_slot,
                "sections_using": [],
                "subject": subject_name,
            }
        if section_name and section_name not in grid[key]["sections_using"]:
            grid[key]["sections_using"].append(section_name)

    saved_query = db.query(SavedTimetable).filter(
        SavedTimetable.workspace_id == _u.workspace_id,
        SavedTimetable.is_archived.isnot(True),
    )
    if _u.role != "admin":
        if _u.department_id is None:
            return {"utilization": []}
        saved_query = saved_query.filter(SavedTimetable.department_id == _u.department_id)
        if _u.cluster is not None:
            saved_query = saved_query.filter(SavedTimetable.cluster == _u.cluster)
    saved_rows = saved_query.all()
    for row in saved_rows:
        section_name = None
        if row.section_id:
            sec = sections_by_id.get(row.section_id)
            section_name = sec.section_name if sec else row.label

        try:
            entries = json.loads(row.timetable_data) if row.timetable_data else []
        except Exception:
            continue

        for entry in entries:
            if not entry.get("isLab"):
                continue
            span = entry.get("span") or (2 if entry.get("isLab") else 1)
            units = [entry.get("batchA") or {}, entry.get("batchB") or {}] if entry.get("isBatchSplit") else [entry]
            for unit in units:
                room_id = unit.get("room_id", unit.get("roomId")) or row.room_id
                room = rooms_by_id.get(room_id) if room_id else None
                if not room or (room.room_type or "").strip().upper() != "LAB":
                    continue
                lab_name = unit.get("subject") or entry.get("subject")
                for slot_label in expand_slots(entry.get("time"), span):
                    add_entry(lab_name, entry.get("day"), slot_label, section_name, lab_name, row.department_id)

    additional_query = db.query(AdditionalClass).filter(
        AdditionalClass.workspace_id == _u.workspace_id,
        or_(AdditionalClass.status.is_(None), AdditionalClass.status.notin_(("cancelled", "completed"))),
    )
    if _u.role != "admin":
        additional_query = additional_query.filter(AdditionalClass.department_id == _u.department_id)
        if _u.cluster is not None:
            additional_query = additional_query.filter(AdditionalClass.cluster == _u.cluster)
    additional = additional_query.all()
    for ac in additional:
        room = rooms_by_id.get(ac.room_id) if ac.room_id else None
        if not room or (room.room_type or "").strip().upper() != "LAB":
            continue

        section_names = []
        for sid in (ac.section_ids or []):
            sec = sections_by_id.get(sid)
            if sec:
                section_names.append(sec.section_name)
        if not section_names:
            section_names = [ac.student_group_name or "Additional Class"]

        span = getattr(ac, "duration_slots", None) or 1
        for slot_label in expand_slots(ac.time, span):
            for sname in section_names:
                add_entry(ac.subject_name, ac.day, slot_label, sname, ac.subject_name, ac.department_id)

    result = list(grid.values())
    return {"utilization": result}


# ═══════════════════════════════════════════════════════════════
# POST /labs/
# ═══════════════════════════════════════════════════════════════
@router.post("/", response_model=LabResponse, status_code=201)
def create_lab(lab: LabCreate, db: Session = Depends(get_db), _a: User = Depends(require_editor)):
    department_id, cluster = _validate_lab_scope(db, lab.department_id, lab.cluster, _a)
    lock_workspace_resource(db, 741924, _a.workspace_id)
    _ensure_lab_identity_available(db, _a.workspace_id, department_id, cluster, lab.lab_name)
    room = None
    if lab.room_id is not None:
        room = db.query(Room).filter(Room.id == lab.room_id, Room.workspace_id == _a.workspace_id).first()
        if not room or room.department_id not in (None, department_id) or (cluster is not None and room.cluster not in (None, cluster)):
            raise HTTPException(400, "Room is outside your workspace, department, or cluster")
    db_lab = Lab(
        workspace_id    = _a.workspace_id,
        lab_name        = lab.lab_name.strip(),
        lab_code        = (lab.lab_code or "").strip().upper() or None,
        batch           = lab.batch or None,
        hours_per_week  = lab.hours_per_week or 2,
        paired_lab_name = lab.paired_lab_name or None,
        room_id         = lab.room_id or None,
        department_id   = department_id,
        cluster         = cluster,
    )
    db.add(db_lab)
    db.commit()
    db.refresh(db_lab)
    return db_lab


# ═══════════════════════════════════════════════════════════════
# GET /labs/{lab_id}
# ═══════════════════════════════════════════════════════════════
@router.get("/{lab_id}", response_model=LabResponse)
def get_lab(lab_id: int, db: Session = Depends(get_db), _u: User = Depends(get_current_user)):
    lab = db.query(Lab).filter(Lab.id == lab_id, Lab.workspace_id == _u.workspace_id).first()
    if not lab:
        raise HTTPException(status_code=404, detail="Lab not found")
    if _u.role != "admin":
        if _u.department_id is None or lab.department_id not in (None, _u.department_id):
            raise HTTPException(status_code=404, detail="Lab not found")
        if _u.cluster is not None and lab.cluster not in (None, _u.cluster):
            raise HTTPException(status_code=404, detail="Lab not found")
    return lab


# ═══════════════════════════════════════════════════════════════
# PUT /labs/{lab_id}
# ═══════════════════════════════════════════════════════════════
@router.put("/{lab_id}", response_model=LabResponse)
def update_lab(lab_id: int, lab: LabUpdate, db: Session = Depends(get_db), _a: User = Depends(require_editor)):
    db_lab = db.query(Lab).filter(Lab.id == lab_id, Lab.workspace_id == _a.workspace_id).first()
    if not db_lab:
        raise HTTPException(status_code=404, detail="Lab not found")

    if _a.role != "admin":
        if db_lab.department_id != _a.department_id:
            raise HTTPException(status_code=403, detail="This lab belongs to another department or is shared")
        if _a.cluster is not None and db_lab.cluster != _a.cluster:
            raise HTTPException(status_code=403, detail="This lab belongs to another cluster or is department-shared")
    update_data = lab.dict(exclude_unset=True)
    if _a.role != "admin":
        update_data.pop("department_id", None)
        update_data.pop("cluster", None)
    req_dept = update_data.get("department_id", db_lab.department_id)
    req_cluster = update_data.get("cluster", None if req_dept is None else db_lab.cluster)
    target_department_id, target_cluster = _validate_lab_scope(db, req_dept, req_cluster, _a)
    if _a.role == "admin":
        update_data["department_id"] = target_department_id
        update_data["cluster"] = target_cluster
    if "lab_name" in update_data:
        if update_data["lab_name"] is None or not str(update_data["lab_name"]).strip():
            raise HTTPException(422, "Lab name cannot be empty or null")
        update_data["lab_name"] = str(update_data["lab_name"]).strip()
    target_lab_name = update_data.get("lab_name", db_lab.lab_name)
    if not target_lab_name or not str(target_lab_name).strip():
        raise HTTPException(422, "Lab name cannot be empty")
    lock_workspace_schedule(db, _a.workspace_id)
    if (target_department_id, target_cluster, target_lab_name.strip().casefold()) != (
        db_lab.department_id, db_lab.cluster, db_lab.lab_name.strip().casefold()
    ):
        reference = lab_reference(db, db_lab)
        if reference:
            raise HTTPException(409, f"Cannot rename or move this lab while it is used by {reference}")
    lock_workspace_resource(db, 741924, _a.workspace_id)
    _ensure_lab_identity_available(
        db, _a.workspace_id, target_department_id, target_cluster, target_lab_name, exclude_id=db_lab.id,
    )
    if update_data.get("room_id") is not None:
        room = db.query(Room).filter(Room.id == update_data["room_id"], Room.workspace_id == _a.workspace_id).first()
        if not room or room.department_id not in (None, target_department_id) or (target_cluster is not None and room.cluster not in (None, target_cluster)):
            raise HTTPException(400, "Room is outside your workspace, department, or cluster")
    elif (target_department_id, target_cluster) != (db_lab.department_id, db_lab.cluster) and db_lab.room_id is not None:
        room = db.query(Room).filter(Room.id == db_lab.room_id, Room.workspace_id == _a.workspace_id).first()
        if not room or room.department_id not in (None, target_department_id) or (target_cluster is not None and room.cluster not in (None, target_cluster)):
            raise HTTPException(400, "The lab's current room is outside the selected department/cluster")
    for field, value in update_data.items():
        setattr(db_lab, field, value)

    db.commit()
    db.refresh(db_lab)
    return db_lab


@router.delete("/reset-all")
def reset_all_labs(
    department_id: Optional[int] = None,
    cluster: Optional[int] = None,
    db: Session = Depends(get_db),
    _a: User = Depends(require_editor),
):
    q = db.query(Lab).filter(Lab.workspace_id == _a.workspace_id)
    if _a.role != "admin":
        q = q.filter(Lab.department_id == _a.department_id)
        if _a.cluster is not None:
            q = q.filter(Lab.cluster == _a.cluster)
    else:
        if department_id is not None:
            q = q.filter(Lab.department_id == department_id)
        if cluster is not None:
            q = q.filter(Lab.cluster == cluster)
    lock_workspace_schedule(db, _a.workspace_id)
    labs = q.all()
    for lab in labs:
        reference = lab_reference(db, lab)
        if reference:
            raise HTTPException(409, f"Cannot reset labs while '{lab.lab_name}' is used by {reference}")
    deleted = q.delete(synchronize_session=False)
    db.commit()
    return {"message": "All labs reset", "deleted": deleted}


# ═══════════════════════════════════════════════════════════════
# DELETE /labs/{lab_id}
# ═══════════════════════════════════════════════════════════════
@router.delete("/{lab_id}")
def delete_lab(lab_id: int, db: Session = Depends(get_db), _a: User = Depends(require_editor)):
    db_lab = db.query(Lab).filter(Lab.id == lab_id, Lab.workspace_id == _a.workspace_id).first()
    if not db_lab:
        raise HTTPException(status_code=404, detail="Lab not found")

    if _a.role != "admin":
        if db_lab.department_id != _a.department_id:
            raise HTTPException(status_code=403, detail="This lab belongs to another department or is shared")
        if _a.cluster is not None and db_lab.cluster != _a.cluster:
            raise HTTPException(status_code=403, detail="This lab belongs to another cluster or is department-shared")
    lock_workspace_schedule(db, _a.workspace_id)
    reference = lab_reference(db, db_lab)
    if reference:
        raise HTTPException(409, f"Cannot delete '{db_lab.lab_name}' while it is used by {reference}")
    name = db_lab.lab_name
    db.delete(db_lab)
    db.commit()
    return {"message": f"Lab '{name}' deleted", "id": lab_id}


# ═══════════════════════════════════════════════════════════════
# POST /labs/{lab_id}/clone
# ═══════════════════════════════════════════════════════════════
@router.post("/{lab_id}/clone", status_code=201)
def clone_lab(
    lab_id: int,
    target_batch: str = Query(..., description="Target batch: A or B"),
    db: Session = Depends(get_db),
    _a: User = Depends(require_editor),
):
    source = db.query(Lab).filter(Lab.id == lab_id, Lab.workspace_id == _a.workspace_id).first()
    if not source:
        raise HTTPException(status_code=404, detail="Lab not found")

    if target_batch not in ("A", "B"):
        raise HTTPException(400, "Target batch must be A or B")
    if _a.role != "admin":
        if source.department_id != _a.department_id:
            raise HTTPException(status_code=403, detail="This lab belongs to another department or is shared")
        if _a.cluster is not None and source.cluster != _a.cluster:
            raise HTTPException(status_code=403, detail="This lab belongs to another cluster or is department-shared")
    new_name = f"{_base_name(source.lab_name)}-{target_batch}"
    lock_workspace_resource(db, 741924, _a.workspace_id)
    _ensure_lab_identity_available(db, _a.workspace_id, source.department_id, source.cluster, new_name)

    cloned = Lab(
        workspace_id   = _a.workspace_id,
        lab_name       = new_name,
        lab_code       = source.lab_code,
        batch          = target_batch,
        hours_per_week = source.hours_per_week,
        room_id        = source.room_id,
        department_id  = source.department_id,
        cluster        = source.cluster,
    )
    db.add(cloned)
    db.commit()
    db.refresh(cloned)

    return {
        "message": f"Cloned '{source.lab_name}' → '{new_name}'",
        "original_id": lab_id,
        "cloned_id": cloned.id,
        "cloned_lab": LabResponse.from_orm(cloned),
    }

# ═══════════════════════════════════════════════════════════════
# POST /labs/bulk
# ═══════════════════════════════════════════════════════════════
@router.post("/bulk")
def bulk_import_labs(data: dict, db: Session = Depends(get_db), _a: User = Depends(require_editor)):
    records = data.get("records", [])
    if not records:
        raise HTTPException(400, "No records provided")

    lock_workspace_resource(db, 741924, _a.workspace_id)

    imported = 0
    errors = []
    new_labs = []

    workspace_rooms = db.query(Room).filter(Room.workspace_id == _a.workspace_id).all()
    seen_lab_identities = []

    for idx, record in enumerate(records, start=1):
        try:
            with db.begin_nested():
                lab_name = (record.get("lab_name") or "").strip()
                if not lab_name:
                    errors.append(f"Row {idx}: lab_name is required")
                    continue

                raw_dept = record.get("department_id")
                if raw_dept in (None, ""):
                    req_dept = None
                else:
                    try:
                        req_dept = int(raw_dept)
                    except (TypeError, ValueError):
                        raise ValueError("department_id must be an integer")

                req_cluster = record.get("cluster")
                if req_cluster not in (None, ""):
                    try:
                        req_cluster = int(req_cluster)
                    except (TypeError, ValueError):
                        raise ValueError("cluster must be an integer")
                else:
                    req_cluster = None
                department_id, cluster = _validate_lab_scope(db, req_dept, req_cluster, _a)
                normalized_name = lab_name.casefold()
                if any(
                    existing_name == normalized_name
                    and (existing_department is None or department_id is None or (
                        existing_department == department_id
                        and (existing_cluster is None or cluster is None or existing_cluster == cluster)
                    ))
                    for existing_department, existing_cluster, existing_name in seen_lab_identities
                ):
                    raise ValueError(f"Lab '{lab_name}' occurs more than once in this import scope")
                _ensure_lab_identity_available(db, _a.workspace_id, department_id, cluster, lab_name)

                room_id = None
                room_name_raw = (record.get("room_name") or "").strip()
                if room_name_raw:
                    room_matches = [
                        room for room in workspace_rooms
                        if room.room_name.strip().casefold() == room_name_raw.casefold()
                        and room.department_id in (None, department_id)
                        and (cluster is None or room.cluster in (None, cluster))
                    ]
                    if len(room_matches) == 1:
                        room_id = room_matches[0].id
                    elif not room_matches:
                        errors.append(f"{lab_name}: room '{room_name_raw}' not found in this department; imported without a room")
                    else:
                        raise ValueError(f"Room '{room_name_raw}' is ambiguous in this department")
                raw_hours = record.get("hours_per_week")
                hours = 2 if raw_hours in (None, "") else int(raw_hours)
                lab_obj = Lab(
                    workspace_id   = _a.workspace_id,
                    lab_name       = lab_name,
                    lab_code       = (record.get("lab_code") or "").strip().upper() or None,
                    batch          = record.get("batch") or None,
                    hours_per_week = hours,
                    room_id        = room_id,
                    department_id  = department_id,
                    cluster        = cluster,
                )
                db.add(lab_obj)
                db.flush()
                new_labs.append(lab_obj)
                seen_lab_identities.append((department_id, cluster, normalized_name))
        except HTTPException as exc:
            errors.append(f"{record.get('lab_name', f'Row {idx}')}: {exc.detail}")
        except Exception as e:
            errors.append(f"{record.get('lab_name', f'Row {idx}')}: {str(e)}")

    if new_labs:
        db.commit()
        imported = len(new_labs)

    return {"imported": imported, "errors": errors, "total": len(records)}
