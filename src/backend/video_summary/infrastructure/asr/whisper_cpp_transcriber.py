"""通过 ``whisper-cli`` 调用 whisper.cpp 并转换为领域转写结果。"""

from __future__ import annotations

import json
import math
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time
from typing import Callable

from backend.core.errors import UserVisibleError
from backend.video_summary.domain.models import Transcript, TranscriptSegment


class WhisperCppTranscriber:
    """调用已安装的 whisper.cpp CLI，读取其 JSON 输出。"""

    def __init__(
        self,
        *,
        binary_path: str,
        model_path: Path,
        language: str = "auto",
        poll_interval_seconds: float = 0.5,
        max_wait_seconds: float = 3600.0,
    ) -> None:
        if poll_interval_seconds <= 0:
            raise ValueError("whisper.cpp polling interval must be positive.")
        if max_wait_seconds <= 0:
            raise ValueError("whisper.cpp timeout must be positive.")
        self._binary_path = _resolve_binary(binary_path)
        self._model_path = Path(model_path).expanduser().resolve()
        self._language = language
        self._poll_interval_seconds = poll_interval_seconds
        self._max_wait_seconds = max_wait_seconds
        self.cache_identity = "|".join(
            [type(self).__module__, type(self).__qualname__, str(self._binary_path), str(self._model_path), language]
        )

    def transcribe(
        self,
        audio_path: Path,
        output_stem: Path,
        on_progress: Callable[[float], None] | None = None,
    ) -> Transcript:
        if not self._model_path.is_file():
            raise RuntimeError(f"whisper.cpp 模型文件不存在：{self._model_path}")

        output_stem.parent.mkdir(parents=True, exist_ok=True)
        output_base = output_stem.parent / f"{output_stem.name}.whisper-cpp"
        output_json = Path(f"{output_base}.json")
        output_json.unlink(missing_ok=True)
        command = [
            str(self._binary_path),
            "-m",
            str(self._model_path),
            "-f",
            str(audio_path),
            "-oj",
            "-of",
            str(output_base),
        ]
        # whisper-cli defaults to English when -l is omitted.
        command.extend(["-l", self._language])
        if on_progress is not None:
            on_progress(0.0)
        no_window = {"creationflags": getattr(subprocess, "CREATE_NO_WINDOW", 0)} if sys.platform == "win32" else {}

        with tempfile.TemporaryFile() as stdout_file, tempfile.TemporaryFile() as stderr_file:
            proc = subprocess.Popen(
                command,
                stdin=subprocess.DEVNULL,
                stdout=stdout_file,
                stderr=stderr_file,
                **no_window,
            )
            try:
                deadline = time.monotonic() + self._max_wait_seconds
                while True:
                    remaining = deadline - time.monotonic()
                    if remaining <= 0:
                        _terminate_process(proc)
                        raise TimeoutError(f"whisper.cpp 转写超时（>{self._max_wait_seconds:g}s）。")
                    try:
                        proc.wait(timeout=min(self._poll_interval_seconds, remaining))
                        break
                    except subprocess.TimeoutExpired:
                        if on_progress is not None:
                            on_progress(0.0)
            except BaseException:
                _terminate_process(proc)
                raise

            returncode = proc.returncode
            stderr_file.seek(0)
            stderr_text = stderr_file.read().decode("utf-8", errors="replace").strip()
            stdout_file.seek(0)
            stdout_text = stdout_file.read().decode("utf-8", errors="replace").strip()

        if returncode != 0:
            detail = stderr_text or stdout_text or f"exit code {returncode}"
            raise RuntimeError(f"whisper.cpp 转写失败：{detail}")
        if not output_json.is_file():
            raise RuntimeError(f"whisper.cpp 未生成 JSON 转写结果：{output_json}")

        payload = json.loads(output_json.read_text(encoding="utf-8"))
        if not isinstance(payload, dict):
            raise RuntimeError("whisper.cpp JSON 转写结果格式无效。")

        segments = _parse_segments(payload)
        if on_progress is not None:
            on_progress(1.0)
        result = payload.get("result")
        detected_language = result.get("language") if isinstance(result, dict) else None
        resolved_language = (
            detected_language.strip()
            if isinstance(detected_language, str) and detected_language.strip()
            else self._language
        )
        return Transcript(language=resolved_language, segments=segments)


def _terminate_process(proc: subprocess.Popen[object]) -> None:
    if proc.poll() is not None:
        return
    try:
        proc.terminate()
    except OSError:
        return
    try:
        proc.wait(timeout=5.0)
    except subprocess.TimeoutExpired:
        try:
            proc.kill()
        except OSError:
            return
        try:
            proc.wait(timeout=5.0)
        except subprocess.TimeoutExpired:
            pass


def _parse_offset_seconds(value: object) -> float | None:
    if isinstance(value, bool) or value is None:
        return None
    try:
        numeric = float(value)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(numeric):
        return None
    return numeric / 1000.0


def _parse_segments(payload: dict[str, object]) -> list[TranscriptSegment]:
    raw_items = payload.get("transcription")
    if not isinstance(raw_items, list):
        return []
    segments: list[TranscriptSegment] = []
    for item in raw_items:
        if not isinstance(item, dict):
            continue
        offsets = item.get("offsets")
        if not isinstance(offsets, dict):
            continue
        raw_text = item.get("text")
        text = str(raw_text).strip() if raw_text is not None else ""
        if not text:
            continue
        raw_start = _parse_offset_seconds(offsets.get("from"))
        raw_end = _parse_offset_seconds(offsets.get("to"))
        if raw_start is None and raw_end is None:
            continue
        start_seconds = max(0.0, raw_start if raw_start is not None else 0.0)
        end_seconds = max(start_seconds, raw_end if raw_end is not None else start_seconds)
        segments.append(
            TranscriptSegment(
                start_seconds=start_seconds,
                end_seconds=end_seconds,
                text=text,
            )
        )
    return segments


def _resolve_binary(binary_path: str) -> Path:
    candidate = Path(binary_path).expanduser()
    if candidate.parent != Path("."):
        if candidate.is_file():
            return candidate.resolve()
    else:
        resolved = shutil.which(binary_path)
        if resolved:
            return Path(resolved)
    raise UserVisibleError(
        "asr_unavailable",
        f"ASR 不可用：未找到 whisper.cpp 可执行文件 {binary_path}。"
        "请在设置中填写 whisper-cli 的路径，或改用 faster-whisper / 云端 ASR。",
    )
