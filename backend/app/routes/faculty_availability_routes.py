from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session
from app.database.db import SessionLocal
from app.models.faculty_availability import FacultyAvailability
from app.models.faculty import Faculty
from app.models.user import User
from app.models.saved_timetable import SavedTimetable
from app.models.additional_class import AdditionalClass
from app.models.institution_config import InstitutionConfig
from pydantic import BaseModel
from typing import List, Optional
from app.routes.auth_routes import get_current_user, require_editor, in_scope
from app.services.schedule_validation_service import (
    _additional_reservations,
    _clock_minutes,
    _saved_reservations,
    lock_workspace_schedule,
    normalize_availability_window,
)

router = APIRouter(dependencies=[Depends(get_current_user)])

def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


class AvailabilitySlot(BaseModel):
    day:        str
    start_time: str
    end_time:   str
    available:  bool = True


class AvailabilityCreate(BaseModel):
    slots: List[AvailabilitySlot]


def _faculty_for_user(db: Session, faculty_id: int, user: User, *, write: bool = False):
    faculty = db.query(Faculty).filter(
        Faculty.id == faculty_id, Faculty.workspace_id == user.workspace_id
    ).first()
    if not faculty:
        raise HTTPException(404, "Faculty not found")
    shared_visible = (
        user.department_id is not None
        and faculty.department_id in (None, user.department_id)
        and faculty.cluster is None
    )
    if not shared_visible and not in_scope(user, faculty.department_id, faculty.cluster, faculty.workspace_id):
        raise HTTPException(403, "Faculty is outside your department/cluster")
    if write and shared_visible and user.role != "admin":
        raise HTTPException(403, "Only an admin can change shared faculty availability")
    return faculty


@router.get("/faculty/{faculty_id}/availability")
def get_availability(faculty_id: int, db: Session = Depends(get_db), me: User = Depends(get_current_user)):
    _faculty_for_user(db, faculty_id, me)
    rows = db.query(FacultyAvailability).filter(
        FacultyAvailability.workspace_id == me.workspace_id,
        FacultyAvailability.faculty_id == faculty_id
    ).all()
    return rows


@router.post("/faculty/{faculty_id}/availability")
def set_availability(
    faculty_id: int,
    data: AvailabilityCreate,
    db: Session = Depends(get_db),
    me: User = Depends(require_editor),
):
    _faculty_for_user(db, faculty_id, me, write=True)
    lock_workspace_schedule(db, me.workspace_id)
    config = db.query(InstitutionConfig).filter(
        InstitutionConfig.workspace_id == me.workspace_id
    ).first()
    working_days_map = {day.casefold(): day for day in (config.working_days or [])} if config else {}
    normalized = []
    for slot in data.slots:
        canon_day = working_days_map.get(slot.day.strip().casefold())
        if not canon_day:
            raise HTTPException(400, f"{slot.day} is not a configured working day")
        try:
            start, end = normalize_availability_window(db, me.workspace_id, slot.start_time, slot.end_time)
        except ValueError as exc:
            raise HTTPException(400, f"Invalid availability time: {exc}")
        if end <= start:
            raise HTTPException(400, "Availability end time must be after its start time")
        norm_start = f"{start // 60:02d}:{start % 60:02d}"
        norm_end = f"{end // 60:02d}:{end % 60:02d}"
        normalized.append({
            "day": canon_day,
            "start": start,
            "end": end,
            "start_time": norm_start,
            "end_time": norm_end,
            "available": slot.available,
        })
    for i, left in enumerate(normalized):
        for right in normalized[i + 1:]:
            if left["day"].casefold() == right["day"].casefold() and left["start"] < right["end"] and right["start"] < left["end"]:
                raise HTTPException(400, "Availability windows for the same day cannot overlap")

    blocked = [slot for slot in normalized if not slot["available"]]
    if blocked:
        saved_rows = db.query(SavedTimetable).filter(
            SavedTimetable.workspace_id == me.workspace_id,
            SavedTimetable.is_archived.isnot(True),
            SavedTimetable.section_id.isnot(None),
        ).all()
        reservations = _saved_reservations(db, me.workspace_id, saved_rows)
        reservations.extend(_additional_reservations(db, me.workspace_id, None))
        for window in blocked:
            if any(
                faculty_id in reservation["faculty_ids"]
                and reservation["day"].casefold() == window["day"].casefold()
                and window["start"] < reservation["end"]
                and reservation["start"] < window["end"]
                for reservation in reservations
            ):
                raise HTTPException(409, "Cannot mark a slot unavailable while a saved timetable or additional class uses it")

    # Delete existing availability for this faculty
    db.query(FacultyAvailability).filter(
        FacultyAvailability.workspace_id == me.workspace_id,
        FacultyAvailability.faculty_id == faculty_id
    ).delete()

    # Insert new slots (persisting normalized day and HH:MM times)
    for slot in normalized:
        row = FacultyAvailability(
            workspace_id=me.workspace_id,
            faculty_id = faculty_id,
            day        = slot["day"],
            start_time = slot["start_time"],
            end_time   = slot["end_time"],
            available  = slot["available"],
        )
        db.add(row)

    db.commit()
    return {"message": "Availability updated", "slots": len(normalized)}


@router.delete("/faculty/{faculty_id}/availability")
def delete_availability(faculty_id: int, db: Session = Depends(get_db), me: User = Depends(require_editor)):
    _faculty_for_user(db, faculty_id, me, write=True)
    lock_workspace_schedule(db, me.workspace_id)
    db.query(FacultyAvailability).filter(
        FacultyAvailability.workspace_id == me.workspace_id,
        FacultyAvailability.faculty_id == faculty_id
    ).delete()
    db.commit()
    return {"message": "Availability cleared"}
