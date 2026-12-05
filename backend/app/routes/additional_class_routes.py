from fastapi import APIRouter, HTTPException, Depends
from sqlalchemy import or_
from sqlalchemy.orm import Session
from pydantic import BaseModel
from typing import List, Optional, Dict
from datetime import datetime
from app.database.db import get_db
from app.models.additional_class import AdditionalClass
from app.models.user import User
from app.models.faculty import Faculty
from app.models.room import Room
from app.models.section import Section
from app.models.institution_config import InstitutionConfig
from app.routes.auth_routes import require_editor, get_current_user, in_scope
from app.services.schedule_validation_service import (
    _existing_schedule_reservations,
    _interval,
    check_additional_class_slot_grid,
    lock_workspace_schedule,
    validate_additional_class,
)

router = APIRouter(prefix="/api/additional-classes", tags=["additional_classes"], dependencies=[Depends(get_current_user)])

# Pydantic models
class AdditionalClassCreate(BaseModel):
    title: str
    reason: str
    subject_name: str
    faculty_id: int
    faculty_name: str
    room_id: int
    room_name: str
    day: str
    time: str
    duration_slots: int
    section_ids: List[int]
    academic_year: Optional[str] = None
    student_group_name: Optional[str] = ""
    failed_students_count: Optional[int] = 0
    remarks: Optional[str] = ""
    status: Optional[str] = "scheduled"

class AdditionalClassSlot(BaseModel):
    day: str
    time: str

class AdditionalClassBulkCreate(BaseModel):
    title: str
    reason: str
    subject_name: str
    faculty_id: int
    room_id: int
    duration_slots: int
    section_ids: List[int]
    slots: List[AdditionalClassSlot]
    academic_year: Optional[str] = None
    student_group_name: Optional[str] = ""
    failed_students_count: Optional[int] = 0
    remarks: Optional[str] = ""

class AdditionalClassUpdate(BaseModel):
    title: Optional[str] = None
    reason: Optional[str] = None
    status: Optional[str] = None
    remarks: Optional[str] = None

class AvailabilityCheck(BaseModel):
    section_ids: List[int]
    faculty_name: Optional[str] = None
    faculty_id: Optional[int] = None
    room_id: int
    duration: int
    academic_year: Optional[str] = None

class StatusUpdate(BaseModel):
    status: str

def check_slot_availability(db: Session, user: User, section_ids: List[int], faculty_id: int,
                            room_id: int, day: str, time: str, duration: int,
                            academic_year: Optional[str] = None, semester: Optional[int] = None) -> Dict:
    return validate_additional_class(
        db, user.workspace_id, academic_year, section_ids, faculty_id, room_id,
        day, time, duration, semester,
    )

