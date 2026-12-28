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
      return json({
        series_id: "series-bilibili-inbox",
        video_id: "video-1",
        title: "知识卡片",
        cards: [
          {
            id: "card-1",
            kind: "CONCEPT",
            title: "Git 三区模型",
            summary: "区分工作区、暂存区与本地仓库。",
            details: "理解三个区域的数据流向后，add、commit 与 restore 的职责会非常清晰。",
            tags: ["Git", "核心概念"],
          },
          {
            id: "card-2",
            kind: "METHOD",
            title: "常用提交参数",
            summary: "使用 git add -p 与原子化 commit。",
            details: "分块暂存避免把无关改动混入同一次提交，回溯与排查更轻松。",
            tags: ["工作流", "提交规范"],
          },
        ],
      });
    }
    if (pathname.endsWith("/notes")) {
      return json({
        series_id: "series-bilibili-inbox",
        video_id: "video-1",
        title: "我的笔记",
        notes: [
          {
            id: "note-1",
            title: "Git 工作区笔记",
            content: "暂存区与提交规范要点",
            source: "manual",
            created_at: "2026-12-08T10:00:00Z",
            updated_at: "2026-12-08T10:00:00Z",
          },
        ],
      });
    }
    if (pathname.endsWith("/ai-summary")) {
      return json({
        series_id: "series-bilibili-inbox",
        video_id: "video-1",
        title: "Git 常用命令 AI 概括",
        content: "## 一、版本控制\n\n使用 `git init` 管理历史版本：\n\n```bash\ndocker pull nginx:alpine\n```\n\n## 二、三区模型\n\n工作区、暂存区与本地仓库 [1]：\n\n```bash\ndocker images nginx:alpine\ndocker ps\n```",
        created_at: "2026-12-08T10:00:00Z",
        updated_at: "2026-12-08T10:00:00Z",
        citations: [
          {
            id: "1",
            label: "三区模型",
            source_type: "transcript",
            slots: [
              {
                target_type: "video",
                video_id: "video-1",
                chapter_id: "ch-2",
                start_seconds: 120,
                end_seconds: 135,
                text: "工作区、暂存区与本地仓库",
              },
            ],
          },
        ],
      });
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
        title: "14 分钟学会 Git 常用命令",
        core_problem: "掌握 Git 日常高频工作流",
        one_sentence_summary: "一句话概括",
        chapters: [
          {
            id: "ch-1",
            title: "开场：为什么每个开发者都要会 Git",
            start_seconds: 0,
            end_seconds: 72,
            summary: "版本控制的重要性",
            key_points: ["历史回溯", "多人协作"],
            transcript_segments: [
              { start_seconds: 0, end_seconds: 30, text: "欢迎来到 Git 常用命令课程。" },
            ],
          },
          {
            id: "ch-2",
            title: "安装与首次配置 user.name",
            start_seconds: 72,
            end_seconds: 220,
            summary: "全局用户信息配置",
            key_points: ["git config --global"],
            transcript_segments: [],
          },
          {
            id: "ch-3",
            title: "三区模型：工作区 / 暂存区 / 仓库",
            start_seconds: 220,
            end_seconds: 322,
            summary: "理解 Git 核心数据模型",
            key_points: ["工作区", "暂存区", "本地仓库"],
            transcript_segments: [
              { start_seconds: 220, end_seconds: 260, text: "Git 核心分为工作区、暂存区和仓库。" },
            ],
          },
          {
            id: "ch-4",
            title: "add 与 commit 的正确姿势",
            start_seconds: 322,
            end_seconds: 788,
            summary: "原子化提交",
            key_points: ["git add -p", "git commit -m"],
            transcript_segments: [],
          },
        ],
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

test("B1 dual-pane geometry across 1440, 1280, 1024, and 768 breakpoints", async ({ page }) => {
  await setupMockApi(page);

  // 1440x900 expanded
  await page.setViewportSize({ width: 1440, height: 900 });
  await openSeries(page);
  await expect(page.locator('[role="tablist"][aria-label="内容工具切换"] [role="tab"]')).toHaveCount(6);

  const metrics1440 = await page.evaluate(() => {
    const playerPane = document.querySelector('[data-b1-pane="player"]');
    const contentPane = document.querySelector('[data-b1-pane="content"]');
    const tablist = document.querySelector('[role="tablist"][aria-label="内容工具切换"]');
    const listRect = tablist.getBoundingClientRect();
    const tabs = Array.from(tablist.querySelectorAll('[role="tab"]'));
    const clippedTabCount = tabs.filter((tab) => tab.getBoundingClientRect().right > listRect.right + 1).length;
    return {
      playerWidth: Math.round(playerPane.getBoundingClientRect().width),
      contentWidth: Math.round(contentPane.getBoundingClientRect().width),
      mosaicCount: document.querySelectorAll(".workspace-mosaic").length,
      tablistHeight: Math.round(tablist.parentElement.getBoundingClientRect().height),
      tabCount: tabs.length,
      clippedTabCount,
      docScrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    };
  });
  expect(metrics1440.playerWidth).toBe(514);
  expect(metrics1440.contentWidth).toBe(580);
  expect(metrics1440.mosaicCount).toBe(0);
  expect(metrics1440.tablistHeight).toBe(42);
  expect(metrics1440.tabCount).toBe(6);
  expect(metrics1440.clippedTabCount).toBe(0);
  expect(metrics1440.docScrollWidth).toBeLessThanOrEqual(metrics1440.innerWidth);

  // Collapse sidebar at 1440 -> divider centers near 47% (665 + 749)
  await page.getByRole("button", { name: "收起视频列表" }).click();
  await page.waitForTimeout(350);
  const collapsed1440 = await page.evaluate(() => ({
    playerWidth: Math.round(document.querySelector('[data-b1-pane="player"]').getBoundingClientRect().width),
    contentWidth: Math.round(document.querySelector('[data-b1-pane="content"]').getBoundingClientRect().width),
  }));
  expect(collapsed1440.playerWidth).toBe(665);
  expect(collapsed1440.contentWidth).toBe(749);

  // Re-expand sidebar and resize to 1280x800 (desktop default)
  await page.getByRole("button", { name: "展开视频列表" }).click();
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.waitForTimeout(350);

  const metrics1280 = await page.evaluate(() => {
    const playerPane = document.querySelector('[data-b1-pane="player"]');
    const contentPane = document.querySelector('[data-b1-pane="content"]');
    const tablist = document.querySelector('[role="tablist"][aria-label="内容工具切换"]');
    const listRect = tablist.getBoundingClientRect();
    const tabs = Array.from(tablist.querySelectorAll('[role="tab"]'));
    const tabTops = new Set(tabs.map((el) => Math.round(el.getBoundingClientRect().top)));
    const clippedTabCount = tabs.filter((tab) => tab.getBoundingClientRect().right > listRect.right + 1).length;
    return {
      playerWidth: Math.round(playerPane.getBoundingClientRect().width),
      contentWidth: Math.round(contentPane.getBoundingClientRect().width),
      tabCount: tabs.length,
      rowCount: tabTops.size,
      clippedTabCount,
      docScrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    };
  });
  expect(metrics1280.playerWidth).toBe(439);
  expect(metrics1280.contentWidth).toBe(495);
  expect(metrics1280.tabCount).toBeGreaterThanOrEqual(4);
  expect(metrics1280.rowCount).toBe(1);
  expect(metrics1280.clippedTabCount).toBe(0);
  expect(metrics1280.docScrollWidth).toBeLessThanOrEqual(metrics1280.innerWidth);

  // Resize below 1080 -> 1024x768 auto-collapses sidebar and keeps B1 dual pane (469 + 529)
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.waitForTimeout(350);
  await expect(page.getByRole("button", { name: /打开视频列表/ })).toHaveCount(0);
  await expect(page.getByTestId("toolbar-scope-summary")).toBeVisible();
  await expect(page.getByTestId("toolbar-scope-summary")).toContainText("14 分钟学会 Git 常用命令");
  await expect(page.getByTestId("toolbar-scope-summary")).toContainText("1 / 2");
  const collapsed1024 = await page.evaluate(() => {
    const header = document.querySelector("header");
    const h1 = header.querySelector("h1");
    const summary = header.querySelector('[data-testid="toolbar-scope-summary"]');
    const rightGroup = header.lastElementChild;
    const player = document.querySelector('[data-b1-pane="player"]');
    const content = document.querySelector('[data-b1-pane="content"]');
    const h1Rect = h1.getBoundingClientRect();
    const summaryRect = summary.getBoundingClientRect();
    const rightRect = rightGroup.getBoundingClientRect();
    const headerRect = header.getBoundingClientRect();
    const playerRect = player.getBoundingClientRect();
    return {
      playerWidth: Math.round(playerRect.width),
      contentWidth: Math.round(content.getBoundingClientRect().width),
      docScrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
      summaryRightOfTitle: summaryRect.left >= h1Rect.right - 1,
      summaryLeftOfControls: summaryRect.right <= rightRect.left + 1,
      summaryAlignedWithTitle: Math.abs((summaryRect.top + summaryRect.height / 2) - (h1Rect.top + h1Rect.height / 2)) <= 3,
      playerGapBelowHeader: Math.round(playerRect.top - headerRect.bottom),
    };
  });
  expect(collapsed1024.playerWidth).toBe(469);
  expect(collapsed1024.contentWidth).toBe(529);
  expect(collapsed1024.docScrollWidth).toBeLessThanOrEqual(collapsed1024.innerWidth);
  expect(collapsed1024.summaryRightOfTitle).toBe(true);
  expect(collapsed1024.summaryLeftOfControls).toBe(true);
  expect(collapsed1024.summaryAlignedWithTitle).toBe(true);
  expect(collapsed1024.playerGapBelowHeader).toBeLessThanOrEqual(4);

  // Manually expand sidebar at 1024x768 (main = 678 < 760) -> single-pane tab mode with 视频 tab
  await page.getByRole("button", { name: "展开视频列表" }).click();
  await page.waitForTimeout(350);
  await expect(page.getByTestId("toolbar-scope-summary")).toHaveCount(0);
  await expect(page.locator('[data-b1-single-pane="true"]')).toBeVisible();
  await expect(page.getByRole("tab", { name: "视频", exact: true })).toBeVisible();
  const singlePaneClip = await page.evaluate(() => {
    const tablist = document.querySelector('[role="tablist"][aria-label="内容工具切换"]');
    const listRect = tablist.getBoundingClientRect();
    return Array.from(tablist.querySelectorAll('[role="tab"]')).filter(
      (tab) => tab.getBoundingClientRect().right > listRect.right + 1,
    ).length;
  });
  expect(singlePaneClip).toBe(0);

  // Ctrl+K switches to 视频预览 and back to 逐字稿 even in single-pane mode
  await page.keyboard.press("Control+k");
  await page.getByRole("combobox").fill("切换至 视频预览");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("tab", { name: "视频", exact: true })).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Control+k");
  await page.getByRole("combobox").fill("切换至 逐字稿");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("tab", { name: "逐字稿" })).toHaveAttribute("aria-selected", "true");

  // Collapse again -> restores dual pane
  await page.getByRole("button", { name: "收起视频列表" }).click();
  await page.waitForTimeout(350);
  await expect(page.locator('[data-b1-pane="player"]')).toBeVisible();

  // 768x900 -> single-pane mode, zero horizontal overflow
  await page.setViewportSize({ width: 768, height: 900 });
  await page.waitForTimeout(250);
  await expect(page.locator('[data-b1-single-pane="true"]')).toBeVisible();
  const overflow768 = await page.evaluate(() => ({
    docScrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(overflow768.docScrollWidth).toBeLessThanOrEqual(overflow768.innerWidth);
});

test("tool bar switching, D3 follow-playback sync, chapter seek, separator resize, and B1<->Mosaic round-trip", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await setupMockApi(page);
  await openSeries(page);

  // D3: On AI 概括 with overview generated, click "跟随逐字稿" -> switches to 逐字稿 & enables 跟随播放
  await page.getByRole("button", { name: "跟随逐字稿" }).click();
  await expect(page.getByRole("tab", { name: "逐字稿" })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("button", { name: "跟随播放" })).toHaveAttribute("aria-pressed", "true");

  // Switch to 我的笔记 in the right content tab bar and verify persistence across reload
  const contentTabs = page.locator('[role="tablist"][aria-label="内容工具切换"]');
  await contentTabs.getByRole("tab", { name: "我的笔记" }).click();
  await expect(contentTabs.getByRole("tab", { name: "我的笔记" })).toHaveAttribute("aria-selected", "true");
  await page.reload();
  await page.getByRole("button", { name: "打开B站导入" }).click();
  await page.getByRole("button", { name: /14 分钟学会 Git 常用命令/ }).first().click();
  await expect(contentTabs.getByRole("tab", { name: "我的笔记" })).toHaveAttribute("aria-selected", "true");

  // Chapter seek highlights clicked chapter
  const chapterBtn = page.locator('nav[aria-label="视频章节"] button', { hasText: "三区模型" });
  await chapterBtn.click();
  await expect(chapterBtn).toHaveAttribute("aria-current", "time");

  // B1 separator keyboard resize + double-click reset + mouse drag past 560px
  const separator = page.locator('[role="separator"][aria-label="调整播放列宽度"]');
  const separatorHit = separator.locator("div").first();
  await separator.focus();
  await page.keyboard.press("ArrowRight");
  await expect(separator).toHaveAttribute("aria-valuenow", "530");
  await page.keyboard.press("Shift+ArrowRight");
  await expect(separator).toHaveAttribute("aria-valuenow", "594");
  await separatorHit.dblclick();
  await expect(separator).toHaveAttribute("aria-valuenow", "514");

  const sepBox = await separatorHit.boundingBox();
  await page.mouse.move(sepBox.x + sepBox.width / 2, sepBox.y + sepBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(sepBox.x + sepBox.width / 2 + 80, sepBox.y + sepBox.height / 2, { steps: 6 });
  await page.mouse.up();
  await expect(separator).toHaveAttribute("aria-valuenow", "594");

  // Collapse sidebar at 1440 -> drag divider past middle (e.g. +160px to 754px) and persist
  await page.getByRole("button", { name: "收起视频列表" }).click();
  await page.waitForTimeout(300);
  const sepBoxWide = await separatorHit.boundingBox();
  await page.mouse.move(sepBoxWide.x + sepBoxWide.width / 2, sepBoxWide.y + sepBoxWide.height / 2);
  await page.mouse.down();
  await page.mouse.move(sepBoxWide.x + sepBoxWide.width / 2 + 160, sepBoxWide.y + sepBoxWide.height / 2, { steps: 8 });
  await page.mouse.up();
  await expect(separator).toHaveAttribute("aria-valuenow", "754");
  await page.getByRole("button", { name: "展开视频列表" }).click();
  await page.waitForTimeout(250);

  // B1 -> split right (keeps left player mounted without reloading <video>) -> close 3rd pane -> returns to B1 dual-pane
  const taggedBeforeSplit = await page.evaluate(() => {
    const video = document.querySelector('[data-b1-pane="player"] video');
    if (!video) return false;
    video.__b1KeepAliveToken = "player-persisted";
    return true;
  });
  expect(taggedBeforeSplit).toBe(true);

  // Verify "更多工具" dropdown no longer contains "面板布局" / split actions
  await page.getByRole("button", { name: "更多工具" }).click();
  const moreToolsMenu = page.getByRole("menu", { name: "更多工具" });
  await expect(moreToolsMenu).toBeVisible();
  await expect(moreToolsMenu.getByText("面板布局")).toHaveCount(0);
  await expect(moreToolsMenu.getByRole("menuitem", { name: "在右侧拆分面板" })).toHaveCount(0);
  await expect(moreToolsMenu.getByRole("menuitem", { name: "在下方拆分面板" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(moreToolsMenu).toHaveCount(0);

  // Top toolbar "面板布局" menu -> split right (keeps left player mounted) -> close 3rd pane -> split bottom -> close
  await page.getByRole("button", { name: "面板布局" }).click();
  await page.getByRole("menuitem", { name: "在右侧拆分面板" }).click();
  await expect(page.locator(".workspace-mosaic")).toBeVisible();
  await expect(page.locator('[data-b1-split="true"]')).toHaveAttribute("data-b1-mode", "anchored-mosaic");
  const tokenAfterSplit = await page.evaluate(() => document.querySelector('[data-b1-pane="player"] video')?.__b1KeepAliveToken ?? null);
  expect(tokenAfterSplit).toBe("player-persisted");

  await page.getByRole("button", { name: "关闭全部工具" }).click();
  await expect(page.locator('[data-b1-split="true"]')).toHaveAttribute("data-b1-mode", "dual-pane");
  await expect(page.locator(".workspace-mosaic")).toHaveCount(0);
  const tokenAfterClose = await page.evaluate(() => document.querySelector('[data-b1-pane="player"] video')?.__b1KeepAliveToken ?? null);
  expect(tokenAfterClose).toBe("player-persisted");

  await page.getByRole("button", { name: "面板布局" }).click();
  await page.getByRole("menuitem", { name: "在下方拆分面板" }).click();
  await expect(page.locator(".workspace-mosaic")).toBeVisible();
  await expect(page.locator('[data-b1-split="true"]')).toHaveAttribute("data-b1-mode", "anchored-mosaic");
  const tokenAfterBottomSplit = await page.evaluate(() => document.querySelector('[data-b1-pane="player"] video')?.__b1KeepAliveToken ?? null);
  expect(tokenAfterBottomSplit).toBe("player-persisted");

  // Top toolbar "面板布局" -> "双栏" (strictly orthogonal: keeps player visible & <video> mounted, shows 2 content panes)
  await page.getByRole("button", { name: "面板布局" }).click();
  await page.getByRole("menuitem", { name: /^双栏/ }).click();
  await expect(page.locator('[data-b1-split="true"]')).toHaveAttribute("data-player-visible", "true");
  await expect(page.locator('[data-b1-pane="player"]')).toBeVisible();
  await expect(page.locator(".workspace-mosaic")).toBeVisible();
  await expect(page.locator(".workspace-mosaic-window")).toHaveCount(2);
  const tokenInPureDual = await page.evaluate(() => document.querySelector('[data-b1-pane="player"] video')?.__b1KeepAliveToken ?? null);
  expect(tokenInPureDual).toBe("player-persisted");

  // Press "P" to hide player losslessly while keeping the 2 content panes, then "P" again to reveal and hide
  await page.evaluate(() => document.activeElement?.blur?.());
  await page.keyboard.press("p");
  await expect(page.locator('[data-b1-split="true"]')).toHaveAttribute("data-player-visible", "false");
  await expect(page.locator('[data-b1-pane="player"]')).toBeHidden();
  await expect(page.locator(".workspace-mosaic-window")).toHaveCount(2);
  await page.keyboard.press("p");
  await expect(page.locator('[data-b1-split="true"]')).toHaveAttribute("data-player-visible", "true");
  await expect(page.locator('[data-b1-pane="player"]')).toBeVisible();
  await expect(page.locator(".workspace-mosaic-window")).toHaveCount(2);
  await page.keyboard.press("p");
  await expect(page.locator('[data-b1-split="true"]')).toHaveAttribute("data-player-visible", "false");
  await expect(page.locator('[data-b1-pane="player"]')).toBeHidden();
  await expect(page.locator(".workspace-mosaic-window")).toHaveCount(2);

  // Pair chip "概括 + 笔记" switches dual pane to AI 概括 + 我的笔记 while preserving hidden player
  await page.getByRole("button", { name: "面板布局" }).click();
  await page.getByRole("menuitem", { name: "概括 + 笔记" }).click();
  await expect(page.locator('[data-b1-split="true"]')).toHaveAttribute("data-player-visible", "false");
  await expect(page.locator(".workspace-mosaic-window")).toHaveCount(2);

  // Top toolbar "面板布局" -> "重置双栏布局" restores dual-pane with default AI 概括 and disables the reset item
  await page.getByRole("button", { name: "面板布局" }).click();
  const layoutMenuBeforeReset = page.getByRole("menu", { name: "面板布局" });
  await expect(layoutMenuBeforeReset.getByRole("menuitem", { name: /重置双栏布局/ })).toBeEnabled();
  await layoutMenuBeforeReset.getByRole("menuitem", { name: /重置双栏布局/ }).click();
  await expect(page.locator('[data-b1-split="true"]')).toHaveAttribute("data-b1-mode", "dual-pane");
  await expect(page.locator('[data-b1-split="true"]')).toHaveAttribute("data-player-visible", "true");
  await expect(page.locator(".workspace-mosaic")).toHaveCount(0);
  await expect(contentTabs.getByRole("tab", { name: "AI 概括" })).toHaveAttribute("aria-selected", "true");
  await page.getByRole("button", { name: "面板布局" }).click();
  const layoutMenuAfterReset = page.getByRole("menu", { name: "面板布局" });
  await expect(layoutMenuAfterReset).toBeVisible();
  await expect(layoutMenuAfterReset.getByRole("menuitem", { name: /重置双栏布局/ })).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(layoutMenuAfterReset).toHaveCount(0);
});

test("migrates v2 layout with custom splitPercentages to v3 B1 dual-pane", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await setupMockApi(page);
  await page.addInitScript(() => {
    const key = "vsummary:local-installation:video-include.workspace-layout:video";
    if (!window.localStorage.getItem(key)) {
      window.localStorage.setItem(key, JSON.stringify({
        version: 2,
        sidebarWidth: 320,
        studioLayout: {
          type: "split",
          direction: "row",
          children: ["preview::default", "studio::default"],
          splitPercentages: [35, 65],
        },
        panelTools: {},
        chatDrawerWidth: 480,
      }));
    }
  });

  await openSeries(page);
  await expect(page.getByRole("tab", { name: "AI 概括" })).toHaveAttribute("aria-selected", "true");
  const playerWidth = await page.evaluate(() => (
    Math.round(document.querySelector('[data-b1-pane="player"]').getBoundingClientRect().width)
  ));
  // 1094 * 0.35 = 383px (custom ratio preserved, not reset to 424)
  expect(playerWidth).toBeGreaterThanOrEqual(380);
  expect(playerWidth).toBeLessThanOrEqual(386);
});

test("Phase 2: Ctrl+K command palette (with IME guard & inert), player shortcuts, and 26px status bar", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await setupMockApi(page);
  await openSeries(page);

  // Bottom status bar removed; health badge lives in top toolbar directly to the left of SOURCE
  await expect(page.getByTestId("local-status-bar")).toHaveCount(0);
  const cmdPaletteBtn = page.getByRole("button", { name: "打开命令面板" });
  await expect(cmdPaletteBtn).toBeVisible();
  await expect(cmdPaletteBtn).toHaveAttribute("title", "命令面板 (Ctrl+K)");
  await expect(cmdPaletteBtn).toHaveText("");
  const playerToggleBtn = page.getByRole("button", { name: "显示播放器" });
  await expect(playerToggleBtn).toBeVisible();
  await expect(playerToggleBtn).toHaveAttribute("aria-pressed", "true");
  await expect(playerToggleBtn).toHaveAttribute("title", "隐藏播放器 (P)");
  await expect(playerToggleBtn).toHaveText("");
  const badgeOrder = await page.evaluate(() => {
    const playerBtn = document.querySelector('header button[aria-label="显示播放器"]');
    const layoutBtn = document.querySelector('header [data-testid="toolbar-layout-split"]') ?? document.querySelector('header button[aria-label="面板布局"]');
    const healthBtn = Array.from(document.querySelectorAll("button")).find((node) => node.textContent?.includes("待配置 (3)"));
    const sourceBadge = Array.from(document.querySelectorAll("header button, header span")).find((node) => /^(?:v\.)?Source$/.test(node.textContent?.trim() ?? ""));
    const cmdBtn = document.querySelector('header button[aria-label="打开命令面板"]');
    const chatBtn = document.querySelector('header button[aria-label="打开分析助手"]');
    if (!playerBtn || !layoutBtn || !healthBtn || !sourceBadge || !cmdBtn || !chatBtn) return null;
    const p = playerBtn.getBoundingClientRect();
    const l = layoutBtn.getBoundingClientRect();
    const h = healthBtn.getBoundingClientRect();
    const s = sourceBadge.getBoundingClientRect();
    const c = cmdBtn.getBoundingClientRect();
    const ch = chatBtn.getBoundingClientRect();
    return {
      playerRight: Math.round(p.right),
      layoutLeft: Math.round(l.left),
      layoutRight: Math.round(l.right),
      healthLeft: Math.round(h.left),
      healthRight: Math.round(h.right),
      sourceLeft: Math.round(s.left),
      sourceRight: Math.round(s.right),
      cmdLeft: Math.round(c.left),
      cmdRight: Math.round(c.right),
      chatLeft: Math.round(ch.left),
      cmdSameSizeAsChat: Math.abs(c.width - ch.width) <= 1 && Math.abs(c.height - ch.height) <= 1,
      sameRow: Math.abs(p.top - l.top) <= 6 && Math.abs(l.top - h.top) <= 6 && Math.abs(h.top - s.top) <= 6 && Math.abs((c.top + c.height / 2) - (ch.top + ch.height / 2)) <= 2,
    };
  });
  expect(badgeOrder).not.toBeNull();
  expect(badgeOrder.playerRight).toBeLessThanOrEqual(badgeOrder.layoutLeft);
  expect(badgeOrder.layoutRight).toBeLessThanOrEqual(badgeOrder.healthLeft);
  expect(badgeOrder.healthRight).toBeLessThanOrEqual(badgeOrder.sourceLeft);
  expect(badgeOrder.sourceRight).toBeLessThanOrEqual(badgeOrder.cmdLeft);
  expect(badgeOrder.cmdRight).toBeLessThanOrEqual(badgeOrder.chatLeft);
  expect(badgeOrder.cmdSameSizeAsChat).toBe(true);
  expect(badgeOrder.sameRow).toBe(true);
  const visibleHealthBadges = await page.locator("button", { hasText: "待配置 (3)" }).evaluateAll(
    (nodes) => nodes.filter((node) => node.offsetParent !== null).length,
  );
  expect(visibleHealthBadges).toBe(1);

  // Fenced code blocks in AI summary have top-right copy buttons; inline code does not
  await page.evaluate(() => {
    window.__copiedTexts = [];
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (text) => {
          window.__copiedTexts.push(text);
        },
      },
    });
  });
  const codeBlocks = page.locator('[data-b1-pane="content"] .markdown-code-block');
  await expect(codeBlocks).toHaveCount(2);
  await expect(page.locator('[data-b1-pane="content"] .markdown-body button[aria-label="复制"]')).toHaveCount(2);
  const firstCodeMetrics = await codeBlocks.first().evaluate((wrapper) => {
    const pre = wrapper.querySelector("pre");
    const code = pre.querySelector("code");
    const btn = wrapper.querySelector("button");
    const preRect = pre.getBoundingClientRect();
    const codeRect = code.getBoundingClientRect();
    const btnRect = btn.getBoundingClientRect();
    return {
      insidePre: btnRect.top >= preRect.top && btnRect.right <= preRect.right && btnRect.bottom <= preRect.bottom,
      noOverlapWithCode: btnRect.left >= codeRect.right + 4,
      btnWidth: Math.round(btnRect.width),
      btnHeight: Math.round(btnRect.height),
    };
  });
  expect(firstCodeMetrics.insidePre).toBe(true);
  expect(firstCodeMetrics.noOverlapWithCode).toBe(true);
  expect(firstCodeMetrics.btnWidth).toBeLessThanOrEqual(32);
  expect(firstCodeMetrics.btnHeight).toBeLessThanOrEqual(32);
  expect(Math.abs(firstCodeMetrics.btnWidth - firstCodeMetrics.btnHeight)).toBeLessThanOrEqual(2);
  await codeBlocks.first().getByRole("button", { name: "复制" }).click();
  await expect(codeBlocks.first().getByRole("button", { name: "已复制" })).toBeVisible();
  await codeBlocks.nth(1).getByRole("button", { name: "复制" }).click();
  const copiedTexts = await page.evaluate(() => window.__copiedTexts);
  expect(copiedTexts).toEqual([
    "docker pull nginx:alpine",
    "docker images nginx:alpine\ndocker ps",
  ]);

  // Bottom shortcut hint bar removed; player sub-tabs (章节 / 知识卡片 / 我的笔记) switch content in-place
  await expect(page.getByText("Space 播放/暂停")).toHaveCount(0);
  const playerSubTabs = page.locator('[role="tablist"][aria-label="播放区下方工具切换"]');
  await expect(playerSubTabs.getByRole("tab", { name: "章节" })).toHaveAttribute("aria-selected", "true");
  await playerSubTabs.getByRole("tab", { name: "我的笔记" }).click();
  await expect(playerSubTabs.getByRole("tab", { name: "我的笔记" })).toHaveAttribute("aria-selected", "true");
  await expect(page.locator('[data-b1-pane="player"]').getByText("Git 工作区笔记")).toBeVisible();
  await playerSubTabs.getByRole("tab", { name: "知识卡片" }).click();
  await expect(playerSubTabs.getByRole("tab", { name: "知识卡片" })).toHaveAttribute("aria-selected", "true");
  const leftCards = page.locator('[data-b1-pane="player"] [data-testid="knowledge-cards-list"] article');
  await expect(leftCards).toHaveCount(2);
  const leftCardsLayout = await leftCards.evaluateAll((nodes) => {
    const parentW = nodes[0].parentElement.getBoundingClientRect().width;
    const r0 = nodes[0].getBoundingClientRect();
    const r1 = nodes[1].getBoundingClientRect();
    return {
      parentW: Math.round(parentW),
      w0: Math.round(r0.width),
      w1: Math.round(r1.width),
      stackedVertically: r1.top >= r0.bottom - 1,
    };
  });
  expect(leftCardsLayout.w0).toBeGreaterThanOrEqual(leftCardsLayout.parentW - 2);
  expect(leftCardsLayout.w1).toBeGreaterThanOrEqual(leftCardsLayout.parentW - 2);
  expect(leftCardsLayout.stackedVertically).toBe(true);
  await playerSubTabs.getByRole("tab", { name: "章节" }).click();
  await expect(playerSubTabs.getByRole("tab", { name: "章节" })).toHaveAttribute("aria-selected", "true");

  const ch1 = page.locator('nav[aria-label="视频章节"] button', { hasText: "开场" });
  const ch2 = page.locator('nav[aria-label="视频章节"] button', { hasText: "安装与首次配置" });

  // Focus search input in sidebar -> ArrowDown must NOT switch chapters
  const sidebarSearch = page.getByRole("textbox", { name: "搜索视频" });
  await sidebarSearch.focus();
  await page.keyboard.press("ArrowDown");
  await expect(ch1).not.toHaveAttribute("aria-current", "time");

  // Clicking inside reading pane body -> bare ArrowDown must NOT hijack reading scroll
  await page.locator('[data-b1-pane="content"]').click({ position: { x: 200, y: 200 } });
  await page.keyboard.press("ArrowDown");
  await expect(ch1).not.toHaveAttribute("aria-current", "time");
  await page.evaluate(() => document.activeElement?.blur?.());

  // Outside input -> ArrowDown selects chapter 1 then chapter 2, ArrowUp returns to chapter 1
  await page.keyboard.press("ArrowDown");
  await expect(ch1).toHaveAttribute("aria-current", "time");
  await page.keyboard.press("ArrowDown");
  await expect(ch2).toHaveAttribute("aria-current", "time");
  await page.keyboard.press("ArrowUp");
  await expect(ch1).toHaveAttribute("aria-current", "time");

  // Ctrl+K opens command palette, sets underlying workspace inert, protects IME composition
  const triggerBtn = page.getByRole("button", { name: "打开命令面板" });
  await triggerBtn.focus();
  await page.keyboard.press("Control+k");

  const dialog = page.getByRole("dialog", { name: "命令面板" });
  await expect(dialog).toBeVisible();
  const isWorkspaceInert = await page.evaluate(() => Boolean(document.querySelector('[inert]')));
  expect(isWorkspaceInert).toBe(true);

  const combobox = dialog.getByRole("combobox");
  await expect(combobox).toBeFocused();
  await combobox.fill("笔记");
  await expect(dialog.getByRole("option", { name: /Git 工作区笔记/ })).toBeVisible();

  // Simulated IME composition Enter must NOT close or execute
  await combobox.evaluate((el) => {
    el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", keyCode: 229, isComposing: true, bubbles: true }));
  });
  await expect(dialog).toBeVisible();

  // Escape closes and restores focus to trigger button
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(triggerBtn).toBeFocused();

  // Re-open via Ctrl+K, search chapter, ArrowDown + Enter executes chapter seek
  await page.keyboard.press("Control+k");
  await expect(dialog).toBeVisible();
  await combobox.fill("三区模型");
  await expect(dialog.getByRole("option", { name: /三区模型/ })).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(dialog).toHaveCount(0);
  const ch3 = page.locator('nav[aria-label="视频章节"] button', { hasText: "三区模型" });
  await expect(ch3).toHaveAttribute("aria-current", "time");

  // Playback speed slider sets video.playbackRate and persists across video switches & reload
  const speedBtn = page.getByRole("button", { name: "播放倍速" });
  await expect(speedBtn).toHaveText("1x");
  await speedBtn.click();
  await expect(page.getByTestId("playback-rate-readout")).toHaveText("1x 正常");
  const speedSlider = page.getByRole("slider", { name: "播放倍速滑条" });
  await expect(speedSlider).toHaveAttribute("min", "0");
  await expect(speedSlider).toHaveAttribute("max", "6");
  await expect(speedSlider).toHaveAttribute("step", "1");
  await expect(speedSlider).toHaveValue("2");
  const speedDialog = page.getByRole("dialog", { name: "播放倍速" });
  const tickLabels = await speedDialog.locator("button").evaluateAll((nodes) => (
    nodes
      .map((node) => ({ text: node.textContent?.trim() ?? "", rect: node.getBoundingClientRect() }))
      .filter((item) => item.text.endsWith("x"))
  ));
  expect(tickLabels.map((item) => item.text)).toEqual(["0.5x", "0.75x", "1x", "1.25x", "1.5x", "2x", "3x"]);
  for (let i = 1; i < tickLabels.length; i += 1) {
    expect(tickLabels[i].rect.left).toBeGreaterThanOrEqual(tickLabels[i - 1].rect.right - 0.5);
    expect(Math.abs(tickLabels[i].rect.top - tickLabels[0].rect.top)).toBeLessThanOrEqual(2);
  }
  await speedDialog.getByRole("button", { name: "1.25x" }).click();
  await expect(page.getByTestId("playback-rate-readout")).toHaveText("1.25x");
  await expect(speedSlider).toHaveValue("3");
  await speedSlider.fill("4");
  await expect(page.getByTestId("playback-rate-readout")).toHaveText("1.5x");
  await expect(speedBtn).toHaveText("1.5x");
  await page.keyboard.press("Escape");
  await expect(speedBtn).toBeFocused();
  const rateBeforeSwitch = await page.evaluate(() => document.querySelector('[data-b1-pane="player"] video')?.playbackRate);
  expect(rateBeforeSwitch).toBe(1.5);

  // Subtitle settings popover stays compact and within viewport bounds (both sliders visible & operable)
  await page.getByRole("button", { name: "字幕设置" }).click();
  const subDialog = page.getByRole("dialog", { name: "字幕外观" });
  await expect(subDialog).toBeVisible();
  const subBounds = await subDialog.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const posInput = el.querySelector('input[aria-label="字幕位置"]');
    const posRect = posInput?.getBoundingClientRect();
    return {
      width: Math.round(r.width),
      top: Math.round(r.top),
      bottom: Math.round(r.bottom),
      innerHeight: window.innerHeight,
      posBottom: posRect ? Math.round(posRect.bottom) : null,
    };
  });
  expect(subBounds.width).toBeLessThanOrEqual(270);
  expect(subBounds.top).toBeGreaterThanOrEqual(0);
  expect(subBounds.bottom).toBeLessThanOrEqual(subBounds.innerHeight);
  expect(subBounds.posBottom).not.toBeNull();
  expect(subBounds.posBottom).toBeLessThanOrEqual(subBounds.innerHeight);

  const subSwitch = page.getByRole("button", { name: "显示或隐藏字幕" });
  await expect(subSwitch).toHaveAttribute("aria-pressed", "true");
  await subSwitch.click();
  await expect(subSwitch).toHaveAttribute("aria-pressed", "false");
  await page.keyboard.press("Escape");

  // Switch to video-2 -> both 1.5x playbackRate and subtitles=OFF must stay persisted
  await page.getByRole("button", { name: /11 分钟学会 Docker 常用命令/ }).first().click();
  await page.waitForTimeout(200);
  await expect(speedBtn).toHaveText("1.5x");
  const rateOnVideo2 = await page.evaluate(() => document.querySelector('[data-b1-pane="player"] video')?.playbackRate);
  expect(rateOnVideo2).toBe(1.5);
  await page.getByRole("button", { name: "字幕设置" }).click();
  await expect(page.getByRole("button", { name: "显示或隐藏字幕" })).toHaveAttribute("aria-pressed", "false");
  await page.keyboard.press("Escape");

  // Reload -> both preferences remain persisted
  await page.reload();
  await openSeries(page);
  await expect(page.getByRole("button", { name: "播放倍速" })).toHaveText("1.5x");
  await page.getByRole("button", { name: "字幕设置" }).click();
  await expect(page.getByRole("button", { name: "显示或隐藏字幕" })).toHaveAttribute("aria-pressed", "false");
  await page.keyboard.press("Escape");

  // Legacy continuous playback rate (e.g. 0.85x) snaps to nearest discrete stop (0.75x) on load
  await page.evaluate(() => {
    window.localStorage.setItem("vsummary:local-installation:video-include.player-playback-rate", "0.85");
  });
  await page.reload();
  await openSeries(page);
  await expect(page.getByRole("button", { name: "播放倍速" })).toHaveText("0.75x");

  // Starting video playback auto-collapses the sidebar using GPU transform (not per-frame width transition)
  const asideTransitionProp = await page.evaluate(() => getComputedStyle(document.querySelector("aside")).transitionProperty);
  expect(asideTransitionProp).not.toContain("width");
  await expect(page.getByRole("button", { name: "收起视频列表" })).toBeVisible();
  await page.evaluate(() => {
    document.querySelector('[data-b1-pane="player"] video')?.dispatchEvent(new Event("play"));
  });
  await expect(page.getByRole("button", { name: "展开视频列表" })).toBeVisible();
  await expect(page.locator('aside[data-sidebar-phase="idle"]')).toHaveCount(1);
  await expect(page.getByTestId("toolbar-scope-summary")).toContainText("14 分钟学会 Git 常用命令");

  // Prev / Next buttons live in the control bar below <video> (right of timestamp, left of 1x) & Shift+N / Shift+P work
  const prevVideoBtn = page.getByTestId("player-prev-video");
  const nextVideoBtn = page.getByTestId("player-next-video");
  const navPlacement = await page.evaluate(() => {
    const video = document.querySelector('[data-b1-pane="player"] video');
    const prev = document.querySelector('[data-testid="player-prev-video"]');
    const next = document.querySelector('[data-testid="player-next-video"]');
    const speed = document.querySelector('[data-b1-pane="player"] button[aria-label="播放倍速"]');
    const vRect = video.getBoundingClientRect();
    const pRect = prev.getBoundingClientRect();
    const nRect = next.getBoundingClientRect();
    const sRect = speed.getBoundingClientRect();
    return {
      belowVideo: pRect.top >= vRect.bottom - 1 && nRect.top >= vRect.bottom - 1,
      leftOfSpeed: nRect.right <= sRect.left + 1,
      sameRow: Math.abs((pRect.top + pRect.height / 2) - (sRect.top + sRect.height / 2)) <= 3,
    };
  });
  expect(navPlacement.belowVideo).toBe(true);
  expect(navPlacement.leftOfSpeed).toBe(true);
  expect(navPlacement.sameRow).toBe(true);
  await expect(prevVideoBtn).toBeDisabled();
  await expect(nextVideoBtn).toBeEnabled();
  await nextVideoBtn.click();
  await expect(page.getByTestId("toolbar-scope-summary")).toContainText("11 分钟学会 Docker 常用命令");
  await expect(page.getByTestId("toolbar-scope-summary")).toContainText("2 / 2");
  await expect(prevVideoBtn).toBeEnabled();
  await expect(nextVideoBtn).toBeDisabled();
  await prevVideoBtn.click();
  await expect(page.getByTestId("toolbar-scope-summary")).toContainText("14 分钟学会 Git 常用命令");
  await expect(page.getByTestId("toolbar-scope-summary")).toContainText("1 / 2");
  await page.evaluate(() => document.activeElement?.blur?.());
  await page.keyboard.press("Shift+N");
  await expect(page.getByTestId("toolbar-scope-summary")).toContainText("11 分钟学会 Docker 常用命令");
  await page.keyboard.press("Shift+P");
  await expect(page.getByTestId("toolbar-scope-summary")).toContainText("14 分钟学会 Git 常用命令");

  await page.getByRole("button", { name: "展开视频列表" }).click();
  await expect(page.getByRole("button", { name: "收起视频列表" })).toBeVisible();

  // GPU motion is enabled by default and cleanly falls back when disabled in Settings -> 常规
  await expect(page.locator('[data-gpu-motion="on"]')).toHaveCount(1);
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page.getByRole("tab", { name: "常规", exact: true }).click();
  const gpuSwitch = page.getByRole("button", { name: "过渡动画 GPU 加速" });
  await expect(gpuSwitch).toHaveAttribute("aria-pressed", "true");
  await gpuSwitch.click();
  await expect(gpuSwitch).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator('[data-gpu-motion="off"]')).toHaveCount(1);
  await gpuSwitch.click();
  await expect(gpuSwitch).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator('[data-gpu-motion="on"]')).toHaveCount(1);

  // Settings -> 常规 tab also exposes close-window behavior (最小化到托盘 / 完全退出)
  const trayOpt = page.getByRole("button", { name: "最小化到托盘" });
  const quitOpt = page.getByRole("button", { name: "完全退出" });
  await expect(trayOpt).toBeVisible();
  await expect(quitOpt).toBeVisible();
  await expect(trayOpt).toHaveClass(/bg-surface/);
  await quitOpt.click();
  await expect(quitOpt).toHaveClass(/bg-surface/);
  expect(await page.evaluate(() => window.localStorage.getItem("video-include.desktop-close-behavior"))).toBe("quit");
  await trayOpt.click();
  await expect(trayOpt).toHaveClass(/bg-surface/);
  expect(await page.evaluate(() => window.localStorage.getItem("video-include.desktop-close-behavior"))).toBe("tray");
  await page.keyboard.press("Escape");
});

