# backend/app/routes/saved_faculty_tt_routes.py

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session
from app.database.db import get_db
from app.models.saved_faculty_tt import SavedFacultyTT
from pydantic import BaseModel
from datetime import datetime
from typing import Optional
from app.utils.logger import logger
from app.models.user import User
from app.models.faculty import Faculty
from app.routes.auth_routes import get_current_user, require_editor, in_scope

router = APIRouter(prefix="/saved-faculty-tt", tags=["Faculty Timetables"], dependencies=[Depends(get_current_user)])

class SavedFacultyTTCreate(BaseModel):
    faculty_id: int
    faculty_name: str
    academic_year: str
    semester: int
    timetable_data: str
    comments: Optional[str] = None
    snapshot_type: Optional[str] = "regular"

class SavedFacultyTTResponse(BaseModel):
    id: int
    faculty_id: int
    faculty_name: str
    academic_year: str
    semester: int
    timetable_data: str
    comments: Optional[str]
    snapshot_type: Optional[str] = "regular"
    is_archived: bool
    created_at: datetime
    
    class Config:
        from_attributes = True

class ArchiveRequest(BaseModel):
    is_archived: bool

@router.post("/", response_model=SavedFacultyTTResponse)
def create_faculty_timetable(data: SavedFacultyTTCreate, db: Session = Depends(get_db), me: User = Depends(require_editor)):
    logger.info(f"Creating faculty timetable for '{data.faculty_name}' ({data.academic_year} Sem {data.semester})")
    try:
        faculty = db.query(Faculty).filter(
            Faculty.id == data.faculty_id, Faculty.workspace_id == me.workspace_id
        ).first()
        if not faculty:
            raise HTTPException(400, "Faculty is outside your workspace")
        if not in_scope(me, faculty.department_id, faculty.cluster, faculty.workspace_id):
            raise HTTPException(403, "Faculty is outside your department/cluster")
        snapshot_type = (data.snapshot_type or "regular").strip().lower()
        if snapshot_type not in ("regular", "additional"):
            raise HTTPException(400, "snapshot_type must be 'regular' or 'additional'")
        if snapshot_type == "additional":
            db.query(SavedFacultyTT).filter(
                SavedFacultyTT.workspace_id == me.workspace_id,
                SavedFacultyTT.faculty_id == faculty.id,
                SavedFacultyTT.snapshot_type == "additional",
            ).delete(synchronize_session=False)
        tt = SavedFacultyTT(**data.dict(exclude={"faculty_name", "snapshot_type"}),
                            faculty_name=faculty.name,
                            snapshot_type=snapshot_type,
                            workspace_id=me.workspace_id,
                            department_id=faculty.department_id,
                            cluster=faculty.cluster)
        db.add(tt)
        db.commit()
        db.refresh(tt)
        logger.info(f"Faculty timetable created with ID #{tt.id}")
        return tt
    except Exception as e:
        logger.error(f"❌ Failed to create faculty timetable: {str(e)}")
        raise

@router.get("/")
def get_all_faculty_timetables(
    snapshot_type: Optional[str] = None,
    db: Session = Depends(get_db),
    me: User = Depends(get_current_user),
):
    logger.info("[INFO] Fetching all faculty timetables")
    try:
        query = db.query(SavedFacultyTT).filter(SavedFacultyTT.workspace_id == me.workspace_id)
        if snapshot_type:
            query = query.filter(SavedFacultyTT.snapshot_type == snapshot_type)
        if me.role != "admin":
            if me.department_id is None:
                return []
            query = query.filter(SavedFacultyTT.department_id == me.department_id)
            if me.cluster is not None:
                query = query.filter(SavedFacultyTT.cluster == me.cluster)
        timetables = query.all()
        logger.info(f"[OK] Found {len(timetables)} faculty timetables")
        return timetables
    except Exception as e:
        logger.error(f"❌ Error fetching faculty timetables: {str(e)}")
        raise

@router.get("/{id}", response_model=SavedFacultyTTResponse)
def get_faculty_timetable(id: int, db: Session = Depends(get_db), me: User = Depends(get_current_user)):
    logger.info(f"Fetching faculty timetable #{id}")
    try:
        tt = db.query(SavedFacultyTT).filter(SavedFacultyTT.id == id, SavedFacultyTT.workspace_id == me.workspace_id).first()
        if not tt:
            logger.warning(f"⚠️ Faculty timetable #{id} not found")
            raise HTTPException(status_code=404, detail="Timetable not found")
        if not in_scope(me, tt.department_id, tt.cluster, tt.workspace_id):
            raise HTTPException(403, "Outside your department/cluster")
        logger.info(f"Faculty timetable #{id} retrieved ({tt.faculty_name})")
        return tt
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"❌ Error fetching faculty timetable #{id}: {str(e)}")
        raise

