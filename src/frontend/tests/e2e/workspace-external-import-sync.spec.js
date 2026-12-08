import { test, expect } from "@playwright/test";

const WORKSPACE = { id: "workspace-demo", title: "VSummary" };

const IMPORTED_VIDEO = {
  id: "video-import-1",
  title: "另一个窗口导入的视频",
  source_name: "BV1import.mp4",
  source_type: "video",
  processed: false,
  has_transcript: false,
  status: "linked",
  is_linked: true,
  source_id: "BV1import",
  item_index: 1,
  source_url: "https://www.bilibili.com/video/BV1import",
  provider: "bilibili",
  cover_url: "",
  duration_seconds: 180,
  updated_at: "2026-12-08T00:00:00Z",
};

function emptyLibrary() {
  return { workspace: WORKSPACE, series: [] };
}

function importedLibrary() {
  return {
    workspace: WORKSPACE,
    series: [{
      id: "series-bilibili-inbox",
      title: "B站导入",
      kind: "bilibili_inbox",
      is_linked: true,
      is_agent_managed: true,
      source_url: "",
      videos: [IMPORTED_VIDEO],
    }],
  };
}

function activeJob() {
  return {
    job_id: "job-import-1",
    resource: { type: "video", id: IMPORTED_VIDEO.id },
    operation: "process_agent_video",
    status: "running",
  };
}

async function setupMockApi(page, isImported) {
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;
    if (!pathname.startsWith("/api/")) return route.continue();
    const json = (payload, status = 200) =>
      route.fulfill({ status, contentType: "application/json", body: JSON.stringify(payload) });

    if (pathname === "/api/health") return json({ status: "ok" });
    if (pathname === "/api/videos") return json(isImported() ? importedLibrary() : emptyLibrary());
    if (pathname === "/api/jobs") {
      return json({ total: isImported() ? 1 : 0, items: isImported() ? [activeJob()] : [] });
    }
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
      return json({
        range: "7d",
        total: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
        by_category: [],
        by_provider: [],
        recent: [],
        timeline: [],
      });
    }
    if (pathname === "/api/workspace/index/status") {
      return json({ index_state: "ready", status: "idle", requested_revision: 1, sequence: 1 });
    }
    if (pathname === "/api/agent/session/recover") return json({ messages: [], sessions: [] });
    if (pathname === "/api/agent/context/usage") {
      return json({ total_tokens: 0, max_tokens: 128000, usage_ratio: 0 });
    }
    if (pathname.startsWith("/api/asr/") || pathname === "/api/rag/models") return json([]);
    return json({});
  });
}

test("desktop home picks up a browser-extension import without reloading the page", async ({ page }) => {
  let imported = false;
  await setupMockApi(page, () => imported);

  await page.goto("/");
  await expect(page.getByRole("heading", { name: "把视频变成能检索、能提问的笔记" })).toBeVisible();
  await page.evaluate(() => {
    window.__vsummaryStillLoaded = true;
  });

  imported = true;
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));

  await expect(page.getByRole("button", { name: "打开B站导入" })).toBeVisible({ timeout: 10000 });
  await expect(page.getByText("处理中 1")).toBeVisible();
  await expect(page.getByText(IMPORTED_VIDEO.title)).toBeVisible();
  expect(await page.evaluate(() => window.__vsummaryStillLoaded)).toBe(true);
});

test("desktop home receives instant SSE import and real job progress without focus or 5s wait", async ({ page }) => {
  let imported = false;
  await setupMockApi(page, () => imported);
  await page.exposeFunction("__markImported", () => {
    imported = true;
  });
  await page.addInitScript((videoId) => {
    const originalFetch = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input?.url ?? "";
      if (url.includes("/api/workspace/events")) {
        const encoder = new TextEncoder();
        const initial = JSON.stringify({ library_version: "v1", jobs_version: "j0", active_jobs: [] });
        const updated = JSON.stringify({
          library_version: "v2",
          jobs_version: "j1",
          active_jobs: [{
            job_id: "job-import-1",
            resource: { type: "video", id: videoId },
            operation: "process_agent_video",
            status: "running",
            stage: "transcribe",
            progress: 62,
            detail: "正在识别讲话并转换为文字",
            sequence: 3,
          }],
        });
        const stream = new ReadableStream({
          start(controller) {
            controller.enqueue(encoder.encode(`event: workspace\ndata: ${initial}\n\n`));
            setTimeout(async () => {
              await window.__markImported();
              controller.enqueue(encoder.encode(`event: workspace\ndata: ${updated}\n\n`));
            }, 50);
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        });
      }
      return originalFetch(input, init);
    };
  }, IMPORTED_VIDEO.id);

  await page.goto("/");
  await expect(page.getByRole("button", { name: "打开B站导入" })).toBeVisible({ timeout: 3000 });
  await expect(page.getByText("处理中 1")).toBeVisible();
  await expect(page.getByText("62%")).toBeVisible();
  await expect(page.getByText("正在识别讲话并转换为文字")).toBeVisible();
});
