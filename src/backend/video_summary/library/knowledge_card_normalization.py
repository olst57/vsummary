"""知识卡片字段清洗与归一化工具。

集中维护知识卡片在 LLM 生成、旧版迁移、SQL 落盘与 Markdown 导出共用的
单行压缩、长度裁剪、`kind` 归一化及字符串数组清洗规则。
"""

from __future__ import annotations

import re

KNOWLEDGE_CARD_TITLE_MAX_LENGTH = 1_024
KNOWLEDGE_CARD_KIND_MAX_LENGTH = 64
ALLOWED_KNOWLEDGE_CARD_KINDS = frozenset({"concept", "method", "insight"})

_WHITESPACE_RUN_RE = re.compile(r"\s+")

_KIND_EXACT_ALIASES: dict[str, str] = {
    "concept": "concept",
    "concepts": "concept",
    "definition": "concept",
    "term": "concept",
    "principle": "concept",
    "theory": "concept",
    "概念": "concept",
    "核心概念": "concept",
    "定义": "concept",
    "术语": "concept",
    "原理": "concept",
    "理论": "concept",
    "method": "method",
    "methods": "method",
    "methodology": "method",
    "technique": "method",
    "workflow": "method",
    "process": "method",
    "step": "method",
    "steps": "method",
    "strategy": "method",
    "practice": "method",
    "how-to": "method",
    "方法": "method",
    "方法论": "method",
    "步骤": "method",
    "技巧": "method",
    "流程": "method",
    "实践": "method",
    "策略": "method",
    "操作": "method",
    "insight": "insight",
    "insights": "insight",
    "takeaway": "insight",
    "observation": "insight",
    "conclusion": "insight",
    "lesson": "insight",
    "mental model": "insight",
    "洞见": "insight",
    "反常识洞见": "insight",
    "观点": "insight",
    "洞察": "insight",
    "启示": "insight",
    "经验": "insight",
    "结论": "insight",
}


def flatten_single_line(value: object, *, max_length: int | None = None) -> str:
    """将单行字段中的换行与多余空白压缩为单个空格，并按需裁剪长度。"""
    if not isinstance(value, str):
        return ""
    flattened = _WHITESPACE_RUN_RE.sub(" ", value).strip()
    if max_length is not None and len(flattened) > max_length:
        flattened = flattened[:max_length].rstrip()
    return flattened


def normalize_knowledge_card_kind(raw_kind: object, *, default: str = "concept") -> str:
    """将知识卡片 ``kind`` 归一到 ``concept`` / ``method`` / ``insight`` 且保证 <= 64 字符。"""
    fallback = default if default in ALLOWED_KNOWLEDGE_CARD_KINDS else "concept"
    cleaned = flatten_single_line(raw_kind, max_length=KNOWLEDGE_CARD_KIND_MAX_LENGTH).lower()
    if not cleaned:
        return fallback
    direct = _KIND_EXACT_ALIASES.get(cleaned)
    if direct is not None:
        return direct
    for alias, canonical in (
        ("method", "method"),
        ("方法", "method"),
        ("步骤", "method"),
        ("技巧", "method"),
        ("insight", "insight"),
        ("洞见", "insight"),
        ("洞察", "insight"),
        ("观点", "insight"),
        ("concept", "concept"),
        ("概念", "concept"),
        ("原理", "concept"),
    ):
        if alias in cleaned:
            return canonical
    return fallback


def sanitize_knowledge_card_text_list(value: object, *, limit: int | None = None) -> list[str]:
    """清洗 ``tags`` / ``keywords``：兼容单字符串、过滤非字符串与空白、压平换行并去重。"""
    if isinstance(value, str):
        candidates: list[object] = [value]
    elif isinstance(value, (list, tuple)):
        candidates = list(value)
    else:
        return []
    result: list[str] = []
    for item in candidates:
        normalized = flatten_single_line(item)
        if not normalized or normalized in result:
            continue
        result.append(normalized)
        if limit is not None and len(result) >= limit:
            break
    return result
