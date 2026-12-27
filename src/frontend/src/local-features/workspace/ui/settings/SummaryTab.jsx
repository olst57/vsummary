import {
  AI_SUMMARY_TEMPLATES,
  WorkspaceAdvancedSettings,
  WorkspaceMultiSelect,
  WorkspaceProviderSelect,
  WorkspaceSegmentedControl,
  WorkspaceSettingRow,
  WorkspaceTextInput,
  WorkspaceToggleSwitch,
} from "@alpha03123/vsummary-workspace-ui";
import {
  AUTO_GENERATE_OPTIONS,
  buildVisualInputOptions,
  CHAPTER_VISUAL_OPTIONS,
  GENERATION_REASONING_EFFORT_OPTIONS,
  NOTE_VISUAL_OPTIONS,
  OUTPUT_LANGUAGE_OPTIONS,
} from "./settingsConfig";
import { SectionLabel } from "./settingsUi";

export function SummaryTab({ ui, onChangeSetting }) {
  const visualInputOptions = buildVisualInputOptions(ui.aiSummaryMultimodalEnabled);

  return (
    <>
      <SectionLabel>内容生成</SectionLabel>
      <WorkspaceSettingRow
        title="输出语言"
        description="AI 生成内容使用的语言。已生成的内容需重新生成后才会改变。"
        contentClassName="2xl:w-[340px] 2xl:flex-none"
      >
        <WorkspaceSegmentedControl
          value={ui.outputLanguage}
          ariaLabel="输出语言"
          options={OUTPUT_LANGUAGE_OPTIONS}
          onChange={(nextValue) => onChangeSetting("outputLanguage", nextValue)}
        />
      </WorkspaceSettingRow>

      <WorkspaceSettingRow
        title="默认 AI 概括风格"
        description="单视频生成、链接导入、插件推送与批量生成未手动指定风格时默认使用的模板。修改后立即对后续新生成生效。"
        contentClassName="2xl:w-[340px] 2xl:flex-none"
      >
        <WorkspaceProviderSelect
          value={ui.aiSummaryTemplate ?? "general"}
          ariaLabel="默认 AI 概括风格"
          options={AI_SUMMARY_TEMPLATES}
          hideGroupLabels
          onChange={(nextValue) => onChangeSetting("aiSummaryTemplate", nextValue)}
        />
      </WorkspaceSettingRow>

      <WorkspaceSettingRow
        title="内容生成思考强度"
        description="独立控制视频总结、AI 概括、导图、知识卡片与学习计划的思考深度。默认跟随全局思考强度；设为「无」可大幅提速并降低 token 消耗。"
        contentClassName="2xl:w-[340px] 2xl:flex-none"
      >
        <WorkspaceSegmentedControl
          value={ui.generationReasoningEffort}
          ariaLabel="内容生成思考强度"
          options={GENERATION_REASONING_EFFORT_OPTIONS}
          onChange={(nextValue) => onChangeSetting("generationReasoningEffort", nextValue)}
        />
      </WorkspaceSettingRow>

      <WorkspaceSettingRow
        title="自动生成"
        description="AI 整理逐字稿完成后自动生成导图、知识卡片、课件或学习计划。"
        contentClassName="2xl:w-[340px] 2xl:flex-none"
      >
        <WorkspaceMultiSelect
          values={ui.autoGenerateArtifacts}
          options={AUTO_GENERATE_OPTIONS}
          columnsClassName="grid-cols-2 sm:grid-cols-4 2xl:grid-cols-2"
          onChange={(nextValues) => onChangeSetting("autoGenerateArtifacts", nextValues)}
        />
      </WorkspaceSettingRow>

      <SectionLabel className="pt-2">配图与多模态</SectionLabel>
      <WorkspaceSettingRow title="逐字稿配图" description="在逐字稿里给每章配一张画面。">
        <WorkspaceSegmentedControl
          value={ui.chapterVisualMode}
          ariaLabel="逐字稿配图"
          options={CHAPTER_VISUAL_OPTIONS}
          onChange={(nextValue) => onChangeSetting("chapterVisualMode", nextValue)}
        />
      </WorkspaceSettingRow>

      <WorkspaceSettingRow title="AI 概括配图" description="在 AI 概括正文中自动插入视频画面。">
        <WorkspaceSegmentedControl
          value={ui.noteVisualMode}
          ariaLabel="AI 概括配图"
          options={NOTE_VISUAL_OPTIONS}
          onChange={(nextValue) => onChangeSetting("noteVisualMode", nextValue)}
        />
      </WorkspaceSettingRow>

      <WorkspaceSettingRow
        title="AI 概括多模态"
        description="开启后增强概括质量，需要多模态模型。"
      >
        <WorkspaceToggleSwitch
          checked={ui.aiSummaryMultimodalEnabled}
          onChange={(value) => onChangeSetting("aiSummaryMultimodalEnabled", value)}
          ariaLabel="AI 概括多模态"
        />
      </WorkspaceSettingRow>

      <WorkspaceAdvancedSettings>
        {ui.aiSummaryMultimodalEnabled ? (
          <WorkspaceSettingRow
            title="AI 概括多模态质量"
            description="默认 10，调大这个数字会增大 TOKEN 消耗。"
          >
            <WorkspaceTextInput
              value={String(ui.maxVisualInputImages)}
              aria-label="AI 概括多模态质量"
              onChange={(nextValue) =>
                onChangeSetting("maxVisualInputImages", Number.parseInt(nextValue, 10) || 1)
              }
              placeholder="10"
              className="w-full sm:w-[180px]"
              type="number"
            />
          </WorkspaceSettingRow>
        ) : null}

        <WorkspaceSettingRow
          title="AI 概括配图上限"
          description="AI 概括最多自动插入多少张画面，默认 10；你在笔记里手动插入的图片不受此限制。"
        >
          <WorkspaceTextInput
            value={String(ui.noteMaxImages)}
            aria-label="AI 概括配图上限"
            onChange={(nextValue) =>
              onChangeSetting("noteMaxImages", Number.parseInt(nextValue, 10) || 1)
            }
            className="w-full sm:w-[180px]"
            type="number"
          />
        </WorkspaceSettingRow>

        <WorkspaceSettingRow
          title="思维导图多模态输入"
          description="「标准」依赖 AI 概括多模态但不消耗 TOKEN，「精细」需要多模态模型且会消耗更多 TOKEN。"
        >
          <WorkspaceSegmentedControl
            value={ui.mindmapVisualInput}
            ariaLabel="思维导图多模态输入"
            options={visualInputOptions}
            onChange={(nextValue) => onChangeSetting("mindmapVisualInput", nextValue)}
          />
        </WorkspaceSettingRow>

        <WorkspaceSettingRow
          title="知识卡片多模态输入"
          description="「标准」依赖 AI 概括多模态但不消耗 TOKEN，「精细」需要多模态模型且会消耗更多 TOKEN。"
        >
          <WorkspaceSegmentedControl
            value={ui.cardsVisualInput}
            ariaLabel="知识卡片多模态输入"
            options={visualInputOptions}
            onChange={(nextValue) => onChangeSetting("cardsVisualInput", nextValue)}
          />
        </WorkspaceSettingRow>

        <WorkspaceSettingRow title="视频并行处理数" description="控制全局最多同时处理多少个视频。">
          <WorkspaceTextInput
            value={String(ui.videoGenerationConcurrency)}
            aria-label="视频并行处理数"
            onChange={(nextValue) =>
              onChangeSetting("videoGenerationConcurrency", Number.parseInt(nextValue, 10) || 1)
            }
            placeholder="1"
            className="w-full sm:w-[180px]"
            type="number"
          />
        </WorkspaceSettingRow>
      </WorkspaceAdvancedSettings>
    </>
  );
}
