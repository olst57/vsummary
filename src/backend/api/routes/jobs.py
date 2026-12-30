"""Durable Job query, cancellation and SSE endpoints."""

from __future__ import annotations

import asyncio
from datetime import timezone
import json

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import StreamingResponse

from backend.api.dependencies import JobRepositoryDep, WorkspaceServicesDep, get_workspace_context
from backend.video_summary.infrastructure.config.settings import is_cloud_embedding_configured
from backend.video_summary.infrastructure.rag.rag_models import (
    rag_index_cloud_embedding_required_message,
    rag_index_embedding_required_message,
)
from backend.core.context import WorkspaceContext
from backend.core.jobs import job_snapshot_payload
from backend.core.workspace_events import WORKSPACE_EVENTS


router = APIRouter()


@router.get("/api/workspace/events")
async def stream_workspace_events(
    request: Request,
    job_repository: JobRepositoryDep,
    context: WorkspaceContext = Depends(get_workspace_context),
    max_events: int | None = None,
) -> StreamingResponse:
    """Stream workspace library/job version changes and live job progress over SSE."""
    if max_events is not None and max_events < 1:
        raise HTTPException(status_code=400, detail="max_events must be positive")

    async def event_stream():
        loop = asyncio.get_running_loop()
        last_snapshot: dict[str, object] | None = None
        last_keepalive = loop.time()
        emitted = 0
        with WORKSPACE_EVENTS.subscribe(context.workspace_id) as wakeup:
            while not WORKSPACE_EVENTS.is_shutting_down:
                if await request.is_disconnected():
                    return
                wakeup.clear()
                snapshot = await asyncio.to_thread(
                    job_repository.workspace_watch_snapshot,
                    workspace_id=context.workspace_id,
                    actor_id=context.actor_id,
                )
                if WORKSPACE_EVENTS.is_shutting_down or await request.is_disconnected():
                    return
                if snapshot != last_snapshot:
                    last_snapshot = snapshot
                    yield f"event: workspace\ndata: {json.dumps(snapshot, ensure_ascii=False)}\n\n"
                    emitted += 1
                    if max_events is not None and emitted >= max_events:
                        return
                    last_keepalive = loop.time()
                    continue
                if loop.time() - last_keepalive >= 15.0:
                    last_keepalive = loop.time()
                    yield ": keepalive\n\n"
                try:
                    await asyncio.wait_for(wakeup.wait(), timeout=0.5)
                except TimeoutError:
                    pass

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "Connection": "keep-alive", "X-Accel-Buffering": "no"},
    )


@router.get("/api/workspace/index/status")
def workspace_index_status(job_repository: JobRepositoryDep, services: WorkspaceServicesDep,
    context: WorkspaceContext = Depends(get_workspace_context), series_id: str | None = None):
    from backend.api.adapters.job_status import durable_status
    status = durable_status(job_repository, workspace_id=context.workspace_id,
        resource_id=context.workspace_id, operations=("refresh_rag_index",))
    try:
        health = services.inspect_agent_workspace_indexes(
            job_repository.index_refresh_plan(context.workspace_id), series_id=series_id)
    except LookupError as error:
        raise HTTPException(status_code=404, detail=str(error)) from error
    return {**status, **health}


def _active_embedding_provider(services) -> str:
    loader = getattr(services, "get_embedding_provider", None)
    provider = loader() if callable(loader) else None
    if isinstance(provider, str) and provider:
        return provider
    return str(getattr(services, "embedding_provider", "fastembed"))


@router.post("/api/workspace/index/refresh", status_code=202)
def refresh_workspace_index(job_repository: JobRepositoryDep, services: WorkspaceServicesDep,
    context: WorkspaceContext = Depends(get_workspace_context)):
    # A rebuild without a ready embedding model (local or cloud) can only fail; guide the user upfront.
    provider = _active_embedding_provider(services)
    if provider == "fastembed" and not services.rag_model_manager.is_downloaded("embedding"):
        raise HTTPException(status_code=409, detail=rag_index_embedding_required_message())
    if provider == "openai_compatible":
        retrieval_loader = getattr(services, "get_agent_retrieval_settings", None)
        retrieval = retrieval_loader() if callable(retrieval_loader) else None
        if retrieval is not None and not is_cloud_embedding_configured(retrieval):
            raise HTTPException(status_code=409, detail=rag_index_cloud_embedding_required_message())
    job_repository.request_index_refresh(context.workspace_id)
    return {"status": "queued"}

_TERMINAL_STATUSES = {"succeeded", "failed", "cancelled"}


@router.get("/api/jobs")
def list_jobs(job_repository: JobRepositoryDep, context: WorkspaceContext = Depends(get_workspace_context),
              status: str | None = None, operation: str | None = None, offset: int = 0, limit: int = 50):
    try:
        result = job_repository.list_jobs(workspace_id=context.workspace_id, actor_id=context.actor_id,
                                          status=status, operation=operation, offset=offset, limit=limit)
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error)) from error
    return {"total": result["total"], "items": [job_snapshot_payload(item) for item in result["items"]]}