@router.post("")
async def create_additional_class(ac: AdditionalClassCreate, db: Session = Depends(get_db), _a: User = Depends(require_editor)):
    """Create a new additional class"""
    
    # Validate the data
    if not ac.section_ids:
        raise HTTPException(status_code=400, detail="At least one section is required")
    
    if not ac.subject_name:
        raise HTTPException(status_code=400, detail="Subject and faculty are required")
    sections = db.query(Section).filter(
        Section.workspace_id == _a.workspace_id,
        Section.id.in_(set(ac.section_ids)),
    ).all()
    if len(sections) != len(set(ac.section_ids)):
        raise HTTPException(400, "One or more sections are outside your workspace")
    owner_dept, owner_cluster = sections[0].department_id, sections[0].cluster
    if any(s.department_id != owner_dept or s.cluster != owner_cluster for s in sections):
        raise HTTPException(400, "An additional class must stay within one department and cluster")
    if any(s.semester != sections[0].semester for s in sections):
        raise HTTPException(400, "Selected sections must belong to the same semester")
    if any(not in_scope(_a, s.department_id, s.cluster, s.workspace_id) for s in sections):
        raise HTTPException(403, "A selected section is outside your department/cluster")
    faculty = db.query(Faculty).filter(
        Faculty.id == ac.faculty_id, Faculty.workspace_id == _a.workspace_id
    ).first()
    room = db.query(Room).filter(
        Room.id == ac.room_id, Room.workspace_id == _a.workspace_id
    ).first()
    if not faculty or not room:
        raise HTTPException(400, "Select faculty and room from your workspace")
    semester = sections[0].semester
    academic_year = (ac.academic_year or "").strip() or None
    lock_workspace_schedule(db, _a.workspace_id)
    availability = check_slot_availability(
        db, _a, ac.section_ids, ac.faculty_id, ac.room_id,
        ac.day, ac.time, ac.duration_slots, academic_year, semester,
    )
    if not availability["available"]:
        raise HTTPException(
            status_code=409, 
            detail=f"Slot not available. Conflicts: {', '.join(availability['reasons'])}"
        )
    
    # Create the class
    new_class = AdditionalClass(
        title=ac.title,
        reason=ac.reason,
        subject_name=ac.subject_name,
        faculty_id=ac.faculty_id,
        faculty_name=faculty.name,
        room_id=ac.room_id,
        room_name=room.room_name,
        day=ac.day,
        time=ac.time,
        duration_slots=ac.duration_slots,
        section_ids=sorted(set(ac.section_ids)),
        student_group_name=ac.student_group_name,
        failed_students_count=ac.failed_students_count,
        remarks=ac.remarks,
        status="scheduled",
        workspace_id=_a.workspace_id,
        department_id=owner_dept,
        cluster=owner_cluster,
        semester=semester,
        academic_year=academic_year,
    )
    
    db.add(new_class)
    db.commit()
    db.refresh(new_class)
    
    return {"message": "Additional class created successfully", "data": new_class.to_dict()}

@router.post("/bulk")
async def create_additional_classes(ac: AdditionalClassBulkCreate, db: Session = Depends(get_db), _a: User = Depends(require_editor)):
    """Create all selected extra-class slots atomically after validating each one."""
    if not ac.section_ids:
        raise HTTPException(400, "At least one section is required")
    if not ac.slots:
        raise HTTPException(400, "Select at least one time slot")
    if not ac.subject_name.strip():
        raise HTTPException(400, "Subject is required")

    section_ids = sorted(set(ac.section_ids))
    sections = db.query(Section).filter(
        Section.workspace_id == _a.workspace_id,
        Section.id.in_(section_ids),
    ).all()
    if len(sections) != len(section_ids):
        raise HTTPException(400, "One or more sections are outside your workspace")
    owner_dept, owner_cluster, semester = sections[0].department_id, sections[0].cluster, sections[0].semester
    if any(s.department_id != owner_dept or s.cluster != owner_cluster for s in sections):
        raise HTTPException(400, "An additional class must stay within one department and cluster")
    if any(s.semester != semester for s in sections):
        raise HTTPException(400, "Selected sections must belong to the same semester")
    if any(not in_scope(_a, s.department_id, s.cluster, s.workspace_id) for s in sections):
        raise HTTPException(403, "A selected section is outside your department/cluster")

    faculty = db.query(Faculty).filter(
        Faculty.id == ac.faculty_id, Faculty.workspace_id == _a.workspace_id
    ).first()
    room = db.query(Room).filter(
        Room.id == ac.room_id, Room.workspace_id == _a.workspace_id
    ).first()
    if not faculty or not room:
        raise HTTPException(400, "Select faculty and room from your workspace")

    unique_slots = []
    seen_slots = set()
    ranges = []
    for slot in ac.slots:
        slot_key = (slot.day, slot.time)
        if slot_key in seen_slots:
            raise HTTPException(400, f"Duplicate slot selected: {slot.day} {slot.time}")
        seen_slots.add(slot_key)
        try:
            start, end = _interval(db, _a.workspace_id, slot.day, slot.time, ac.duration_slots)
        except ValueError as exc:
            raise HTTPException(422, str(exc))
        if any(old_day == slot.day and start < old_end and old_start < end for old_day, old_start, old_end in ranges):
            raise HTTPException(409, f"Selected slots overlap on {slot.day}")
        ranges.append((slot.day, start, end))
        unique_slots.append(slot)

    academic_year = (ac.academic_year or "").strip() or None
    lock_workspace_schedule(db, _a.workspace_id)
    for slot in unique_slots:
        availability = check_slot_availability(
            db, _a, section_ids, ac.faculty_id, ac.room_id,
            slot.day, slot.time, ac.duration_slots, academic_year, semester,
        )
        if not availability["available"]:
            raise HTTPException(
                409,
                detail=f"{slot.day} {slot.time} is unavailable: {', '.join(availability['reasons'])}",
            )

    created = [
        AdditionalClass(
            title=ac.title,
            reason=ac.reason,
            subject_name=ac.subject_name.strip(),
            faculty_id=faculty.id,
            faculty_name=faculty.name,
            room_id=room.id,
            room_name=room.room_name,
            day=slot.day,
            time=slot.time,
            duration_slots=ac.duration_slots,
            section_ids=section_ids,
            student_group_name=ac.student_group_name,
            failed_students_count=ac.failed_students_count,
            remarks=ac.remarks,
            status="scheduled",
            workspace_id=_a.workspace_id,
            department_id=owner_dept,
            cluster=owner_cluster,
            semester=semester,
            academic_year=academic_year,
        )
        for slot in unique_slots
    ]
    try:
        db.add_all(created)
        db.commit()
        for row in created:
            db.refresh(row)
    except Exception:
        db.rollback()
        raise
    return {"message": "Additional classes created successfully", "data": [row.to_dict() for row in created]}

