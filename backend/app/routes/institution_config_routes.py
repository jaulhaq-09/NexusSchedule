"""
Institution Configuration Routes
Manages timetable structure template
"""
from fastapi import APIRouter, Body, Depends, HTTPException, UploadFile, File
from typing import Any
import shutil
import os
from pathlib import Path
from sqlalchemy.orm import Session
from sqlalchemy import or_
import json

from app.database.db import get_db
from app.database.deps import get_active_workspace
from app.models.workspace import Workspace
from app.models.user import User
from app.routes.auth_routes import require_admin
from app.models.institution_config import InstitutionConfig
from app.models.timeslot import TimeSlot
from app.models.saved_timetable import SavedTimetable
from app.models.additional_class import AdditionalClass
from app.services.schedule_validation_service import _clock_minutes, _interval, lock_workspace_schedule
from app.schemas.institution_config_schema import (
    InstitutionConfigCreate,
    InstitutionConfigUpdate,
    InstitutionConfigResponse,
    StructureInfo
)

router = APIRouter(tags=["Institution Configuration"])


_WEEKDAYS = ("Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday")


def _validate_slot_template(slots):
    errors = []
    if not isinstance(slots, list) or not slots:
        return ["At least one slot is required"], []
    normalized = []
    labels = set()
    previous_end = None
    period_count = 0
    for index, source in enumerate(slots, start=1):
        if not isinstance(source, dict):
            errors.append(f"Slot {index}: expected an object")
            continue
        label = str(source.get("label") or "").strip()
        kind = str(source.get("slot_type") or "").strip().upper()
        start_text = str(source.get("start_time") or "").strip()
        end_text = str(source.get("end_time") or "").strip()
        if not label:
            errors.append(f"Slot {index}: label is required")
        elif label.casefold() in labels:
            errors.append(f"Slot {index}: slot labels must be unique")
        labels.add(label.casefold())
        if kind not in ("PERIOD", "BREAK", "LUNCH"):
            errors.append(f"Slot {index}: slot_type must be PERIOD, BREAK, or LUNCH")
        elif kind == "PERIOD":
            period_count += 1
        try:
            start = _clock_minutes(start_text)
            end = _clock_minutes(end_text)
            if end <= start:
                errors.append(f"Slot {index}: end_time must be after start_time")
            if previous_end is not None and start < previous_end:
                errors.append(f"Slot {index}: overlaps the previous slot")
            previous_end = end
        except ValueError:
            errors.append(f"Slot {index}: enter valid start_time and end_time values")
        normalized.append({
            **source,
            "label": label,
            "slot_type": kind,
            "start_time": start_text,
            "end_time": end_text,
        })
    if period_count == 0:
        errors.append("At least one PERIOD slot is required")
    return errors, normalized


def _normalized_working_days(days):
    if not isinstance(days, list) or not days:
        raise HTTPException(422, "At least one working day is required")
    by_key = {day.casefold(): day for day in _WEEKDAYS}
    normalized = []
    for value in days:
        key = str(value or "").strip().casefold()
        if key not in by_key:
            raise HTTPException(422, f"Invalid working day: {value}")
        day = by_key[key]
        if day in normalized:
            raise HTTPException(422, f"Duplicate working day: {day}")
        normalized.append(day)
    return normalized


def _assert_active_schedules_fit_template(db: Session, workspace_id: int) -> None:
    failures = []
    saved = db.query(SavedTimetable).filter(
        SavedTimetable.workspace_id == workspace_id,
        SavedTimetable.is_archived.isnot(True),
        or_(SavedTimetable.type == "section", SavedTimetable.type.is_(None)),
        SavedTimetable.section_id.isnot(None),
    ).all()
    for row in saved:
        try:
            entries = json.loads(row.timetable_data) if isinstance(row.timetable_data, str) else row.timetable_data
            if not isinstance(entries, list):
                raise ValueError("timetable data is not a list")
            for entry in entries:
                _interval(db, workspace_id, entry.get("day"), entry.get("time"), entry.get("span", 1))
        except Exception as exc:
            failures.append(f"saved timetable {row.id}: {exc}")
    additional = db.query(AdditionalClass).filter(
        AdditionalClass.workspace_id == workspace_id,
        or_(AdditionalClass.status.is_(None), AdditionalClass.status.notin_(("cancelled", "completed"))),
    ).all()
    for row in additional:
        try:
            _interval(db, workspace_id, row.day, row.time, row.duration_slots or 1)
        except Exception as exc:
            failures.append(f"additional class {row.id}: {exc}")
    if failures:
        raise HTTPException(
            409,
            detail={
                "message": "The new timetable structure would invalidate active schedules. Adjust those schedules first.",
                "conflicts": failures[:10],
            },
        )


def get_or_create_config(db: Session, workspace_id: int) -> InstitutionConfig:
    """Get existing config or create default"""
    config = db.query(InstitutionConfig).filter(
        InstitutionConfig.workspace_id == workspace_id
    ).first()

    if not config:
        config = InstitutionConfig(workspace_id=workspace_id)
        db.add(config)
        db.commit()
        db.refresh(config)

    return config


