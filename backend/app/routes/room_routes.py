from typing import List

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import and_, or_, func
from sqlalchemy.orm import Session
from app.database.db import SessionLocal
from app.models.room import Room
from app.schemas.room_schema import RoomCreate
from app.models.user import User
from app.models.lab import Lab
from app.models.saved_timetable import SavedTimetable
from app.models.additional_class import AdditionalClass
from app.models.department import Department
import json
from app.routes.auth_routes import require_editor, get_current_user
from app.services.resource_lock_service import lock_workspace_resource
from app.services.schedule_validation_service import lock_workspace_schedule

router = APIRouter()

def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def _duplicate_room(db: Session, name: str, workspace_id: int, department_id, exclude_id=None):
    query = db.query(Room).filter(
        Room.workspace_id == workspace_id,
        func.lower(func.trim(Room.room_name)) == name.strip().casefold(),
    )
    if department_id is not None:
        query = query.filter(or_(Room.department_id == department_id, Room.department_id.is_(None)))
    if exclude_id is not None:
        query = query.filter(Room.id != exclude_id)
    return query.first()


def _room_is_referenced(db: Session, room_id: int, workspace_id: int) -> bool:
    if db.query(Lab.id).filter(Lab.workspace_id == workspace_id, Lab.room_id == room_id).first():
        return True
    if db.query(AdditionalClass.id).filter(AdditionalClass.workspace_id == workspace_id, AdditionalClass.room_id == room_id).first():
        return True
    for row in db.query(SavedTimetable).filter(SavedTimetable.workspace_id == workspace_id).all():
        if row.room_id == room_id:
            return True
        try:
            entries = json.loads(row.timetable_data) if isinstance(row.timetable_data, str) else row.timetable_data
        except Exception:
            return True
        for entry in entries or []:
            units = [entry.get("batchA") or {}, entry.get("batchB") or {}] if entry.get("isBatchSplit") else [entry]
            if any(str(unit.get("room_id", unit.get("roomId"))) == str(room_id) for unit in units):
                return True
    return False


def _scope_for_write(db: Session, requested_dept_id, requested_cluster, user: User):
    if user.role == "coordinator":
        return user.department_id, user.cluster
    if requested_dept_id is None:
        if requested_cluster is not None:
            raise HTTPException(400, "A cluster cannot be assigned without a department")
        return None, None
    department = db.query(Department).filter(
        Department.id == requested_dept_id,
        Department.workspace_id == user.workspace_id,
        Department.is_active.is_(True),
    ).first()
    if not department:
        raise HTTPException(400, "Department is outside your workspace or inactive")
    if requested_cluster is not None and requested_cluster < 1:
        raise HTTPException(400, "Cluster must be a positive number")
    return requested_dept_id, requested_cluster


@router.post("/rooms")
def create_room(data: RoomCreate, db: Session = Depends(get_db), _a: User = Depends(require_editor)):
    if not data.room_name.strip() or data.capacity < 1:
        raise HTTPException(400, "Room name and positive capacity are required")
    department_id, cluster = _scope_for_write(db, data.department_id, data.cluster, _a)
    lock_workspace_resource(db, 741923, _a.workspace_id)
    if _duplicate_room(db, data.room_name, _a.workspace_id, department_id):
        raise HTTPException(409, "A room with this name already exists in this department")
    room = Room(
        workspace_id = _a.workspace_id,
        room_name = data.room_name,
        room_type = data.room_type,
        capacity  = data.capacity,
        department_id = department_id,
        cluster = cluster,
    )
    db.add(room)
    db.commit()
    db.refresh(room)
    return room


@router.get("/rooms")
def get_rooms(db: Session = Depends(get_db), _u: User = Depends(get_current_user)):
    q = db.query(Room).filter(Room.workspace_id == _u.workspace_id)
    if _u.role != "admin":
        if _u.department_id is None:
            return []
        q = q.filter(or_(
            Room.department_id.is_(None),
            and_(
                Room.department_id == _u.department_id,
                or_(Room.cluster.is_(None), Room.cluster == _u.cluster),
            ),
        ))
    return q.order_by(Room.room_name).all()


@router.get("/rooms/{id}")
def get_room(id: int, db: Session = Depends(get_db), _u: User = Depends(get_current_user)):
    room = db.query(Room).filter(Room.id == id, Room.workspace_id == _u.workspace_id).first()
    if not room:
        raise HTTPException(status_code=404, detail="Room not found")
    if _u.role != "admin":
        if _u.department_id is None or room.department_id not in (None, _u.department_id):
            raise HTTPException(status_code=404, detail="Room not found")
        if _u.cluster is not None and room.cluster not in (None, _u.cluster):
            raise HTTPException(status_code=404, detail="Room not found")
    return room


