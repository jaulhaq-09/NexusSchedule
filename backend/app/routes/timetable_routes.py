from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session
from typing import Optional
import json

from app.database.db import SessionLocal
from app.models.saved_timetable import SavedTimetable
from app.models.section import Section
from app.models.subject import Subject
from app.models.faculty import Faculty
from app.models.room import Room
from app.utils.logger import logger
from app.routes.auth_routes import get_current_user
from app.models.user import User
from sqlalchemy import or_

# ── Timetable read-only views /timetable/... ──
router = APIRouter(prefix="/timetable", dependencies=[Depends(get_current_user)])


def _entry_units(entry):
    if entry.get("isBatchSplit"):
        return [entry.get("batchA") or {}, entry.get("batchB") or {}]
    return [entry]


def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


# ─────────────────────────────────────────────────────────────
# GENERATOR ROUTES  /timetable/...
# ─────────────────────────────────────────────────────────────

@router.get("/view")
def view(day: Optional[str] = None, db: Session = Depends(get_db), me: User = Depends(get_current_user)):
    logger.info(f"📖 Viewing timetable entries" + (f" for day={day}" if day else " (all days)"))
    try:
        # Real timetables live in SavedTimetable.timetable_data (JSON), not the
        # Timetable ORM table — see today-workload for the same finding.
        saved_rows = db.query(SavedTimetable).filter(
            SavedTimetable.workspace_id == me.workspace_id,
            SavedTimetable.is_archived.isnot(True),
            or_(SavedTimetable.type == "section", SavedTimetable.type.is_(None)),
        )
        if me.role != "admin":
            if me.department_id is None:
                return []
            saved_rows = saved_rows.filter(SavedTimetable.department_id == me.department_id)
            if me.cluster is not None:
                saved_rows = saved_rows.filter(SavedTimetable.cluster == me.cluster)
        saved_rows = saved_rows.all()

        # Build subject_name -> is_core lookup once, so per-entry checks are cheap.
        core_subject_names = {}
        shared_dept_core_subject_names = {}
        shared_core_subject_names = set()
        for s in db.query(Subject).filter(
            Subject.workspace_id == me.workspace_id,
            Subject.is_core.is_(True),
        ).all():
            normalized_name = s.subject_name.strip().casefold()
            if s.department_id is None:
                shared_core_subject_names.add(normalized_name)
            elif s.cluster is None:
                shared_dept_core_subject_names.setdefault(s.department_id, set()).add(normalized_name)
            else:
                core_subject_names.setdefault((s.department_id, s.cluster), set()).add(normalized_name)

        result = []
        for row in saved_rows:
            section = db.query(Section).filter(Section.id == row.section_id, Section.workspace_id == me.workspace_id).first() if row.section_id else None
            room    = db.query(Room).filter(Room.id == row.room_id, Room.workspace_id == me.workspace_id).first() if row.room_id else None

            try:
                entries = json.loads(row.timetable_data) if row.timetable_data else []
            except Exception:
                continue

            for entry in entries:
                entry_day = entry.get("day")
                if day and entry_day != day.capitalize():
                    continue

                if entry.get("isBatchSplit"):
                    batch_a = entry.get("batchA") or {}
                    batch_b = entry.get("batchB") or {}
                    subject_name = " / ".join(filter(None, [batch_a.get("subject"), batch_b.get("subject")])) or None
                    faculty_name = " / ".join(filter(None, [batch_a.get("facultyName"), batch_b.get("facultyName")])) or None
                else:
                    subject_name = entry.get("subject")
                    faculty_name = entry.get("facultyName")
                result.append({
                    "id":          f"{row.id}-{entry_day}-{entry.get('time')}-{subject_name}",
                    "section":     section.section_name if section else row.label,
                    "subject":     subject_name,
                    "faculty":     faculty_name,
                    "room":        room.room_name if room else None,
                    "day":         entry_day,
                    "time":        entry.get("time"),
                    "span":        max(1, int(entry.get("span", 1) or 1)),
                    "is_lab":      bool(entry.get("isLab")),
                    "cluster":     row.cluster,
                    "semester":    row.semester,
                    "department_id": row.department_id,
                    "is_core": bool(subject_name) and any(
                        part.strip().casefold() in shared_core_subject_names
                        or part.strip().casefold() in shared_dept_core_subject_names.get(row.department_id, set())
                        or part.strip().casefold() in core_subject_names.get((row.department_id, row.cluster), set())
                        for part in subject_name.split("/") if part.strip()
                    ),
                })

        logger.info(f"✅ Viewing {len(result)} timetable entries" + (f" for {day}" if day else ""))
        return result
    except Exception as e:
        logger.error(f"❌ Error viewing timetable: {str(e)}")
        raise