@router.get("")
async def get_all_additional_classes(db: Session = Depends(get_db), me: User = Depends(get_current_user)):
    """Get all additional classes"""
    query = db.query(AdditionalClass).filter(AdditionalClass.workspace_id == me.workspace_id)
    if me.role != "admin":
        if me.department_id is None:
            return {"data": []}
        query = query.filter(AdditionalClass.department_id == me.department_id)
        if me.cluster is not None:
            query = query.filter(AdditionalClass.cluster == me.cluster)
    classes = query.all()
    return {"data": [c.to_dict() for c in classes]}

@router.get("/{class_id}")
async def get_additional_class(class_id: int, db: Session = Depends(get_db), me: User = Depends(get_current_user)):
    """Get a specific additional class by ID"""
    ac = db.query(AdditionalClass).filter(AdditionalClass.id == class_id, AdditionalClass.workspace_id == me.workspace_id).first()
    
    if not ac:
        raise HTTPException(status_code=404, detail="Additional class not found")
    if not in_scope(me, ac.department_id, ac.cluster, ac.workspace_id):
        raise HTTPException(status_code=403, detail="Outside your department/cluster")
    
    return {"data": ac.to_dict()}

@router.put("/{class_id}")
async def update_additional_class(class_id: int, update: AdditionalClassUpdate, db: Session = Depends(get_db), _a: User = Depends(require_editor)):
    """Update an additional class"""
    ac = db.query(AdditionalClass).filter(AdditionalClass.id == class_id, AdditionalClass.workspace_id == _a.workspace_id).first()
    
    if not ac:
        raise HTTPException(status_code=404, detail="Additional class not found")
    if not in_scope(_a, ac.department_id, ac.cluster, ac.workspace_id):
        raise HTTPException(status_code=403, detail="Outside your department/cluster")
    
    # Update fields
    update_data = update.dict(exclude_unset=True)
    if "status" in update_data:
        valid_statuses = {"scheduled", "completed", "cancelled", "in_progress"}
        if update_data["status"] not in valid_statuses:
            raise HTTPException(400, f"Invalid status. Must be one of: {', '.join(sorted(valid_statuses))}")
        old_active = ac.status not in ("cancelled", "completed")
        new_active = update_data["status"] not in ("cancelled", "completed")
        if new_active and not old_active:
            if not ac.section_ids:
                raise HTTPException(409, "This class has no linked sections and cannot be reactivated safely")
            lock_workspace_schedule(db, _a.workspace_id)
            check = check_slot_availability(
                db, _a, ac.section_ids or [], ac.faculty_id, ac.room_id, ac.day, ac.time,
                ac.duration_slots or 1, ac.academic_year, ac.semester,
            )
            if not check["available"]:
                raise HTTPException(409, {"message": "Class conflicts must be resolved before reactivation", "conflicts": check["reasons"]})
    for key, value in update_data.items():
        if key == "academic_year":
            value = (value or "").strip() or None
        setattr(ac, key, value)
    
    ac.updated_at = datetime.utcnow()
    db.commit()
    db.refresh(ac)
    
    return {"message": "Additional class updated successfully", "data": ac.to_dict()}

