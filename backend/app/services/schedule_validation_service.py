"""Server-side timetable normalization and collision validation."""

import json
import logging
import re

from fastapi import HTTPException
from sqlalchemy import text, or_, func

logger = logging.getLogger(__name__)

from app.models.additional_class import AdditionalClass
from app.models.faculty import Faculty
from app.models.institution_config import InstitutionConfig
from app.models.room import Room
from app.models.saved_timetable import SavedTimetable
from app.models.section import Section
from app.models.subject import Subject
from app.models.lab import Lab
from app.models.faculty_availability import FacultyAvailability


def lock_workspace_schedule(db, workspace_id: int) -> None:
    """Serialize schedule writes so concurrent requests cannot both pass validation."""
    bind = db.get_bind()
    if bind is not None and bind.dialect.name == "postgresql":
        db.execute(
            text("SELECT pg_advisory_xact_lock(:namespace, :workspace_id)"),
            {"namespace": 741921, "workspace_id": int(workspace_id)},
        )


def validate_room_capacity(db, workspace_id, room_id, total_students):
    if total_students in (None, ""):
        return
    try:
        parsed_room_id = int(room_id)
    except (TypeError, ValueError):
        raise HTTPException(400, "Select a valid room from your workspace")
    try:
        count = int(str(total_students).replace(",", "").strip())
    except (TypeError, ValueError):
        raise HTTPException(400, "Total students must be a whole number")
    if count < 1:
        raise HTTPException(400, "Total students must be positive")
    room = db.query(Room).filter(Room.id == parsed_room_id, Room.workspace_id == workspace_id).first()
    if not room:
        raise HTTPException(400, "Select a room from your workspace")
    if count > room.capacity:
        raise HTTPException(409, f"Room capacity is {room.capacity}, below the section size of {count}")


def _clock_minutes(value: str) -> int:
    value = (value or "").strip()
    match = re.fullmatch(r"(\d{1,2}):(\d{2})\s*(AM|PM)?", value, flags=re.IGNORECASE)
    if not match:
        raise ValueError(f"Invalid time '{value}'")
    hour, minute = int(match.group(1)), int(match.group(2))
    suffix = (match.group(3) or "").upper()
    if minute > 59 or hour > (12 if suffix else 23) or (suffix and hour == 0):
        raise ValueError(f"Invalid time '{value}'")
    if suffix:
        hour = (hour % 12) + (12 if suffix == "PM" else 0)
    return hour * 60 + minute


def normalize_availability_window(db, workspace_id: int, start_str: str, end_str: str):
    """Normalize faculty availability clock times, resolving 12h afternoon times when configured."""
    start = _clock_minutes(start_str)
    end = _clock_minutes(end_str)
    config = db.query(InstitutionConfig).filter(
        InstitutionConfig.workspace_id == workspace_id
    ).first()
    if config and config.slot_template:
        periods = []
        for slot in config.slot_template:
            if slot.get("slot_type") != "PERIOD":
                continue
            try:
                periods.append((_clock_minutes(slot["start_time"]), _clock_minutes(slot["end_time"])))
            except (KeyError, ValueError):
                continue
        if periods:
            has_morning_start = any(s < 12 * 60 and s == start for s, _ in periods)
            afternoon_starts = [s for s, _ in periods if s >= 12 * 60 and s % (12 * 60) == start % (12 * 60)]
            if start < 12 * 60 and not has_morning_start and len(afternoon_starts) == 1:
                delta = afternoon_starts[0] - start
                start += delta
                end += delta
            elif end < 12 * 60 and end <= start:
                end += 12 * 60
    return start, end


def _split_time(value: str):
    parts = re.split(r"\s*[-\u2013\u2014]\s*", value or "", maxsplit=1)
    if len(parts) != 2:
        raise ValueError(f"Invalid period '{value}'")
    return _clock_minutes(parts[0]), _clock_minutes(parts[1])


