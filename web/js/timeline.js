/**
 * 单小时录像轨道。
 *
 * 把一小时内所有片段按真实时间位置铺成一条带子：有录像的地方是实心条，
 * 缺片的地方留空（摄像头暂停或丢帧）。支持点击跳转、拖拽预览、悬浮提示时间。
 */

import { formatClock } from "./format.js";

const COLORS = {
  trackBg: "#1a232c",
  trackGap: "#141c23",
  covered: "#43d6b3",
  coveredTop: "#5ceecb",
  border: "#2b3742",
  tick: "#38454f",
  label: "#6d7c8a",
  playhead: "#ffffff",
  hover: "#8fa0af",
};

const PAD_X = 8;
const BAR_Y = 30;
const BAR_H = 34;

export class Timeline {
  /**
   * @param {{ canvas: HTMLCanvasElement, tip: HTMLElement,
   *           onSeek: (epoch:number)=>void, onHover?: (epoch:number|null)=>void }} options
   */
  constructor(options) {
    this.canvas = options.canvas;
    this.tip = options.tip;
    this.onSeek = options.onSeek || (() => {});
    this.onHover = options.onHover || (() => {});

    this.ctx = this.canvas.getContext("2d");
    this.start = 0;
    this.end = 3600;
    this.clips = [];
    this.segments = [];
    this.playhead = null;
    this.hoverEpoch = null;
    this.dragging = false;
    this._raf = null;

    this._bindPointer();
    this._watchResize();
  }

  // -------------------------------------------------------------- 数据

  setRange(start, end) {
    this.start = start;
    this.end = Math.max(end, start + 1);
    this._schedule();
  }

  setClips(clips) {
    this.clips = (clips || []).slice().sort((a, b) => a.epoch - b.epoch);
    this.segments = buildSegments(this.clips);
    this._schedule();
  }

  setPlayhead(epoch) {
    if (this.playhead === epoch) return;
    this.playhead = epoch;
    this._schedule();
  }

  // -------------------------------------------------------------- 绘制

  _watchResize() {
    if (typeof ResizeObserver === "undefined") return;
    this._observer = new ResizeObserver(() => this._schedule());
    this._observer.observe(this.canvas);
  }

  _schedule() {
    if (this._raf) return;
    this._raf = requestAnimationFrame(() => {
      this._raf = null;
      this._draw();
    });
  }

  _x(epoch, width) {
    const usable = Math.max(width - PAD_X * 2, 1);
    const ratio = (epoch - this.start) / (this.end - this.start);
    return PAD_X + ratio * usable;
  }

  _draw() {
    const canvas = this.canvas;
    const cssWidth = canvas.clientWidth;
    const cssHeight = canvas.clientHeight;
    if (!cssWidth || !cssHeight) return;

    const dpr = window.devicePixelRatio || 1;
    const pixelWidth = Math.round(cssWidth * dpr);
    const pixelHeight = Math.round(cssHeight * dpr);
    if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
      canvas.width = pixelWidth;
      canvas.height = pixelHeight;
    }

