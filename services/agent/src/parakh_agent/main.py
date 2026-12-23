from typing import Literal

from fastapi import FastAPI
from pydantic import BaseModel, Field

app = FastAPI(title="PARAKH Agent Scaffold", version="0.1.0")


class HealthResponse(BaseModel):
    schemaVersion: Literal["1.0"] = "1.0"
    service: Literal["agent"] = "agent"
    status: Literal["ok"] = "ok"
    capabilities: list[str] = Field(default_factory=list, max_length=0)


@app.get("/health", response_model=HealthResponse)
def health() -> HealthResponse:
    """Process liveness only; no model or execution capabilities are loaded."""
    return HealthResponse()