# ═══════════════════════════════════════════════════════════════════════════════
# GET ROUTES  (left open: branding/structure is read by public pages too)
# ═══════════════════════════════════════════════════════════════════════════════

@router.get("/", response_model=InstitutionConfigResponse)
@router.get("")  # 🔥 Handle both /institution-config and /institution-config/
def get_config(
    db: Session = Depends(get_db),
    workspace: Workspace = Depends(get_active_workspace)
):
    """Get timetable structure configuration"""
    config = get_or_create_config(db, workspace.id)
    return config


@router.get("/structure-info")
def get_structure_info(
    db: Session = Depends(get_db),
    workspace: Workspace = Depends(get_active_workspace)
):
    """Get quick structure information"""
    config = get_or_create_config(db, workspace.id)

    return {
        "working_days": config.working_days,
        "slot_template": config.slot_template,
        "semester_count": config.semester_count,
        "cluster_enabled": config.cluster_enabled,
        "cluster_count": config.cluster_count,
        "institution_name": config.institution_name,
        "institution_address": config.institution_address,
        "department_name": config.department_name,
        "logo_url": config.logo_url
    }


# ═══════════════════════════════════════════════════════════════════════════════
# PUT ROUTES (UPDATE)  — admin only
# ═══════════════════════════════════════════════════════════════════════════════

@router.put("/", response_model=InstitutionConfigResponse)
@router.put("")  # 🔥 Handle both /institution-config and /institution-config/
def update_config(
    config_data: InstitutionConfigUpdate,
    db: Session = Depends(get_db),
    workspace: Workspace = Depends(get_active_workspace),
    _a: User = Depends(require_admin)
):
    """Update timetable structure configuration"""
    days = _normalized_working_days(config_data.working_days)
    errors, slots = _validate_slot_template(config_data.slot_template)
    if errors:
        raise HTTPException(422, {"message": "Invalid timetable structure", "errors": errors})
    if config_data.semester_count < 1 or config_data.cluster_count < 1:
        raise HTTPException(422, "Semester and cluster counts must be positive")

    config = get_or_create_config(db, workspace.id)
    lock_workspace_schedule(db, workspace.id)

    # Update structure fields
    config.working_days = days
    config.slot_template = slots
    config.semester_count = config_data.semester_count
    config.cluster_enabled = config_data.cluster_enabled
    config.cluster_count = config_data.cluster_count

    # Update branding fields (allow explicit clearing via null or empty string)
    provided_fields = getattr(config_data, "model_fields_set", None)
    if provided_fields is None:
        provided_fields = getattr(config_data, "__fields_set__", set())
    if "institution_name" in provided_fields:
        config.institution_name = (config_data.institution_name or "").strip() or None
    if "institution_address" in provided_fields:
        config.institution_address = (config_data.institution_address or "").strip() or None
    if "department_name" in provided_fields:
        config.department_name = (config_data.department_name or "").strip() or None
    if "logo_url" in provided_fields:
        config.logo_url = (config_data.logo_url or "").strip() or None

    try:
        db.flush()
        _assert_active_schedules_fit_template(db, workspace.id)
        db.commit()
        db.refresh(config)
    except Exception:
        db.rollback()
        raise

    return config


# ═══════════════════════════════════════════════════════════════════════════════
# POST ROUTES (CREATE/ACTION)  — admin only
# ═══════════════════════════════════════════════════════════════════════════════

@router.post("/apply-structure")
def apply_structure(
    db: Session = Depends(get_db),
    workspace: Workspace = Depends(get_active_workspace),
    _a: User = Depends(require_admin)
):
    """
    Apply the configured structure to timeslots table.
    This generates individual timeslots for each day based on the template.
    """
    try:
        config = get_or_create_config(db, workspace.id)
        days = _normalized_working_days(config.working_days)
        errors, slots = _validate_slot_template(config.slot_template)
        if errors:
            raise HTTPException(409, {"message": "Configured timetable structure is invalid", "errors": errors})

        # Clear existing timeslots for this workspace
        db.query(TimeSlot).filter(
            TimeSlot.workspace_id == workspace.id
        ).delete()

        # Generate timeslots for each working day
        count = 0
        for day in days:
            for slot in slots:
                timeslot = TimeSlot(
                    day=day,
                    start_time=slot["start_time"],
                    end_time=slot["end_time"],
                    slot_type=slot["slot_type"],
                    workspace_id=workspace.id
                )
                db.add(timeslot)
                count += 1

        db.commit()

        return {
            "success": True,
            "message": f"Generated {count} timeslots",
            "days": len(config.working_days),
            "slots_per_day": len(config.slot_template),
            "total_slots": count
        }

    except HTTPException:
        db.rollback()
        raise
    except Exception as e:
        db.rollback()
        raise HTTPException(500, f"Error applying structure: {str(e)}")


