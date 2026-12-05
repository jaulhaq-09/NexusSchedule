from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session
import json

from app.database.db import SessionLocal
from app.models.saved_timetable import SavedTimetable
from app.models.additional_class import AdditionalClass
from app.models.room import Room
from app.models.user import User
from app.models.section import Section
from app.models.faculty import Faculty
from app.services.audit_service import AuditService
from app.utils.logger import logger
from app.routes.auth_routes import require_editor, get_current_user, in_scope
from app.services.schedule_validation_service import lock_workspace_schedule, validate_section_timetable, validate_room_capacity
from typing import Optional
from sqlalchemy import or_, and_, func
from pydantic import BaseModel

router = APIRouter(prefix="/saved-timetables", tags=["Saved Timetables"], dependencies=[Depends(get_current_user)])


def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def _parse(val):
    if val is None:
        return None
    if isinstance(val, (list, dict)):
        return val
    try:
        return json.loads(val)
    except Exception:
        return val


def _serialize(row: SavedTimetable) -> dict:
    return {
        "id":             row.id,
        "workspace_id":   row.workspace_id,
        "label":          row.label,
        "section_id":     row.section_id,
        "room_id":        row.room_id,
        "total_students": row.total_students,
        "wef":            row.wef,
        "class_teacher":  row.class_teacher if hasattr(row, "class_teacher") else "",
        "academic_year":  row.academic_year if hasattr(row, "academic_year") else "",
        "semester":       row.semester if hasattr(row, "semester") else None,
        "cluster":        row.cluster if hasattr(row, "cluster") else None,
        "department_id":  row.department_id if hasattr(row, "department_id") else None,
        "is_archived":    row.is_archived if hasattr(row, "is_archived") else False,
        "type":           row.type if hasattr(row, "type") else "section",
        "faculty_name":   row.faculty_name if hasattr(row, "faculty_name") else None,
        "created_at":     str(row.created_at) if hasattr(row, "created_at") and row.created_at else None,
        "timetable_data": _parse(row.timetable_data),
        "subject_config": _parse(row.subject_config),
        "lab_config":     _parse(row.lab_config),
        "pinned_slots":   _parse(row.pinned_slots),
    }


@router.get("/")
def list_saved(db: Session = Depends(get_db), _u: User = Depends(get_current_user)):
    """List all saved timetables"""
    try:
        q = db.query(SavedTimetable).filter(SavedTimetable.workspace_id == _u.workspace_id)
        if _u.role != "admin":
            if _u.department_id is None:
                return []
            q = q.filter(SavedTimetable.department_id == _u.department_id)
            if _u.cluster is not None:
                q = q.filter(SavedTimetable.cluster == _u.cluster)
        rows = q.order_by(SavedTimetable.id.desc()).all()
        logger.info(f"[OK] Retrieved {len(rows)} saved timetables")
        return [_serialize(r) for r in rows]
    except Exception as e:
        logger.error(f"[ERROR] Failed to list saved timetables: {str(e)}")
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/")
def create_saved(data: dict, db: Session = Depends(get_db), _a: User = Depends(require_editor)):
    """Create a new saved timetable"""
    section_id = data.get("section_id")
    sec = db.query(Section).filter(
        Section.id == section_id, Section.workspace_id == _a.workspace_id
    ).first() if section_id else None
    if not sec:
        raise HTTPException(status_code=400, detail="Select a section from your workspace")
    if not in_scope(_a, sec.department_id, sec.cluster, sec.workspace_id):
        raise HTTPException(status_code=403, detail="This section is outside your department/cluster")
    academic_year = (data.get("academic_year") or "").strip()
    try:
        lock_workspace_schedule(db, _a.workspace_id)
        validate_room_capacity(db, _a.workspace_id, data.get("room_id"), data.get("total_students"))
        normalized = validate_section_timetable(
            db, _a, sec, data.get("room_id"), data.get("timetable_data"),
            academic_year, data.get("semester"),
        )
    except Exception:
        db.rollback()
        raise
    try:
        row = SavedTimetable(
            workspace_id   = _a.workspace_id,
            label          = data.get("label", ""),
            section_id     = sec.id,
            room_id        = data.get("room_id"),
            total_students = str(data.get("total_students", "")),
            wef            = data.get("wef", ""),
            class_teacher  = data.get("class_teacher", ""),
            department_id  = sec.department_id,
            timetable_data = json.dumps(normalized),
            subject_config = json.dumps(data.get("subject_config", [])),
            lab_config     = json.dumps(data.get("lab_config", [])),
            pinned_slots   = json.dumps(data.get("pinned_slots", {})),
            academic_year  = academic_year,
            semester       = sec.semester,
            cluster        = sec.cluster,
            type           = "section",
            faculty_name   = data.get("faculty_name"),
        )
        # Replace-on-save: archive earlier versions of this same section + term.
        # They stay in the database (Show Archived brings them back); only the
        # newest one counts for the conflict check.
        if row.type in (None, "section") and row.section_id and row.academic_year and row.semester is not None:
            (db.query(SavedTimetable)
               .filter(
                   SavedTimetable.section_id == row.section_id,
                   SavedTimetable.workspace_id == _a.workspace_id,
                   SavedTimetable.academic_year == row.academic_year,
                   SavedTimetable.semester == row.semester,
                   SavedTimetable.is_archived.isnot(True),
                   or_(SavedTimetable.type == "section", SavedTimetable.type.is_(None)),
               )
               .update({"is_archived": True}, synchronize_session=False))
        db.add(row)
        db.commit()
        db.refresh(row)
        logger.info(f"[OK] Created timetable: {data.get('label', 'Untitled')}")

        try:
            AuditService.log_action(
                db=db,
                action="SAVE_TIMETABLE",
                entity_type="TIMETABLE",
                entity_id=row.id,
                description=f"Timetable saved as '{row.label}' for section {row.section_id}",
                workspace_id=_a.workspace_id,
                performed_by_user_id=_a.id,
            )
        except Exception as audit_err:
            # The timetable itself already saved successfully above — a
            # failure here should never turn that into a reported error.
            logger.error(f"[ERROR] Audit logging failed for saved timetable {row.id}: {str(audit_err)}")

        return _serialize(row)

    except Exception as e:
        db.rollback()
        if isinstance(e, HTTPException):
            raise
        logger.error(f"[ERROR] Failed to create timetable: {str(e)}")
        raise HTTPException(status_code=500, detail=str(e))