def _periods(db, workspace_id: int):
    config = db.query(InstitutionConfig).filter(
        InstitutionConfig.workspace_id == workspace_id
    ).first()
    if not config:
        raise HTTPException(409, "Institution timetable structure is not configured")
    raw = config.slot_template or []
    periods = []
    for index, slot in enumerate(raw):
        if slot.get("slot_type") != "PERIOD":
            continue
        try:
            start = _clock_minutes(slot["start_time"])
            end = _clock_minutes(slot["end_time"])
        except (KeyError, ValueError) as exc:
            raise HTTPException(409, f"Invalid configured time slot: {exc}")
        if end <= start:
            raise HTTPException(409, "Configured period must end after it starts")
        periods.append({"start": start, "end": end, "template_index": index})
    if not periods:
        raise HTTPException(409, "Institution timetable has no teaching periods")
    return periods


def _interval(db, workspace_id, day, period_text, span):
    if not day or not period_text:
        raise ValueError("Every class needs a day and period")
    config = db.query(InstitutionConfig).filter(
        InstitutionConfig.workspace_id == workspace_id
    ).first()
    working_days_map = {str(d).strip().casefold(): str(d).strip() for d in (config.working_days or [])} if config else {}
    if not config or str(day).strip().casefold() not in working_days_map:
        raise ValueError(f"{day} is not a configured working day")
    periods = _periods(db, workspace_id)
    start, stated_end = _split_time(period_text)
    start_index = next((i for i, item in enumerate(periods) if item["start"] == start), None)
    if start_index is None:
        # Additional Timetable uses 12-hour values without AM/PM.
        afternoon = [(i, item) for i, item in enumerate(periods)
                     if item["start"] >= 12 * 60 and item["start"] % (12 * 60) == start % (12 * 60)]
        if len(afternoon) == 1:
            start_index, start = afternoon[0][0], afternoon[0][1]["start"]
    if start_index is None:
        raise ValueError(f"{day} {period_text} does not start at a configured teaching period")
    span = int(span or 1)
    if span < 1 or span > 4 or start_index + span > len(periods):
        raise ValueError("Class duration is outside the configured timetable")
    selected = periods[start_index:start_index + span]
    if len(selected) != span:
        raise ValueError("Class duration is outside the configured timetable")
    for left, right in zip(selected, selected[1:]):
        if right["template_index"] != left["template_index"] + 1 or right["start"] != left["end"]:
            raise ValueError("A multi-period class cannot cross a break or timetable gap")
    valid_ends = {selected[0]["end"], selected[-1]["end"]}
    if stated_end not in valid_ends and (stated_end % (12 * 60)) not in {e % (12 * 60) for e in valid_ends}:
        raise ValueError(f"{day} {period_text} does not match the configured period")
    return start, selected[-1]["end"]


def _faculty_ids(db, workspace_id, unit, faculty_by_id, faculty_by_name, allow_unassigned=False,
                 preferred_dept_id=None, preferred_cluster=None):
    raw_ids = unit.get("faculty_ids", unit.get("facultyIds"))
    if raw_ids is None:
        one = unit.get("faculty_id", unit.get("facultyId"))
        raw_ids = [one] if one is not None else None
    if raw_ids is not None:
        try:
            ids = sorted({int(value) for value in raw_ids if value is not None and str(value).strip()})
        except (TypeError, ValueError):
            raise ValueError("Faculty IDs must be integers")
        if not ids and allow_unassigned:
            return []
        if not ids:
            raise ValueError("Every scheduled class needs an assigned faculty member")
        if any(value not in faculty_by_id for value in ids):
            if allow_unassigned:
                return [value for value in ids if value in faculty_by_id]
            raise ValueError("Faculty is outside the workspace or no longer exists")
        return ids

    names = (unit.get("facultyName") or unit.get("faculty_name") or "").split("/")
    ids = []
    for name in names:
        name = name.strip()
        if not name or name == "-" or name in (chr(0x2014), chr(0x2013)):
            continue
        candidates = faculty_by_name.get(name.casefold(), [])
        if len(candidates) > 1 and preferred_dept_id is not None:
            dept_candidates = [
                c for c in candidates
                if c.department_id in (None, preferred_dept_id)
                and (preferred_cluster is None or c.cluster in (None, preferred_cluster))
            ]
            if dept_candidates:
                candidates = dept_candidates
        if len(candidates) != 1:
            if allow_unassigned:
                if len(candidates) > 1:
                    ids.extend(c.id for c in candidates)
                continue
            if not candidates:
                raise ValueError(f"Faculty '{name}' is not in this workspace")
            raise ValueError(f"Faculty name '{name}' is ambiguous; select the faculty record by ID")
        ids.append(candidates[0].id)
    if not ids and allow_unassigned:
        return []
    if not ids:
        raise ValueError("Every scheduled class needs an assigned faculty member")
    return sorted(set(ids))