@router.get("/today-workload")
def today_workload(day: Optional[str] = None, db: Session = Depends(get_db), me: User = Depends(get_current_user)):
    from datetime import datetime
    logger.info("📊 Fetching today's faculty workload")
    try:
        # `day` query param is for manual testing only (e.g. ?day=Monday) —
        # the Dashboard never sends it, so real usage always reflects the
        # actual current day. Remove this override once testing is done.
        today_name = day.capitalize() if day else datetime.now().strftime("%A")

        # Real timetables are saved as JSON blobs in SavedTimetable.timetable_data
        # (via the Timetable Studio page's Save button, which POSTs to
        # /saved-timetables/), not as rows in the Timetable ORM table — that
        # table is never written to by the current save flow. Skip archived
        # timetables since they represent past/inactive schedules.
        saved_rows = db.query(SavedTimetable).filter(
            SavedTimetable.workspace_id == me.workspace_id,
            SavedTimetable.is_archived.isnot(True),
            or_(SavedTimetable.type == "section", SavedTimetable.type.is_(None)),
        )
        if me.role != "admin":
            if me.department_id is None:
                return {"day": today_name, "faculty_workload": []}
            saved_rows = saved_rows.filter(SavedTimetable.department_id == me.department_id)
            if me.cluster is not None:
                saved_rows = saved_rows.filter(SavedTimetable.cluster == me.cluster)
        saved_rows = saved_rows.all()

        # Aggregate by faculty ID so two departments can use the same display
        # name without their workload being merged together.
        workload = {}
        faculty_rows = db.query(Faculty).filter(Faculty.workspace_id == me.workspace_id).all()
        faculty_by_id = {faculty.id: faculty for faculty in faculty_rows}
        for row in saved_rows:
            section = db.query(Section).filter(
                Section.id == row.section_id,
                Section.workspace_id == me.workspace_id,
            ).first() if row.section_id else None
            try:
                entries = json.loads(row.timetable_data) if row.timetable_data else []
            except Exception:
                continue
            for entry in entries:
                if entry.get("day") != today_name:
                    continue
                for unit in _entry_units(entry):
                    ids = unit.get("faculty_ids") or (
                        [unit.get("faculty_id", unit.get("facultyId"))]
                        if unit.get("faculty_id", unit.get("facultyId")) is not None else []
                    )
                    names = [name.strip() for name in (unit.get("facultyName") or entry.get("facultyName") or "").split("/")
                             if name.strip() and name.strip() not in ("-", "â€”")]
                    names = [name for name in names if name not in ("-", chr(0x2014), chr(0x2013))]
                    records = []
                    for index, raw_id in enumerate(ids):
                        faculty_id = int(raw_id) if str(raw_id).isdigit() else None
                        faculty = faculty_by_id.get(faculty_id)
                        if faculty:
                            records.append((f"faculty:{faculty.id}", faculty.name, faculty.department_id, faculty.cluster, faculty.id))
                        elif names:
                            name = names[index] if index < len(names) else names[0]
                            records.append((f"legacy:{row.id}:{name.casefold()}", name, row.department_id, row.cluster, None))
                    if not records:
                        for name in names:
                            matches = [f for f in faculty_rows
                                       if f.name.strip().casefold() == name.casefold()
                                       and f.department_id in (None, row.department_id)
                                       and f.cluster in (None, row.cluster)]
                            if len(matches) == 1:
                                faculty = matches[0]
                                records.append((f"faculty:{faculty.id}", faculty.name, faculty.department_id, faculty.cluster, faculty.id))
                            else:
                                records.append((f"legacy:{row.id}:{name.casefold()}", name, row.department_id, row.cluster, None))
                    for key, name, department_id, cluster, faculty_id in records:
                        workload.setdefault(key, {
                            "faculty_id": faculty_id,
                            "department_id": department_id if department_id is not None else row.department_id,
                            "cluster": cluster if cluster is not None else row.cluster,
                            "name": name,
                            "periods_today": 0,
                            "subjects": set(),
                            "sections": set(),
                        })
                        workload[key]["periods_today"] += max(1, int(entry.get("span", 1) or 1))
                        subject_name = unit.get("subject") or entry.get("subject")
                        if subject_name:
                            workload[key]["subjects"].add(subject_name)
                        if section:
                            workload[key]["sections"].add(section.section_name)

        result = [
            {**v, "subjects": sorted(v["subjects"]), "sections": sorted(v["sections"])}
            for v in workload.values()
        ]
        logger.info(f"✅ Workload computed for {len(result)} faculty on {today_name} (from {len(saved_rows)} saved timetables)")
        return {"day": today_name, "faculty_workload": result}
    except Exception as e:
        logger.error(f"❌ Error computing today's workload: {str(e)}")
        raise
