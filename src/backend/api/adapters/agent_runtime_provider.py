from __future__ import annotations

from dataclasses import replace
from pathlib import Path
from threading import Lock
from typing import TYPE_CHECKING

from backend.core.errors import UserVisibleError
from backend.core.preferences import preference_cache_key
from backend.shared.llm.litellm_gateway import allows_empty_api_key
from backend.shared.llm.usage import LlmUsageRecorder
from backend.video_summary.infrastructure.config.settings import (
    is_cloud_embedding_configured,
    load_env_settings,
    load_settings,
    normalize_openai_base_url,
)
from backend.video_summary.infrastructure.config.user_preferences import load_effective_settings
from backend.video_summary.infrastructure.rag.rag_models import (
    RagModelManager,
    rag_index_cloud_embedding_required_message,
    rag_index_embedding_required_message,
)
from backend.video_summary.library.ports import VideoLibraryReader

if TYPE_CHECKING:
    from backend.agent import AgentContextBudgetService
    from backend.agent_graph.runtime.service import AgentGraphService
    from backend.video_summary.infrastructure.rag.agent_memory import SeriesRetrievalService


def _ensure_agent_api_key(provider: str, api_key: str, base_url: str) -> None:
    """Reject a remote provider without a key while allowing local runtimes."""
    if not api_key.strip() and not allows_empty_api_key(provider, base_url):
        raise RuntimeError("缺少 API Key，无法调用 Agent 模型。")