def _room_id(db, workspace_id, unit, default_room_id, room_by_id, room_by_name,
             allow_unassigned=False, preferred_dept_id=None):
    raw_id = unit.get("room_id", unit.get("roomId")) or default_room_id
    if raw_id is not None:
        try:
            room_id = int(raw_id)
        except (TypeError, ValueError):
            raise ValueError("Room ID must be an integer")
        if room_id not in room_by_id:
            if allow_unassigned:
                return None
            raise ValueError("Room is outside the workspace or no longer exists")
        return room_id
    name = unit.get("roomName") or unit.get("room_name") or ""
    candidates = room_by_name.get(name.strip().casefold(), []) if name.strip() else []
    if len(candidates) > 1 and preferred_dept_id is not None:
        dept_candidates = [c for c in candidates if c.department_id in (None, preferred_dept_id)]
        if dept_candidates:
            candidates = dept_candidates
    if len(candidates) != 1:
        if allow_unassigned:
            return candidates[0].id if len(candidates) == 1 else None
        if not candidates:
            raise ValueError("Every scheduled class needs an assigned room")
        raise ValueError(f"Room name '{name}' is ambiguous; select the room record by ID")
    return candidates[0].id


def _units(entry):
    if entry.get("isBatchSplit"):
        result = [entry.get("batchA") or {}, entry.get("batchB") or {}]
        if not all(result):
            raise ValueError("Batch-split class is missing a batch assignment")
        return result
    return [entry]


