import { useRef, useState } from "react";
import { LoaderCircle, Pencil, RefreshCw, RotateCcw, Upload } from "lucide-react";

import { WorkspaceStateBlock } from "../shared/WorkspaceStateBlock";
import { WorkspaceContentEditorModal } from "./WorkspaceContentEditorModal";
import { WorkspaceOverviewContent } from "./WorkspaceOverviewContent";

export function WorkspaceOverviewView({
  ui,
  tools,
  summary,
  summaryLoadError = "",
  playbackTime,
  followOverviewPlayback,
  onFollowOverviewPlaybackChange,
  selectedVideo,
  selectedChapterId,
  citationFocus,
  summaryLoading,
  canEdit = true,
  canRegenerate = true,
  isGeneratingSelectedVideo,
  onSeek,
  onLoadTranscriptMarkdown,
  onLoadSummaryMarkdown,
  onUpdateSummary,
  onUpdateTranscript,
  onOpenAiSummary,
  onRetryLoadSummary = null,
  onUploadSrt = null,
  onRestoreAutomaticTranscript = null,
}) {
  const [editorOpen, setEditorOpen] = useState(false);
  const srtInputRef = useRef(null);
  const hasSummary = Boolean(summary);
  const overviewTitle = summary?.title ?? selectedVideo?.title ?? "逐字稿";
  const isSourceMissing = selectedVideo?.status === "source_missing";
  const isLinkedWithoutLocalMedia =
    selectedVideo?.isLinked === true
    || selectedVideo?.status === "linked"
    || selectedVideo?.sourceKind === "linked";
  const canUploadSrt = canEdit && typeof onUploadSrt === "function" && !isSourceMissing;
  const hasManualTranscript = Boolean(summary?.has_manual_transcript || selectedVideo?.hasManualTranscript);
  const canShowRestoreAutoTranscript =
    canRegenerate
    && typeof onRestoreAutomaticTranscript === "function"
    && hasManualTranscript;
  const restoreAutoTranscriptDisabled = Boolean(
    isGeneratingSelectedVideo || isSourceMissing || isLinkedWithoutLocalMedia,
  );

  function handleSrtFileChange(event) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || typeof onUploadSrt !== "function") {
      return;
    }
    onUploadSrt(file);
  }

  function renderUploadSrtControl() {
    return (
      <>
        <input
          ref={srtInputRef}
          type="file"
          accept=".srt"
          tabIndex={-1}
          aria-label="选择 SRT 字幕文件"
          className="hidden"
          disabled={Boolean(isGeneratingSelectedVideo)}
          onChange={handleSrtFileChange}
        />
        <button
          type="button"
          onClick={() => srtInputRef.current?.click()}
          disabled={Boolean(isGeneratingSelectedVideo)}
          className="inline-flex items-center gap-2 rounded-lg border border-line bg-surface px-3 py-2 text-sm font-semibold text-body shadow-sm transition-colors hover:bg-soft disabled:cursor-not-allowed disabled:opacity-50"
        >
          <Upload size={16} />
          上传 SRT
        </button>
      </>
    );
  }

  function renderRestoreAutoTranscriptButton() {
    return (
      <button
        type="button"
        onClick={() => onRestoreAutomaticTranscript?.()}
        disabled={restoreAutoTranscriptDisabled}
        className="inline-flex items-center gap-2 rounded-lg border border-line bg-surface px-3 py-2 text-sm font-semibold text-body shadow-sm transition-colors hover:bg-soft disabled:cursor-not-allowed disabled:opacity-50"
      >
        <RotateCcw size={16} />
        恢复自动转写
      </button>
    );
  }

  if (!selectedVideo) {
    return (
      <WorkspaceStateBlock
        title="等待视频"
        description="请在左侧选择视频。"
        dashed
      />
    );
  }

  if (!tools?.overview?.generated) {
    return (
      <WorkspaceStateBlock
        title={overviewTitle}
        description="逐字稿随 AI 概括一同生成，含章节与时间点。"
        actionLabel="前往 AI 概括"
        onAction={onOpenAiSummary}
      >
        {canUploadSrt || canShowRestoreAutoTranscript ? (
          <div className="flex flex-wrap items-center justify-center gap-2">
            {canUploadSrt ? renderUploadSrtControl() : null}
            {canShowRestoreAutoTranscript ? renderRestoreAutoTranscriptButton() : null}
          </div>
        ) : null}
        {isGeneratingSelectedVideo ? (
          <div className="motion-fade-up mt-6 w-full max-w-xl">
            <div className="motion-busy-button inline-flex items-center gap-2 rounded-full border border-line bg-surface px-4 py-2 text-sm text-subtle shadow-sm">
              <LoaderCircle size={16} strokeWidth={2.2} className="animate-spin text-accent" />
              正在整理逐字稿...
            </div>
            <div className="workspace-elevated-panel mt-6 rounded-3xl border p-6">
              <div className="motion-shimmer h-3 w-24 rounded-full bg-soft"></div>
              <div className="motion-shimmer mt-5 h-7 w-3/4 rounded-2xl bg-soft"></div>
              <div className="motion-shimmer mt-4 h-4 w-full rounded-full bg-soft"></div>
              <div className="motion-shimmer mt-3 h-4 w-5/6 rounded-full bg-soft"></div>
              <div className="motion-shimmer mt-8 h-24 w-full rounded-2xl bg-soft"></div>
            </div>
          </div>
        ) : null}
      </WorkspaceStateBlock>
    );
  }

  if (summaryLoading) {
    return (
      <WorkspaceStateBlock
        title={overviewTitle}
        description="正在读取已生成的整理逐字稿。"
        loading
      />
    );
  }

  if (!hasSummary) {
    if (summaryLoadError) {
      return (
        <WorkspaceStateBlock
          title={isGeneratingSelectedVideo ? "正在重新生成逐字稿" : "逐字稿加载失败"}
          description={
            isGeneratingSelectedVideo
              ? "正在重新整理逐字稿，完成后将自动展示。"
              : summaryLoadError
          }
        >
          {typeof onRetryLoadSummary === "function" ? (
            <div className="flex flex-wrap items-center justify-center gap-3">
              <button
                type="button"
                onClick={onRetryLoadSummary}
                disabled={Boolean(isGeneratingSelectedVideo)}
                className="inline-flex items-center gap-2 rounded-2xl border border-line bg-surface px-4 py-3 text-sm font-semibold text-strong transition-colors hover:bg-soft disabled:cursor-not-allowed disabled:opacity-50"
              >
                <RefreshCw size={15} strokeWidth={2} />
                重试加载
              </button>
            </div>
          ) : null}
        </WorkspaceStateBlock>
      );
    }

    return (
      <WorkspaceStateBlock
        title={overviewTitle}
        description="正在读取已生成的整理逐字稿。"
        loading
      />
    );
  }

  const showHeaderActions = canEdit || canUploadSrt || canShowRestoreAutoTranscript;

  return (
    <div className="flex w-full flex-col gap-8 pb-32">
      {isGeneratingSelectedVideo ? (
        <div className="flex items-center gap-2 rounded-lg border border-accent/25 bg-accent/5 px-3 py-2 text-sm text-body">
          <LoaderCircle size={16} className="animate-spin text-accent" />
          正在整理逐字稿，当前仍显示上一次结果。
        </div>
      ) : null}
      {showHeaderActions ? (
        <div className="flex flex-wrap justify-end gap-2">
          {canUploadSrt ? renderUploadSrtControl() : null}
          {canShowRestoreAutoTranscript ? renderRestoreAutoTranscriptButton() : null}
          {canEdit ? (
            <button
              type="button"
              onClick={() => setEditorOpen(true)}
              className="inline-flex items-center gap-2 rounded-lg border border-line bg-surface px-3 py-2 text-sm font-semibold text-body shadow-sm transition-colors hover:bg-soft"
            >
              <Pencil size={16} />
              编辑内容
            </button>
          ) : null}
        </div>
      ) : null}
      <WorkspaceOverviewContent
        key={selectedVideo.id}
        ui={ui}
        summary={summary}
        playbackTime={playbackTime}
        followOverviewPlayback={followOverviewPlayback}
        onFollowOverviewPlaybackChange={onFollowOverviewPlaybackChange}
        selectedChapterId={selectedChapterId}
        citationFocus={citationFocus}
        onSeek={onSeek}
      />
      {canEdit && editorOpen ? <WorkspaceContentEditorModal onClose={() => setEditorOpen(false)} onLoadSummaryMarkdown={onLoadSummaryMarkdown} onLoadTranscriptMarkdown={onLoadTranscriptMarkdown} onUpdateSummary={onUpdateSummary} onUpdateTranscript={onUpdateTranscript} /> : null}
    </div>
  );
}
