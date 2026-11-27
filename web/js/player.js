/**
 * 切片播放器。
 *
 * 小米摄像头把录像切成一个个约 60 秒的 mp4，本模块把它们伪装成一条连续时间轴：
 * 外部只给"绝对时间（epoch 秒）"，由播放器自己找到对应片段、定位、并在播完后
 * 自动接上一片。
 *
 * 所有异步加载都带 token 校验：快速拖动时旧请求不会覆盖新状态。
 */

const DEFAULT_CLIP_SECONDS = 60;
const LOAD_TIMEOUT_MS = 25_000;
const END_GUARD = 0.12; // 避免 seek 到片段末帧边界导致立刻 ended

export class Player {
  /**
   * @param {HTMLVideoElement} video
   * @param {{
   *   buildUrl: (clip: object, offsetSeconds: number) => string,
   *   onChange: (event: object) => void,
   *   streamMode?: boolean
   * }} options
   *
   * streamMode：浏览器解不了 H.265 时，由服务端把片段实时转成 H.264 以流的形式吐出。
   * 这种响应没有总长度、不可随机 seek，因此每次定位都是"重新请求一段流"，播放器
   * 用 baseOffset 记录这段流是从片段内第几秒开始的，对外仍然表现为连续时间轴。
   */
  constructor(video, options) {
    this.video = video;
    this.buildUrl = options.buildUrl;
    this.onChange = options.onChange || (() => {});
    this.streamMode = Boolean(options.streamMode);

    this.clips = [];
    this.index = -1;
    this.loaded = false;
    this.loadToken = 0;
    this._pending = null;
    this._bound = false;
    this._handlers = {};
    this._atEnd = false;
    this._baseOffset = 0;
    this.rate = 1;

    this._bind();
  }

  // -------------------------------------------------------------- 事件

  _bind() {
    const video = this.video;
    this._handlers = {
      timeupdate: () => this._emitTime(),
      play: () => this.onChange({ type: "play" }),
      pause: () => this.onChange({ type: "pause" }),
      ended: () => this._handleEnded(),
      error: () => this._handleError(),
      waiting: () => this.onChange({ type: "buffering", buffering: true }),
      playing: () => this.onChange({ type: "buffering", buffering: false }),
      loadedmetadata: () => {
        const pending = this._pending;
        if (pending) {
          this._pending = null;
          pending.resolve();
        }
      },
    };

    for (const [name, handler] of Object.entries(this._handlers)) {
      video.addEventListener(name, handler);
    }
    this._bound = true;
  }

  destroy() {
    if (!this._bound) return;
    for (const [name, handler] of Object.entries(this._handlers)) {
      this.video.removeEventListener(name, handler);
    }
    this._bound = false;
    if (this._pending) {
      this._pending.reject(new Error("播放器已销毁"));
      this._pending = null;
    }
  }

  // -------------------------------------------------------------- 数据

  /** 设置当天片段列表（会按时间排序并重置当前索引）。 */
  setClips(clips) {
    this.clips = (clips || []).slice().sort((a, b) => a.epoch - b.epoch);
    this.index = -1;
    this.loaded = false;
  }

  get clip() {
    return this.index >= 0 ? this.clips[this.index] : null;
  }

  get currentEpoch() {
    const clip = this.clip;
    if (!clip) return null;
    const t = this.video.currentTime;
    const elapsed = Number.isFinite(t) ? t : 0;
    return clip.epoch + this._baseOffset + elapsed;
  }

  get playing() {
    return !this.video.paused && !this.video.ended;
  }

  /** 片段标称时长；以实际元数据为准时由 _duration() 决定。 */
  durationOf(clip) {
    const d = Number(clip && clip.duration);
    return Number.isFinite(d) && d > 0 ? d : DEFAULT_CLIP_SECONDS;
  }

  _duration() {
    // 转码流没有总时长（duration 为 Infinity），只能用片段标称时长
    if (this.streamMode) return this.clip ? this.durationOf(this.clip) : DEFAULT_CLIP_SECONDS;
    const d = this.video.duration;
    if (Number.isFinite(d) && d > 0) return d;
    return this.clip ? this.durationOf(this.clip) : DEFAULT_CLIP_SECONDS;
  }

  // -------------------------------------------------------------- 定位

  /**
   * 找到覆盖 epoch 的片段。
   * 落在空洞里时退化为"该时间之后最近的一段"，并标记 exact=false。
   */
  _locate(epoch) {
    if (!this.clips.length) return null;

    let low = 0;
    let high = this.clips.length - 1;
    let ans = -1;
    while (low <= high) {
      const mid = (low + high) >> 1;
      if (this.clips[mid].epoch <= epoch) {
        ans = mid;
        low = mid + 1;
      } else {
        high = mid - 1;
      }
    }

    if (ans >= 0) {
      const clip = this.clips[ans];
      if (epoch < clip.epoch + this.durationOf(clip)) {
        return { index: ans, offset: epoch - clip.epoch, exact: true };
      }
    }

    const next = ans + 1;
    if (next < this.clips.length) {
      return { index: next, offset: 0, exact: false };
    }
    return null;
  }

  /** 跳到指定绝对时间。 */
  async jumpTo(epoch, { autoplay = true } = {}) {
    const hit = this._locate(epoch);
    if (!hit) return { ok: false, reason: "no-clip" };

    const clip = this.clips[hit.index];
    const adjusted = !hit.exact;

    if (hit.index === this.index && this.loaded && !this.streamMode) {
      const duration = this._duration();
      this.video.currentTime = this._clamp(hit.offset, duration);
      if (autoplay) await this.play();
      this._emitTime();
      return { ok: true, clip, adjusted };
    }

    await this._load(hit.index, hit.offset, autoplay);
    return { ok: true, clip, adjusted };
  }

