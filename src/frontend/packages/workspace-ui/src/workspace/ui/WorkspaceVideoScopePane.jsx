import { hasMindmapTimeAnchor } from "../model/workspaceTree";
import { WorkspaceReadingPane } from "./WorkspaceReadingPane";

export function WorkspaceVideoScopePane({
  page,
  playerRef,
  playbackTime = null,
  followOverviewPlayback = false,
  onFollowOverviewPlaybackChange = () => {},
  onProcessLinkedVideo = null,
  onExternalSeek = null,
  panelToolId = "studio",
  onPanelSelectTool = null,
  embeddedInStudioPanel = false,
  showPanelToolBar = embeddedInStudioPanel,
  mediaPreviewEnabled = true,
  previewPlaying = false,
  onFollowInOverview = null,
  narrow = false,
  compactSinglePane = false,
  activePane = "content",
  onSwitchPane = null,
  onOpenSeriesStudyPlan = null,
  onOpenVideoTool = null,
}) {
  const { shell, generation, actions, chat } = page;

  function openReference(reference) {
    if (!reference) {
      return;
    }
    chat.openCitationReference?.(reference);
    if (
      Number.isFinite(reference.seconds)
      && (!reference.videoId || reference.videoId === shell.selectedVideo?.id)
    ) {
      onExternalSeek?.(reference);
    }
  }

  return (
    <WorkspaceReadingPane
      ui={shell.ui}
      tools={shell.tools}
      library={shell.library}
      chat={chat}
      summary={shell.summary}
      summaryLoadError={shell.summaryLoadError}
      playerRef={playerRef}
      playbackTime={playbackTime}
      followOverviewPlayback={followOverviewPlayback}
      onFollowOverviewPlaybackChange={onFollowOverviewPlaybackChange}
      mindmap={shell.mindmap}
      mindmapLoadError={shell.mindmapLoadError}
      seriesMindmap={shell.seriesMindmap}
      seriesMindmapAvailable={shell.seriesMindmapAvailable}
      seriesMindmapLoading={generation.seriesMindmapLoading}
      seriesMindmapLoadError={shell.seriesMindmapLoadError}
      generatingSeriesMindmap={generation.generatingSeriesMindmap}
      mindmapGenerationProgress={generation.mindmapGenerationProgress}
      knowledgeCards={shell.knowledgeCards}
      knowledgeCardsLoadError={shell.knowledgeCardsLoadError}
      knowledgeCardsGenerating={shell.knowledgeCardsGenerating}
      knowledgeCardsGenerationProgress={shell.knowledgeCardsGenerationProgress}
      knowledgeCardsFeedback={shell.knowledgeCardsFeedback}
      notes={shell.notes}
      activeSeries={shell.activeSeries}
      selectedVideo={shell.selectedVideo}
      preferenceStorage={shell.state.preferenceStorage}
      selectedContextType={shell.selectedContextType}
      selectedNode={shell.selectedNode}
      previewUrl={shell.previewUrl}
      playerSeekRequest={shell.playerSeekRequest}
      citationFocus={shell.citationFocus}
      onSeek={(request) => {
        if (shell.selectedVideo?.id && Number.isFinite(request?.seconds)) {
          openReference({
            videoId: shell.selectedVideo.id,
            seconds: request.seconds,
            endSeconds: request.endSeconds ?? request.seconds,
            chapterTitle: request.chapterTitle ?? "",
            ...(request.reveal === true ? { reveal: true } : {}),
          });
        } else {
          shell.player.seekToTime(request);
          onExternalSeek?.(request);
        }
      }}
      toolId={panelToolId}
      embeddedInStudioPanel={embeddedInStudioPanel}
      showPanelToolBar={showPanelToolBar}
      mediaPreviewEnabled={mediaPreviewEnabled}
      previewPlaying={previewPlaying}
      onFollowInOverview={onFollowInOverview}
      narrow={narrow}
      compactSinglePane={compactSinglePane}
      activePane={activePane}
      onSwitchPane={onSwitchPane}
      selectedChapterId={shell.state.selectedChapterId}
      toolsLoading={shell.state.toolsLoading}
      summaryLoading={shell.state.summaryLoading}
      mindmapLoading={shell.state.mindmapLoading}
      knowledgeCardsLoading={generation.knowledgeCardsLoading}
      notesLoading={generation.notesLoading}
      savingNote={generation.savingNote}
      aiSummary={shell.aiSummary}
      aiSummaryLoading={generation.aiSummaryLoading}
      generatingAiSummary={generation.generatingAiSummary}
      aiSummaryGenerationProgress={generation.aiSummaryGenerationProgress}
      aiSummarySelectedTemplate={shell.aiSummarySelectedTemplate}
      isGeneratingMindmapSelectedVideo={generation.isGeneratingMindmap}
      isGeneratingSelectedVideo={generation.isGeneratingSummary}
      onSelectTool={(toolId) => onPanelSelectTool?.(toolId)}
      onSelectVideo={actions.selectVideo}
      onFocusNode={(node) => {
        actions.focusNode(node);
        if (shell.selectedContextType === "video" && hasMindmapTimeAnchor(node)) {
          onExternalSeek?.({
            seconds: node.start_seconds,
            endSeconds: node.end_seconds,
            chapterTitle: node.title,
          });
        }
      }}
      onGenerateMindmap={actions.generateMindmap}
      onGenerateSeriesMindmap={actions.generateSeriesMindmap}
      onRetryLoadSummary={actions.retryLoadSummary}
      onRetryLoadMindmap={actions.retryLoadMindmap}
      onRetryLoadSeriesMindmap={actions.retryLoadSeriesMindmap}
      onGenerateKnowledgeCards={actions.generateKnowledgeCards}
      onRetryLoadKnowledgeCards={actions.retryLoadKnowledgeCards}
      onClearKnowledgeCardsFeedback={actions.clearKnowledgeCardsFeedback}
      onOpenSeriesStudyPlan={onOpenSeriesStudyPlan}
      onOpenVideoTool={onOpenVideoTool}
      onGenerateSeriesStudyPlan={actions.generateSeriesStudyPlan}
      onGenerateVideoCourseware={actions.generateVideoCourseware}
      onGenerateAiSummary={actions.generateAiSummary}
      onSelectAiSummaryTemplate={actions.selectAiSummaryTemplate}
      onUpdateAiSummary={actions.updateAiSummary}
      onCreateNote={actions.createNote}
      onUpdateNote={actions.updateNote}
      onDeleteNote={actions.deleteNote}
      onLoadTranscriptMarkdown={actions.loadTranscriptMarkdown}
      onLoadSummaryMarkdown={actions.loadSummaryMarkdown}
      onUpdateSummary={actions.updateSummary}
      onUpdateTranscript={actions.updateTranscript}
      onUploadSrt={actions.uploadSrt}
      onRestoreAutomaticTranscript={actions.restoreAutomaticTranscript}
      onOpenCitationReference={openReference}
    />
  );
}