@router.delete("/{class_id}")
async def delete_additional_class(class_id: int, db: Session = Depends(get_db), _a: User = Depends(require_editor)):
    """Delete an additional class"""
    ac = db.query(AdditionalClass).filter(AdditionalClass.id == class_id, AdditionalClass.workspace_id == _a.workspace_id).first()
    
    if not ac:
        raise HTTPException(status_code=404, detail="Additional class not found")
    if not in_scope(_a, ac.department_id, ac.cluster, ac.workspace_id):
        raise HTTPException(status_code=403, detail="Outside your department/cluster")
    
    db.delete(ac)
    db.commit()
    
    return {"message": "Additional class deleted successfully"}

@router.patch("/{class_id}/status")
async def update_status(class_id: int, status_update: StatusUpdate, db: Session = Depends(get_db), _a: User = Depends(require_editor)):
    """Update the status of an additional class"""
    ac = db.query(AdditionalClass).filter(AdditionalClass.id == class_id, AdditionalClass.workspace_id == _a.workspace_id).first()
    
    if not ac:
        raise HTTPException(status_code=404, detail="Additional class not found")
    if not in_scope(_a, ac.department_id, ac.cluster, ac.workspace_id):
        raise HTTPException(status_code=403, detail="Outside your department/cluster")
    
    valid_statuses = ["scheduled", "completed", "cancelled", "in_progress"]
    if status_update.status not in valid_statuses:
        raise HTTPException(
            status_code=400, 
            detail=f"Invalid status. Must be one of: {', '.join(valid_statuses)}"
        )
    
    if status_update.status in ("scheduled", "in_progress") and ac.status in ("cancelled", "completed"):
        if not ac.section_ids:
            raise HTTPException(409, "This class has no linked sections and cannot be reactivated safely")
        lock_workspace_schedule(db, _a.workspace_id)
        check = check_slot_availability(
            db, _a, ac.section_ids or [], ac.faculty_id, ac.room_id, ac.day, ac.time,
            ac.duration_slots or 1, ac.academic_year, ac.semester,
        )
        if not check["available"]:
            raise HTTPException(409, {"message": "Class conflicts must be resolved before reactivation", "conflicts": check["reasons"]})
    ac.status = status_update.status
    ac.updated_at = datetime.utcnow()
    db.commit()
    db.refresh(ac)
    
    return {"message": "Status updated successfully", "data": ac.to_dict()}

