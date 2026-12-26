"""进程级 `llama_index.core` 串行化懒加载锁。

在多线程首次并发导入 `llama_index.core` 与 `llama_index.core.embeddings` 时，
CPython 按模块粒度的导入锁可能在 `llama_index.core.__init__` 与
`llama_index.core.base.embeddings.base` 之间触发死锁打断，暴露半初始化模块导致
`ImportError` 或 `KeyError`。本模块提供严格双重检查锁，仅在锁内全部完成导入后
置位 `_READY`，确保全仓入口安全懒加载且不在启动期预导入。
"""

from __future__ import annotations

import threading

_IMPORT_LOCK = threading.Lock()
_READY = False


def ensure_llama_index_core_imported() -> None:
    """串行化首次导入 `llama_index.core` 与 `llama_index.core.embeddings`。"""
    global _READY
    if _READY:
        return
    with _IMPORT_LOCK:
        if _READY:
            return
        import llama_index.core  # noqa: F401
        import llama_index.core.embeddings  # noqa: F401
        _READY = True