def normalize_entries(db, workspace_id: int, default_room_id, entries, section=None, allow_unassigned=False,
                      preferred_dept_id=None, preferred_cluster=None):
    if not isinstance(entries, list) or not entries:
        raise HTTPException(400, "A timetable must contain at least one class")
    faculty = db.query(Faculty).filter(Faculty.workspace_id == workspace_id).all()
    rooms = db.query(Room).filter(Room.workspace_id == workspace_id).all()
    faculty_by_id = {item.id: item for item in faculty}
    faculty_by_name = {}
    for item in faculty:
        faculty_by_name.setdefault(item.name.strip().casefold(), []).append(item)
    room_by_id = {item.id: item for item in rooms}
    room_by_name = {}
    for item in rooms:
        room_by_name.setdefault(item.room_name.strip().casefold(), []).append(item)

    normalized = []
    reservations = []
    section_occupancy = []
    eff_dept_id = section.department_id if section is not None else preferred_dept_id
    eff_cluster = section.cluster if section is not None else preferred_cluster
    try:
        for entry_index, original in enumerate(entries):
            if not isinstance(original, dict):
                raise ValueError("Timetable entries must be objects")
            entry = dict(original)
            day = str(entry.get("day") or "").strip()
            start, end = _interval(db, workspace_id, day, str(entry.get("time") or ""), entry.get("span", 1))
            batch_units = _units(entry)
            entry_units = []
            for source in batch_units:
                unit = dict(source)
                subject_name = str(unit.get("subject") or entry.get("subject") or "").strip()
                subject_match = None
                lab_row = None
                lab_match = None
                if section is not None:
                    if not subject_name:
                        raise ValueError("Every scheduled class needs a subject or lab")
                    subject_match = db.query(Subject.id).filter(
                        Subject.workspace_id == workspace_id,
                        func.lower(func.trim(Subject.subject_name)) == subject_name.casefold(),
                        or_(Subject.department_id == section.department_id, Subject.department_id.is_(None)),
                        or_(Subject.cluster == section.cluster, Subject.cluster.is_(None)),
                        or_(Subject.semester.is_(None), Subject.semester == section.semester),
                    ).first()
                    if entry.get("isLab"):
                        lab_row = db.query(Lab.id).filter(
                            Lab.workspace_id == workspace_id,
                            func.lower(func.trim(Lab.lab_name)) == subject_name.casefold(),
                            or_(Lab.department_id == section.department_id, Lab.department_id.is_(None)),
                            or_(Lab.cluster == section.cluster, Lab.cluster.is_(None)),
                        ).first()
                        lab_match = lab_row
                        if not lab_match:
                            lab_match = any(
                                assigned.department_id in (None, section.department_id)
                                and assigned.cluster in (None, section.cluster)
                                and subject_name.casefold() in {
                                    item.strip().casefold() for item in (assigned.labs or "").split(",") if item.strip()
                                }
                                for assigned in faculty
                            )
                    if not subject_match and not lab_match:
                        raise ValueError(f"Subject or lab '{subject_name}' is not available to this department and semester")
                ids = _faculty_ids(
                    db, workspace_id, unit, faculty_by_id, faculty_by_name, allow_unassigned,
                    preferred_dept_id=eff_dept_id, preferred_cluster=eff_cluster,
                )
                room_id = _room_id(
                    db, workspace_id, unit, default_room_id, room_by_id, room_by_name,
                    allow_unassigned=allow_unassigned, preferred_dept_id=eff_dept_id,
                )
                if section is not None:
                    is_configured_lab = entry.get("isLab") and (lab_row is not None or subject_match is None)
                    if is_configured_lab:
                        assigned_lab_faculty = {
                            assigned.id for assigned in faculty
                            if assigned.department_id in (None, section.department_id)
                            and assigned.cluster in (None, section.cluster)
                            and subject_name.casefold() in {
                                item.strip().casefold() for item in (assigned.labs or "").split(",") if item.strip()
                            }
                        }
                        if not assigned_lab_faculty:
                            raise ValueError(f"No faculty in this department/cluster is assigned to lab '{subject_name}'")
                        if any(faculty_id not in assigned_lab_faculty for faculty_id in ids):
                            raise ValueError(f"Selected faculty is not assigned to lab '{subject_name}'")
                    for faculty_id in ids:
                        assigned_faculty = faculty_by_id[faculty_id]
                        if assigned_faculty.department_id not in (None, section.department_id):
                            raise ValueError(f"Faculty '{assigned_faculty.name}' belongs to another department")
                        if assigned_faculty.cluster not in (None, section.cluster):
                            raise ValueError(f"Faculty '{assigned_faculty.name}' belongs to another cluster")
                    assigned_room = room_by_id[room_id]
                    if assigned_room.department_id not in (None, section.department_id):
                        raise ValueError(f"Room '{assigned_room.room_name}' belongs to another department")
                    if assigned_room.cluster not in (None, section.cluster):
                        raise ValueError(f"Room '{assigned_room.room_name}' belongs to another cluster")
                    if is_configured_lab and (assigned_room.room_type or "").strip().upper() != "LAB":
                        raise ValueError(f"Lab '{subject_name}' must use a room marked as LAB")
                unit["faculty_ids"] = ids
                unit["faculty_id"] = ids[0] if len(ids) == 1 else None
                unit["room_id"] = room_id
                entry_units.append(unit)
                reservations.append({
                    "day": day,
                    "start": start,
                    "end": end,
                    "faculty_ids": ids,
                    "room_id": room_id,
                    "entry_index": entry_index,
                    "subject": subject_name,
                })
            if entry.get("isBatchSplit"):
                entry["batchA"], entry["batchB"] = entry_units
            else:
                entry.update(entry_units[0])
            normalized.append(entry)
            section_occupancy.append({"day": day, "start": start, "end": end})
    except ValueError as exc:
        raise HTTPException(422, str(exc))

    for i, left in enumerate(section_occupancy):
        for right in section_occupancy[i + 1:]:
            if left["day"].strip().casefold() == right["day"].strip().casefold() and left["start"] < right["end"] and right["start"] < left["end"]:
                raise HTTPException(409, f"Section has overlapping classes on {left['day']}")
    for i, left in enumerate(reservations):
        for right in reservations[i + 1:]:
            if not _overlap(left, right):
                continue
            if (
                left.get("entry_index") == right.get("entry_index")
                and str(left.get("subject") or "").casefold() == str(right.get("subject") or "").casefold()
            ):
                continue
            shared_faculty = set(left["faculty_ids"]) & set(right["faculty_ids"])
            if shared_faculty:
                raise HTTPException(409, f"Faculty ID {min(shared_faculty)} is assigned to simultaneous classes in this timetable")
            if left["room_id"] is not None and left["room_id"] == right["room_id"]:
                raise HTTPException(409, f"Room ID {left['room_id']} is assigned to simultaneous classes in this timetable")
    return normalized, reservations