  /** 相对当前位置前后跳。返回 false 表示已在该方向尽头。 */
  async seekRelative(seconds) {
    const current = this.currentEpoch;
    if (current === null) return false;
    const target = current + seconds;
    const hit = this._locate(target);
    if (!hit) return false;
    return this.jumpTo(target, { autoplay: this.playing || this.loaded });
  }

  /** 直接跳到下一段（用于跳过损坏片段）。没有下一段时返回 false。 */
  async skipNext(autoplay = true) {
    const next = this.index + 1;
    if (next >= this.clips.length) return false;
    await this._load(next, 0, autoplay);
    return true;
  }

  // -------------------------------------------------------------- 加载

  async _load(index, offset, autoplay) {
    const clip = this.clips[index];
    if (!clip) return;

    // 打断上一次仍在进行的加载
    if (this._pending) {
      const stale = this._pending;
      this._pending = null;
      stale.reject(new Error("被新的跳转取代"));
    }

    const token = ++this.loadToken;
    this.index = index;
    this.loaded = false;
    this._atEnd = false;

    const nominal = this.durationOf(clip);
    const start = this.streamMode
      ? Math.max(0, Math.min(Number(offset) || 0, Math.max(nominal - 1, 0)))
      : 0;
    this._baseOffset = start;

    this.onChange({ type: "loading", clip });

    const ready = new Promise((resolve, reject) => {
      this._pending = { token, resolve, reject };
    });

    this.video.pause();
    this.video.src = this.buildUrl(clip, start);

    const timer = window.setTimeout(() => {
      if (this._pending && this._pending.token === token) {
        const pending = this._pending;
        this._pending = null;
        pending.reject(new Error("读取超时，NAS 可能响应太慢"));
      }
    }, LOAD_TIMEOUT_MS);

    try {
      await ready;
    } catch (error) {
      window.clearTimeout(timer);
      if (token !== this.loadToken) return; // 已被新请求取代，静默丢弃
      this.loaded = false;
      this.onChange({
        type: "error",
        clip,
        message: (error && error.message) || "片段加载失败",
      });
      return;
    }

    window.clearTimeout(timer);
    if (token !== this.loadToken) return;

    this.loaded = true;
    this.video.playbackRate = this.rate;
    if (!this.streamMode) {
      this.video.currentTime = this._clamp(offset, this._duration());
    }

    this.onChange({ type: "loaded", clip, autoplay });

    if (autoplay) {
      await this.play();
    } else {
      this._emitTime();
    }
  }

  _clamp(seconds, duration) {
    const max = Math.max(duration - END_GUARD, 0);
    if (!Number.isFinite(seconds) || seconds < 0) return 0;
    return Math.min(seconds, max);
  }

  // -------------------------------------------------------------- 控制

  async play() {
    try {
      await this.video.play();
    } catch (error) {
      if (error && error.name === "NotAllowedError") {
        this.onChange({ type: "blocked" });
      } else if (error && error.name === "AbortError") {
        // 切源过程中的正常中断
      } else {
        this.onChange({
          type: "error",
          clip: this.clip,
          message: "无法开始播放：" + ((error && error.message) || "未知原因"),
        });
      }
    }
  }

  pause() {
    this.video.pause();
  }

  async togglePlay() {
    if (this.playing) {
      this.pause();
      return;
    }
    if (!this.loaded) return;
    await this.play();
  }

  setRate(rate) {
    const value = Number(rate);
    if (Number.isFinite(value) && value > 0) {
      this.rate = value;
      this.video.playbackRate = value;
    }
  }

  setMuted(muted) {
    this.video.muted = Boolean(muted);
  }

  get muted() {
    return this.video.muted;
  }

  // -------------------------------------------------------------- 内部回调

  _emitTime() {
    const epoch = this.currentEpoch;
    if (epoch === null) return;
    this.onChange({
      type: "time",
      epoch,
      clip: this.clip,
      currentTime: this.video.currentTime,
      duration: this._duration(),
    });

    // 转码流没有总时长，ended 未必按时触发，用"已播出秒数"兜底切下一片
    if (this.streamMode && this.loaded) {
      const elapsed = this._baseOffset + this.video.currentTime;
      const nominal = this.durationOf(this.clip);
      if (elapsed >= nominal + 1) this._handleEnded();
    }
  }

  _handleEnded() {
    if (this._atEnd) return;
    const next = this.index + 1;
    if (next < this.clips.length) {
      this._load(next, 0, true);
      return;
    }
    this._atEnd = true;
    this.loaded = false;
    this.onChange({ type: "end", clip: this.clip });
  }

  _handleError() {
    const pending = this._pending;
    if (pending) {
      this._pending = null;
      pending.reject(new Error(this._describeError()));
      return;
    }
    this.onChange({ type: "error", clip: this.clip, message: this._describeError() });
  }

  _describeError() {
    const error = this.video.error;
    if (!error) return "片段加载失败";
    switch (error.code) {
      case 1:
        return "播放被中断";
      case 2:
        return "读取失败，NAS 可能断开或文件正在被写入";
      case 3:
        return "片段解码失败，文件可能损坏";
      case 4:
        return "浏览器不支持这个片段的编码格式";
      default:
        return "片段加载失败";
    }
  }
}