class LazyAgentRuntimeProvider:
    def __init__(
        self,
        *,
        root_dir: Path,
        workspace: VideoLibraryReader,
        session_store,
        rag_model_manager: RagModelManager | None = None,
        usage_recorder: LlmUsageRecorder | None = None,
        index_dir: Path | None = None,
        schedule_index_refresh=None,
        index_generation=None,
        model_http_client=None,
    ) -> None:
        self._index_generation = index_generation
        self._model_http_client = model_http_client
        self._index_dir = index_dir or root_dir / "data" / "agent_graph" / "lancedb"
        self._schedule_index_refresh = schedule_index_refresh
        self._root_dir = root_dir
        self._workspace = workspace
        self._rag_model_manager = rag_model_manager
        self._usage_recorder = usage_recorder
        self._context_loader = None
        self.session_store = session_store
        self._lock = Lock()
        self._graph_config_signature: tuple[object, ...] | None = None
        self._budget_config_signature: tuple[object, ...] | None = None
        self._cached_agent_graph_service: AgentGraphService | None = None
        self._cached_context_budget_service: AgentContextBudgetService | None = None
        self._cached_retrieval_service: SeriesRetrievalService | None = None

    def _build_config_signature(self) -> tuple[object, ...]:
        config_path = self._root_dir / "config" / "settings.toml"
        dotenv_path = self._root_dir / ".env"
        return (
            preference_cache_key(),
            config_path.read_text(encoding="utf-8") if config_path.is_file() else "",
            dotenv_path.read_text(encoding="utf-8") if dotenv_path.is_file() else "",
        )

    def _get_context_loader(self):
        if self._context_loader is None:
            from backend.video_summary.agent_adapter import WorkspaceAgentContextLoader

            self._context_loader = WorkspaceAgentContextLoader(self._workspace)
        return self._context_loader

    def get_agent_graph_service(self) -> AgentGraphService:
        with self._lock:
            signature = self._build_config_signature()
            if self._cached_agent_graph_service is None or signature != self._graph_config_signature:
                env_settings = load_env_settings(self._root_dir)
                agent_base_url = normalize_openai_base_url(env_settings.base_url)
                _ensure_agent_api_key(env_settings.provider, env_settings.api_key, agent_base_url)
                app_settings = load_effective_settings(self._root_dir / "config" / "settings.toml", self._root_dir)
                env_settings = replace(env_settings, model=app_settings.openai.model)

                from backend.agent import AgentContextBudgetService
                from backend.agent.infrastructure import LiteLLMChatGateway
                from backend.agent.memory.messages import MemoryMessageCompactor
                from backend.agent.schemas.tool_calls import ToolName
                from backend.agent_graph.actions.video_action_planner import VideoActionPlanner
                from backend.agent_graph.query.series_answer_synthesizer import SeriesAnswerSynthesizer
                from backend.agent_graph.query.series_query_processor import SeriesQueryProcessor
                from backend.agent_graph.query.video_answer_synthesizer import AnswerSynthesisProgram
                from backend.agent_graph.runtime.graph import build_agent_graph
                from backend.agent_graph.runtime.service import AgentGraphService
                from backend.video_summary.tool_executor import RegistryAgentToolExecutor
                from backend.video_summary.tools.notes import execute_open_notes
                from backend.video_summary.tools.video import execute_video_seek

                context_loader = self._get_context_loader()
                self._cached_context_budget_service = AgentContextBudgetService(
                    context_loader=context_loader,
                    session_store=self.session_store,
                    window_tokens=app_settings.agent_context.window_tokens,
                    reserved_output_tokens=app_settings.agent_context.reserved_output_tokens,
                    warning_threshold_ratio=app_settings.agent_context.warning_threshold_ratio,
                    compact_threshold_ratio=app_settings.agent_context.compact_threshold_ratio,
                    blocking_threshold_ratio=app_settings.agent_context.blocking_threshold_ratio,
                )
                self._budget_config_signature = signature
                planner_gateway = LiteLLMChatGateway(
                    provider=env_settings.provider,
                    model=env_settings.model,
                    base_url=agent_base_url,
                    api_key=env_settings.api_key,
                    reasoning_effort=app_settings.agent_context.reasoning_effort,
                    usage_recorder=self._usage_recorder,
                )
                memory_compactor = MemoryMessageCompactor(
                    gateway=planner_gateway,
                    context_window_tokens=app_settings.agent_context.window_tokens,
                    compression_ratio=0.90,
                )
                series_query_processor = SeriesQueryProcessor(gateway=planner_gateway)
                series_answer_synthesizer = SeriesAnswerSynthesizer(
                    gateway=planner_gateway,
                    answer_detail_level=app_settings.agent_context.answer_detail_level,
                    talk_custom_prompt=app_settings.agent_context.talk_custom_prompt,
                    output_language=app_settings.generation.output_language,
                )
                video_action_planner = VideoActionPlanner(gateway=planner_gateway)
                tool_executor = RegistryAgentToolExecutor(
                    registry={
                        ToolName.OPEN_NOTES: execute_open_notes,
                        ToolName.VIDEO_SEEK: execute_video_seek,
                    }
                )
                retrieval_service = self._cached_retrieval_service
                if retrieval_service is None:
                    retrieval_service = self._build_lazy_retrieval_service()
                    self._cached_retrieval_service = retrieval_service
                web_search_gateway = self._build_web_search_gateway(
                    settings=app_settings,
                    env_settings=env_settings,
                )
                answer_program = AnswerSynthesisProgram(
                    gateway=planner_gateway,
                    answer_detail_level=app_settings.agent_context.answer_detail_level,
                    talk_custom_prompt=app_settings.agent_context.talk_custom_prompt,
                    output_language=app_settings.generation.output_language,
                )
                graph = build_agent_graph(
                    retrieval_service=retrieval_service,
                    answer_program=answer_program,
                    series_query_processor=series_query_processor,
                    series_answer_synthesizer=series_answer_synthesizer,
                    workspace=self._workspace,
                    video_action_planner=video_action_planner,
                    tool_executor=tool_executor,
                    context_window_tokens=app_settings.agent_context.window_tokens,
                    reserved_output_tokens=app_settings.agent_context.reserved_output_tokens,
                    web_search_gateway=web_search_gateway,
                    web_search_settings=app_settings.web_search,
                )
                self._cached_agent_graph_service = AgentGraphService(
                    context_loader=context_loader,
                    graph=graph,
                    session_store=self.session_store,
                    memory_compactor=memory_compactor,
                    answer_stream_gateway=planner_gateway,
                )
                self._graph_config_signature = signature
            return self._cached_agent_graph_service

    def invalidate_agent_graph_service(self) -> None:
        with self._lock:
            self._cached_agent_graph_service = None
            self._cached_context_budget_service = None
            self._graph_config_signature = None
            self._budget_config_signature = None

    def invalidate_workspace_indexes(self) -> None:
        """Invalidate in-memory index caches on content updates without unloading models."""
        with self._lock:
            if self._cached_retrieval_service is not None:
                invalidate_index = getattr(self._cached_retrieval_service, "invalidate_index", None)
                if callable(invalidate_index):
                    invalidate_index()
                else:
                    self._cached_retrieval_service.invalidate()

    def invalidate_retrieval_runtime(self) -> None:
        """Rebuild the cached retrieval runtime after RAG/provider settings changes."""
        with self._lock:
            if self._cached_retrieval_service is not None:
                invalidate_runtime = getattr(self._cached_retrieval_service, "invalidate_runtime", None)
                if callable(invalidate_runtime):
                    invalidate_runtime()
                else:
                    self._cached_retrieval_service.invalidate()
                    self._cached_retrieval_service = None

    def inspect_workspace_indexes(self, plan, series_id: str | None = None):
        from backend.video_summary.infrastructure.rag.agent_memory.index_health import inspect_index_health
        from backend.video_summary.infrastructure.rag.agent_memory.index_metadata import build_embedding_profile

        settings = load_settings(self._root_dir / "config" / "settings.toml", self._root_dir).agent_retrieval
        return inspect_index_health(workspace=self._workspace, plan=plan, series_id=series_id,
            embedding_profile=build_embedding_profile(settings))

    def refresh_workspace_indexes(self, target_dir: Path | None = None, *, source_dir: Path | None = None,
        changes=(), progress=None, check_cancelled=None) -> None:
        # The durable index job builds its service directly, skipping RagRetrievalProxy's check;
        # guard both missing local FastEmbed models and incomplete cloud Embedding configs upfront.
        missing_detail = self._embedding_missing_detail()
        if missing_detail is not None:
            raise UserVisibleError("rag_embedding_missing", missing_detail)
        service = self._get_or_create_retrieval_service() if target_dir is None else self._build_series_retrieval_service(target_dir)
        if source_dir is None or any(change["action"] == "refresh_all" for change in changes):
            from backend.video_summary.infrastructure.rag.agent_memory.index_builder import AgentWorkspaceIndexBuilder

            AgentWorkspaceIndexBuilder(retrieval_service=service).refresh()
        else:
            service.refresh_incremental(source_dir, changes, progress=progress, check_cancelled=check_cancelled)

    def upsert_workspace_video(self, series_id: str, video_id: str) -> None:
        self._get_or_create_retrieval_service().upsert_video(series_id, video_id)

    def delete_workspace_video(self, series_id: str, video_id: str) -> None:
        self._get_or_create_retrieval_service().delete_video(series_id, video_id)

    def delete_workspace_series(self, series_id: str) -> None:
        self._get_or_create_retrieval_service().delete_series(series_id)

    def get_context_budget_service(self) -> AgentContextBudgetService:
        with self._lock:
            signature = self._build_config_signature()
            if self._cached_context_budget_service is None or signature != self._budget_config_signature:
                from backend.agent import AgentContextBudgetService

                app_settings = load_effective_settings(self._root_dir / "config" / "settings.toml", self._root_dir)
                self._cached_context_budget_service = AgentContextBudgetService(
                    context_loader=self._get_context_loader(),
                    session_store=self.session_store,
                    window_tokens=app_settings.agent_context.window_tokens,
                    reserved_output_tokens=app_settings.agent_context.reserved_output_tokens,
                    warning_threshold_ratio=app_settings.agent_context.warning_threshold_ratio,
                    compact_threshold_ratio=app_settings.agent_context.compact_threshold_ratio,
                    blocking_threshold_ratio=app_settings.agent_context.blocking_threshold_ratio,
                )
                self._budget_config_signature = signature
            return self._cached_context_budget_service

    def _get_or_create_retrieval_service(self) -> SeriesRetrievalService:
        with self._lock:
            retrieval_service = self._cached_retrieval_service
            if retrieval_service is None:
                retrieval_service = self._build_lazy_retrieval_service()
                self._cached_retrieval_service = retrieval_service
            return retrieval_service

    def _build_lazy_retrieval_service(self):
        from backend.api.adapters.rag_retrieval_proxy import _RagModelAwareRetrievalService

        return _RagModelAwareRetrievalService(
            rag_model_manager=self._rag_model_manager,
            factory=self._build_series_retrieval_service,
            settings_loader=lambda: load_settings(self._root_dir / "config" / "settings.toml", self._root_dir),
            env_loader=lambda: load_env_settings(self._root_dir),
        )

    def _embedding_missing_detail(self) -> str | None:
        settings_path = self._root_dir / "config" / "settings.toml"
        if settings_path.exists():
            retrieval = load_settings(settings_path, self._root_dir).agent_retrieval
            if retrieval.embedding_provider == "openai_compatible":
                if not is_cloud_embedding_configured(retrieval):
                    return rag_index_cloud_embedding_required_message()
                return None
            provider = retrieval.embedding_provider
        else:
            provider = "fastembed"
        if self._rag_model_manager is not None and provider == "fastembed" and not self._rag_model_manager.is_downloaded("embedding"):
            return rag_index_embedding_required_message()
        return None

    def _embedding_model_missing(self) -> bool:
        return self._embedding_missing_detail() is not None

    def _build_series_retrieval_service(self, target_dir: Path | None = None) -> SeriesRetrievalService:
        from backend.video_summary.infrastructure.rag.agent_memory.retrieval import SeriesRetrievalService

        return SeriesRetrievalService(
            workspace=self._workspace,
            db_uri=str(target_dir or self._index_dir),
            schedule_refresh=self._schedule_index_refresh if target_dir is None else None,
            index_location=(lambda: self._index_dir / generation if (generation := self._index_generation()) else None) if target_dir is None and self._index_generation is not None else None,
            model_http_client=self._model_http_client,
            reranker=self._build_reranker(self._resolve_retrieval_device()),
            root_dir=self._root_dir,
        )

    def _resolve_retrieval_device(self) -> str:
        settings_path = self._root_dir / "config" / "settings.toml"
        if not settings_path.exists():
            return "cpu"
        return load_settings(settings_path, self._root_dir).agent_retrieval.embedding_device

    def _build_reranker(self, device: str):
        settings = load_settings(self._root_dir / "config" / "settings.toml", self._root_dir).agent_retrieval
        if not settings.rerank_enabled:
            return None
        if settings.rerank_provider == "api":
            from backend.video_summary.infrastructure.rag.agent_memory.api_reranker import ApiReranker
            from backend.video_summary.infrastructure.rag.agent_memory.model_api_types import ModelApiSettings
            return ApiReranker(ModelApiSettings(settings.rerank_endpoint, settings.rerank_model,
                settings.rerank_api_key, settings.api_timeout_seconds), client=self._model_http_client)
        from backend.video_summary.infrastructure.rag.agent_memory.pinpoint import BGEReranker

        if self._rag_model_manager is not None:
            if not self._rag_model_manager.is_downloaded("reranker"):
                return None
            model_path = self._rag_model_manager.model_load_path("reranker")
            return BGEReranker(
                model_name="BAAI/bge-reranker-base",
                cache_dir=str(self._rag_model_manager.local_model_dir("reranker").parent),
                model_path=str(model_path) if model_path is not None else None,
                device=device,
            )
        return BGEReranker(device=device, cache_dir=_resolve_local_reranker_cache_dir(self._root_dir))

    def _build_web_search_gateway(self, *, settings, env_settings):
        web_search_settings = settings.web_search
        if not web_search_settings.enabled:
            return None
        if web_search_settings.provider == "litellm" and web_search_settings.mode == "native":
            from backend.video_summary.infrastructure.llm.litellm_web_search import LiteLLMNativeWebSearchGateway

            return LiteLLMNativeWebSearchGateway(
                provider=env_settings.provider,
                model=env_settings.model,
                base_url=normalize_openai_base_url(env_settings.base_url),
                api_key=env_settings.api_key,
                search_context_size=web_search_settings.search_context_size,
            )
        raise RuntimeError(
            "Unsupported web_search provider/mode: "
            f"{web_search_settings.provider}/{web_search_settings.mode}"
        )


def _resolve_local_reranker_cache_dir(root_dir: Path) -> str | None:
    cache_dir = root_dir / "data" / "models" / "fastembed"
    local_dir = cache_dir / "models--BAAI--bge-reranker-base"
    if local_dir.is_dir():
        return str(cache_dir)
    return None