@router.post("/check-availability")
async def check_availability(check: AvailabilityCheck, db: Session = Depends(get_db), me: User = Depends(get_current_user)):
    """Check section, faculty, and room availability against saved schedules."""
    if not check.section_ids:
        raise HTTPException(400, "At least one section is required")
    sections = db.query(Section).filter(
        Section.workspace_id == me.workspace_id, Section.id.in_(set(check.section_ids))
    ).all()
    if len(sections) != len(set(check.section_ids)):
        raise HTTPException(400, "One or more sections are outside your workspace")
    if any(not in_scope(me, s.department_id, s.cluster, s.workspace_id) for s in sections):
        raise HTTPException(403, "A selected section is outside your department/cluster")
    owner_dept, owner_cluster, semester = sections[0].department_id, sections[0].cluster, sections[0].semester
    if any(s.department_id != owner_dept or s.cluster != owner_cluster for s in sections):
        raise HTTPException(400, "Selected sections must share one department and cluster")
    if any(s.semester != semester for s in sections):
        raise HTTPException(400, "Selected sections must belong to the same semester")
    faculty_id = check.faculty_id
    if faculty_id is None and check.faculty_name:
        matches = db.query(Faculty).filter(
            Faculty.workspace_id == me.workspace_id,
            Faculty.name.ilike(check.faculty_name.strip()),
        ).all()
        if len(matches) == 1:
            faculty_id = matches[0].id
    if faculty_id is None:
        raise HTTPException(400, "Select a faculty record from your workspace")
    faculty = db.query(Faculty).filter(
        Faculty.id == faculty_id, Faculty.workspace_id == me.workspace_id
    ).first()
    room = db.query(Room).filter(
        Room.id == check.room_id, Room.workspace_id == me.workspace_id
    ).first()
    if not faculty or not room:
        raise HTTPException(400, "Select faculty and room from this workspace")
    if faculty.department_id not in (None, owner_dept) or faculty.cluster not in (None, owner_cluster):
        raise HTTPException(400, "Faculty is outside the selected department or cluster")
    if room.department_id not in (None, owner_dept):
        raise HTTPException(400, "Room is outside the selected department")
    config = db.query(InstitutionConfig).filter(
        InstitutionConfig.workspace_id == me.workspace_id
    ).first()
    if not config:
        raise HTTPException(409, "Institution timetable structure is not configured")
    days = config.working_days or []
    periods = [
        f"{slot.get('start_time')} - {slot.get('end_time')}"
        for slot in (config.slot_template or []) if slot.get("slot_type") == "PERIOD"
    ]
    availability_grid = {}
    semester = sections[0].semester
    precomputed_existing = _existing_schedule_reservations(
        db, me.workspace_id, check.academic_year, semester, check.section_ids
    )
    for day in days:
        availability_grid[day] = {}
        for period in periods:
            availability_grid[day][period] = check_additional_class_slot_grid(
                db, me.workspace_id, check.academic_year, check.section_ids,
                faculty_id, check.room_id, day, period, check.duration,
                semester=semester, precomputed_existing=precomputed_existing,
            )
    return {"data": availability_grid}

@router.get("/section/{section_id}")
async def get_by_section(section_id: int, db: Session = Depends(get_db), me: User = Depends(get_current_user)):
    """Get all additional classes for a specific section"""
    section = db.query(Section).filter(Section.id == section_id, Section.workspace_id == me.workspace_id).first()
    if not section:
        raise HTTPException(404, "Section not found")
    if not in_scope(me, section.department_id, section.cluster, section.workspace_id):
        raise HTTPException(403, "Outside your department/cluster")
    classes = db.query(AdditionalClass).filter(
        AdditionalClass.workspace_id == me.workspace_id,
        or_(AdditionalClass.department_id == section.department_id, AdditionalClass.department_id.is_(None)),
    ).all()
    filtered = [
        c.to_dict() for c in classes
        if section_id in {int(v) for v in (c.section_ids or []) if str(v).strip().isdigit()}
    ]
    return {"data": filtered}

@router.get("/faculty/{faculty_id}")
async def get_by_faculty(faculty_id: int, db: Session = Depends(get_db), me: User = Depends(get_current_user)):
    """Get all additional classes for a specific faculty"""
    faculty = db.query(Faculty).filter(Faculty.id == faculty_id, Faculty.workspace_id == me.workspace_id).first()
    if not faculty:
        raise HTTPException(404, "Faculty not found")
    if me.role != "admin" and (me.department_id is None or faculty.department_id not in (None, me.department_id) or (me.cluster is not None and faculty.cluster not in (None, me.cluster))):
        raise HTTPException(403, "Outside your department/cluster")
    classes = db.query(AdditionalClass).filter(
        AdditionalClass.workspace_id == me.workspace_id,
        AdditionalClass.faculty_id == faculty_id
    ).all()
    if me.role != "admin":
        classes = [c for c in classes if in_scope(me, c.department_id, c.cluster, c.workspace_id)]
    return {"data": [c.to_dict() for c in classes]}
