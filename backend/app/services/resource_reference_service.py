"""Reference checks for catalog records used by saved scheduling data."""

import json

from sqlalchemy import or_

from app.models.additional_class import AdditionalClass
from app.models.lab import Lab
from app.models.saved_timetable import SavedTimetable
from app.models.section import Section
from app.models.subject import Subject
from app.models.teaching_assignment import TeachingAssignment
from app.models.faculty import Faculty


def _payload(value):
    if isinstance(value, (list, dict)):
        return value
    try:
        return json.loads(value) if value else []
    except Exception:
        return None


def _entry_units(entries):
    for entry in entries:
        if not isinstance(entry, dict):
            continue
        if entry.get("isBatchSplit"):
            units = [entry.get("batchA") or {}, entry.get("batchB") or {}]
        else:
            units = [entry]
        for unit in units:
            if isinstance(unit, dict):
                yield entry, unit


def subject_reference(db, subject: Subject) -> str | None:
    name = subject.subject_name.strip().casefold()
    ta_query = db.query(TeachingAssignment.id).filter(
        TeachingAssignment.workspace_id == subject.workspace_id,
        TeachingAssignment.subject_name.ilike(subject.subject_name.strip()),
    )
    if subject.department_id is not None:
        ta_query = ta_query.join(Section, Section.id == TeachingAssignment.section_id).filter(
            or_(Section.department_id == subject.department_id, Section.department_id.is_(None))
        )
        if subject.cluster is not None:
            ta_query = ta_query.filter(or_(Section.cluster == subject.cluster, Section.cluster.is_(None)))
    if ta_query.first():
        return "a teaching assignment"

    ac_query = db.query(AdditionalClass.id).filter(
        AdditionalClass.workspace_id == subject.workspace_id,
        or_(AdditionalClass.status.is_(None), AdditionalClass.status.notin_(("cancelled", "completed"))),
        AdditionalClass.subject_name.ilike(subject.subject_name.strip()),
    )
    if subject.department_id is not None:
        ac_query = ac_query.filter(
            or_(AdditionalClass.department_id == subject.department_id, AdditionalClass.department_id.is_(None))
        )
        if subject.cluster is not None:
            ac_query = ac_query.filter(or_(AdditionalClass.cluster == subject.cluster, AdditionalClass.cluster.is_(None)))
    if ac_query.first():
        return "an active additional class"

    tt_query = db.query(SavedTimetable).filter(
        SavedTimetable.workspace_id == subject.workspace_id,
        SavedTimetable.is_archived.isnot(True),
    )
    if subject.department_id is not None:
        tt_query = tt_query.filter(
            or_(SavedTimetable.department_id == subject.department_id, SavedTimetable.department_id.is_(None))
        )
        if subject.cluster is not None:
            tt_query = tt_query.filter(or_(SavedTimetable.cluster == subject.cluster, SavedTimetable.cluster.is_(None)))
    rows = tt_query.all()
    for row in rows:
        entries = _payload(row.timetable_data)
        if entries is None:
            return "an unreadable active saved timetable"
        for entry, unit in _entry_units(entries):
            scheduled_name = str(unit.get("subject") or entry.get("subject") or "").strip().casefold()
            if scheduled_name == name:
                return "an active saved timetable"
    return None


def lab_reference(db, lab: Lab) -> str | None:
    name = lab.lab_name.strip().casefold()
    fac_query = db.query(Faculty).filter(
        Faculty.workspace_id == lab.workspace_id,
        Faculty.labs.isnot(None),
    )
    if lab.department_id is not None:
        fac_query = fac_query.filter(
            or_(Faculty.department_id == lab.department_id, Faculty.department_id.is_(None))
        )
        if lab.cluster is not None:
            fac_query = fac_query.filter(or_(Faculty.cluster == lab.cluster, Faculty.cluster.is_(None)))
    for faculty in fac_query.all():
        if name in {item.strip().casefold() for item in (faculty.labs or "").split(",") if item.strip()}:
            return "a faculty lab assignment"

    ac_query = db.query(AdditionalClass.id).filter(
        AdditionalClass.workspace_id == lab.workspace_id,
        or_(AdditionalClass.status.is_(None), AdditionalClass.status.notin_(("cancelled", "completed"))),
        AdditionalClass.subject_name.ilike(lab.lab_name.strip()),
    )
    if lab.department_id is not None:
        ac_query = ac_query.filter(
            or_(AdditionalClass.department_id == lab.department_id, AdditionalClass.department_id.is_(None))
        )
        if lab.cluster is not None:
            ac_query = ac_query.filter(or_(AdditionalClass.cluster == lab.cluster, AdditionalClass.cluster.is_(None)))
    if ac_query.first():
        return "an active additional class"

    tt_query = db.query(SavedTimetable).filter(
        SavedTimetable.workspace_id == lab.workspace_id,
        SavedTimetable.is_archived.isnot(True),
    )
    if lab.department_id is not None:
        tt_query = tt_query.filter(
            or_(SavedTimetable.department_id == lab.department_id, SavedTimetable.department_id.is_(None))
        )
        if lab.cluster is not None:
            tt_query = tt_query.filter(or_(SavedTimetable.cluster == lab.cluster, SavedTimetable.cluster.is_(None)))
    rows = tt_query.all()
    for row in rows:
        entries = _payload(row.timetable_data)
        if entries is None:
            return "an unreadable active saved timetable"
        for entry, unit in _entry_units(entries):
            scheduled_name = str(unit.get("subject") or entry.get("subject") or "").strip().casefold()
            if (entry.get("isLab") or unit.get("isLab")) and scheduled_name == name:
                return "an active saved timetable"
    return None
