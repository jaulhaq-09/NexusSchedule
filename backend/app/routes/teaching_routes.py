"""
app/routes/teaching_routes.py
Per-term teaching assignments (section + subject -> faculty).
Read: any logged-in user (limited to their own department/cluster).
Write: admin, or the coordinator of that section's department + cluster.
"""
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy.orm import Session

from app.database.db import get_db
from app.models.teaching_assignment import TeachingAssignment
from app.models.section import Section
from app.models.user import User
from app.models.faculty import Faculty
from app.models.subject import Subject
from app.models.lab import Lab
from app.routes.auth_routes import get_current_user, require_editor, in_scope
from app.services.resource_lock_service import lock_workspace_resource
from sqlalchemy import func, or_

router = APIRouter(
    prefix="/teaching-assignments",
    tags=["Teaching Assignments"],
    dependencies=[Depends(get_current_user)],
)


class AssignmentIn(BaseModel):
    academic_year: str
    parity: str                      # "odd" | "even"
    section_id: int
    subject_name: str
    kind: str = "theory"             # "theory" | "lab"
    faculty_id: Optional[int] = None  # null / 0 = clear the assignment
    hours_per_week: Optional[int] = None


def _check_values(parity: str, kind: str):
    if parity not in ("odd", "even"):
        raise HTTPException(400, "parity must be 'odd' or 'even'")
    if kind not in ("theory", "lab"):
        raise HTTPException(400, "kind must be 'theory' or 'lab'")


@router.get("")
@router.get("/")
def list_assignments(
    academic_year: str,
    parity: str,
    section_id: Optional[int] = None,
    db: Session = Depends(get_db),
    me: User = Depends(get_current_user),
):
    _check_values(parity, "theory")
    q = db.query(TeachingAssignment).filter(
        TeachingAssignment.workspace_id == me.workspace_id,
        TeachingAssignment.academic_year == academic_year,
        TeachingAssignment.parity == parity,
    )
    if section_id is not None:
        q = q.filter(TeachingAssignment.section_id == section_id)

    rows = q.all()

    # Scope: a department / cluster user only sees assignments of their own sections.
    if me.role != "admin":
        if me.department_id is None:
            return []
        sec_ids = {r.section_id for r in rows}
        secs = {s.id: s for s in db.query(Section).filter(
            Section.workspace_id == me.workspace_id, Section.id.in_(sec_ids)
        ).all()} if sec_ids else {}
        rows = [
            r for r in rows
            if r.section_id in secs and in_scope(me, secs[r.section_id].department_id,
                                                 secs[r.section_id].cluster, secs[r.section_id].workspace_id)
        ]
    return [r.to_dict() for r in rows]


@router.put("")
@router.put("/")
def set_assignment(
    data: AssignmentIn,
    db: Session = Depends(get_db),
    me: User = Depends(require_editor),
):
    _check_values(data.parity, data.kind)

    sec = db.query(Section).filter(
        Section.id == data.section_id, Section.workspace_id == me.workspace_id
    ).first()
    if not sec:
        raise HTTPException(404, "Section not found")
    if not in_scope(me, sec.department_id, sec.cluster, sec.workspace_id):
        raise HTTPException(403, "This section is outside your department/cluster")

    expected_parity = "odd" if (sec.semester % 2 == 1) else "even"
    if data.parity != expected_parity:
        raise HTTPException(400, f"Section {sec.section_name} (semester {sec.semester}) belongs to '{expected_parity}' parity, not '{data.parity}'")

    subject = (data.subject_name or "").strip()
    if not subject:
        raise HTTPException(400, "subject_name is required")
    if not data.academic_year.strip():
        raise HTTPException(400, "academic_year is required")
    if data.hours_per_week is not None and data.hours_per_week < 1:
        raise HTTPException(400, "hours_per_week must be positive")
    lock_workspace_resource(db, 741927, me.workspace_id)

    if data.kind == "theory":
        subject_exists = db.query(Subject.id).filter(
            Subject.workspace_id == me.workspace_id,
            func.lower(func.trim(Subject.subject_name)) == subject.casefold(),
            func.upper(func.coalesce(Subject.subject_type, "THEORY")) == "THEORY",
            or_(Subject.department_id == sec.department_id, Subject.department_id.is_(None)),
            or_(Subject.cluster == sec.cluster, Subject.cluster.is_(None)),
            or_(Subject.semester.is_(None), Subject.semester == sec.semester),
        ).first()
        if not subject_exists:
            raise HTTPException(400, "Theory subject is not available to this department and semester")
    else:
        lab_exists = db.query(Lab.id).filter(
            Lab.workspace_id == me.workspace_id,
            func.lower(func.trim(Lab.lab_name)) == subject.casefold(),
            or_(Lab.department_id == sec.department_id, Lab.department_id.is_(None)),
            or_(Lab.cluster == sec.cluster, Lab.cluster.is_(None)),
        ).first()
        lab_subject_exists = db.query(Subject.id).filter(
            Subject.workspace_id == me.workspace_id,
            func.lower(func.trim(Subject.subject_name)) == subject.casefold(),
            func.upper(Subject.subject_type) == "LAB",
            or_(Subject.department_id == sec.department_id, Subject.department_id.is_(None)),
            or_(Subject.cluster == sec.cluster, Subject.cluster.is_(None)),
            or_(Subject.semester.is_(None), Subject.semester == sec.semester),
        ).first()
        if not lab_exists and not lab_subject_exists:
            raise HTTPException(400, "Lab is not available to this department and semester")

    row = db.query(TeachingAssignment).filter(
        TeachingAssignment.workspace_id == me.workspace_id,
        TeachingAssignment.academic_year == data.academic_year,
        TeachingAssignment.parity == data.parity,
        TeachingAssignment.section_id == data.section_id,
        func.lower(func.trim(TeachingAssignment.subject_name)) == subject.casefold(),
        TeachingAssignment.kind == data.kind,
    ).first()

    # Clearing
    if not data.faculty_id:
        if row:
            db.delete(row)
            db.commit()
        return {"cleared": True}

    faculty = db.query(Faculty).filter(
        Faculty.id == data.faculty_id,
        Faculty.workspace_id == me.workspace_id,
    ).first()
    if not faculty:
        raise HTTPException(400, "Faculty record is outside your workspace")
    if faculty.department_id not in (None, sec.department_id):
        raise HTTPException(403, "Faculty is outside the selected department")
    if faculty.cluster not in (None, sec.cluster):
        raise HTTPException(403, "Faculty is assigned to another cluster")

    if row:
        row.faculty_id = data.faculty_id
        if data.hours_per_week is not None:
            row.hours_per_week = data.hours_per_week
    else:
        row = TeachingAssignment(
            workspace_id=me.workspace_id,
            academic_year=data.academic_year,
            parity=data.parity,
            section_id=data.section_id,
            subject_name=subject,
            kind=data.kind,
            faculty_id=data.faculty_id,
            hours_per_week=data.hours_per_week,
        )
        db.add(row)
    db.commit()
    db.refresh(row)
    return row.to_dict()
