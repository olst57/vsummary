import { test, expect } from "@playwright/test";

function makeVideosPayload(count = 20) {
  const videos = Array.from({ length: count }, (_, idx) => ({
    id: `video-${idx + 1}`,
    title: `测试视频 ${idx + 1}`,
    source_name: `video-${idx + 1}.mp4`,
    source_type: "video",
    processed: true,
    has_transcript: true,
    status: "ready",
    is_linked: true,
    source_id: `BV1test${idx + 1}`,
    item_index: idx + 1,
    source_url: `https://www.bilibili.com/video/BV1test${idx + 1}`,
    provider: "bilibili",
    cover_url: "",
    duration_seconds: 120,
    updated_at: "2026-12-08T00:00:00Z",
  }));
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
        videos,
      },
    ],
  };
}

async function setupMockApi(page, { theme = "light" } = {}) {
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;
    if (!pathname.startsWith("/api/")) return route.continue();
    const json = (payload, status = 200) =>
      route.fulfill({ status, contentType: "application/json", body: JSON.stringify(payload) });

    if (pathname === "/api/health") return json({ status: "ok" });
    if (pathname === "/api/videos") return json(makeVideosPayload());
    if (pathname === "/api/settings") return json({ theme });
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
    if (pathname.endsWith("/notes")) return json({ notes: [] });
    if (pathname.endsWith("/tools")) {
      return json({
        preview: { available: false, generated: false },
        overview: { available: true, generated: true },
        ai_summary: { available: false, generated: false },
        mindmap: { available: false, generated: false },
        knowledge_cards: { available: false, generated: false },
        study_plan: { available: false, generated: false },
        courseware: { available: false, generated: false },
      });
    }
    if (pathname.endsWith("/summary")) {
      return json({
        title: "测试视频 1",
        tldr: "一句话概括",
        sections: [],
        markdown: "# 概览",
      });
    }
    if (pathname.endsWith("/generate/status")) {
      return json({ task_id: "t1", job_id: null, snapshot: { status: "idle", stage: "idle", progress: 0 } });
    }
    if (pathname === "/api/agent/session/recover") return json({ messages: [], sessions: [] });
    if (pathname === "/api/agent/context/usage") return json({ total_tokens: 0, max_tokens: 128000, usage_ratio: 0 });
    if (pathname.startsWith("/api/asr/") || pathname === "/api/rag/models" || pathname === "/api/jobs") return json([]);
    return json({});
  });
}

async function openBilibiliSeries(page, { narrow = false } = {}) {
  await page.goto("/");
  await page.getByRole("button", { name: "打开B站导入" }).click();
  await expect(page.locator("main")).toBeVisible();
  if (narrow) {
    const toggleBtn = page.getByRole("button", { name: /展开视频列表|打开视频列表/ }).first();
    await toggleBtn.click();
  }
  await expect(page.locator("aside")).toBeVisible();
}

