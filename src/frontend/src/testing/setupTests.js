import "@testing-library/jest-dom/vitest";
import { vi } from "vitest";

// Node 26 exposes an experimental WebStorage stub whose methods are unavailable
// unless --localstorage-file is passed, which breaks jsdom tests reading window.localStorage.
function createMemoryStorage() {
  const store = new Map();
  return {
    get length() {
      return store.size;
    },
    key(index) {
      return Array.from(store.keys())[index] ?? null;
    },
    getItem(key) {
      const k = String(key);
      return store.has(k) ? store.get(k) : null;
    },
    setItem(key, value) {
      store.set(String(key), String(value));
    },
    removeItem(key) {
      store.delete(String(key));
    },
    clear() {
      store.clear();
    },
  };
}

function ensureStorage(target, prop) {
  let usable = false;
  try {
    usable = typeof target?.[prop]?.getItem === "function" && typeof target?.[prop]?.setItem === "function";
  } catch {
    usable = false;
  }
  if (!usable && target) {
    Object.defineProperty(target, prop, {
      value: createMemoryStorage(),
      configurable: true,
      writable: true,
    });
  }
}

ensureStorage(globalThis, "localStorage");
ensureStorage(globalThis, "sessionStorage");
if (typeof window !== "undefined") {
  ensureStorage(window, "localStorage");
  ensureStorage(window, "sessionStorage");
}

HTMLCanvasElement.prototype.getContext = vi.fn(function getContext(type) {
  if (type !== "2d") {
    return null;
  }
  return {
    canvas: this,
    save: vi.fn(),
    restore: vi.fn(),
    scale: vi.fn(),
    rotate: vi.fn(),
    translate: vi.fn(),
    setTransform: vi.fn(),
    resetTransform: vi.fn(),
    clearRect: vi.fn(),
    fillRect: vi.fn(),
    strokeRect: vi.fn(),
    beginPath: vi.fn(),
    closePath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    bezierCurveTo: vi.fn(),
    quadraticCurveTo: vi.fn(),
    arc: vi.fn(),
    rect: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    clip: vi.fn(),
    fillText: vi.fn(),
    strokeText: vi.fn(),
    setLineDash: vi.fn(),
    getLineDash: vi.fn(() => []),
    measureText: vi.fn((text) => ({ width: String(text).length * 6 })),
    createLinearGradient: vi.fn(() => ({
      addColorStop: vi.fn(),
    })),
  };
});

global.ResizeObserver = class ResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
};