def _saved_reservations(db, workspace_id, rows):
    result = []
    for row in rows:
        try:
            entries = json.loads(row.timetable_data) if isinstance(row.timetable_data, str) else row.timetable_data
        except Exception as exc:
            logger.warning("Skipping unparseable saved timetable %s during cross-schedule check: %s", row.id, exc)
            continue
        if not entries:
            continue
        try:
            _, reservations = normalize_entries(
                db, workspace_id, row.room_id, entries, allow_unassigned=True,
                preferred_dept_id=row.department_id, preferred_cluster=row.cluster,
            )
        except HTTPException as exc:
            logger.warning("Skipping legacy/invalid saved timetable %s during cross-schedule check: %s", row.id, exc.detail)
            continue
        for item in reservations:
            result.append({**item, "section_id": row.section_id, "source": "saved timetable"})
    return result


def _additional_reservations(db, workspace_id, academic_year, semester=None):
    query = db.query(AdditionalClass).filter(
        AdditionalClass.workspace_id == workspace_id,
        or_(AdditionalClass.status.is_(None), AdditionalClass.status.notin_(("cancelled", "completed"))),
    )
    if academic_year:
        query = query.filter(
            AdditionalClass.academic_year.is_(None)
            | (AdditionalClass.academic_year == "")
            | (AdditionalClass.academic_year == academic_year)
        )
    rows = query.all()
    result = []
    for row in rows:
        if semester is not None and row.semester is not None and row.semester % 2 != semester % 2:
            continue
        try:
            start, end = _interval(db, workspace_id, row.day, row.time, row.duration_slots or 1)
        except ValueError as exc:
            logger.warning("Skipping legacy/invalid additional class %s during cross-schedule check: %s", row.id, exc)
            continue
        result.append({
            "day": row.day,
            "start": start,
            "end": end,
            "faculty_ids": [row.faculty_id],
            "room_id": row.room_id,
            "section_ids": {int(value) for value in (row.section_ids or []) if str(value).strip().isdigit()},
            "source": "additional class",
        })
    return result


def _overlap(left, right):
    return (
        str(left["day"]).strip().casefold() == str(right["day"]).strip().casefold()
        and left["start"] < right["end"]
        and right["start"] < left["end"]
    )


def _find_unavailable_faculty(db, workspace_id, reservations):
    relevant_faculty_ids = sorted({
        fid for res in reservations for fid in (res.get("faculty_ids") or []) if fid is not None
    })
    if not relevant_faculty_ids:
        return []
    unavailable = db.query(FacultyAvailability).filter(
        FacultyAvailability.workspace_id == workspace_id,
        FacultyAvailability.available.is_(False),
        FacultyAvailability.faculty_id.in_(relevant_faculty_ids),
    ).all()
    hits = []
    for slot in unavailable:
        try:
            start, end = normalize_availability_window(db, workspace_id, slot.start_time, slot.end_time)
        except (TypeError, ValueError) as exc:
            logger.warning("Skipping invalid availability record %s: %s", slot.id, exc)
            continue
        if end <= start:
            logger.warning("Skipping inverted availability record %s", slot.id)
            continue
        for reservation in reservations:
            if slot.faculty_id not in reservation["faculty_ids"]:
                continue
            if slot.day.strip().casefold() == reservation["day"].strip().casefold() and start < reservation["end"] and reservation["start"] < end:
                hits.append((slot.faculty_id, reservation["day"]))
    return hits


