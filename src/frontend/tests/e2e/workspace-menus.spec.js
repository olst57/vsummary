import { test, expect } from "@playwright/test";

function makeVideosPayload() {
  return {
    workspace: { id: "workspace-demo", title: "VSummary" },
    series: [
      {
        id: "series-bilibili-inbox",
        title: "B站导入",
        kind: "bilibili_inbox",
        is_linked: true,
        is_agent_managed: true,
        source_url: "",
        videos: [
          {
            id: "video-1",
            title: "14 分钟学会 Git 常用命令",
            source_name: "video-1.mp4",
            source_type: "video",
            processed: true,
            has_transcript: true,
            status: "ready",
            is_linked: false,
            source_id: "BV1test1",
            item_index: 1,
            source_url: "https://www.bilibili.com/video/BV1test1",
            provider: "bilibili",
            cover_url: "",
            duration_seconds: 788,
            updated_at: "2026-12-08T00:00:00Z",
          },
          {
            id: "video-2",
            title: "11 分钟学会 Docker 常用命令",
            source_name: "video-2.mp4",
            source_type: "video",
            processed: true,
            has_transcript: true,
            status: "ready",
            is_linked: false,
            source_id: "BV1test2",
            item_index: 2,
            source_url: "https://www.bilibili.com/video/BV1test2",
            provider: "bilibili",
            cover_url: "",
            duration_seconds: 623,
            updated_at: "2026-12-08T00:00:00Z",
          },
        ],
      },
    ],
  };
}

async function setupMockApi(page) {
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;
    if (!pathname.startsWith("/api/")) return route.continue();
    const json = (payload, status = 200) =>
      route.fulfill({ status, contentType: "application/json", body: JSON.stringify(payload) });

    if (pathname === "/api/health") return json({ status: "ok" });
    if (pathname === "/api/videos") return json(makeVideosPayload());
    if (pathname === "/api/settings") return json({ theme: "light" });
    if (pathname === "/api/preferences") return json({});
    if (pathname === "/api/application-update") {
      return json({
        installation_kind: "source",
        current_version: "v.Source",
        update_available: false,
        can_apply: false,
        requires_full_package: false,
        message: "源码版",
      });
    }
    if (pathname === "/api/provider-settings") {
      return json({
        llm_provider: "openai",
        openai_base_url: "",
        openai_model: "gpt-5",
        has_openai_api_key: false,
        openai_api_key_masked: "",
        hf_endpoint: "",
      });
    }
    if (pathname === "/api/provider-settings/usage") {
      return json({ range: "7d", total: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 }, by_category: [], by_provider: [], recent: [], timeline: [] });
    }
    if (pathname === "/api/workspace/index/status") {
      return json({ index_state: "ready", status: "idle", requested_revision: 1, sequence: 1 });
    }
    if (pathname.endsWith("/mindmap")) return json({ detail: "not found" }, 404);
    if (pathname.endsWith("/knowledge-cards")) {
      return json({ series_id: "series-bilibili-inbox", video_id: "video-1", title: "知识卡片", cards: [] });
    }
    if (pathname.endsWith("/notes")) {
      return json({ series_id: "series-bilibili-inbox", video_id: "video-1", title: "我的笔记", notes: [] });
    }
    if (pathname.endsWith("/ai-summary")) {
      return json({
        series_id: "series-bilibili-inbox",
        video_id: pathname.includes("/video-2/") ? "video-2" : "video-1",
        title: "AI 概括",
        content: "## 一、版本控制\n\n使用 `git init` 管理历史版本。",
        created_at: "2026-12-08T00:00:00Z",
        updated_at: "2026-12-08T00:00:00Z",
        citations: [],
      });
    }
    if (pathname.startsWith("/api/videos/") && pathname.includes("/preview")) {
      return route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ detail: "not found" }) });
    }
    if (pathname === "/api/mock-subtitles.vtt") {
      return route.fulfill({
        status: 200,
        contentType: "text/vtt; charset=utf-8",
        body: "WEBVTT\n\n00:00.000 --> 00:05.000\n示例字幕\n",
      });
    }
    if (pathname.endsWith("/tools")) {
      const videoId = pathname.includes("/video-2/") ? "video-2" : "video-1";
      return json({
        series_id: "series-bilibili-inbox",
        video_id: videoId,
        preview: {
          id: "preview",
          title: "视频预览",
          available: true,
          generated: true,
          status: "ready",
          preview_url: null,
          subtitle_url: "/api/mock-subtitles.vtt",
        },
        overview: { id: "overview", title: "逐字稿", available: true, generated: true, status: "ready" },
        ai_summary: { id: "ai-summary", title: "AI 概括", available: true, generated: true, status: "ready" },
        mindmap: { id: "mindmap", title: "思维导图", available: true, generated: false, status: "idle" },
        knowledge_cards: { id: "knowledge-cards", title: "知识卡片", available: true, generated: true, status: "ready" },
        notes: { id: "notes", title: "我的笔记", available: true, generated: true, status: "ready" },
        study_plan: { id: "study-plan", title: "学习计划", available: false, generated: false, status: "blocked" },
        courseware: { id: "courseware", title: "视频课件", available: true, generated: false, status: "idle" },
      });
    }
    if (pathname.endsWith("/summary")) {
      return json({
        title: pathname.includes("/video-2/") ? "11 分钟学会 Docker 常用命令" : "14 分钟学会 Git 常用命令",
        core_problem: "掌握常用命令",
        one_sentence_summary: "一句话概括",
        chapters: [],
      });
    }
    if (pathname.endsWith("/generate/status")) {
      return json({ task_id: "t1", job_id: null, snapshot: { status: "idle", stage: "idle", progress: 0 } });
    }
    if (pathname === "/api/agent/session/recover") return json({ messages: [], sessions: [] });
    if (pathname === "/api/agent/context/usage") {
      return json({
        session_id: "session-1",
        scope_type: "video",
        memory_key: "series-bilibili-inbox/video-1",
        estimated_total_tokens: 0,
        window_tokens: 128000,
        reserved_output_tokens: 4096,
        warning_threshold_tokens: 90000,
        compact_threshold_tokens: 100000,
        blocking_threshold_tokens: 120000,
        remaining_tokens: 128000,
        usage_percent: 0,
        level: "ok",
        sources: [],
      });
    }
    if (pathname.startsWith("/api/asr/") || pathname === "/api/rag/models" || pathname === "/api/jobs") return json([]);
    return json({});
  });
}

