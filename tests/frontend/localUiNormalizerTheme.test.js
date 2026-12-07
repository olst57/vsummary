import { describe, expect, it } from "vitest";
import { normalizeUiSettings } from "@src/local-features/workspace/model/localUiNormalizer";

describe("normalizeUiSettings theme", () => {
  it("preserves the follow-system setting instead of forcing light", () => {
    expect(normalizeUiSettings({ theme: "system" }).theme).toBe("system");
  });

  it("preserves explicit light and dark", () => {
    expect(normalizeUiSettings({ theme: "light" }).theme).toBe("light");
    expect(normalizeUiSettings({ theme: "dark" }).theme).toBe("dark");
  });

  it("falls back to light for unknown values", () => {
    expect(normalizeUiSettings({ theme: "solarized" }).theme).toBe("light");
    expect(normalizeUiSettings({}).theme).toBe("light");
  });

  it("survives a normalize round-trip used by every settings load", () => {
    const once = normalizeUiSettings({ theme: "system" });
    expect(normalizeUiSettings(once).theme).toBe("system");
  });
});