def validate_faculty_availability(db, workspace_id, reservations):
    """Reject newly scheduled classes inside explicit unavailable windows."""
    hits = _find_unavailable_faculty(db, workspace_id, reservations)
    if hits:
        fid, day = hits[0]
        raise HTTPException(409, f"Faculty ID {fid} is marked unavailable on {day}")


def _find_conflicts_detailed(new_items, existing_items, section_id=None):
    messages = []
    codes = []
    for new in new_items:
        for old in existing_items:
            if not _overlap(new, old):
                continue
            candidate_sections = set(new.get("section_ids", []))
            if section_id is not None:
                candidate_sections.add(section_id)
            old_sections = set(old.get("section_ids", []))
            if old.get("section_id") is not None:
                old_sections.add(old["section_id"])
            shared_sections = candidate_sections & old_sections
            if shared_sections:
                messages.append(f"Section {min(shared_sections)} conflicts with an {old['source']} on {new['day']}")
                codes.append("section_busy")
            shared_faculty = set(new.get("faculty_ids", [])) & set(old.get("faculty_ids", []))
            if shared_faculty:
                messages.append(f"Faculty ID {min(shared_faculty)} is already booked on {new['day']}")
                codes.append("teacher_busy")
            if new.get("room_id") is not None and new.get("room_id") == old.get("room_id"):
                messages.append(f"Room ID {new['room_id']} is already booked on {new['day']}")
                codes.append("room_busy")
    return sorted(set(messages)), sorted(set(codes))


def _find_conflicts(new_items, existing_items, section_id=None):
    messages, _ = _find_conflicts_detailed(new_items, existing_items, section_id=section_id)
    return messages


def validate_section_timetable(db, user, section: Section, room_id, entries, academic_year, semester):
    if not academic_year or not academic_year.strip():
        raise HTTPException(400, "Academic year is required")
    if int(semester or 0) != section.semester:
        raise HTTPException(400, "Timetable semester must match the selected section")
    try:
        parsed_room_id = int(room_id) if room_id is not None and str(room_id).strip() else None
    except (TypeError, ValueError):
        parsed_room_id = None
    room = db.query(Room).filter(Room.id == parsed_room_id, Room.workspace_id == user.workspace_id).first() if parsed_room_id else None
    if not room:
        raise HTTPException(400, "Select a room from your workspace")
    if room.department_id not in (None, section.department_id):
        raise HTTPException(403, "Room belongs to another department")
    if room.cluster not in (None, section.cluster):
        raise HTTPException(403, "Room belongs to another cluster")
    normalized, new_reservations = normalize_entries(db, user.workspace_id, parsed_room_id, entries, section)
    validate_faculty_availability(db, user.workspace_id, new_reservations)
    current_rows = db.query(SavedTimetable).filter(
        SavedTimetable.workspace_id == user.workspace_id,
        or_(SavedTimetable.academic_year.is_(None), SavedTimetable.academic_year == academic_year),
        SavedTimetable.is_archived.isnot(True),
        or_(SavedTimetable.type == "section", SavedTimetable.type.is_(None)),
        SavedTimetable.section_id.isnot(None),
    ).order_by(SavedTimetable.id.desc()).all()
    latest = {}
    for row in current_rows:
        if row.semester is None or row.semester % 2 != section.semester % 2:
            continue
        latest.setdefault(row.section_id, row)
    existing_rows = [row for sid, row in latest.items() if sid != section.id]
    existing = _saved_reservations(db, user.workspace_id, existing_rows)
    existing.extend(_additional_reservations(db, user.workspace_id, academic_year, section.semester))
    conflicts = _find_conflicts(new_reservations, existing, section.id)
    if conflicts:
        raise HTTPException(409, {"message": "Timetable conflicts must be resolved before saving", "conflicts": conflicts})
    return normalized