@router.put("/rooms/{id}")
def update_room(id: int, data: RoomCreate, db: Session = Depends(get_db), _a: User = Depends(require_editor)):
    room = db.query(Room).filter(Room.id == id, Room.workspace_id == _a.workspace_id).first()
    if not room:
        raise HTTPException(status_code=404, detail="Room not found")
    if _a.role != "admin":
        if room.department_id != _a.department_id:
            raise HTTPException(status_code=403, detail="This room belongs to another department or is shared")
        if _a.cluster is not None and room.cluster != _a.cluster:
            raise HTTPException(status_code=403, detail="This room belongs to another cluster or is department-shared")
    if not data.room_name.strip() or data.capacity < 1:
        raise HTTPException(400, "Room name and positive capacity are required")
    lock_workspace_schedule(db, _a.workspace_id)
    provided_fields = getattr(data, "model_fields_set", getattr(data, "__fields_set__", set()))
    target_department_id = room.department_id
    target_cluster = room.cluster
    if _a.role == "admin":
        req_dept = data.department_id if "department_id" in provided_fields else room.department_id
        req_cluster = data.cluster if "cluster" in provided_fields else (None if req_dept is None else room.cluster)
        target_department_id, target_cluster = _scope_for_write(db, req_dept, req_cluster, _a)
    lock_workspace_resource(db, 741923, _a.workspace_id)
    if _duplicate_room(db, data.room_name, _a.workspace_id, target_department_id, exclude_id=room.id):
        raise HTTPException(409, "A room with this name already exists in this department")
    if (target_department_id, target_cluster) != (room.department_id, room.cluster):
        if _room_is_referenced(db, room.id, _a.workspace_id):
            raise HTTPException(409, "Cannot move a room while labs, saved timetables, or additional classes reference it")
    if data.room_type != room.room_type and _room_is_referenced(db, room.id, _a.workspace_id):
        raise HTTPException(409, "Cannot change room type while labs, saved timetables, or additional classes reference it")
    if data.capacity < room.capacity:
        for row in db.query(SavedTimetable).filter(
            SavedTimetable.workspace_id == _a.workspace_id,
            SavedTimetable.is_archived.isnot(True),
        ).all():
            uses_room = row.room_id == room.id
            if not uses_room:
                try:
                    entries = json.loads(row.timetable_data) if isinstance(row.timetable_data, str) else row.timetable_data
                except Exception:
                    entries = []
                for entry in entries or []:
                    units = [entry.get("batchA") or {}, entry.get("batchB") or {}] if entry.get("isBatchSplit") else [entry]
                    if any(str(unit.get("room_id", unit.get("roomId"))) == str(room.id) for unit in units):
                        uses_room = True
                        break
            if uses_room and row.total_students not in (None, ""):
                try:
                    count = int(str(row.total_students).replace(",", "").strip())
                except (TypeError, ValueError):
                    count = 0
                if count > data.capacity:
                    raise HTTPException(
                        409,
                        f"Cannot lower capacity below referencing timetable size ({count})",
                    )
    room.room_name = data.room_name
    room.room_type = data.room_type
    room.capacity  = data.capacity
    room.department_id = target_department_id
    room.cluster = target_cluster
    db.commit()
    db.refresh(room)
    return room


@router.delete("/rooms/{id}")
def delete_room(id: int, db: Session = Depends(get_db), _a: User = Depends(require_editor)):
    room = db.query(Room).filter(Room.id == id, Room.workspace_id == _a.workspace_id).first()
    if not room:
        raise HTTPException(status_code=404, detail="Room not found")
    if _a.role != "admin":
        if room.department_id != _a.department_id:
            raise HTTPException(status_code=403, detail="This room belongs to another department or is shared")
        if _a.cluster is not None and room.cluster != _a.cluster:
            raise HTTPException(status_code=403, detail="This room belongs to another cluster or is department-shared")
    lock_workspace_schedule(db, _a.workspace_id)
    if _room_is_referenced(db, room.id, _a.workspace_id):
        raise HTTPException(409, "Cannot delete a room used by labs, saved timetables, or additional classes")
    db.delete(room)
    db.commit()
    return {"message": "Room deleted"}


@router.post("/rooms/bulk")
def bulk_create_rooms(data: List[RoomCreate], db: Session = Depends(get_db), _a: User = Depends(require_editor)):
    if not data:
        raise HTTPException(status_code=400, detail="No records provided")

    lock_workspace_resource(db, 741923, _a.workspace_id)

    created = []
    errors = []
    seen = set()
    for i, item in enumerate(data):
        try:
            with db.begin_nested():
                if not item.room_name.strip() or item.capacity < 1:
                    raise ValueError("Room name and positive capacity are required")
                department_id, cluster = _scope_for_write(db, item.department_id, item.cluster, _a)
                identity = (department_id, item.room_name.strip().casefold())
                if identity in seen or _duplicate_room(db, item.room_name, _a.workspace_id, department_id):
                    raise ValueError("A room with this name already exists in this department")
                room = Room(
                    workspace_id = _a.workspace_id,
                    room_name = item.room_name.strip(),
                    room_type = item.room_type,
                    capacity  = item.capacity,
                    department_id = department_id,
                    cluster = cluster,
                )
                db.add(room)
                db.flush()
                created.append(room)
                seen.add(identity)
        except HTTPException as exc:
            errors.append(f"Row {i+1}: {exc.detail}")
        except Exception as e:
            errors.append(f"Row {i+1}: {str(e)}")

    db.commit()
    for room in created:
        db.refresh(room)

    return {
        "imported": len(created),
        "errors": errors,
        "total": len(data),
        "rooms": created,
    }