@router.post("/reset")
def reset_to_default(
    db: Session = Depends(get_db),
    workspace: Workspace = Depends(get_active_workspace),
    _a: User = Depends(require_admin)
):
    """Reset configuration to default values"""
    try:
        config = get_or_create_config(db, workspace.id)
        lock_workspace_schedule(db, workspace.id)
        config.working_days = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"]
        config.slot_template = [
            {"label": "I", "start_time": "08:30", "end_time": "09:25", "slot_type": "PERIOD"},
            {"label": "II", "start_time": "09:25", "end_time": "10:20", "slot_type": "PERIOD"},
            {"label": "Break", "start_time": "10:20", "end_time": "10:40", "slot_type": "BREAK"},
            {"label": "III", "start_time": "10:40", "end_time": "11:35", "slot_type": "PERIOD"},
            {"label": "IV", "start_time": "11:35", "end_time": "12:30", "slot_type": "PERIOD"},
            {"label": "Lunch", "start_time": "12:30", "end_time": "13:25", "slot_type": "LUNCH"},
            {"label": "V", "start_time": "13:25", "end_time": "14:20", "slot_type": "PERIOD"},
            {"label": "VI", "start_time": "14:20", "end_time": "15:15", "slot_type": "PERIOD"},
            {"label": "VII", "start_time": "15:15", "end_time": "16:10", "slot_type": "PERIOD"},
        ]
        config.semester_count = 8
        config.cluster_enabled = True
        config.cluster_count = 4
        config.institution_name = "BMS INSTITUTE OF TECHNOLOGY & MANAGEMENT"
        config.institution_address = "AVALAHALLI, YELAHANKA, BENGALURU-560119"
        config.department_name = "DEPARTMENT OF COMPUTER SCIENCE AND ENGINEERING"
        config.logo_url = None
        db.flush()
        _assert_active_schedules_fit_template(db, workspace.id)
        db.commit()
        db.refresh(config)

        return config

    except HTTPException:
        db.rollback()
        raise
    except Exception as e:
        db.rollback()
        raise HTTPException(500, f"Error resetting config: {str(e)}")


@router.post("/validate-template")
def validate_template(payload: Any = Body(...), _admin: User = Depends(require_admin)):
    """Validate slot template before saving"""
    if isinstance(payload, dict):
        slots = payload.get("slot_template") if "slot_template" in payload else payload.get("slots", [])
    else:
        slots = payload
    if not isinstance(slots, list):
        slots = [slots]
    errors, _ = _validate_slot_template(slots)

    return {
        "valid": len(errors) == 0,
        "errors": errors,
        "slot_count": len(slots),
        "period_count": len([s for s in slots if isinstance(s, dict) and s.get("slot_type") == "PERIOD"]),
        "break_count": len([s for s in slots if isinstance(s, dict) and s.get("slot_type") in ["BREAK", "LUNCH"]])
    }


# ═══════════════════════════════════════════════════════════════════════════════
# FILE UPLOAD ROUTES  — admin only
# ═══════════════════════════════════════════════════════════════════════════════

_ALLOWED_LOGO_MIME = {"image/png", "image/jpeg", "image/jpg", "image/webp"}
_ALLOWED_LOGO_EXTS = {"png", "jpg", "jpeg", "webp"}
_MAX_LOGO_BYTES = 2 * 1024 * 1024


@router.post("/upload-logo")
async def upload_logo(
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
    workspace: Workspace = Depends(get_active_workspace),
    _a: User = Depends(require_admin)
):
    """Upload institution logo"""

    try:
        content_type = (file.content_type or "").lower().split(";")[0].strip()
        if content_type == "image/svg+xml" or content_type not in _ALLOWED_LOGO_MIME:
            raise HTTPException(400, "Only PNG, JPG, JPEG, or WEBP image files are allowed")

        raw_name = Path(file.filename or "").name
        file_ext = raw_name.rsplit(".", 1)[-1].lower() if "." in raw_name else ""
        if file_ext not in _ALLOWED_LOGO_EXTS:
            ext_map = {"image/png": "png", "image/jpeg": "jpg", "image/jpg": "jpg", "image/webp": "webp"}
            file_ext = ext_map.get(content_type, "")
        if file_ext not in _ALLOWED_LOGO_EXTS:
            raise HTTPException(400, "Unsupported logo file extension; allowed: png, jpg, jpeg, webp")

        raw_bytes = await file.read(_MAX_LOGO_BYTES + 1)
        if not raw_bytes:
            raise HTTPException(400, "Logo file is empty")
        if len(raw_bytes) > _MAX_LOGO_BYTES:
            raise HTTPException(413, "Logo file too large (max 2 MB)")

        # Create logos directory if it doesn't exist
        logo_dir = Path("static/logos")
        logo_dir.mkdir(parents=True, exist_ok=True)

        # Clean up previous logo files for this workspace
        for old in logo_dir.glob(f"logo_{workspace.id}.*"):
            try:
                old.unlink()
            except OSError:
                pass

        filename = f"logo_{workspace.id}.{file_ext}"
        filepath = logo_dir / filename

        with open(filepath, "wb") as buffer:
            buffer.write(raw_bytes)

        # Update config
        config = get_or_create_config(db, workspace.id)
        config.logo_url = f"/static/logos/{filename}"
        db.commit()

        return {
            "success": True,
            "logo_url": config.logo_url,
            "message": "Logo uploaded successfully"
        }

    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(500, f"Error uploading logo: {str(e)}")