def _existing_schedule_reservations(db, workspace_id, academic_year, semester=None, section_ids=None):
    existing = _additional_reservations(db, workspace_id, academic_year, semester)
    saved_rows = db.query(SavedTimetable).filter(
        SavedTimetable.workspace_id == workspace_id,
        SavedTimetable.is_archived.isnot(True),
        SavedTimetable.section_id.isnot(None),
    ).all()
    active = {}
    for row in sorted(saved_rows, key=lambda item: item.id, reverse=True):
        if row.academic_year and academic_year and row.academic_year != academic_year:
            continue
        if semester is not None and row.semester is not None and row.semester % 2 != semester % 2:
            continue
        active.setdefault(row.section_id, row)
    existing.extend(_saved_reservations(db, workspace_id, list(active.values())))
    sec_set = set(section_ids or [])
    for item in existing:
        if item.get("section_id") in sec_set:
            item.setdefault("section_ids", set()).add(item["section_id"])
    return existing


def check_additional_class_slot_grid(
    db,
    workspace_id,
    academic_year,
    section_ids,
    faculty_id,
    room_id,
    day,
    period,
    duration,
    semester=None,
    precomputed_existing=None,
):
    """Evaluate one grid slot for /check-availability without throwing 422/409 on invalid/unavailable windows."""
    try:
        start, end = _interval(db, workspace_id, day, period, duration)
    except ValueError as exc:
        return {"available": False, "reasons": ["break_lunch"], "messages": [str(exc)]}

    candidate = [{
        "day": day,
        "start": start,
        "end": end,
        "faculty_ids": [faculty_id],
        "room_id": room_id,
        "section_ids": set(section_ids or []),
    }]
    existing = precomputed_existing if precomputed_existing is not None else _existing_schedule_reservations(
        db, workspace_id, academic_year, semester, section_ids
    )
    messages, codes = _find_conflicts_detailed(candidate, existing)
    unavailable_hits = _find_unavailable_faculty(db, workspace_id, candidate)
    if unavailable_hits:
        codes = sorted(set(codes) | {"faculty_unavailable"})
        messages = sorted(set(messages) | {f"Faculty ID {unavailable_hits[0][0]} is marked unavailable on {unavailable_hits[0][1]}"})
    return {"available": not codes, "reasons": codes, "messages": messages}


def validate_additional_class(db, workspace_id, academic_year, section_ids, faculty_id, room_id, day, period, duration, semester=None):
    try:
        start, end = _interval(db, workspace_id, day, period, duration)
    except ValueError as exc:
        raise HTTPException(422, str(exc))
    sections = db.query(Section).filter(
        Section.workspace_id == workspace_id,
        Section.id.in_(section_ids or []),
    ).all()
    if len(sections) != len(set(section_ids or [])):
        raise HTTPException(400, "One or more sections are outside the workspace")
    owners = {(section.department_id, section.cluster) for section in sections}
    if len(owners) != 1:
        raise HTTPException(400, "An additional class must stay within one department and cluster")
    faculty = db.query(Faculty).filter(Faculty.id == faculty_id, Faculty.workspace_id == workspace_id).first()
    room = db.query(Room).filter(Room.id == room_id, Room.workspace_id == workspace_id).first()
    if not faculty or not room:
        raise HTTPException(400, "Select faculty and room from this workspace")
    department_id, cluster = next(iter(owners))
    if faculty.department_id not in (None, department_id) or faculty.cluster not in (None, cluster):
        raise HTTPException(400, "Faculty is outside the selected department/cluster")
    if room.department_id not in (None, department_id) or room.cluster not in (None, cluster):
        raise HTTPException(400, "Room is outside the selected department/cluster")
    candidate = [{
        "day": day, "start": start, "end": end,
        "faculty_ids": [faculty_id], "room_id": room_id,
        "section_ids": set(section_ids or []),
    }]
    validate_faculty_availability(db, workspace_id, candidate)
    existing = _existing_schedule_reservations(db, workspace_id, academic_year, semester, section_ids)
    conflicts = _find_conflicts(candidate, existing)
    conflicts = sorted(set(conflicts))
    return {"available": not conflicts, "reasons": conflicts}
