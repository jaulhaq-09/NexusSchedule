from datetime import datetime
from sqlalchemy.orm import Session
from app.models.audit_log import AuditLog
from app.utils.logger import logger
from typing import Optional, Dict, Any

class AuditService:
    """Log important actions for auditing"""
    
    @staticmethod
    def log_action(
        db: Session,
        action: str,  # GENERATE_TIMETABLE, CREATE_FACULTY, UPDATE_SECTION
        entity_type: str,  # TIMETABLE, FACULTY, SUBJECT, SECTION
        entity_id: int,
        description: str,
        data_before: Optional[Dict] = None,
        data_after: Optional[Dict] = None,
        workspace_id: Optional[int] = None,
        performed_by_user_id: Optional[int] = None,
    ):
        """Log an action to audit trail"""
        if workspace_id is None:
            raise ValueError("workspace_id is required when recording an audit log")

        try:
            audit_entry = AuditLog(
                action=action,
                workspace_id=workspace_id,
                performed_by_user_id=performed_by_user_id,
                entity_type=entity_type,
                entity_id=entity_id,
                description=description,
                data_before=data_before,
                data_after=data_after,
                timestamp=datetime.now()
            )
            
            db.add(audit_entry)
            db.commit()
            
            logger.info(
                f"📝 [AUDIT] {action} {entity_type} #{entity_id} - {description}"
            )
        
        except Exception as e:
            logger.error(f"❌ Failed to log audit entry: {str(e)}")
            db.rollback()
