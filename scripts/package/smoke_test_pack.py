"""端到端冷启动冒烟门禁脚本，用于验证打包后的桌面整合包（Cloud-Lite / CPU / GPU）。

验证项：
1. 核心 Python 依赖可正常导入；Cloud-Lite 模式下本地推理栈已干净剥离；
2. 可选检查 `deno` 与 `yt-dlp-ejs`（YouTube EJS 解算依赖）；
3. `ffmpeg` 与 `mysqld` 可执行；
4. 在隔离临时数据目录中冷启动 `backend.local.http.server`：
   - `/api/health` -> 200，`GET /` -> 200 前端 HTML；
   - `/api/settings`、`/api/runtime-addons`、`/api/videos`、`/api/provider-settings`、
     `/api/rag/models`、`/api/workspace/index/status`、`/api/application-update` 全量 200；
   - Cloud-Lite 下 `/api/asr/faster_whisper/models` 按预期返回 400（无 500）；
   - `/api/workspace/events?max_events=1` SSE 200；
   - MySQL 会话时区为 UTC（`+00:00`），且 X Plugin 已禁用（无 `33060` 监听）；
5. 通过 `stdin` 优雅退出：`exit=0`、`0 Traceback`、MySQL `Shutdown complete` 且无 ICU 警告；
6. 清理冒烟产生的临时目录与日志，不污染待归档的整合包目录。
"""

from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request


CORE_IMPORTS = (
    "lancedb",
    "pyarrow",
    "llama_index.core",
    "litellm",
    "yt_dlp",
    "dashscope",
    "fastapi",
    "uvicorn",
    "f2",
    "f2.apps.douyin.crawler",
    "PIL",
    "opencc",
    "pymysql",
    "alembic",
    "mcp",
    "langgraph",
    "chaoxing_downloader",
    "DrissionPage",
    "markdown_it",
    "filelock",
    "backend.local.runtime_addons_loader",
    "backend.local.runtime_addons_manager",
)
LITE_STRIPPED_MODULES = ("fastembed", "onnxruntime", "faster_whisper", "ctranslate2")


def _find_free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


def _build_pack_env(pack_root: Path) -> dict[str, str]:
    env = os.environ.copy()
    env["PYTHONPATH"] = str(pack_root / "src")
    path_parts = [
        str(pack_root / "runtime"),
        str(pack_root / "runtime" / "Library" / "bin"),
        str(pack_root / "runtime" / "Scripts"),
    ]
    existing_path = env.get("PATH", "")
    if existing_path:
        path_parts.append(existing_path)
    env["PATH"] = os.pathsep.join(path_parts)
    env["PYTHONDONTWRITEBYTECODE"] = "1"
    env["PYTHONUNBUFFERED"] = "1"
    return env


def _verify_imports(
    python_exe: Path,
    env: dict[str, str],
    *,
    expect_lite: bool,
    expect_deno_ejs: bool,
) -> None:
    core_list = json.dumps(list(CORE_IMPORTS))
    stripped_list = json.dumps(list(LITE_STRIPPED_MODULES) if expect_lite else [])
    probe = f"""
import importlib.util, shutil
for mod in {core_list}:
    __import__(mod)
for stripped in {stripped_list}:
    assert importlib.util.find_spec(stripped) is None, f"expected stripped module still present: {{stripped}}"
if {expect_deno_ejs!r}:
    assert importlib.util.find_spec("yt_dlp_ejs") is not None, "yt_dlp_ejs is missing"
    assert shutil.which("deno") is not None, "deno binary is missing from runtime PATH"
print("IMPORTS_OK")
"""
    completed = subprocess.run(
        [str(python_exe), "-c", probe],
        env=env,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        check=False,
    )
    if completed.returncode != 0 or "IMPORTS_OK" not in completed.stdout:
        raise RuntimeError(f"Import probe failed:\nSTDOUT:\n{completed.stdout}\nSTDERR:\n{completed.stderr}")
    suffix = " (+ deno & yt-dlp-ejs)" if expect_deno_ejs else ""
    mode_text = "cloud-lite stripped verified" if expect_lite else "full runtime"
    print(f"[OK] Core imports intact ({mode_text}{suffix})")