@router.delete("/{id}")
def delete_saved(id: int, db: Session = Depends(get_db), _a: User = Depends(require_editor)):
    """Delete a saved timetable"""
    try:
        row = db.query(SavedTimetable).filter(SavedTimetable.id == id, SavedTimetable.workspace_id == _a.workspace_id).first()
        if not row:
            raise HTTPException(status_code=404, detail="Timetable not found")
        if not in_scope(_a, row.department_id, row.cluster, row.workspace_id):
            raise HTTPException(status_code=403, detail="Outside your department/cluster")
        db.delete(row)
        db.commit()
        logger.info(f"[OK] Deleted timetable {id}")
        return {"message": "Deleted"}
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"[ERROR] Failed to delete timetable {id}: {str(e)}")
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/search")
def search_timetables(
    academic_year: Optional[str] = None,
    department_id: Optional[int] = None,
    semester: Optional[int] = None,
    cluster: Optional[int] = None,
    section_id: Optional[int] = None,
    is_archived: Optional[bool] = None,
    db: Session = Depends(get_db),
    _u: User = Depends(get_current_user)
):
    """Search and filter saved timetables"""
    try:
        print(f"[SEARCH] academic_year={academic_year}, semester={semester}, department_id={department_id}, cluster={cluster}, section_id={section_id}, is_archived={is_archived}")

        query = db.query(SavedTimetable).filter(SavedTimetable.workspace_id == _u.workspace_id)
        if _u.role != "admin" and _u.department_id is None:
            return []
        if _u.role != "admin":
            query = query.filter(SavedTimetable.department_id == _u.department_id)
            if _u.cluster is not None:
                query = query.filter(SavedTimetable.cluster == _u.cluster)

        if academic_year:
            query = query.filter(SavedTimetable.academic_year == academic_year)

        if semester is not None:
            query = query.filter(SavedTimetable.semester == semester)

        if department_id is not None:
            query = query.filter(SavedTimetable.department_id == department_id)

        if cluster is not None:
            query = query.filter(SavedTimetable.cluster == cluster)

        if section_id:
            query = query.filter(SavedTimetable.section_id == section_id)

        if is_archived is not None:
            query = query.filter(SavedTimetable.is_archived == is_archived)

        results = query.order_by(SavedTimetable.created_at.desc()).all()
        logger.info(f"[OK] Search returned {len(results)} results")

        return [_serialize(r) for r in results]
    except Exception as e:
        logger.error(f"[ERROR] Search failed: {str(e)}")
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/{id}")
def get_saved(id: int, db: Session = Depends(get_db), _u: User = Depends(get_current_user)):
    """Get a specific saved timetable."""
    row = db.query(SavedTimetable).filter(
        SavedTimetable.id == id,
        SavedTimetable.workspace_id == _u.workspace_id,
    ).first()
    if not row:
        raise HTTPException(status_code=404, detail="Timetable not found")
    if not in_scope(_u, row.department_id, row.cluster, row.workspace_id):
        raise HTTPException(status_code=403, detail="Outside your department/cluster")
    return _serialize(row)