test("desktop 1440x900 shared single-card split geometry, collapse, theme borders, and hit-test", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await setupMockApi(page, { theme: "light" });
  await openBilibiliSeries(page);

  const metrics = await page.evaluate(() => {
    const aside = document.querySelector("aside");
    const main = document.querySelector("main");
    const separator = document.querySelector('[role="separator"]');
    const card = aside.parentElement;
    const asideRect = aside.getBoundingClientRect();
    const mainRect = main.getBoundingClientRect();
    const midY = Math.round((asideRect.top + asideRect.bottom) / 2);
    const hitInside = document.elementFromPoint(asideRect.right - 4.5, midY);
    const hitOutside = document.elementFromPoint(asideRect.right + 3, midY);
    const asideStyle = getComputedStyle(aside);
    const cardStyle = getComputedStyle(card);
    return {
      asideWidth: Math.round(asideRect.width),
      gapBetween: Math.round(mainRect.left - asideRect.right),
      mainOffsetWidth: main.offsetWidth,
      mainClientWidth: main.clientWidth,
      asideBorderRightWidth: asideStyle.borderRightWidth,
      asideBorderRightColor: asideStyle.borderRightColor,
      cardBorderRadius: cardStyle.borderRadius,
      cardBoxShadow: cardStyle.boxShadow,
      ariaValuemin: separator.getAttribute("aria-valuemin"),
      ariaValuenow: separator.getAttribute("aria-valuenow"),
      ariaValuemax: separator.getAttribute("aria-valuemax"),
      hitInsideIsSeparator: Boolean(hitInside && separator.contains(hitInside)),
      hitOutsideIsSeparator: Boolean(hitOutside && separator.contains(hitOutside)),
    };
  });

  expect(metrics.asideWidth).toBe(320);
  expect(metrics.gapBetween).toBe(0);
  expect(metrics.mainOffsetWidth).toBe(1094);
  expect(metrics.mainClientWidth).toBe(1094);
  expect(metrics.asideBorderRightWidth).toBe("1px");
  expect(metrics.ariaValuemin).toBe("260");
  expect(metrics.ariaValuenow).toBe("320");
  expect(metrics.ariaValuemax).toBe("1120");
  expect(Number(metrics.ariaValuenow)).toBeLessThanOrEqual(Number(metrics.ariaValuemax));
  expect(metrics.cardBoxShadow).not.toBe("none");
  expect(metrics.cardBoxShadow).not.toContain("0px 0px 0px 0px");
  expect(metrics.hitInsideIsSeparator).toBe(false);
  expect(metrics.hitOutsideIsSeparator).toBe(true);
  console.log("ARIA_CHECK", JSON.stringify({
    valuemin: metrics.ariaValuemin,
    valuenow: metrics.ariaValuenow,
    valuemax: metrics.ariaValuemax,
  }));

  // Dark theme border & shadow check (wait for 300ms transition-all)
  await page.evaluate(() => {
    document.documentElement.classList.add("dark");
  });
  await page.waitForTimeout(400);
  const darkMetrics = await page.evaluate(() => {
    const aside = document.querySelector("aside");
    return {
      borderRightColor: getComputedStyle(aside).borderRightColor,
      cardBoxShadow: getComputedStyle(aside.parentElement).boxShadow,
    };
  });
  expect(darkMetrics.borderRightColor).not.toBe(metrics.asideBorderRightColor);
  expect(darkMetrics.cardBoxShadow).not.toBe("none");
  expect(darkMetrics.cardBoxShadow).not.toContain("0px 0px 0px 0px");
  expect(darkMetrics.cardBoxShadow).not.toBe(metrics.cardBoxShadow);
  console.log("SHADOW_CHECK", JSON.stringify({ light: metrics.cardBoxShadow, dark: darkMetrics.cardBoxShadow }));

  // Collapse sidebar and verify main fills 1414 (1440 - 2*12 - 2*1)
  await page.getByRole("button", { name: "收起视频列表" }).click();
  await page.waitForTimeout(350);
  const collapsed = await page.evaluate(() => {
    const main = document.querySelector("main");
    return {
      separatorCount: document.querySelectorAll('[role="separator"][aria-label="调整来源列表宽度"]').length,
      mainOffsetWidth: main.offsetWidth,
    };
  });
  expect(collapsed.separatorCount).toBe(0);
  expect(collapsed.mainOffsetWidth).toBe(1414);
});

test("narrow viewports (390, 767, 768) do not clip overlay sidebar or cause horizontal overflow", async ({ page }) => {
  await setupMockApi(page, { theme: "light" });

  // 390x844
  await page.setViewportSize({ width: 390, height: 844 });
  await openBilibiliSeries(page, { narrow: true });
  await page.waitForTimeout(350);
  const narrow390 = await page.evaluate(() => {
    const aside = document.querySelector("aside");
    const rect = aside.getBoundingClientRect();
    const card = aside.parentElement;
    return {
      asideLeft: Math.round(rect.left),
      asideTop: Math.round(rect.top),
      asideWidth: Math.round(rect.width),
      asideHeight: Math.round(rect.height),
      docScrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
      cardBorderRadius: getComputedStyle(card).borderRadius,
    };
  });
  expect(narrow390.asideLeft).toBe(0);
  expect(narrow390.asideTop).toBe(0);
  expect(narrow390.asideWidth).toBe(390);
  expect(narrow390.asideHeight).toBe(844);
  expect(narrow390.docScrollWidth).toBeLessThanOrEqual(narrow390.innerWidth);
  expect(narrow390.cardBorderRadius).toBe("0px");

  // 767x900 (still narrow)
  await page.setViewportSize({ width: 767, height: 900 });
  await page.waitForTimeout(200);
  const narrow767 = await page.evaluate(() => {
    const aside = document.querySelector("aside");
    const rect = aside.getBoundingClientRect();
    return {
      asideWidth: Math.round(rect.width),
      asideHeight: Math.round(rect.height),
      docScrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
      cardBorderRadius: getComputedStyle(aside.parentElement).borderRadius,
    };
  });
  expect(narrow767.asideWidth).toBe(767);
  expect(narrow767.asideHeight).toBe(900);
  expect(narrow767.docScrollWidth).toBeLessThanOrEqual(narrow767.innerWidth);
  expect(narrow767.cardBorderRadius).toBe("0px");

  // 768x900 (md breakpoint: restores single split card)
  await page.setViewportSize({ width: 768, height: 900 });
  await page.waitForTimeout(250);
  const wide768 = await page.evaluate(() => {
    const aside = document.querySelector("aside");
    const main = document.querySelector("main");
    const card = aside.parentElement;
    return {
      cardBorderRadius: getComputedStyle(card).borderRadius,
      asideWidth: Math.round(aside.getBoundingClientRect().width),
      gapBetween: Math.round(main.getBoundingClientRect().left - aside.getBoundingClientRect().right),
      docScrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    };
  });
  expect(wide768.cardBorderRadius).not.toBe("0px");
  expect(wide768.gapBetween).toBe(0);
  expect(wide768.docScrollWidth).toBeLessThanOrEqual(wide768.innerWidth);
});
