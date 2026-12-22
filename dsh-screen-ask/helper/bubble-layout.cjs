'use strict';
/**
 * 浮窗尺寸纯逻辑（UMD）：渲染进程（window.BubbleLayout）与 Node 单测（require）共用。
 * 目标：内容变化时窗口高度必须完整包住整个 #stack（toast / menu / main / bubble），不能裁切显示框。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.BubbleLayout = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const WINDOW_MAX_HEIGHT = 760;
  const WINDOW_MIN_HEIGHT = 72;
  const WINDOW_VERTICAL_MARGIN = 16;
  const MAIN_MIN_HEIGHT = 120;

  /** 根据内容总高度计算窗口高度，夹在 [72, 760] 之间。 */
  function windowHeightFor(stackHeight, options) {
    const opts = options || {};
    const max = Number.isFinite(Number(opts.maxHeight)) ? Number(opts.maxHeight) : WINDOW_MAX_HEIGHT;
    const margin = Number.isFinite(Number(opts.margin)) ? Number(opts.margin) : WINDOW_VERTICAL_MARGIN;
    const min = Number.isFinite(Number(opts.minHeight)) ? Number(opts.minHeight) : WINDOW_MIN_HEIGHT;
    const raw = Math.ceil(Number(stackHeight) || 0) + margin;
    return Math.max(min, Math.min(max, raw));
  }

  /**
   * 当气泡、菜单、toast 等一起把 #stack 顶到超过窗口最大高度时，
   * 给可滚动的 .main 计算一个上限，让整张卡片仍完整落在窗口内（内容改为在卡片内滚动）。
   * 不需要压缩时返回 null（由调用方清除内联 max-height，交回 CSS）。
   */
  function mainMaxHeightFor(input) {
    const data = input || {};
    if (!data.mainVisible) return null;
    const stackHeight = Number(data.stackHeight);
    const mainHeight = Number(data.mainHeight);
    if (!Number.isFinite(stackHeight) || !Number.isFinite(mainHeight) || mainHeight <= 0) return null;
    const limit = WINDOW_MAX_HEIGHT - WINDOW_VERTICAL_MARGIN;
    if (stackHeight <= limit + 0.01) return null;
    const overflow = stackHeight - limit;
    const target = Math.max(MAIN_MIN_HEIGHT, Math.floor(mainHeight - overflow));
    return target < mainHeight - 0.01 ? target : null;
  }

  /**
   * 追问提交后，计算把新追问轮次滚动到吸顶标题栏下方所需的 main.scrollTop。
   * 使用视口坐标（getBoundingClientRect）与当前 scrollTop，避免 offsetParent 偏移误差。
   */
  function scrollTopForReveal(input) {
    const data = input || {};
    const scrollTop = Number(data.scrollTop);
    const cardTop = Number(data.cardTop);
    const headBottom = Number(data.headBottom);
    const scrollHeight = Number(data.scrollHeight);
    const clientHeight = Number(data.clientHeight);
    const gap = Number.isFinite(Number(data.gap)) ? Number(data.gap) : 8;
    if (![scrollTop, cardTop, headBottom, scrollHeight, clientHeight].every((n) => Number.isFinite(n))) return null;
    const desired = scrollTop + cardTop - headBottom - gap;
    const max = Math.max(0, scrollHeight - clientHeight);
    return Math.max(0, Math.min(max, desired));
  }

  return {
    WINDOW_MAX_HEIGHT, WINDOW_MIN_HEIGHT, WINDOW_VERTICAL_MARGIN, MAIN_MIN_HEIGHT,
    windowHeightFor, mainMaxHeightFor, scrollTopForReveal,
  };
});
