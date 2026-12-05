from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session
from typing import Optional
from app.database.db import SessionLocal
from app.models.faculty import Faculty
from app.models.room import Room
from app.models.section import Section
from app.models.subject import Subject
from app.models.timeslot import TimeSlot
from app.models.user import User
from app.models.audit_log import AuditLog
from app.models.lab import Lab
from app.models.saved_timetable import SavedTimetable
from app.models.saved_faculty_tt import SavedFacultyTT
from app.models.additional_class import AdditionalClass
from app.models.faculty_availability import FacultyAvailability
from app.models.teaching_assignment import TeachingAssignment
from app.routes.auth_routes import require_admin, get_current_user
from app.services.resource_lock_service import lock_workspace_resource
from app.services.schedule_validation_service import lock_workspace_schedule

router = APIRouter()

def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


@router.delete("/clear-all")
def clear_all(db: Session = Depends(get_db), _admin: User = Depends(require_admin)):
    """Delete all data from all tables — use with caution."""
    workspace_id = _admin.workspace_id
    lock_workspace_schedule(db, workspace_id)
    for namespace in (741922, 741923, 741924, 741925, 741926, 741927, 741928):
        lock_workspace_resource(db, namespace, workspace_id)
    db.query(SavedFacultyTT).filter(SavedFacultyTT.workspace_id == workspace_id).delete(synchronize_session=False)
    db.query(SavedTimetable).filter(SavedTimetable.workspace_id == workspace_id).delete(synchronize_session=False)
    db.query(AdditionalClass).filter(AdditionalClass.workspace_id == workspace_id).delete(synchronize_session=False)
    db.query(FacultyAvailability).filter(FacultyAvailability.workspace_id == workspace_id).delete(synchronize_session=False)
    db.query(TeachingAssignment).filter(TeachingAssignment.workspace_id == workspace_id).delete(synchronize_session=False)
    db.query(Lab).filter(Lab.workspace_id == workspace_id).delete(synchronize_session=False)
    db.query(TimeSlot).filter(TimeSlot.workspace_id == workspace_id).delete(synchronize_session=False)
    db.query(Section).filter(Section.workspace_id == workspace_id).delete(synchronize_session=False)
    db.query(User).filter(User.workspace_id == workspace_id).update({User.faculty_id: None}, synchronize_session=False)
    db.query(Subject).filter(Subject.workspace_id == workspace_id).delete(synchronize_session=False)
    db.query(Faculty).filter(Faculty.workspace_id == workspace_id).delete(synchronize_session=False)
    db.query(Room).filter(Room.workspace_id == workspace_id).delete(synchronize_session=False)
    db.commit()
    return {"message": "All data cleared successfully"}


@router.get("/stats")
def get_stats(db: Session = Depends(get_db), _user: User = Depends(get_current_user)):
    """Return counts of all entities for dashboard."""
    workspace_id = _user.workspace_id
    def scoped(model):
        query = db.query(model).filter(model.workspace_id == workspace_id)
        if _user.role != "admin":
            if _user.department_id is None or not hasattr(model, "department_id"):
                return query.filter(model.id == -1)
            query = query.filter(model.department_id == _user.department_id)
            if _user.cluster is not None and hasattr(model, "cluster"):
                query = query.filter(model.cluster == _user.cluster)
        return query
    return {
        "faculty":   scoped(Faculty).count(),
        "rooms":     scoped(Room).count(),
        "sections":  scoped(Section).count(),
        "subjects":  scoped(Subject).count(),
        "timeslots": db.query(TimeSlot).filter(TimeSlot.workspace_id == workspace_id).count(),
        "users":     db.query(User).filter(User.workspace_id == workspace_id).count() if _user.role == "admin" else 0,
    }


@router.get("/audit-logs")
def get_audit_logs(limit: int = Query(10, ge=1, le=500), db: Session = Depends(get_db), _user: User = Depends(require_admin)):
    """Return the most recent audit log entries, newest first."""
    logs = (
        db.query(AuditLog)
        .filter(AuditLog.workspace_id == _user.workspace_id)
        .order_by(AuditLog.timestamp.desc())
        .limit(limit)
        .all()
    )
    return [
        {
            "id": log.id,
            "action": log.action,
            "entity_type": log.entity_type,
            "entity_id": log.entity_id,
            "description": log.description,
            "timestamp": log.timestamp.isoformat() if log.timestamp else None,
        }
        for log in logs
    ]