@router.patch("/{id}", response_model=SavedFacultyTTResponse)
def archive_faculty_timetable(id: int, archive_req: ArchiveRequest, db: Session = Depends(get_db), me: User = Depends(require_editor)):
    action = "archiving" if archive_req.is_archived else "unarchiving"
    logger.info(f"{action.capitalize()} faculty timetable #{id}")
    try:
        tt = db.query(SavedFacultyTT).filter(SavedFacultyTT.id == id, SavedFacultyTT.workspace_id == me.workspace_id).first()
        if not tt:
            logger.warning(f"⚠️ Faculty timetable #{id} not found for {action}")
            raise HTTPException(status_code=404, detail="Timetable not found")
        if not in_scope(me, tt.department_id, tt.cluster, tt.workspace_id):
            raise HTTPException(403, "Outside your department/cluster")
        tt.is_archived = archive_req.is_archived
        db.commit()
        db.refresh(tt)
        logger.info(f"Faculty timetable #{id} {action} complete")
        return tt
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"❌ Failed to {action} faculty timetable #{id}: {str(e)}")
        raise

@router.delete("/{id}")
def delete_faculty_timetable(id: int, db: Session = Depends(get_db), me: User = Depends(require_editor)):
    logger.info(f"Deleting faculty timetable #{id}")
    try:
        tt = db.query(SavedFacultyTT).filter(SavedFacultyTT.id == id, SavedFacultyTT.workspace_id == me.workspace_id).first()
        if not tt:
            logger.warning(f"⚠️ Faculty timetable #{id} not found for deletion")
            raise HTTPException(status_code=404, detail="Timetable not found")
        if not in_scope(me, tt.department_id, tt.cluster, tt.workspace_id):
            raise HTTPException(403, "Outside your department/cluster")
        db.delete(tt)
        db.commit()
        logger.info(f"Faculty timetable #{id} deleted successfully")
        return {"deleted": True}
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"❌ Failed to delete faculty timetable #{id}: {str(e)}")
        raise

@router.get("/search/")
def search_faculty_timetables(
    academic_year: Optional[str] = None,
    faculty_id: Optional[int] = None,
    faculty_name: Optional[str] = None,
    semester: Optional[int] = None,
    is_archived: Optional[bool] = None,
    snapshot_type: Optional[str] = None,
    db: Session = Depends(get_db),
    me: User = Depends(get_current_user),
):
    filters = []
    if academic_year:
        filters.append(f"year={academic_year}")
    if faculty_id:
        filters.append(f"faculty_id={faculty_id}")
    if faculty_name:
        filters.append(f"faculty_name={faculty_name}")
    if semester:
        filters.append(f"sem={semester}")
    if is_archived is not None:
        filters.append(f"archived={is_archived}")
    
    logger.info(f"Searching faculty timetables with filters: {', '.join(filters) if filters else 'none'}")
    try:
        query = db.query(SavedFacultyTT).filter(SavedFacultyTT.workspace_id == me.workspace_id)
        if me.role != "admin":
            if me.department_id is None:
                return []
            query = query.filter(SavedFacultyTT.department_id == me.department_id)
            if me.cluster is not None:
                query = query.filter(SavedFacultyTT.cluster == me.cluster)
        
        if academic_year:
            query = query.filter(SavedFacultyTT.academic_year == academic_year)
        if faculty_id:
            query = query.filter(SavedFacultyTT.faculty_id == faculty_id)
        if faculty_name:
            query = query.filter(SavedFacultyTT.faculty_name.ilike(f"%{faculty_name}%"))
        if semester:
            query = query.filter(SavedFacultyTT.semester == semester)
        if is_archived is not None:
            query = query.filter(SavedFacultyTT.is_archived == is_archived)
        if snapshot_type:
            query = query.filter(SavedFacultyTT.snapshot_type == snapshot_type)
        
        results = query.all()
        logger.info(f"Search found {len(results)} faculty timetables")
        return results
    except Exception as e:
        logger.error(f"❌ Error searching faculty timetables: {str(e)}")
        raise
