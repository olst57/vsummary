from __future__ import annotations

import tempfile
import unittest
from pathlib import Path
from unittest import mock

from backend.api.adapters import agent_runtime_provider
from backend.api.adapters.agent_runtime_provider import (
    LazyAgentRuntimeProvider,
    _ensure_agent_api_key,
)
from backend.video_summary.infrastructure.config.settings import EnvSettings


class _ProceededPastGuard(Exception):
    """Sentinel raised once the key guard lets the provider continue."""


class AgentRuntimeKeylessPolicyTests(unittest.TestCase):
    def _provider(self) -> LazyAgentRuntimeProvider:
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        return LazyAgentRuntimeProvider(
            root_dir=Path(temporary.name),
            workspace=object(),
            session_store=object(),
        )

    def _run_get_agent_graph_service(self, env: EnvSettings) -> None:
        provider = self._provider()
        with mock.patch.object(
            agent_runtime_provider, "load_env_settings", return_value=env
        ), mock.patch.object(
            agent_runtime_provider,
            "normalize_openai_base_url",
            side_effect=lambda value: value,
        ), mock.patch.object(
            agent_runtime_provider,
            "load_effective_settings",
            side_effect=_ProceededPastGuard,
        ):
            provider.get_agent_graph_service()

    def test_local_keyless_provider_passes_the_key_guard(self) -> None:
        for provider, base_url in (
            ("ollama", "http://127.0.0.1:11434"),
            ("lm_studio", "http://127.0.0.1:1234/v1"),
            ("hosted_vllm", "https://[::1]:8000/v1"),
            ("xinference", ""),
            ("oobabooga", ""),
            ("openai", "http://localhost:8000/v1"),
        ):
            with self.subTest(provider=provider, base_url=base_url):
                env = EnvSettings(
                    provider=provider,
                    base_url=base_url,
                    model="local-model",
                    api_key="",
                )
                with self.assertRaises(_ProceededPastGuard):
                    self._run_get_agent_graph_service(env)

    def test_remote_keyless_provider_is_rejected(self) -> None:
        for provider, base_url in (
            ("openai", "https://api.openai.com/v1"),
            ("deepseek", "https://api.deepseek.com/v1"),
            ("openai", ""),
        ):
            with self.subTest(provider=provider, base_url=base_url):
                env = EnvSettings(
                    provider=provider,
                    base_url=base_url,
                    model="gpt-4o-mini",
                    api_key="   ",
                )
                with self.assertRaisesRegex(RuntimeError, "缺少 API Key"):
                    self._run_get_agent_graph_service(env)

    def test_remote_provider_with_a_key_passes_the_guard(self) -> None:
        env = EnvSettings(
            provider="openai",
            base_url="https://api.openai.com/v1",
            model="gpt-4o-mini",
            api_key="sk-real",
        )
        with self.assertRaises(_ProceededPastGuard):
            self._run_get_agent_graph_service(env)

    def test_ensure_agent_api_key_matches_the_shared_policy(self) -> None:
        _ensure_agent_api_key("lm_studio", "", "http://127.0.0.1:1234/v1")
        _ensure_agent_api_key("ollama", "", "http://127.0.0.1:11434")
        _ensure_agent_api_key("openai", "sk-real", "https://api.openai.com/v1")
        with self.assertRaisesRegex(RuntimeError, "缺少 API Key"):
            _ensure_agent_api_key("openai", "", "https://api.openai.com/v1")


if __name__ == "__main__":
    unittest.main()
