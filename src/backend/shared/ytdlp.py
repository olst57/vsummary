"""yt-dlp 平台共享的 Cookie 文件工具。"""

from __future__ import annotations

from collections import deque
import logging
import queue
import re
import subprocess
import sys
import tempfile
import threading
import time
from collections.abc import Callable, Iterator, Sequence
from contextlib import contextmanager
from pathlib import Path
from typing import TypeVar
from backend.shared.request_pacing import RequestPacer
from backend.shared.subprocess_cancellation import watch_process_cancellation

_LOGGER = logging.getLogger(__name__)
DEFAULT_YTDLP_STARTUP_WARNING_SECONDS = 5.0
DEFAULT_YTDLP_IDLE_TIMEOUT_SECONDS = 120.0


T = TypeVar("T")


def request_sleep_flags(pacer: RequestPacer | None) -> list[str]:
    if pacer is None:
        return []
    delay = str(pacer.interval_seconds)
    return ["--sleep-requests", delay, "--sleep-interval", delay]


def capped_format_selector(max_height: int) -> str:
    """Best stream no taller than ``max_height``, falling back to the smallest one.

    ``<=?`` keeps formats whose height is unknown (common on Douyin) eligible.
    """
    if max_height <= 0:
        raise ValueError("max_height must be positive.")
    return f"bv*[height<=?{max_height}]+ba/b[height<=?{max_height}]/wv*+ba/w"


class CookieRequiredError(RuntimeError):
    """An extractor explicitly reported that authentication is required."""


def requires_cookie(error: Exception) -> bool:
    if isinstance(error, CookieRequiredError):
        return True
    response = getattr(error, "response", None)
    if getattr(response, "status_code", None) == 412:
        return True
    message = str(error).lower()
    # yt-dlp CLI exposes extractor errors as text, not structured error codes.
    return any(marker in message for marker in (
        "login required", "log in to", "please log in", "sign in to", "not logged in",
        "only available when logged in", "fresh cookies", "cookies are needed",
        "cookies are no longer valid", "cookie_required", "for the authentication",
        "only available for registered users", "http error 401", "401 unauthorized",
        "http error 412", "412 precondition failed", "precondition failed",
    ))


def is_format_unavailable(error: Exception) -> bool:
    message = str(error).lower()
    return "requested format is not available" in message or "no video formats" in message


def run_with_cookie_fallback(operation: Callable[[str], T], cookie: str) -> T:
    """Try anonymously, then retry an explicit authentication failure once."""
    try:
        return operation("")
    except InterruptedError:
        raise
    except Exception as error:
        if not cookie.strip() or not requires_cookie(error):
            raise
    return operation(cookie)


@contextmanager
def temporary_cookie_file(cookie: str, domain: str) -> Iterator[Path | None]:
    path = write_cookies_file(cookie, domain)
    if cookie.strip() and path is None:
        raise ValueError("Configured Cookie contains no cookie pairs.")
    try:
        yield path
    finally:
        if path is not None:
            path.unlink(missing_ok=True)


def parse_cookie_pairs(cookie: str) -> list[tuple[str, str]]:
    """解析 HTTP Cookie header，保留有名称的键值对。"""
    pairs: list[tuple[str, str]] = []
    for part in cookie.split(";"):
        if "=" not in part:
            continue
        name, value = part.split("=", 1)
        normalized_name = name.strip()
        if normalized_name:
            pairs.append((normalized_name, value.strip()))
    return pairs


def _sanitize_ytdlp_command(cmd: Sequence[str]) -> str:
    """Format a yt-dlp command for logs while redacting cookie file paths."""
    parts: list[str] = []
    redact_next = False
    for token in cmd:
        if redact_next:
            parts.append("<redacted>")
            redact_next = False
            continue
        parts.append(token)
        if token == "--cookies":
            redact_next = True
    return " ".join(parts)


def _terminate_process(process: subprocess.Popen[str]) -> None:
    """Terminate a subprocess gracefully, falling back to kill after 5 seconds."""
    if process.poll() is not None:
        return
    process.terminate()
    try:
        process.wait(timeout=5)
    except subprocess.TimeoutExpired:
        process.kill()
        process.wait(timeout=5)


