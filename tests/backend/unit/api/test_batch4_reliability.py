from __future__ import annotations

import asyncio
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest

from backend.api.routes.videos import cancel_video_summary_generation
from backend.mcp.video_series_client import _overall_status
from backend.video_summary.infrastructure.asr.aliyun_bailian_transcriber import AliyunBailianTranscriber


def test_cancel_video_generation_matches_transcript_and_agent_operations() -> None:
    calls: list[str] = []

    class FakeJobRepository:
        def request_cancel_for_resource(self, *, workspace_id: str, resource_id: str, operation: str):
            calls.append(operation)
            if operation == "generate_transcript":
                return SimpleNamespace(id="job-tr-1", status="cancelling")
            return None

    container = SimpleNamespace(workspace_id="ws-1")
    result = asyncio.run(
        cancel_video_summary_generation(
            series_id="series-1",
            video_id="video-1",
            container=container,
            job_repository=FakeJobRepository(),
        )
    )

    assert calls == ["generate_summary", "generate_transcript", "process_agent_video"]
    assert result == {"status": "cancelling", "job_id": "job-tr-1"}


def test_mcp_overall_status_normalizes_succeeded_and_queued() -> None:
    assert _overall_status({"snapshot": {"status": "succeeded"}}, []) == "completed"
    assert _overall_status({"snapshot": {"status": "queued"}}, []) == "processing"
    assert _overall_status({"snapshot": {"status": "retrying"}}, []) == "processing"


def test_aliyun_bailian_wait_transcription_times_out(monkeypatch: pytest.MonkeyPatch) -> None:
    transcriber = AliyunBailianTranscriber(
        model="paraformer-v2",
        base_url="https://dashscope.aliyuncs.com/api/v1",
        api_key="sk-test",
        poll_interval_seconds=0.01,
        max_wait_seconds=0.02,
    )

    fake_response = SimpleNamespace(status_code=200, output={"task_status": "RUNNING"})
    fake_transcription = SimpleNamespace(fetch=MagicMock(return_value=fake_response))
    import sys

    monkeypatch.setitem(sys.modules, "dashscope", SimpleNamespace(audio=SimpleNamespace(asr=SimpleNamespace(Transcription=fake_transcription))))
    monkeypatch.setitem(sys.modules, "dashscope.audio", SimpleNamespace(asr=SimpleNamespace(Transcription=fake_transcription)))
    monkeypatch.setitem(sys.modules, "dashscope.audio.asr", SimpleNamespace(Transcription=fake_transcription))

    with pytest.raises(TimeoutError, match="超时"):
        transcriber._wait_transcription({"task_id": "t1"})
