"""Workspace-scoped durable progress used by browser clients."""

from datetime import timezone


def _as_utc(value):
    if value is None:
        return None
    return value.astimezone(timezone.utc) if value.tzinfo is not None else value.replace(tzinfo=timezone.utc)


def _latest_progress(events):
    """返回最近一条携带百分比的事件进度，避免前序阶段（如下载 100%）把后续阶段永远压死在 100%。"""
    for item in reversed(events):
        if item.progress is not None:
            return item.progress
    return 0


def _extract_notices(events) -> list[str]:
    notices: list[str] = []
    seen: set[str] = set()
    for item in events:
        if item.stage == "reasoning_stepdown" and item.detail:
            text = str(item.detail).strip()
            if text and text not in seen:
                seen.add(text)
                notices.append(text)
    return notices


def durable_status(repository, *, workspace_id: str, resource_id: str, operations: tuple[str, ...], batch: bool = False, job_id: str | None = None):
    job = repository.get(job_id, workspace_id=workspace_id) if job_id is not None else repository.latest_for_resource(workspace_id=workspace_id, resource_id=resource_id, operations=operations)
    if job_id is not None and (job is None or job.resource_id != resource_id or job.operation not in operations):
        raise LookupError("generation job not found")
    if job is None:
        return {"status": "idle", "progress": None, "detail": None, "job_id": None, "notices": []}
    children = repository.children(job.id, workspace_id=workspace_id) if batch else []
    terminal = {"succeeded", "failed", "cancelled"}
    status = "running" if batch and job.status == "waiting_children" else job.status
    finished = sum(child.status in terminal for child in children)
    if batch and children and job.status in terminal:
        if finished < len(children):
            status = "cancelling" if job.cancel_requested else "running"
        elif any(child.status == "failed" for child in children):
            status = "failed"
        elif any(child.status == "cancelled" for child in children):
            status = "cancelled"
        else:
            status = "succeeded"
    history = repository.events(job.id, after_sequence=0, workspace_id=workspace_id)
    notices = _extract_notices(history)
    event = history[-1] if history else None
    progress = 100 if status == "succeeded" else _latest_progress(history)
    detail = f"已结束 {finished}/{len(children)} 个视频任务" if children else job.failure_detail or (event.detail if event else None)
    if children:
        child_histories = [(child, repository.events(child.id, after_sequence=0, workspace_id=workspace_id)) for child in children]
        for _, child_events in child_histories:
            for item in _extract_notices(child_events):
                if item not in notices:
                    notices.append(item)
        progress = sum(100 if child.status in terminal else
            _latest_progress(events)
            for child, events in child_histories) / len(children)
        active = [(child, events) for child, events in child_histories if child.status in {'running', 'cancelling'} and events]
        if active:
            _, history = max(active, key=lambda pair: pair[1][-1].occurred_at)
            event = history[-1]
            if event.detail:detail += f"；{event.detail}"
    return {"job_id": job.id, "status": status, "stage": event.stage if event else status,
        "sequence": event.sequence if event and not batch else None,
        "progress": progress, "detail": detail, "error": job.failure_detail if status == "failed" else None,
        "started_at": _as_utc(job.started_at).timestamp() if job.started_at else None,
        "elapsed_seconds": max(0, (_as_utc(event.occurred_at) - _as_utc(job.started_at)).total_seconds()) if event and job.started_at else None,
        "total": len(children), "finished": finished,
        "notices": notices,
        "events": [{"status": item.status, "stage": item.stage, "detail": item.detail, "progress": item.progress} for item in history]}
