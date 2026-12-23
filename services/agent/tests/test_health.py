import asyncio
import json
from pathlib import Path

from httpx import ASGITransport, AsyncClient
from jsonschema import Draft202012Validator

from parakh_agent.main import app


def test_health_matches_shared_contract_and_no_analysis_is_enabled():
    schema_path = (
        Path(__file__).resolve().parents[3]
        / "packages/contracts/schemas/health.v1.schema.json"
    )
    schema = json.loads(schema_path.read_text())

    async def exercise():
        async with AsyncClient(
            transport=ASGITransport(app=app), base_url="http://test"
        ) as client:
            response = await client.get("/health")
            assert response.status_code == 200
            Draft202012Validator(schema).validate(response.json())
            response = await client.post("/internal/v1/analysis-runs")
            assert response.status_code == 404

    asyncio.run(exercise())
