from pydantic import BaseModel
from typing import Optional


class RoomCreate(BaseModel):
    room_name: str
    room_type: str
    capacity:  int
    department_id: Optional[int] = None
    cluster:       Optional[int] = None