def _verify_binaries(pack_root: Path, mysql_home: Path) -> None:
    ffmpeg = pack_root / "runtime" / "Library" / "bin" / "ffmpeg.exe"
    mysqld = mysql_home / "bin" / "mysqld.exe"
    if not ffmpeg.is_file():
        raise FileNotFoundError(f"Missing ffmpeg binary: {ffmpeg}")
    if not mysqld.is_file():
        raise FileNotFoundError(f"Missing mysqld binary: {mysqld}")
    subprocess.run([str(ffmpeg), "-version"], capture_output=True, check=True)
    subprocess.run([str(mysqld), "--version"], capture_output=True, check=True)
    print("[OK] ffmpeg & mysqld binaries executable")


def _verify_app_files_manifest(pack_root: Path) -> None:
    version_path = pack_root / "VERSION"
    if not version_path.is_file():
        raise FileNotFoundError(f"Missing VERSION file: {version_path}")
    expected_version = version_path.read_text(encoding="utf-8-sig").strip()
    app_files_path = pack_root / "updater" / "app-files.json"
    if not app_files_path.is_file():
        raise FileNotFoundError(f"Missing updater/app-files.json: {app_files_path}")
    payload = json.loads(app_files_path.read_text(encoding="utf-8-sig"))
    if not isinstance(payload, dict):
        raise RuntimeError(f"updater/app-files.json must be a JSON object, got {type(payload).__name__}")
    if payload.get("version") != expected_version:
        raise RuntimeError(
            f"updater/app-files.json version mismatch: {payload.get('version')!r} != {expected_version!r}"
        )
    files = payload.get("files")
    if not isinstance(files, list) or not files or not all(isinstance(item, str) and item for item in files):
        raise RuntimeError("updater/app-files.json 'files' must be a non-empty list of strings")
    normalized = [item.replace("\\", "/") for item in files]
    if "updater/app-files.json" in normalized:
        raise RuntimeError("updater/app-files.json must not list itself in 'files'")
    print(f"[OK] updater/app-files.json valid (version={expected_version}, files={len(normalized)})")


def _get_json(base_url: str, path: str, *, timeout: float = 5.0) -> tuple[int, dict | list]:
    with urllib.request.urlopen(f"{base_url}{path}", timeout=timeout) as resp:
        return resp.status, json.loads(resp.read().decode("utf-8"))