@router.get("/api/jobs/stats")
def job_statistics(job_repository: JobRepositoryDep, context: WorkspaceContext = Depends(get_workspace_context)):
    return {"by_status": job_repository.job_statistics(workspace_id=context.workspace_id, actor_id=context.actor_id)}


@router.get("/api/jobs/{job_id}")
def get_job(job_id: str, job_repository: JobRepositoryDep, context: WorkspaceContext = Depends(get_workspace_context)) -> dict[str, object]:
    snapshot = job_repository.get(job_id, workspace_id=context.workspace_id)
    if snapshot is None:
        raise HTTPException(status_code=404, detail="job not found")
    payload = job_snapshot_payload(snapshot)
    if snapshot.operation == "generate_series_batch":
        children = job_repository.children(job_id, workspace_id=context.workspace_id)
        payload["children"] = [job_snapshot_payload(child) for child in children]
        payload["dispatch_complete"] = snapshot.status == "succeeded"
        payload["batch_complete"] = snapshot.status in _TERMINAL_STATUSES and all(child.status in _TERMINAL_STATUSES for child in children)
    return payload


@router.post("/api/jobs/{job_id}/cancel")
def cancel_job(job_id: str, job_repository: JobRepositoryDep, context: WorkspaceContext = Depends(get_workspace_context)) -> dict[str, object]:
    snapshot = job_repository.request_cancel(job_id, workspace_id=context.workspace_id)
    if snapshot is None:
        raise HTTPException(status_code=404, detail="job not found")
    return job_snapshot_payload(snapshot)


def _resolve_after_sequence(after_sequence: int, request: Request | None) -> int:
    if after_sequence > 0 or request is None:
        return after_sequence
    headers = getattr(request, "headers", None)
    if headers is None:
        return after_sequence
    raw_last_event_id = headers.get("last-event-id")
    if raw_last_event_id is None:
        raw_last_event_id = headers.get("Last-Event-ID")
    if not isinstance(raw_last_event_id, str):
        return after_sequence
    stripped = raw_last_event_id.strip()
    if not stripped or not stripped.isascii() or not stripped.isdigit():
        return after_sequence
    return int(stripped, 10)


@router.get("/api/jobs/{job_id}/events")
async def stream_job_events(
    job_id: str,
    job_repository: JobRepositoryDep,
    context: WorkspaceContext = Depends(get_workspace_context),
    after_sequence: int = 0,
    request: Request = None,
) -> StreamingResponse:
    if after_sequence < 0:
        raise HTTPException(status_code=400, detail="after_sequence cannot be negative")
    effective_after_sequence = _resolve_after_sequence(after_sequence, request)
    def read_progress(sequence: int):
        # 先读任务状态再取事件，保证看到终态时也已读到同一事务里的完成事件。
        snapshot = job_repository.get(job_id, workspace_id=context.workspace_id)
        if snapshot is None:
            return None, []
        events = job_repository.events(job_id, after_sequence=sequence, workspace_id=context.workspace_id)
        return snapshot, events

    first_snapshot, first_events = await asyncio.to_thread(read_progress, effective_after_sequence)
    if first_snapshot is None:
        raise HTTPException(status_code=404, detail="job not found")

    async def event_stream(snapshot, events):
        sequence = effective_after_sequence
        while snapshot is not None and not WORKSPACE_EVENTS.is_shutting_down:
            if request is not None and await request.is_disconnected():
                break
            for event in events:
                sequence = event.sequence
                occurred_at = (
                    event.occurred_at.astimezone(timezone.utc)
                    if event.occurred_at.tzinfo is not None
                    else event.occurred_at.replace(tzinfo=timezone.utc)
                )
                started_at_utc = (
                    (
                        event.started_at.astimezone(timezone.utc)
                        if event.started_at.tzinfo is not None
                        else event.started_at.replace(tzinfo=timezone.utc)
                    )
                    if event.started_at is not None
                    else None
                )
                payload = {
                    "job_id": job_id,
                    "sequence": event.sequence,
                    "status": event.status,
                    "stage": event.stage,
                    "progress": event.progress,
                    "detail": event.detail,
                    "occurred_at": occurred_at.isoformat(),
                    "started_at": started_at_utc.timestamp() if started_at_utc is not None else None,
                }
                yield f"id: {event.sequence}\nevent: progress\ndata: {json.dumps(payload, ensure_ascii=False)}\n\n"
            if snapshot.status in _TERMINAL_STATUSES:
                break
            await asyncio.sleep(0.25)
            if WORKSPACE_EVENTS.is_shutting_down or (request is not None and await request.is_disconnected()):
                break
            snapshot, events = await asyncio.to_thread(read_progress, sequence)

    return StreamingResponse(
        event_stream(first_snapshot, first_events),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "Connection": "keep-alive", "X-Accel-Buffering": "no"},
    )