async function openSeries(page) {
  await page.goto("/");
  await page.getByRole("button", { name: "打开B站导入" }).click();
  await expect(page.locator("main")).toBeVisible();
  await page.getByRole("button", { name: /14 分钟学会 Git 常用命令/ }).first().click();
  await expect(page.locator('[data-b1-split="true"]')).toBeVisible();
}

test("hidden player Shift+P / Shift+N switch videos without playback or revealing the player", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await setupMockApi(page);
  await openSeries(page);

  const instrumented = await page.evaluate(() => {
    const video = document.querySelector('[data-b1-pane="player"] video');
    if (!video) return false;
    window.__menuPlayCalls = 0;
    window.__menuPauseCalls = 0;
    window.__menuSeekingEvents = 0;
    // Patch the prototype so the spy survives the <video> remount that Shift+P/N
    // triggers when the selected video changes.
    const proto = HTMLMediaElement.prototype;
    if (!proto.__menuInstrumented) {
      proto.__menuInstrumented = true;
      proto.play = function patchedPlay() {
        window.__menuPlayCalls += 1;
        return Promise.resolve();
      };
      proto.pause = function patchedPause() {
        window.__menuPauseCalls += 1;
      };
    }
    document.addEventListener("seeking", () => {
      window.__menuSeekingEvents += 1;
    }, true);
    window.__menuInitialTime = video.currentTime;
    return true;
  });
  expect(instrumented).toBe(true);

  await page.getByRole("button", { name: "收起视频列表" }).click();
  const scopeSummary = page.getByTestId("toolbar-scope-summary");
  await expect(scopeSummary).toContainText("14 分钟学会 Git 常用命令");
  await expect(scopeSummary).toContainText("1 / 2");

  await page.evaluate(() => document.activeElement?.blur?.());
  await page.keyboard.press("p");
  const split = page.locator('[data-b1-split="true"]');
  const playerPane = page.locator('[data-b1-pane="player"]');
  await expect(split).toHaveAttribute("data-player-visible", "false");
  await expect(playerPane).toBeHidden();

  await page.keyboard.press("Shift+N");
  await expect(scopeSummary).toContainText("11 分钟学会 Docker 常用命令");
  await expect(scopeSummary).toContainText("2 / 2");
  await expect(split).toHaveAttribute("data-player-visible", "false");
  await expect(playerPane).toBeHidden();

  await page.keyboard.press("Shift+P");
  await expect(scopeSummary).toContainText("14 分钟学会 Git 常用命令");
  await expect(scopeSummary).toContainText("1 / 2");
  await expect(split).toHaveAttribute("data-player-visible", "false");

  await page.keyboard.press("Space");
  await page.keyboard.press("ArrowRight");
  const playbackState = await page.evaluate(() => {
    const video = document.querySelector('[data-b1-pane="player"] video');
    return {
      playCalls: window.__menuPlayCalls,
      pauseCalls: window.__menuPauseCalls,
      seekingEvents: window.__menuSeekingEvents,
      initialTime: window.__menuInitialTime,
      currentTime: video ? video.currentTime : null,
      paused: video ? video.paused : null,
    };
  });
  expect(playbackState.playCalls).toBe(0);
  expect(playbackState.pauseCalls).toBe(0);
  expect(playbackState.seekingEvents).toBe(0);
  expect(playbackState.currentTime).toBe(playbackState.initialTime);
  expect(playbackState.paused).toBe(true);
});