def run_smoke_test(
    pack_root: Path,
    *,
    expect_lite: bool = True,
    expect_bundled_addons: tuple[str, ...] = (),
    expect_deno_ejs: bool = False,
    require_local_addons_manifest: bool = False,
    temp_parent: Path | None = None,
    startup_timeout: float = 45.0,
) -> None:
    pack_root = pack_root.resolve()
    python_exe = pack_root / "runtime" / "python.exe"
    mysql_home = pack_root / "runtime" / "mysql"
    if not python_exe.is_file():
        raise FileNotFoundError(f"Missing embedded Python: {python_exe}")

    env = _build_pack_env(pack_root)
    _verify_imports(python_exe, env, expect_lite=expect_lite, expect_deno_ejs=expect_deno_ejs)
    _verify_binaries(pack_root, mysql_home)
    _verify_app_files_manifest(pack_root)

    port = _find_free_port()
    base_temp = temp_parent if temp_parent is not None else Path(tempfile.gettempdir())
    base_temp.mkdir(parents=True, exist_ok=True)
    smoke_dir = Path(tempfile.mkdtemp(prefix="vsummary-smoke-", dir=str(base_temp)))
    smoke_tmp = smoke_dir / "tmp"
    smoke_tmp.mkdir(parents=True, exist_ok=True)
    data_root = smoke_dir / "data"
    data_root.mkdir(parents=True, exist_ok=True)

    # 记录冒烟前 pack_root/logs/app.jsonl 是否存在，避免把冒烟日志遗留在最终压缩包内。
    app_log_path = pack_root / "logs" / "app.jsonl"
    app_log_existed = app_log_path.exists()

    srv_env = env.copy()
    srv_env["VSUMMARY_DATA"] = str(data_root)
    srv_env["VSUMMARY_SHUTDOWN_ON_STDIN_EOF"] = "1"
    srv_env["TEMP"] = str(smoke_tmp)
    srv_env["TMP"] = str(smoke_tmp)
    srv_env["TMPDIR"] = str(smoke_tmp)

    proc = subprocess.Popen(
        [
            str(python_exe),
            "-m",
            "backend.local.http.server",
            "--host",
            "127.0.0.1",
            "--port",
            str(port),
            "--managed-mysql-home",
            str(mysql_home),
            "--managed-data-root",
            str(data_root),
        ],
        cwd=str(pack_root),
        env=srv_env,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        encoding="utf-8",
        errors="replace",
    )

    base_url = f"http://127.0.0.1:{port}"
    try:
        deadline = time.monotonic() + startup_timeout
        healthy = False
        while time.monotonic() < deadline:
            if proc.poll() is not None:
                out = proc.stdout.read() if proc.stdout else ""
                raise RuntimeError(f"Server exited early ({proc.returncode}):\n{out}")
            try:
                with urllib.request.urlopen(f"{base_url}/api/health", timeout=2) as resp:
                    if resp.status == 200:
                        healthy = True
                        break
            except Exception:
                time.sleep(0.25)
        if not healthy:
            raise TimeoutError(f"Health check timed out after {startup_timeout:.0f}s")
        print(f"[OK] Cold start healthy on port {port}")

        with urllib.request.urlopen(f"{base_url}/", timeout=5) as resp:
            html = resp.read().decode("utf-8")
            if resp.status != 200 or "<script" not in html:
                raise RuntimeError("GET / did not return expected frontend HTML")
        print("[OK] GET / -> 200 HTML")

        st, settings = _get_json(base_url, "/api/settings")
        assert st == 200 and isinstance(settings, dict)
        caps = settings["runtime_capabilities"]
        bundled_set = set(expect_bundled_addons)
        expect_fastembed = bool(bundled_set & {"rag-cpu", "rag-gpu-cu12"})
        expect_whisper = bool(bundled_set & {"asr-cpu", "asr-gpu-cu12"})
        expect_gpu_rag = "rag-gpu-cu12" in bundled_set
        if expect_bundled_addons:
            assert caps["fastembed_available"] is expect_fastembed, caps
            assert caps["faster_whisper_available"] is expect_whisper, caps
            assert caps["onnxruntime_available"] is (expect_fastembed or expect_whisper), caps
            if expect_gpu_rag and caps.get("accelerator") == "nvidia":
                assert caps["gpu_embedding_available"] is True, caps
        elif expect_lite:
            assert caps["faster_whisper_available"] is False, caps
            assert caps["fastembed_available"] is False, caps
            assert caps["onnxruntime_available"] is False, caps
        print("[OK] GET /api/settings -> 200")

        t_addons = time.monotonic()
        st, addons = _get_json(base_url, "/api/runtime-addons")
        addons_ms = (time.monotonic() - t_addons) * 1000
        assert st == 200 and isinstance(addons, dict)
        addon_ids = [item["id"] for item in addons["addons"]]
        assert addon_ids == ["rag-cpu", "rag-gpu-cu12", "asr-cpu", "asr-gpu-cu12"], addon_ids
        assert addons["python_abi"] == "cp311-win_amd64", addons["python_abi"]
        if require_local_addons_manifest:
            assert addons["manifest_source"] == "local", addons
            assert addons.get("manifest_error") is None, addons
            missing_download = [item["id"] for item in addons["addons"] if not item.get("download_available")]
            assert not missing_download, f"Addons missing valid url/sha256 in bundled manifest: {missing_download}"
        elif addons.get("manifest_source") == "builtin_fallback":
            print("[WARN] runtime-addons is running on builtin_fallback (no bundled runtime-addons-manifest.json)")
        if expect_bundled_addons:
            by_id = {item["id"]: item for item in addons["addons"]}
            for aid in expect_bundled_addons:
                assert by_id[aid]["builtin"] is True, by_id[aid]
                assert by_id[aid]["active"] is True, by_id[aid]
                for conflict_id in by_id[aid].get("conflicts", []):
                    if conflict_id in by_id:
                        assert by_id[conflict_id]["builtin"] is False, by_id[conflict_id]
                        assert by_id[conflict_id]["active"] is False, by_id[conflict_id]
            assert addons["restart_required"] is False, addons
        print(f"[OK] GET /api/runtime-addons -> 200 in {addons_ms:.0f}ms (source={addons['manifest_source']})")

        for endpoint in (
            "/api/videos",
            "/api/provider-settings",
            "/api/rag/models",
            "/api/workspace/index/status",
            "/api/application-update",
        ):
            st, _ = _get_json(base_url, endpoint)
            if st != 200:
                raise RuntimeError(f"GET {endpoint} returned {st}")
        print("[OK] Core workspace/RAG/update endpoints all 200")

        if expect_whisper:
            st, fw_models = _get_json(base_url, "/api/asr/faster_whisper/models")
            if st != 200 or not isinstance(fw_models, (list, dict)):
                raise RuntimeError(f"Expected 200 for /api/asr/faster_whisper/models with bundled ASR, got {st}")
            print("[OK] GET /api/asr/faster_whisper/models -> 200 (bundled ASR active)")
        elif expect_lite:
            try:
                urllib.request.urlopen(f"{base_url}/api/asr/faster_whisper/models", timeout=5)
                raise RuntimeError("Expected HTTP 400 for /api/asr/faster_whisper/models in cloud-lite")
            except urllib.error.HTTPError as err:
                if err.code != 400:
                    raise RuntimeError(f"Expected 400, got {err.code}") from err
            print("[OK] GET /api/asr/faster_whisper/models -> 400 (expected cloud-lite)")

        with urllib.request.urlopen(f"{base_url}/api/workspace/events?max_events=1", timeout=5) as sse:
            body = sse.read().decode("utf-8")
            if sse.status != 200 or "event: workspace" not in body:
                raise RuntimeError(f"Unexpected SSE response: {sse.status}")
        print("[OK] GET /api/workspace/events SSE -> 200")

        # 验证 MySQL 全局时区为 UTC (+00:00) 且 X Plugin 未启用
        runtime_json = json.loads((data_root / "mysql" / "runtime.json").read_text(encoding="utf-8"))
        mysql_port = int(runtime_json["port"])
        tz_check = subprocess.run(
            [
                str(python_exe),
                "-c",
                (
                    "import json, pathlib, sys; "
                    "sys.path.insert(0, str(pathlib.Path(sys.argv[1]) / 'src')); "
                    "from backend.local.persistence.local_credentials import load_local_mysql_password; "
                    "import pymysql; "
                    "pwd = load_local_mysql_password(pathlib.Path(sys.argv[2]) / 'mysql' / 'vsummary_app.dpapi'); "
                    "conn = pymysql.connect(host='127.0.0.1', port=int(sys.argv[3]), user='vsummary_app', password=pwd, database='vsummary'); "
                    "cur = conn.cursor(); "
                    "cur.execute('SELECT @@global.time_zone, @@session.time_zone'); "
                    "row = cur.fetchone(); "
                    "conn.close(); "
                    "print(json.dumps(list(row)))"
                ),
                str(pack_root),
                str(data_root),
                str(mysql_port),
            ],
            env=srv_env,
            capture_output=True,
            text=True,
            check=True,
        )
        tz_values = json.loads(tz_check.stdout.strip())
        if tz_values != ["+00:00", "+00:00"]:
            raise RuntimeError(f"MySQL timezone is not UTC: {tz_values}")
        print("[OK] MySQL global/session time_zone = +00:00 (UTC)")

        t0 = time.monotonic()
        assert proc.stdin is not None
        proc.stdin.write("shutdown\n")
        proc.stdin.flush()
        proc.stdin.close()
        stdout_all, _ = proc.communicate(timeout=15)
        elapsed = time.monotonic() - t0
        if proc.returncode != 0:
            raise RuntimeError(f"Server exited with code {proc.returncode}:\n{stdout_all}")
        if "Traceback" in stdout_all:
            raise RuntimeError(f"Unexpected Traceback during shutdown:\n{stdout_all}")
        print(f"[OK] Graceful shutdown in {elapsed:.2f}s (exit=0, 0 Traceback)")

        mysqld_err = (data_root / "mysql" / "logs" / "mysqld.err").read_text(encoding="utf-8", errors="replace")
        if "Shutdown complete" not in mysqld_err:
            raise RuntimeError(f"MySQL did not log clean shutdown:\n{mysqld_err[-800:]}")
        lowered = mysqld_err.lower()
        if "icudt" in lowered or "u_file_access_error" in lowered:
            raise RuntimeError(f"MySQL ICU warning detected:\n{mysqld_err[-800:]}")
        if "x plugin ready for connections" in lowered or "33060" in lowered:
            raise RuntimeError(f"MySQL X Plugin should be disabled:\n{mysqld_err[-800:]}")
        print("[OK] MySQL clean shutdown, 0 ICU warnings, X Plugin disabled")
    finally:
        if proc.poll() is None:
            proc.kill()
            proc.wait(timeout=5)
        shutil.rmtree(smoke_dir, ignore_errors=True)
        if not app_log_existed and app_log_path.is_file():
            app_log_path.unlink(missing_ok=True)


