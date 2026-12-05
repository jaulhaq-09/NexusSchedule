# backend/app/models/saved_faculty_tt.py

from sqlalchemy import Column, Integer, String, Text, Boolean, DateTime, ForeignKey
from sqlalchemy.sql import func
from app.database.db import Base  # ✅ CORRECT: app.database.db, NOT app.db

class SavedFacultyTT(Base):
    __tablename__ = "saved_faculty_tt"
    
    id = Column(Integer, primary_key=True, index=True)
    workspace_id = Column(Integer, ForeignKey("workspaces.id"), nullable=False, default=9, index=True)
    department_id = Column(Integer, ForeignKey("departments.id"), nullable=True, index=True)
    cluster = Column(Integer, nullable=True, index=True)
    faculty_id = Column(Integer, ForeignKey("faculty.id"), nullable=False, index=True)
    faculty_name = Column(String, nullable=False)
    academic_year = Column(String(20), index=True)
    semester = Column(Integer)
    timetable_data = Column(Text, nullable=False)
    comments = Column(Text)
    snapshot_type = Column(String(20), default="regular", nullable=False, index=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    is_archived = Column(Boolean, default=False, index=True)
    version = Column(Integer, default=1)
