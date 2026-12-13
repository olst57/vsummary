import {
  WorkspaceSegmentedControl,
  WorkspaceSettingRow,
  WorkspaceToggleSwitch,
} from "@alpha03123/vsummary-workspace-ui";
import { CLOSE_BEHAVIOR_OPTIONS, THEME_OPTIONS } from "./settingsConfig";
import { SectionLabel } from "./settingsUi";

export function GeneralTab({
  ui,
  onChangeSetting,
  gpuMotionEnabled,
  onToggleGpuMotion,
  isDesktopRuntime,
  closeBehavior,
  closeBehaviorSaving,
  onChangeCloseBehavior,
}) {
  return (
    <>
      <SectionLabel>外观与界面</SectionLabel>
      <WorkspaceSettingRow title="深色模式" description="选择浅色、深色，或跟随系统。">
        <WorkspaceSegmentedControl
          value={ui.theme}
          ariaLabel="深色模式"
          options={THEME_OPTIONS}
          onChange={(nextValue) => onChangeSetting("theme", nextValue)}
        />
      </WorkspaceSettingRow>

      <WorkspaceSettingRow
        title="显示关键收获"
        description="在概况内容顶部优先展示 AI 归纳的核心要点。"
      >
        <WorkspaceToggleSwitch
          checked={ui.showTakeaways}
          onChange={(value) => onChangeSetting("showTakeaways", value)}
          ariaLabel="显示关键收获"
        />
      </WorkspaceSettingRow>

      <SectionLabel className="pt-2">性能与窗口</SectionLabel>
      <WorkspaceSettingRow
        title="过渡动画 GPU 加速"
        description="仅对侧栏收展等易掉帧过渡启用 GPU 合成；关闭后立即回退为无位移轻量模式。"
      >
        <WorkspaceToggleSwitch
          checked={gpuMotionEnabled}
          onChange={onToggleGpuMotion}
          ariaLabel="过渡动画 GPU 加速"
        />
      </WorkspaceSettingRow>

      <WorkspaceSettingRow
        title="关闭窗口"
        description={
          isDesktopRuntime
            ? "选择点击主窗口右上角关闭按钮时的默认行为。"
            : "桌面端生效：点击主窗口关闭按钮时选择最小化到托盘或完全退出。"
        }
      >
        <WorkspaceSegmentedControl
          value={closeBehavior}
          ariaLabel="关闭窗口"
          disabled={closeBehaviorSaving}
          options={CLOSE_BEHAVIOR_OPTIONS}
          onChange={(nextValue) => void onChangeCloseBehavior(nextValue)}
        />
      </WorkspaceSettingRow>
    </>
  );
}