def run_ytdlp_process(
    cmd: Sequence[str],
    *,
    progress_re: re.Pattern[str],
    on_progress: Callable[[float], None],
    check_cancelled: Callable[[], bool],
    cancelled_exc_factory: Callable[[str], BaseException],
    startup_warning_seconds: float = DEFAULT_YTDLP_STARTUP_WARNING_SECONDS,
    idle_timeout_seconds: float = DEFAULT_YTDLP_IDLE_TIMEOUT_SECONDS,
    poll_interval_seconds: float = 0.1,
    logger: logging.Logger | None = None,
) -> None:
    """Run a yt-dlp subprocess with isolated stdin, output reader thread, and idle watchdog."""
    active_logger = logger or _LOGGER
    popen_kwargs: dict[str, object] = {
        "stdin": subprocess.DEVNULL,
        "stdout": subprocess.PIPE,
        "stderr": subprocess.STDOUT,
        "text": True,
        "encoding": "utf-8",
        "errors": "replace",
    }
    if sys.platform == "win32":
        create_no_window = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        if create_no_window:
            popen_kwargs["creationflags"] = create_no_window

    process: subprocess.Popen[str] | None = None
    line_queue: queue.Queue[str | None] = queue.Queue()
    reader_thread: threading.Thread | None = None
    recent_output: deque[str] = deque(maxlen=50)
    last_percent = -1.0

    def _read_stdout(stream) -> None:
        try:
            for line in stream:
                line_queue.put(line)
        except (OSError, ValueError):
            pass
        finally:
            line_queue.put(None)

    try:
        process = subprocess.Popen(list(cmd), **popen_kwargs)
        if process.stdout is None:
            raise RuntimeError("无法读取 yt-dlp 输出。")
        reader_thread = threading.Thread(
            target=_read_stdout,
            args=(process.stdout,),
            name="ytdlp-stdout-reader",
            daemon=True,
        )
        reader_thread.start()

        started_at = time.monotonic()
        last_output_at = started_at
        saw_output = False
        warned_slow_start = False

        with watch_process_cancellation(process, check_cancelled, interval_seconds=poll_interval_seconds) as cancelled:
            while True:
                if cancelled.is_set() or check_cancelled():
                    _terminate_process(process)
                    raise cancelled_exc_factory("下载已取消")
                try:
                    item = line_queue.get(timeout=poll_interval_seconds)
                except queue.Empty:
                    now = time.monotonic()
                    if (
                        not saw_output
                        and not warned_slow_start
                        and startup_warning_seconds > 0
                        and now - started_at >= startup_warning_seconds
                    ):
                        warned_slow_start = True
                        active_logger.warning(
                            "yt-dlp 子进程启动后 %.1fs 仍无任何输出（stdin=DEVNULL, cmd=%s）",
                            now - started_at,
                            _sanitize_ytdlp_command(cmd),
                        )
                    if idle_timeout_seconds > 0 and now - last_output_at >= idle_timeout_seconds:
                        _terminate_process(process)
                        detail = "\n".join(recent_output) if recent_output else "子进程未产生任何输出"
                        raise RuntimeError(
                            f"yt-dlp 超过 {idle_timeout_seconds:.0f}s 无任何输出，已中止；最近输出：\n{detail}"
                        )
                    continue

                if item is None:
                    break
                saw_output = True
                last_output_at = time.monotonic()
                stripped_line = item.rstrip()
                if stripped_line:
                    recent_output.append(stripped_line)
                match = progress_re.search(stripped_line)
                if match is None:
                    continue
                percent = float(match.group(1))
                if percent == last_percent:
                    continue
                last_percent = percent
                on_progress(percent)

            process.wait()
            if cancelled.is_set():
                raise cancelled_exc_factory("下载已取消")
        if process.returncode != 0:
            message = f"yt-dlp 退出码 {process.returncode}"
            if recent_output:
                message = f"{message}；最近输出：\n" + "\n".join(recent_output)
            raise RuntimeError(message)
    except BaseException as exc:
        if process is not None and process.poll() is None:
            _terminate_process(process)
        raise
    finally:
        if process is not None and process.stdout is not None:
            try:
                process.stdout.close()
            except OSError:
                pass
        if reader_thread is not None and reader_thread.is_alive():
            reader_thread.join(timeout=1.0)


def write_cookies_file(cookie: str, domain: str) -> Path | None:
    """将 Cookie header 写为 yt-dlp 可读取的 Netscape 文件。"""
    pairs = parse_cookie_pairs(cookie)
    if not pairs:
        return None
    normalized_domain = domain.strip().lstrip(".")
    if not normalized_domain:
        raise ValueError("cookie domain must not be blank")
    handle = tempfile.NamedTemporaryFile("w", encoding="utf-8", delete=False, suffix=".cookies.txt")
    with handle:
        handle.write("# Netscape HTTP Cookie File\n")
        for name, value in pairs:
            handle.write(f".{normalized_domain}\tTRUE\t/\tTRUE\t0\t{name}\t{value}\n")
    return Path(handle.name)