def main() -> int:
    parser = argparse.ArgumentParser(description="Smoke test a packaged VSummary desktop directory.")
    parser.add_argument("pack_root", type=Path, help="Path to unpacked VSummary directory (containing VSummary.exe and runtime/).")
    parser.add_argument("--expect-lite", action="store_true", help="Assert cloud-lite base runtime (local inference stack stripped from site-packages).")
    parser.add_argument(
        "--expect-bundled-addons",
        default="",
        help="Comma-separated add-on IDs expected to be pre-installed in runtime/addons/<abi>/ (e.g. rag-cpu,asr-cpu).",
    )
    parser.add_argument("--expect-deno-ejs", action="store_true", help="Assert deno binary and yt_dlp_ejs module are present.")
    parser.add_argument(
        "--require-local-addons-manifest",
        action="store_true",
        help="Assert updater/runtime-addons-manifest.json is bundled (manifest_source == 'local' and all addons downloadable).",
    )
    parser.add_argument("--temp-parent", type=Path, default=None, help="Parent directory for isolated smoke temp files.")
    parser.add_argument("--startup-timeout", type=float, default=45.0, help="Seconds to wait for /api/health.")
    args = parser.parse_args()

    bundled = tuple(item.strip() for item in args.expect_bundled_addons.split(",") if item.strip())
    run_smoke_test(
        args.pack_root,
        expect_lite=args.expect_lite,
        expect_bundled_addons=bundled,
        expect_deno_ejs=args.expect_deno_ejs,
        require_local_addons_manifest=args.require_local_addons_manifest,
        temp_parent=args.temp_parent,
        startup_timeout=args.startup_timeout,
    )
    print("SMOKE_TEST_PASSED")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
