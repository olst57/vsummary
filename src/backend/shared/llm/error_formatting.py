"""LLM 与联网搜索错误文案收敛及前缀防重工具。

集中管理底层 LiteLLM 异常的清洗规则与联网搜索单层错误文案，供
`agent_graph`（显性优雅降级提示）与 `api`（前端异常格式化）共用，
确保两条链路输出的失败原因一致且不泄露冗长英文 docs 链接。
"""

from __future__ import annotations

import re

WEB_SEARCH_TIMEOUT_MESSAGE = "联网搜索失败：请求超时，请稍后重试或关闭联网搜索。"
WEB_SEARCH_UNSUPPORTED_MESSAGE = (
    "联网搜索失败：当前模型或供应商不支持联网搜索，请关闭联网搜索或更换支持搜索的模型。"
)
WEB_SEARCH_INVALID_PROVIDER_MESSAGE = (
    "联网搜索失败：模型供应商配置无效，请检查模型设置或关闭联网搜索。"
)
WEB_SEARCH_NO_CITATIONS_MESSAGE = "联网搜索失败：联网搜索未返回可引用来源。"

_UNSUPPORTED_WEB_SEARCH_MARKERS = (
    "unsupported",
    "unsupportedparamserror",
    "not supported",
    "unrecognized",
    "unknown parameter",
    "invalid parameter",
    "does not support",
    "不支持",
)
_WEB_SEARCH_FAILURE_PREFIX_PATTERN = re.compile(r"^(?:联网搜索失败[：:]\s*)+")
_LITELLM_ERROR_CLASS_PREFIX_PATTERN = re.compile(r"^litellm\.[A-Za-z0-9_.]+\s*:\s*")
_LITELLM_TAIL_CUT_PATTERN = re.compile(
    r"\s*(?:Pass model as\b|To drop unsupported params\b|(?:Learn more|See)\s*:\s*https?://\S+|https?://docs\.litellm\.ai\S*).*",
    re.IGNORECASE | re.DOTALL,
)


def is_web_search_timeout(error: Exception, message: str) -> bool:
    """判断异常是否是联网搜索超时错误（适用于通用 Agent 异常分类）。"""
    normalized = message.lower()
    return (
        ("web_search" in normalized or "联网搜索" in message)
        and _is_timeout_error(error, normalized)
    )


def is_unsupported_web_search_error(message: str) -> bool:
    """判断错误消息是否表示当前模型不支持联网搜索（适用于通用 Agent 异常分类）。"""
    normalized = message.lower()
    if (
        "web_search_options" not in normalized
        and "web_search" not in normalized
        and "web search" not in normalized
        and "search_context_size" not in normalized
        and "联网搜索" not in message
    ):
        return False
    return _has_unsupported_marker(normalized)


def is_web_search_error(message: str) -> bool:
    """判断错误消息是否与联网搜索相关。"""
    normalized = message.lower()
    return "web_search" in normalized or "web_search_options" in normalized or "联网搜索" in message


def is_missing_llm_provider_error(message: str) -> bool:
    """判断是否为 LiteLLM 未识别到 provider 的配置错误。"""
    return "llm provider not provided" in message.lower()


def strip_web_search_failure_prefix(message: str) -> str:
    """剥离前导重复的「联网搜索失败：」前缀，避免多层包装叠加。"""
    return _WEB_SEARCH_FAILURE_PREFIX_PATTERN.sub("", message.strip()).strip()


def sanitize_litellm_error_detail(message: str) -> str:
    """收敛底层 LiteLLM 异常文本，去掉冗长英文示例与 docs 链接。"""
    cleaned = message.strip()
    if not cleaned:
        return ""
    cleaned = _LITELLM_ERROR_CLASS_PREFIX_PATTERN.sub("", cleaned).strip()
    cleaned = _LITELLM_TAIL_CUT_PATTERN.sub("", cleaned).strip()
    cleaned = re.sub(r"\s+", " ", cleaned).strip(" .;")
    return cleaned


def format_web_search_failure_message(error: Exception) -> str:
    """将联网搜索节点捕获到的异常收敛为单层中文「联网搜索失败：...」原因。"""
    raw_message = str(error).strip()
    detail = strip_web_search_failure_prefix(raw_message)
    normalized = detail.lower()
    if _is_timeout_error(error, normalized):
        return WEB_SEARCH_TIMEOUT_MESSAGE
    if _has_unsupported_marker(normalized):
        return WEB_SEARCH_UNSUPPORTED_MESSAGE
    if is_missing_llm_provider_error(detail):
        return WEB_SEARCH_INVALID_PROVIDER_MESSAGE
    cleaned = sanitize_litellm_error_detail(detail)
    return f"联网搜索失败：{cleaned}" if cleaned else "联网搜索失败。"


def _is_timeout_error(error: Exception, normalized_message: str) -> bool:
    return (
        isinstance(error, TimeoutError)
        or "timeout" in normalized_message
        or "timed out" in normalized_message
    )


def _has_unsupported_marker(normalized_message: str) -> bool:
    return any(marker in normalized_message for marker in _UNSUPPORTED_WEB_SEARCH_MARKERS)