@router.get("/busy-slots")
def busy_slots(
    academic_year: str,
    parity: str,                       # "odd" or "even"
    exclude_section_id: Optional[int] = None,
    db: Session = Depends(get_db),
    _u: User = Depends(get_current_user),
):
    """Faculty- and room-occupied slots this term, from the latest non-archived
    timetable of each section plus active additional classes."""
    if _u.role != "admin" and _u.department_id is None:
        return []
    want_odd = parity.lower() == "odd"
    rows = db.query(SavedTimetable).filter(
            SavedTimetable.workspace_id == _u.workspace_id,
            SavedTimetable.is_archived.isnot(True),
            or_(SavedTimetable.type == "section", SavedTimetable.type.is_(None)),
            or_(SavedTimetable.academic_year.is_(None), SavedTimetable.academic_year == "", SavedTimetable.academic_year == academic_year),
            SavedTimetable.section_id.isnot(None),
        ).order_by(SavedTimetable.id.desc()).all()
    latest = {}
    for r in rows:                     # newest first, so the first one seen wins
        if r.semester is None or (r.semester % 2 == 1) != want_odd:
            continue
        latest.setdefault(r.section_id, r)

    shared_faculty_ids = set()
    shared_room_ids = set()
    if _u.role != "admin":
        shared_faculty_ids = {
            f.id for f in db.query(Faculty).filter(
                Faculty.workspace_id == _u.workspace_id,
                or_(
                    Faculty.department_id.is_(None),
                    and_(Faculty.department_id == _u.department_id, Faculty.cluster.is_(None)),
                ),
            ).all()
        }
        shared_room_ids = {
            rm.id for rm in db.query(Room).filter(
                Room.workspace_id == _u.workspace_id,
                or_(
                    Room.department_id.is_(None),
                    and_(Room.department_id == _u.department_id, Room.cluster.is_(None)),
                ),
            ).all()
        }

    out = []
    for sid, r in latest.items():
        if exclude_section_id is not None and sid == exclude_section_id:
            continue
        own_scope = in_scope(_u, r.department_id, r.cluster, r.workspace_id)
        try:
            entries = json.loads(r.timetable_data) if r.timetable_data else []
        except Exception:
            continue
        for e in entries:
            units = ([e.get("batchA") or {}, e.get("batchB") or {}]
                     if e.get("isBatchSplit") else [e])
            for unit in units:
                unit_room_id = unit.get("room_id", unit.get("roomId")) or r.room_id
                raw_ids = unit.get("faculty_ids")
                if raw_ids is None:
                    one = unit.get("faculty_id", unit.get("facultyId"))
                    raw_ids = [one] if one is not None else []
                unit_faculty_ids = [int(v) for v in raw_ids if str(v).strip().isdigit()]
                name = unit.get("facultyName") or ("" if e.get("isBatchSplit") else e.get("facultyName"))
                names = [f.strip() for f in (name or "").split("/") if f.strip() and f.strip() not in ("—", "-")]
                uses_shared = (
                    any(fid in shared_faculty_ids for fid in unit_faculty_ids)
                    or unit_room_id in shared_room_ids
                )
                if not own_scope and not uses_shared:
                    continue
                label = (
                    r.label if own_scope
                    else ("Another cluster" if r.department_id == _u.department_id else "Other department/cluster")
                )
                if own_scope:
                    emit_faculty_ids = unit_faculty_ids
                    emit_names = names
                    emit_room_id = unit_room_id
                else:
                    emit_faculty_ids = [fid for fid in unit_faculty_ids if fid in shared_faculty_ids]
                    emit_names = names if (len(emit_faculty_ids) == len(unit_faculty_ids) and emit_faculty_ids) else []
                    emit_room_id = unit_room_id if unit_room_id in shared_room_ids else None
                if emit_names:
                    for f in emit_names:
                        out.append({
                            "faculty": f,
                            "faculty_ids": emit_faculty_ids,
                            "room_id": emit_room_id,
                            "day": e.get("day"),
                            "time": e.get("time"),
                            "span": e.get("span", 1),
                            "section_id": sid,
                            "section_label": label,
                        })
                elif emit_room_id is not None or emit_faculty_ids:
                    out.append({
                        "faculty": "",
                        "faculty_ids": emit_faculty_ids,
                        "room_id": emit_room_id,
                        "day": e.get("day"),
                        "time": e.get("time"),
                        "span": e.get("span", 1),
                        "section_id": sid,
                        "section_label": label,
                    })

    additional_rows = db.query(AdditionalClass).filter(
        AdditionalClass.workspace_id == _u.workspace_id,
        or_(AdditionalClass.status.is_(None), AdditionalClass.status.notin_(("cancelled", "completed"))),
        or_(AdditionalClass.academic_year.is_(None), AdditionalClass.academic_year == "", AdditionalClass.academic_year == academic_year),
    ).all()
    for ac in additional_rows:
        if ac.semester is not None and (ac.semester % 2 == 1) != want_odd:
            continue
        ac_sections = [int(v) for v in (ac.section_ids or []) if str(v).strip().isdigit()]
        own_scope = in_scope(_u, ac.department_id, ac.cluster, ac.workspace_id)
        uses_shared = (ac.faculty_id in shared_faculty_ids) or (ac.room_id in shared_room_ids)
        if not own_scope and not uses_shared:
            continue
        target_sid = next((s for s in ac_sections if exclude_section_id is None or s != exclude_section_id), ac_sections[0] if ac_sections else f"ac-{ac.id}")
        share_faculty = own_scope or (ac.faculty_id in shared_faculty_ids)
        share_room = own_scope or (ac.room_id in shared_room_ids)
        out.append({
            "faculty": (ac.faculty_name or "") if share_faculty else "",
            "faculty_ids": ([ac.faculty_id] if ac.faculty_id is not None and share_faculty else []),
            "room_id": ac.room_id if share_room else None,
            "day": ac.day,
            "time": ac.time,
            "span": ac.duration_slots or 1,
            "section_id": target_sid,
            "section_label": (
                f"Extra: {ac.title}" if own_scope
                else ("Another cluster" if ac.department_id == _u.department_id else "Other department/cluster")
            ),
        })
    return out