    const ctx = this.ctx;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssWidth, cssHeight);

    // 轨道底
    roundRect(ctx, PAD_X, BAR_Y, cssWidth - PAD_X * 2, BAR_H, 7);
    ctx.fillStyle = COLORS.trackBg;
    ctx.fill();

    // 空档斜纹（先画，让有录像的实心条覆盖它）
    ctx.save();
    ctx.beginPath();
    roundRectPath(ctx, PAD_X, BAR_Y, cssWidth - PAD_X * 2, BAR_H, 7);
    ctx.clip();
    ctx.strokeStyle = COLORS.trackGap;
    ctx.lineWidth = 1;
    for (let x = PAD_X - BAR_H; x < cssWidth; x += 9) {
      ctx.beginPath();
      ctx.moveTo(x, BAR_Y + BAR_H);
      ctx.lineTo(x + BAR_H, BAR_Y);
      ctx.stroke();
    }
    ctx.restore();

    // 有录像的区间
    for (const segment of this.segments) {
      const x1 = this._x(segment.start, cssWidth);
      const x2 = this._x(segment.end, cssWidth);
      if (x2 - x1 < 0.5) continue;
      const w = Math.max(x2 - x1, 1);

      roundRect(ctx, x1, BAR_Y, w, BAR_H, 5);
      const gradient = ctx.createLinearGradient(0, BAR_Y, 0, BAR_Y + BAR_H);
      gradient.addColorStop(0, COLORS.coveredTop);
      gradient.addColorStop(1, COLORS.covered);
      ctx.fillStyle = gradient;
      ctx.fill();
    }

    // 边框
    ctx.strokeStyle = COLORS.border;
    ctx.lineWidth = 1;
    roundRect(ctx, PAD_X + 0.5, BAR_Y + 0.5, cssWidth - PAD_X * 2 - 1, BAR_H - 1, 7);
    ctx.stroke();

    // 刻度
    this._drawTicks(ctx, cssWidth);

    // 悬浮预览线
    if (this.hoverEpoch !== null && this.hoverEpoch >= this.start && this.hoverEpoch <= this.end) {
      const x = this._x(this.hoverEpoch, cssWidth);
      ctx.strokeStyle = COLORS.hover;
      ctx.globalAlpha = 0.55;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(x, BAR_Y - 6);
      ctx.lineTo(x, BAR_Y + BAR_H + 6);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.globalAlpha = 1;
    }

    // 播放头
    if (this.playhead !== null && this.playhead >= this.start && this.playhead <= this.end) {
      const x = this._x(this.playhead, cssWidth);
      ctx.fillStyle = COLORS.trackGap;
      ctx.fillRect(x - 0.75, BAR_Y + 3, 1.5, BAR_H - 6);
      ctx.strokeStyle = COLORS.playhead;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(x, BAR_Y - 4);
      ctx.lineTo(x, BAR_Y + BAR_H + 4);
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(x, BAR_Y - 7, 3.5, 0, Math.PI * 2);
      ctx.fillStyle = COLORS.playhead;
      ctx.fill();
    }
  }

  _drawTicks(ctx, cssWidth) {
    ctx.fillStyle = COLORS.label;
    ctx.font = '11px ui-monospace, "Cascadia Mono", Consolas, monospace';
    ctx.textBaseline = "middle";

    for (let minute = 0; minute <= 60; minute += 5) {
      const epoch = this.start + (minute / 60) * (this.end - this.start);
      const x = this._x(epoch, cssWidth);
      const major = minute % 15 === 0;

      ctx.strokeStyle = COLORS.tick;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, BAR_Y + BAR_H + 2);
      ctx.lineTo(x, BAR_Y + BAR_H + (major ? 9 : 5));
      ctx.stroke();

      if (major) {
        const text = formatClock(epoch).slice(0, 5);
        if (minute === 0) {
          ctx.textAlign = "left";
          ctx.fillText(text, x, BAR_Y + BAR_H + 20);
        } else if (minute === 60) {
          ctx.textAlign = "right";
          ctx.fillText(text, x, BAR_Y + BAR_H + 20);
        } else {
          ctx.textAlign = "center";
          ctx.fillText(text, x, BAR_Y + BAR_H + 20);
        }
      }
    }
    ctx.textAlign = "left";
  }

  // -------------------------------------------------------------- 交互

  _bindPointer() {
    const canvas = this.canvas;

    canvas.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      this.dragging = true;
      canvas.setPointerCapture(event.pointerId);
      this._updateHover(event);
      event.preventDefault();
    });

    canvas.addEventListener("pointermove", (event) => {
      this._updateHover(event);
    });

    canvas.addEventListener("pointerup", (event) => {
      if (!this.dragging) return;
      this.dragging = false;
      try {
        canvas.releasePointerCapture(event.pointerId);
      } catch (error) {
        /* 指针已消失，忽略 */
      }
      const epoch = this._timeAt(event);
      if (epoch !== null) {
        this.onSeek(epoch);
      }
    });

    canvas.addEventListener("pointercancel", () => {
      this.dragging = false;
      this.hoverEpoch = null;
      this._hideTip();
      this._schedule();
    });

    canvas.addEventListener("pointerleave", () => {
      if (this.dragging) return;
      this.hoverEpoch = null;
      this._hideTip();
      this._schedule();
    });
  }

  _updateHover(event) {
    const epoch = this._timeAt(event);
    this.hoverEpoch = epoch;

    if (epoch === null) {
      this._hideTip();
    } else {
      this._showTip(event, epoch);
    }
    this._schedule();
  }

  _timeAt(event) {
    const rect = this.canvas.getBoundingClientRect();
    const x = event.clientX - rect.left;
    if (x < PAD_X || x > rect.width - PAD_X) return null;
    const usable = rect.width - PAD_X * 2;
    const ratio = (x - PAD_X) / Math.max(usable, 1);
    return Math.round(this.start + ratio * (this.end - this.start));
  }

  _showTip(event, epoch) {
    const tip = this.tip;
    if (!tip) return;
    const rect = this.canvas.getBoundingClientRect();
    const wrapRect = tip.parentElement.getBoundingClientRect();
    const left = event.clientX - wrapRect.left;
    const covered = this._isCovered(epoch);
    tip.textContent = formatClock(epoch) + (covered ? "" : " · 无录像");
    tip.classList.toggle("unavailable", !covered);
    tip.style.left = `${Math.min(Math.max(left, 60), wrapRect.width - 60)}px`;
    tip.hidden = false;
  }

  _hideTip() {
    if (this.tip) this.tip.hidden = true;
  }

  _isCovered(epoch) {
    for (const segment of this.segments) {
      if (epoch >= segment.start && epoch < segment.end) return true;
    }
    return false;
  }
}

/** 把相邻片段合并成连续区间；间隔小于 70 秒视为连续录像。 */
export function buildSegments(clips) {
  const segments = [];
  for (const clip of clips) {
    const start = Number(clip.epoch);
    const duration = Number.isFinite(Number(clip.duration)) && Number(clip.duration) > 0
      ? Number(clip.duration)
      : 60;
    const end = start + duration;
    const last = segments[segments.length - 1];
    if (last && start <= last.end + 10) {
      last.end = Math.max(last.end, end);
    } else {
      segments.push({ start, end });
    }
  }
  return segments;
}

function roundRectPath(ctx, x, y, width, height, radius) {
  const r = Math.min(radius, width / 2, height / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + width - r, y);
  ctx.quadraticCurveTo(x + width, y, x + width, y + r);
  ctx.lineTo(x + width, y + height - r);
  ctx.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
  ctx.lineTo(x + r, y + height);
  ctx.quadraticCurveTo(x, y + height, x, y + height - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function roundRect(ctx, x, y, width, height, radius) {
  roundRectPath(ctx, x, y, width, height, radius);
}