test("layout menu focus, keyboard navigation, layering, and modal dismissal", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await setupMockApi(page);
  await openSeries(page);

  const trigger = page.getByRole("button", { name: "面板布局" });
  await trigger.click();
  const menu = page.getByRole("menu", { name: "面板布局" });
  await expect(menu).toBeVisible();
  const firstItem = menu.locator('[role="menuitem"]').first();
  await expect(firstItem).toBeFocused();
  expect(await firstItem.textContent()).toContain("单栏");

  await page.keyboard.press("ArrowDown");
  expect(await page.evaluate(() => document.activeElement?.textContent ?? "")).toContain("双栏");
  await page.keyboard.press("Home");
  expect(await page.evaluate(() => document.activeElement?.textContent ?? "")).toContain("单栏");

  const popoverZ = await menu.evaluate((node) => Number(getComputedStyle(node.parentElement).zIndex));
  expect(popoverZ).toBe(55);

  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(trigger).toBeFocused();

  // Opening the command palette (z 65) closes the open layout menu.
  await trigger.click();
  await expect(menu).toBeVisible();
  await page.keyboard.press("Control+k");
  const palette = page.getByRole("dialog", { name: "命令面板" });
  await expect(palette).toBeVisible();
  await expect(menu).toHaveCount(0);
  const paletteZ = await palette.evaluate((node) => Number(getComputedStyle(node.parentElement).zIndex));
  expect(paletteZ).toBe(65);
  await page.keyboard.press("Escape");
  await expect(palette).toHaveCount(0);
});

test("speed and subtitle popovers close on hide/modal and sit below dialogs", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await setupMockApi(page);
  await openSeries(page);

  const speedBtn = page.getByRole("button", { name: "播放倍速" });
  await expect(speedBtn).toHaveAttribute("aria-haspopup", "dialog");
  await speedBtn.click();
  const speedDialog = page.getByRole("dialog", { name: "播放倍速" });
  await expect(speedDialog).toBeVisible();
  expect(await speedDialog.evaluate((node) => Number(getComputedStyle(node.parentElement).zIndex))).toBe(55);

  await page.evaluate(() => document.activeElement?.blur?.());
  await page.keyboard.press("p");
  await expect(page.locator('[data-b1-split="true"]')).toHaveAttribute("data-player-visible", "false");
  await expect(speedDialog).toHaveCount(0);

  await page.evaluate(() => document.activeElement?.blur?.());
  await page.keyboard.press("p");
  await expect(page.locator('[data-b1-split="true"]')).toHaveAttribute("data-player-visible", "true");
  const subtitleBtn = page.getByRole("button", { name: "字幕设置" });
  await expect(subtitleBtn).toHaveAttribute("aria-haspopup", "dialog");
  await subtitleBtn.click();
  const subtitleDialog = page.getByRole("dialog", { name: "字幕外观" });
  await expect(subtitleDialog).toBeVisible();
  expect(await subtitleDialog.evaluate((node) => Number(getComputedStyle(node).zIndex))).toBe(55);

  // Opening Settings (z 60) closes the subtitle popover.
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await expect(subtitleDialog).toHaveCount(0);
  const settingsOverlay = page.locator("div.fixed.inset-0.z-\\[60\\]").first();
  await expect(settingsOverlay).toBeVisible();
  expect(await settingsOverlay.evaluate((node) => Number(getComputedStyle(node).zIndex))).toBe(60);
});

test("non-modal ChatDrawer keeps main workspace interactive and preserves topbar session controls and Escape layering", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await setupMockApi(page);
  await openSeries(page);

  await page.getByRole("button", { name: "打开分析助手" }).click();
  const drawer = page.getByRole("dialog", { name: "分析助手" });
  await expect(drawer).toBeVisible();
  await expect(drawer).toHaveAttribute("aria-modal", "false");

  // Non-modal: interacting with the main workspace (e.g. toggling the video list) does not close the drawer.
  await page.getByRole("button", { name: "收起视频列表" }).click();
  await expect(drawer).toBeVisible();

  // Topbar directly exposes 新建对话, 清空当前对话 (disabled on empty single session), and 展开对话管理.
  await expect(drawer.getByRole("button", { name: "新建对话" })).toBeVisible();
  await expect(drawer.getByRole("button", { name: "清空当前对话" })).toBeDisabled();
  const switchBtn = drawer.getByRole("button", { name: "展开对话管理" });
  await switchBtn.click();
  const listbox = drawer.getByRole("listbox", { name: "切换对话" });
  await expect(listbox).toBeVisible();

  // First Escape closes the session switcher popover without closing the drawer; second Escape closes the drawer.
  await page.keyboard.press("Escape");
  await expect(listbox).toHaveCount(0);
  await expect(drawer).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(drawer).toHaveCount(0);
});