@router.patch("/{id}")
def update_saved(id: int, data: dict, db: Session = Depends(get_db), _a: User = Depends(require_editor)):
    """Update a saved timetable (archive/restore functionality)"""
    try:
        row = db.query(SavedTimetable).filter(
            SavedTimetable.id == id, SavedTimetable.workspace_id == _a.workspace_id
        ).first()
        if not row:
            raise HTTPException(status_code=404, detail="Timetable not found")
        if not in_scope(_a, row.department_id, row.cluster, row.workspace_id):
            raise HTTPException(status_code=403, detail="Outside your department/cluster")

        # ✅ Handle archive toggle
        if "is_archived" in data:
            want_archived = bool(data["is_archived"])
            if not want_archived and row.is_archived and row.type in (None, "section") and row.section_id:
                sec = db.query(Section).filter(
                    Section.id == row.section_id,
                    Section.workspace_id == _a.workspace_id,
                ).first()
                if not sec:
                    raise HTTPException(409, "Cannot restore timetable because its section no longer exists")
                lock_workspace_schedule(db, _a.workspace_id)
                validate_room_capacity(db, _a.workspace_id, row.room_id, row.total_students)
                normalized = validate_section_timetable(
                    db, _a, sec, row.room_id, _parse(row.timetable_data),
                    row.academic_year, row.semester if row.semester is not None else sec.semester,
                )
                row.timetable_data = json.dumps(normalized)
                if row.academic_year and row.semester is not None:
                    (db.query(SavedTimetable)
                       .filter(
                           SavedTimetable.id != row.id,
                           SavedTimetable.section_id == row.section_id,
                           SavedTimetable.workspace_id == _a.workspace_id,
                           SavedTimetable.academic_year == row.academic_year,
                           SavedTimetable.semester == row.semester,
                           SavedTimetable.is_archived.isnot(True),
                           or_(SavedTimetable.type == "section", SavedTimetable.type.is_(None)),
                       )
                       .update({"is_archived": True}, synchronize_session=False))
            row.is_archived = want_archived
            action = "archived" if want_archived else "restored"
            logger.info(f"[OK] Timetable {id} {action}")

        db.commit()
        db.refresh(row)
        return _serialize(row)
    except HTTPException:
        db.rollback()
        raise
    except Exception as e:
        db.rollback()
        logger.error(f"[ERROR] Failed to update timetable {id}: {str(e)}")
        raise HTTPException(status_code=500, detail=str(e))
