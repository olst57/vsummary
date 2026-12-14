"""本地按需运行时扩展（CPU / GPU Add-on）HTTP 与 SSE 路由。"""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import JSONResponse, StreamingResponse

from backend.api.dependencies import WorkspaceContextDep
from backend.api.di.container import ApiContainerDep
from backend.api.schemas.sse import stream_progress_events
from backend.core.context import WorkspaceContext
from backend.local.runtime_addons_loader import is_safe_addon_id
from backend.local.runtime_addons_manager import (
    RuntimeAddonConflictError,
    RuntimeAddonError,
    RuntimeAddonNotFoundError,
    RuntimeAddonUnsupportedError,
    RuntimeAddonsManager,
    build_addon_task_id,
    has_active_local_workloads,
)


router = APIRouter()


def get_runtime_addons_manager(
    request: Request,
    container: ApiContainerDep,
    context: WorkspaceContext = WorkspaceContextDep,
) -> RuntimeAddonsManager:
    manager = getattr(request.app.state, "runtime_addons_manager", None)
    if manager is None:
        data_root = getattr(request.app.state, "managed_data_root", None)
        workspace_id = context.workspace_id
        manager = RuntimeAddonsManager(
            root_dir=container.root_dir,
            data_root=data_root,
            active_workload_checker=lambda: has_active_local_workloads(
                container,
                workspace_id=workspace_id,
            ),
            workspace_id_provider=lambda: workspace_id,
        )
        request.app.state.runtime_addons_manager = manager
    return manager


RuntimeAddonsManagerDep = Annotated[RuntimeAddonsManager, Depends(get_runtime_addons_manager)]


@router.get("/api/runtime-addons")
def list_runtime_addons(
    manager: RuntimeAddonsManagerDep,
    refresh: bool = False,
) -> dict:
    """GET /api/runtime-addons — 获取运行时扩展清单、本地安装/挂载状态与硬件推荐。"""
    return manager.list_addons(refresh=refresh)


@router.post("/api/runtime-addons/{addon_id}/install")
def install_runtime_addon(
    addon_id: str,
    manager: RuntimeAddonsManagerDep,
) -> JSONResponse:
    """POST /api/runtime-addons/{addon_id}/install — 启动运行时扩展断点续传下载与安装。"""
    try:
        payload = manager.start_install(addon_id)
    except RuntimeAddonNotFoundError as error:
        raise HTTPException(status_code=404, detail=str(error)) from error
    except RuntimeAddonConflictError as error:
        raise HTTPException(status_code=409, detail=str(error)) from error
    except (RuntimeAddonUnsupportedError, RuntimeAddonError) as error:
        raise HTTPException(status_code=400, detail=str(error)) from error
    return JSONResponse(status_code=202, content=payload)


@router.post("/api/runtime-addons/{addon_id}/cancel")
def cancel_runtime_addon_install(
    addon_id: str,
    manager: RuntimeAddonsManagerDep,
) -> dict:
    """POST /api/runtime-addons/{addon_id}/cancel — 取消正在进行的扩展安装（保留 .part 断点缓存）。"""
    try:
        return manager.cancel_install(addon_id)
    except RuntimeAddonNotFoundError as error:
        raise HTTPException(status_code=404, detail=str(error)) from error
    except RuntimeAddonError as error:
        raise HTTPException(status_code=400, detail=str(error)) from error


@router.get("/api/runtime-addons/{addon_id}/progress")
async def stream_runtime_addon_progress(
    addon_id: str,
    manager: RuntimeAddonsManagerDep,
) -> StreamingResponse:
    """GET /api/runtime-addons/{addon_id}/progress — 订阅扩展下载/校验/解压进度流（SSE）。"""
    normalized = addon_id.strip()
    if not is_safe_addon_id(normalized):
        raise HTTPException(status_code=400, detail=f"无效的运行时扩展标识：{addon_id}")
    task_id = build_addon_task_id(normalized)
    return StreamingResponse(
        stream_progress_events(
            tracker=manager.progress_tracker,
            task_id=task_id,
            terminal_statuses={"completed", "failed", "cancelled"},
        ),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@router.delete("/api/runtime-addons/{addon_id}")
def uninstall_runtime_addon(
    addon_id: str,
    manager: RuntimeAddonsManagerDep,
) -> dict:
    """DELETE /api/runtime-addons/{addon_id} — 卸载指定运行时扩展（占用时自动标记 pending_delete）。"""
    try:
        return manager.uninstall(addon_id)
    except RuntimeAddonNotFoundError as error:
        raise HTTPException(status_code=404, detail=str(error)) from error
    except RuntimeAddonConflictError as error:
        raise HTTPException(status_code=409, detail=str(error)) from error
    except RuntimeAddonError as error:
        raise HTTPException(status_code=400, detail=str(error)) from error