test("orthogonal player toggle: auto-pause, hidden shortcuts, narrow keep-alive & recovery, citation toast, and menu arrow navigation", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await setupMockApi(page);
  await openSeries(page);

  // Instrument <video> to observe pause/play calls, currentTime retention, and DOM identity across toggles & resize
  const instrumented = await page.evaluate(() => {
    const video = document.querySelector('[data-b1-pane="player"] video');
    if (!video) return false;
    video.__b1KeepAliveToken = "orthogonal-video-alive";
    window.__videoStats = { playCalls: 0, pauseCalls: 0 };
    let fakePaused = false;
    let fakeTime = 42;
    Object.defineProperty(video, "paused", {
      configurable: true,
      get: () => fakePaused,
    });
    Object.defineProperty(video, "readyState", {
      configurable: true,
      get: () => 2,
    });
    Object.defineProperty(video, "duration", {
      configurable: true,
      get: () => 788,
    });
    Object.defineProperty(video, "currentTime", {
      configurable: true,
      get: () => fakeTime,
      set: (val) => { fakeTime = Number(val); },
    });
    video.pause = () => {
      window.__videoStats.pauseCalls += 1;
      fakePaused = true;
    };
    video.play = () => {
      window.__videoStats.playCalls += 1;
      fakePaused = false;
      return Promise.resolve();
    };
    return true;
  });
  expect(instrumented).toBe(true);

  // 1. Hide player via "P": auto-pauses, preserves currentTime, sets hidden + inert + aria-hidden
  await page.evaluate(() => document.activeElement?.blur?.());
  await page.keyboard.press("p");
  const playerPane = page.locator('[data-b1-pane="player"]');
  await expect(playerPane).toBeHidden();
  await expect(playerPane).toHaveAttribute("aria-hidden", "true");
  await expect(playerPane).toHaveAttribute("inert", "");
  const afterHide = await page.evaluate(() => ({
    ...window.__videoStats,
    time: document.querySelector('[data-b1-pane="player"] video')?.currentTime,
    token: document.querySelector('[data-b1-pane="player"] video')?.__b1KeepAliveToken,
  }));
  expect(afterHide.pauseCalls).toBeGreaterThanOrEqual(1);
  expect(afterHide.time).toBe(42);
  expect(afterHide.token).toBe("orthogonal-video-alive");

  // 2. While hidden, Space / ArrowRight must NOT trigger playback or seek
  // (Shift+N / Shift+P keep working while hidden and are covered in workspace-menus.spec.js)
  await page.keyboard.press("Space");
  await page.keyboard.press("ArrowRight");
  const afterHiddenKeys = await page.evaluate(() => ({
    ...window.__videoStats,
    time: document.querySelector('[data-b1-pane="player"] video')?.currentTime,
  }));
  expect(afterHiddenKeys.playCalls).toBe(0);
  expect(afterHiddenKeys.time).toBe(42);

  // 3. Re-show via "P": stays paused at 42s and removes inert / aria-hidden
  await page.keyboard.press("p");
  await expect(playerPane).toBeVisible();
  await expect(playerPane).not.toHaveAttribute("aria-hidden", "true");
  await expect(playerPane).not.toHaveAttribute("inert", "");
  const afterReshow = await page.evaluate(() => ({
    ...window.__videoStats,
    time: document.querySelector('[data-b1-pane="player"] video')?.currentTime,
  }));
  expect(afterReshow.playCalls).toBe(0);
  expect(afterReshow.time).toBe(42);

  // 4. Layout menu ArrowDown / Home / End keyboard navigation
  await page.getByRole("button", { name: "面板布局" }).click();
  const layoutMenu = page.getByRole("menu", { name: "面板布局" });
  await expect(layoutMenu).toBeVisible();
  const firstMenuItem = layoutMenu.locator('[role="menuitem"]:not(:disabled)').first();
  await firstMenuItem.focus();
  await page.keyboard.press("ArrowDown");
  const focusedAfterDown = await page.evaluate(() => document.activeElement?.textContent?.trim() ?? "");
  expect(focusedAfterDown).toContain("双栏");
  await page.keyboard.press("Home");
  const focusedAfterHome = await page.evaluate(() => document.activeElement?.textContent?.trim() ?? "");
  expect(focusedAfterHome).toContain("单栏");
  await page.keyboard.press("Escape");

  // 5. Hide player via "P" and switch to dual-pane WITHOUT 逐字稿 ("概括 + 笔记"), click citation [1]:
  //    must NOT pop open player, must NOT auto-play, and must show dual-action toast
  await page.evaluate(() => document.activeElement?.blur?.());
  await page.keyboard.press("p");
  await expect(page.locator('[data-b1-split="true"]')).toHaveAttribute("data-player-visible", "false");
  await page.getByRole("button", { name: "面板布局" }).click();
  await page.getByRole("menuitem", { name: "概括 + 笔记" }).click();
  await expect(page.locator('[data-b1-split="true"]')).toHaveAttribute("data-player-visible", "false");

  await page.locator("a.citation-marker", { hasText: "1" }).first().click();
  const locateToast = page.getByTestId("citation-locate-toast");
  await expect(locateToast).toBeVisible();
  await expect(locateToast).toContainText("引用 02:00 待定位");
  await expect(page.locator('[data-b1-split="true"]')).toHaveAttribute("data-player-visible", "false");
  expect(await page.evaluate(() => window.__videoStats.playCalls)).toBe(0);

  // Clicking "切至逐字稿定位" switches right pane to 逐字稿 without popping open player
  await locateToast.getByRole("button", { name: "切至逐字稿定位" }).click();
  await expect(locateToast).toContainText("已定位至逐字稿 02:00");
  await expect(page.locator('[data-b1-split="true"]')).toHaveAttribute("data-player-visible", "false");

  // Pressing "P" after a hidden citation seek must reveal the player PAUSED (not replay the consumed seek)
  await page.evaluate(() => document.activeElement?.blur?.());
  await page.keyboard.press("p");
  await expect(page.locator('[data-b1-split="true"]')).toHaveAttribute("data-player-visible", "true");
  expect(await page.evaluate(() => window.__videoStats.playCalls)).toBe(0);
  expect(await page.evaluate(() => document.querySelector('[data-b1-pane="player"] video')?.currentTime)).toBe(120);

  // Hide again -> click citation [1] (now with 逐字稿 open!) -> toast shows "已定位至逐字稿 02:00" -> click "展开看画面" plays
  await page.keyboard.press("p");
  await expect(page.locator('[data-b1-split="true"]')).toHaveAttribute("data-player-visible", "false");
  await page.locator("a.citation-marker", { hasText: "1" }).first().click();
  await expect(locateToast).toBeVisible();
  await expect(locateToast).toContainText("已定位至逐字稿 02:00");
  await locateToast.getByRole("button", { name: "展开看画面" }).click();
  await expect(page.locator('[data-b1-split="true"]')).toHaveAttribute("data-player-visible", "true");
  await expect(locateToast).toHaveCount(0);
  expect(await page.evaluate(() => window.__videoStats.playCalls)).toBeGreaterThanOrEqual(1);

  // Hide again -> Ctrl+K chapter jump must reveal & play the player without showing citationLocateToast
  await page.evaluate(() => document.activeElement?.blur?.());
  await page.keyboard.press("p");
  await expect(page.locator('[data-b1-split="true"]')).toHaveAttribute("data-player-visible", "false");
  const playCallsBeforePalette = await page.evaluate(() => window.__videoStats.playCalls);
  await page.keyboard.press("Control+k");
  const paletteDialog = page.getByRole("dialog", { name: "命令面板" });
  await expect(paletteDialog).toBeVisible();
  await paletteDialog.getByRole("combobox").fill("三区模型");
  await page.keyboard.press("Enter");
  await expect(paletteDialog).toHaveCount(0);
  await expect(page.locator('[data-b1-split="true"]')).toHaveAttribute("data-player-visible", "true");
  await expect(locateToast).toHaveCount(0);
  expect(await page.evaluate(() => window.__videoStats.playCalls)).toBeGreaterThan(playCallsBeforePalette);

  // 6. Desktop hidden -> Narrow single-pane -> 1-step toggle, citation reveal, & <video> keep-alive
  await page.evaluate(() => document.activeElement?.blur?.());
  await page.keyboard.press("p");
  await expect(page.locator('[data-b1-split="true"]')).toHaveAttribute("data-player-visible", "false");
  await page.getByRole("button", { name: "面板布局" }).click();
  await page.getByRole("menuitem", { name: /^单栏/ }).click();
  await expect(page.locator('[data-b1-split="true"]')).toHaveAttribute("data-player-visible", "false");

  await page.setViewportSize({ width: 700, height: 900 });
  await expect(page.locator('[data-b1-single-pane="true"]')).toBeVisible();
  expect(await page.evaluate(() => document.querySelector('[data-b1-pane="player"] video')?.__b1KeepAliveToken)).toBe("orthogonal-video-alive");

  // Top toolbar icon toggle is available on narrow viewport and recovers the player in 1 click
  await page.getByRole("button", { name: "显示播放器" }).click();
  await expect(page.locator('[data-b1-split="true"]')).toHaveAttribute("data-player-visible", "true");
  await expect(playerPane).toBeVisible();
  await expect(page.getByRole("button", { name: "显示播放器" })).toHaveAttribute("aria-pressed", "true");
  expect(await page.evaluate(() => document.querySelector('[data-b1-pane="player"] video')?.__b1KeepAliveToken)).toBe("orthogonal-video-alive");

  // Single-pane "P" switches back to content in 1 press without clobbering persisted desktop playerVisible
  await page.evaluate(() => document.activeElement?.blur?.());
  await page.keyboard.press("p");
  await expect(playerPane).toBeHidden();
  await expect(page.getByRole("button", { name: "显示播放器" })).toHaveAttribute("aria-pressed", "false");

  // On narrow content view, switch to AI 概括 and click citation [1] -> pops locate toast, and "展开看画面" switches to player & plays
  await page.locator('[role="tablist"][aria-label="内容工具切换"]').getByRole("tab", { name: "AI 概括" }).click();
  const playCallsBeforeNarrowReveal = await page.evaluate(() => window.__videoStats.playCalls);
  await page.locator("a.citation-marker", { hasText: "1" }).first().click();
  await expect(locateToast).toBeVisible();
  await locateToast.getByRole("button", { name: "展开看画面" }).click();
  await expect(playerPane).toBeVisible();
  await expect(locateToast).toHaveCount(0);
  expect(await page.evaluate(() => window.__videoStats.playCalls)).toBeGreaterThan(playCallsBeforeNarrowReveal);

  // Switch back to content pane via P, then widen to desktop 1440px: desktop player stays visible & mounted
  await page.evaluate(() => document.activeElement?.blur?.());
  await page.keyboard.press("p");
  await expect(playerPane).toBeHidden();
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(playerPane).toBeVisible();
  expect(await page.evaluate(() => document.querySelector('[data-b1-pane="player"] video')?.__b1KeepAliveToken)).toBe("orthogonal-video-alive");
});
