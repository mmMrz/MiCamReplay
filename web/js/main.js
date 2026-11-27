/**
 * 界面编排：把后端数据、播放器、时间轴和目录选择器串起来。
 *
 * 数据流：
 *   配置里的 root -> 设备列表 -> 日期列表 -> 当天片段索引 -> 播放器
 *
 * 所有网络请求都可能乱序返回，异步流程统一用 state.seq 做代际校验。
 */

import { api } from "./api.js";
import * as fmt from "./format.js";
import { Player } from "./player.js";
import { Timeline } from "./timeline.js";
import { FolderBrowser } from "./folder-browser.js";
import { toast } from "./toast.js";

const MAX_AUTO_SKIP = 2; // 连续自动跳过坏片段的次数上限，防止死循环

const dom = {};
const state = {
  root: "",
  devices: [],
  device: null,
  days: [],
  day: null,
  clips: [],
  hours: [],
  hour: null,
  encoder: "software",
  seq: 0,
  errorStreak: 0,
  cursorEpoch: null,
  // 月历：expandedMonth 当前展开的月，selectedDay 点亮的日
  expandedMonth: null,
  selectedDay: null,
  calendarFor: null,
};

let player = null;
let timeline = null;
let browser = null;
let clockTimer = null;
let controlsTimer = null;

// ---------------------------------------------------------------- 工具

function $(id) {
  return document.getElementById(id);
}

function cacheDom() {
  const ids = [
    "root-path", "btn-change-root", "btn-refresh", "mode-badge",
    "encoder-switch", "encoder-toggle",
    "device-pill", "device-select", "device-current",
    "date-list", "date-count",
    "empty-state", "btn-pick-root", "workspace",
    "btn-prev-day", "btn-next-day", "day-label", "day-weekday", "day-meta",
    "hour-strip",
    "stage", "video", "stage-empty", "stage-play-badge", "stage-empty-text",
    "stage-loading", "stage-loading-text", "stage-error", "stage-error-text", "btn-retry",
    "controls", "btn-play", "cur-clock", "cur-relative", "live-dot",
    "rate-select", "btn-mute", "btn-fullscreen",
    "timeline-title", "track-wrap", "track", "track-tip",
    "jump-input", "btn-jump",
    "browser-modal", "browser-close", "browser-cancel", "browser-confirm",
  ];
  for (const id of ids) dom[id.replace(/-/g, "_")] = $(id);
}

function hourKey(day, hour) {
  return `${day}${hour}`;
}

function padHour(hour) {
  return String(hour).padStart(2, "0");
}

async function withBusy(fn, message) {
  try {
    return await fn();
  } catch (error) {
    toast(error.message || message || "操作失败", "error", 5000);
    return null;
  }
}

// ---------------------------------------------------------------- 启动

async function boot() {
  cacheDom();

  const mode = await detectPlaybackMode();
  state.encoder = mode.encoder;

  player = new Player(dom.video, {
    streamMode: mode.stream,
    buildUrl: (clip, offset) =>
      api.mediaUrl({
        root: state.root,
        device: state.device,
        hour: clip.hour,
        file: clip.file,
        format: mode.stream ? "h264" : null,
        startSeconds: offset,
        encoder: mode.stream ? state.encoder : null,
      }),
    onChange: onPlayerChange,
  });

  timeline = new Timeline({
    canvas: dom.track,
    tip: dom.track_tip,
    onSeek: (epoch) => {
      jumpToEpoch(epoch);
    },
  });

  browser = new FolderBrowser({
    onPick: (path) => chooseRoot(path),
  });

  bindUI();

  if (mode.stream) dom.mode_badge.hidden = false;
  if (mode.stream && mode.hardware) {
    dom.encoder_toggle.checked = state.encoder === "hardware";
    dom.encoder_switch.hidden = false;
  }
  if (mode.notice) {
    toast(mode.notice, mode.stream ? "info" : "error", 7000);
  }

  restoreSession().catch((error) => {
    toast(error.message || "初始化失败", "error", 6000);
    showEmptyState(true);
  });
}

/**
 * 决定怎么播：能直读 HEVC 就直读，不能就走服务端实时转码。
 * 判定用 "probably" 是刻意从严——浏览器返回 "maybe" 时实际经常放不出来。
 */
async function detectPlaybackMode() {
  const probe = document.createElement("video");
  const hevcSupported =
    probe.canPlayType('video/mp4; codecs="hvc1.1.6.L93.B0"') === "probably" ||
    probe.canPlayType('video/mp4; codecs="hev1.1.6.L93.B0"') === "probably";
  if (hevcSupported) return { stream: false, notice: "", hardware: false, encoder: "software" };

  let caps = { transcode: false };
  try {
    caps = await api.getCapabilities();
  } catch (error) {
    caps = { transcode: false };
  }

  if (caps.transcode) {
    return {
      stream: true,
      hardware: Boolean(caps.hardwareEncoder),
      encoder: caps.encoder === "hardware" ? "hardware" : "software",
      notice: "这个浏览器不支持 H.265，已自动改为实时转码播放（画面会晚 1~2 秒出现）",
    };
  }
  return {
    stream: false,
    hardware: false,
    encoder: "software",
    notice: "这个浏览器不支持 H.265，也没找到 ffmpeg，视频可能只有声音或全黑",
  };
}

async function restoreSession() {
  const config = await api.getConfig();
  if (!config.root) {
    showEmptyState(true);
    return;
  }

  if (!config.exists) {
    toast("上次的录像目录现在访问不到了，请重新选择", "error", 6000);
    showEmptyState(true);
    return;
  }

  setRoot(config.root);
  showEmptyState(false);
  await loadDevices();
}

function setRoot(root) {
  state.root = root;
  dom.root_path.textContent = root;
  dom.root_path.title = root;
}

function showEmptyState(show) {
  dom.empty_state.hidden = !show;
  dom.workspace.hidden = show;
}

// ---------------------------------------------------------------- 数据加载

async function chooseRoot(path) {
  if (!path) return;
  const saved = await withBusy(() => api.saveConfig({ root: path }), "目录保存失败");
  if (!saved) return;

  setRoot(saved.root);
  showEmptyState(false);
  state.device = null;
  state.days = [];
  state.day = null;
  state.clips = [];
  state.hours = [];
  state.hour = null;
  state.expandedMonth = null;
  state.selectedDay = null;
  state.calendarFor = null;
  player.setClips([]);
  player.pause();
  dom.video.removeAttribute("src");
  dom.video.load();

  await loadDevices();
}

async function loadDevices() {
  const data = await withBusy(() => api.getDevices(state.root), "设备列表读取失败");
  if (!data) return;

  state.devices = data.devices || [];
  renderDevicePill();
  renderCalendarList();

  if (!state.devices.length) {
    showEmptyState(true);
    toast("这个目录里没找到摄像头文件夹（MAC 命名的那一层）", "error", 6000);
    return;
  }

  const preferred = state.devices.find((item) => item.mac === state.device);
  await selectDevice(preferred ? preferred.mac : state.devices[0].mac);
}

async function selectDevice(mac) {
  if (!mac) return;
  const seq = ++state.seq;

  state.device = mac;
  state.days = [];
  state.day = null;
  state.clips = [];
  state.hours = [];
  state.hour = null;
  state.expandedMonth = null;
  state.selectedDay = null;
  state.calendarFor = null;
  player.pause();
  player.setClips([]);
  dom.video.removeAttribute("src");
  dom.video.load();
  renderDevicePill();
  renderCalendarList();

  let data = null;
  try {
    data = await api.getDays(state.root, mac);
  } catch (error) {
    if (seq !== state.seq) return;
    toast(error.message || "日期列表读取失败", "error", 5000);
    return;
  }
  if (seq !== state.seq) return;

  state.days = data.days || [];
  renderCalendarList();

  if (!state.days.length) {
    state.hour = null;
    renderHourStrip();
    dom.day_label.textContent = "暂无录像";
    dom.day_weekday.textContent = "";
    dom.day_meta.textContent = "";
    dom.btn_prev_day.disabled = true;
    dom.btn_next_day.disabled = true;
    stageMessage("这台摄像头还没有录像");
    clearTimeline("暂无录像");
    setLoading(false);
    return;
  }

  // 默认打开最近有录像的一天
  await loadDay(state.days[0].day, {});
}

/**
 * 加载某一天的录像索引并定位播放位置。
 * @param {string} day "YYYYMMDD"
 * @param {{hour?: string|null, targetEpoch?: number|null, autoplay?: boolean}} options
 */
async function loadDay(day, options = {}) {
  const hour = options.hour || null;
  const targetEpoch = options.targetEpoch || null;
  const autoplay = Boolean(options.autoplay);

  const seq = ++state.seq;
  player.pause();
  player.setClips([]);
  setLoading(true, "正在读取这一天的录像索引…");
  hideStageError();

  let data = null;
  try {
    data = await api.getClips(state.root, state.device, day);
  } catch (error) {
    if (seq !== state.seq) return;
    setLoading(false);
    toast(error.message || "录像索引读取失败", "error", 6000);
    return;
  }
  if (seq !== state.seq) return;

  state.day = day;
  state.clips = data.clips || [];
  state.hours = data.hours || [];
  player.setClips(state.clips);

  renderDayChrome();
  renderHourStrip();
  setLoading(false);

  if (!state.hours.length) {
    stageMessage("这一天没有录像");
    clearTimeline("暂无录像");
    return;
  }

  let selected = hour;
  if (!selected || !state.hours.some((item) => item.hour === selected)) {
    // 默认停在最新一小时，等用户点播放
    selected = state.hours[state.hours.length - 1].hour;
  }

  await openHour(selected, { targetEpoch, autoplay });
}

/** 打开某个小时：切换轨道并定位到该小时。 */
async function openHour(hour, options = {}) {
  const detail = state.hours.find((item) => item.hour === hour);
  if (!detail) {
    toast("这一小时没有录像", "error");
    return;
  }

  state.hour = hour;
  renderHourStripActive();
  updateTimelineForHour();

  const start = options.targetEpoch || detail.firstEpoch;
  if (!start) {
    stageMessage("这一小时只有空的录像文件");
    return;
  }

  const result = await player.jumpTo(start, { autoplay: Boolean(options.autoplay) });
  handleJumpResult(result);
}

function handleJumpResult(result) {
  if (!result) return;
  if (!result.ok) {
    toast("这个时间点之后没有录像了", "error");
    return;
  }
  if (result.adjusted) {
    toast("该时段没有录像，已从最近的一段开始", "info");
  }
}

async function jumpToEpoch(epoch) {
  if (epoch === null || epoch === undefined) return;
  if (!state.clips.length) {
    toast("还没有加载任何录像", "error");
    return;
  }

  const targetDay = fmt.dayKeyOf(epoch);
  const targetHour = padHour(fmt.partsOf(epoch).hh);

  if (targetDay !== state.day) {
    if (!state.days.some((item) => item.day === targetDay)) {
      toast(`${fmt.formatDayLabel(targetDay)} 这天没有录像`, "error");
      return;
    }
    await loadDay(targetDay, { hour: targetHour, targetEpoch: epoch, autoplay: true });
    return;
  }

  const result = await player.jumpTo(epoch, { autoplay: true });
  handleJumpResult(result);
}

// ---------------------------------------------------------------- 渲染

function renderDevicePill() {
  const count = state.devices.length;
  if (!count) {
    dom.device_pill.hidden = true;
    return;
  }
  dom.device_pill.hidden = false;

  // 只有一台摄像头时没必要给个下拉，直接显示名字
  const single = count === 1;
  dom.device_select.hidden = single;
  dom.device_current.hidden = !single;
  if (single) {
    dom.device_current.textContent = state.devices[0].name;
    return;
  }

  const signature = state.devices.map((item) => item.mac).join(",");
  if (dom.device_select.dataset.signature !== signature) {
    dom.device_select.textContent = "";
    for (const device of state.devices) {
      const option = document.createElement("option");
      option.value = device.mac;
      option.textContent = device.name;
      dom.device_select.appendChild(option);
    }
    dom.device_select.dataset.signature = signature;
  }
  dom.device_select.value = state.device || state.devices[0].mac;
}

const CAL_WEEKDAYS = ["一", "二", "三", "四", "五", "六", "日"];

const CAL_ICON =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 9h18M8 3v4M16 3v4"/></svg>';
const CHEVRON_DOWN =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>';
const CHEVRON_ICON = (dir) =>
  `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${dir === "left" ? "M15 5l-7 7 7 7" : "M9 5l7 7-7 7"}"/></svg>`;

function monthKeyOf(day) {
  return day.slice(0, 6);
}

function monthLabelOf(key) {
  return `${key.slice(0, 4)} 年 ${Number(key.slice(4, 6))} 月`;
}

function daysInMonth(year, month) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** 周一为第一列的排布：返回 1 号前面要空几格。 */
function leadingBlanks(year, month) {
  const weekday = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
  return (weekday + 6) % 7;
}

function groupDaysByMonth() {
  const map = new Map();
  for (const item of state.days) {
    const key = monthKeyOf(item.day);
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(item);
  }
  return [...map.entries()].map(([key, items]) => ({ key, items }));
}

/**
 * 左栏月历：按月份折叠，展开时是七列日历 + 当天下面的小时列表。
 * 只在切换日期时同步展开状态，用户手动折叠后不会被别处的刷新强行打开。
 */
function renderCalendarList() {
  dom.date_list.textContent = "";

  if (!state.days.length) {
    dom.date_count.textContent = "";
    const empty = document.createElement("div");
    empty.className = "device-empty";
    empty.textContent = state.device ? "这台摄像头还没有录像" : "先选择录像目录";
    dom.date_list.appendChild(empty);
    return;
  }

  const totalHours = state.days.reduce((sum, item) => sum + item.hours.length, 0);
  dom.date_count.textContent = `${totalHours} 小时`;

  // 日期一变就展开它所在的月份，并把那一天选上
  if (state.day && state.calendarFor !== state.day) {
    state.calendarFor = state.day;
    state.expandedMonth = monthKeyOf(state.day);
    state.selectedDay = state.day;
  }

  const groups = groupDaysByMonth();
  const monthKeys = groups.map((group) => group.key);
  for (const group of groups) {
    dom.date_list.appendChild(buildMonthGroup(group, monthKeys));
  }
}

function buildMonthGroup(group, monthKeys) {
  const monthHours = group.items.reduce((sum, item) => sum + item.hours.length, 0);
  const expanded = state.expandedMonth === group.key;

  const wrap = document.createElement("div");
  wrap.className = "month-group" + (expanded ? "" : " collapsed");

  const head = document.createElement("button");
  head.type = "button";
  head.className = "month-head";
  head.title = expanded ? "折叠这个月" : "展开这个月";

  const label = document.createElement("span");
  label.className = "month-label";
  const labelIcon = document.createElement("span");
  labelIcon.className = "month-icon";
  labelIcon.innerHTML = CAL_ICON;
  const labelText = document.createElement("span");
  labelText.textContent = monthLabelOf(group.key);
  label.append(labelIcon.firstElementChild || labelIcon, labelText);

  const meta = document.createElement("span");
  meta.className = "month-meta";
  const metaText = document.createElement("span");
  metaText.textContent = `${monthHours} 小时`;
  const chevron = document.createElement("span");
  chevron.className = "month-chevron";
  chevron.innerHTML = CHEVRON_DOWN;
  meta.append(metaText, chevron.firstElementChild || chevron);

  head.append(label, meta);
  head.addEventListener("click", () => {
    state.expandedMonth = expanded ? null : group.key;
    renderCalendarList();
  });

  wrap.appendChild(head);
  if (!expanded) return wrap;

  const body = document.createElement("div");
  body.className = "month-body";
  body.append(buildMonthCalendar(group, monthKeys));
  wrap.appendChild(body);
  return wrap;
}

function buildMonthCalendar(group, monthKeys) {
  const year = Number(group.key.slice(0, 4));
  const month = Number(group.key.slice(4, 6));
  const index = monthKeys.indexOf(group.key);
  const olderMonth = monthKeys[index + 1];
  const newerMonth = monthKeys[index - 1];

  const cal = document.createElement("div");
  cal.className = "month-cal";

  const bar = document.createElement("div");
  bar.className = "cal-bar";
  const prev = makeMonthNav("left", olderMonth, olderMonth ? "上一个月" : "");
  const title = document.createElement("strong");
  title.textContent = `${year} 年 ${month} 月`;
  const next = makeMonthNav("right", newerMonth, newerMonth ? "下一个月" : "");
  bar.append(prev, title, next);

  const weekdays = document.createElement("div");
  weekdays.className = "cal-weekdays";
  for (const name of CAL_WEEKDAYS) {
    const span = document.createElement("span");
    span.textContent = name;
    weekdays.appendChild(span);
  }

  const grid = document.createElement("div");
  grid.className = "cal-grid";

  for (let i = 0; i < leadingBlanks(year, month); i += 1) {
    const blank = document.createElement("span");
    blank.className = "cal-day blank";
    grid.appendChild(blank);
  }

  for (let dayNumber = 1; dayNumber <= daysInMonth(year, month); dayNumber += 1) {
    const dayKey = `${group.key}${String(dayNumber).padStart(2, "0")}`;
    const info = group.items.find((item) => item.day === dayKey);
    const hourCount = info ? info.hours.length : 0;

    const cell = document.createElement("button");
    cell.type = "button";
    cell.className = "cal-day";
    if (hourCount) cell.classList.add("has");
    if (dayKey === state.selectedDay) cell.classList.add("selected");
    else if (dayKey === state.day) cell.classList.add("active");
    cell.disabled = !hourCount;
    cell.title = hourCount
      ? `${fmt.formatDayLabel(dayKey)} ${fmt.formatWeekday(dayKey)} · ${hourCount} 小时有录像`
      : `${fmt.formatDayLabel(dayKey)} 无录像`;

    const number = document.createElement("span");
    number.textContent = String(dayNumber);
    cell.appendChild(number);

    if (hourCount) {
      const badge = document.createElement("small");
      badge.textContent = String(hourCount);
      cell.appendChild(badge);
      cell.addEventListener("click", () => selectCalendarDay(dayKey, info));
    }

    grid.appendChild(cell);
  }

  cal.append(bar, weekdays, grid);
  return cal;
}

function makeMonthNav(direction, targetMonth, title) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "cal-nav";
  button.disabled = !targetMonth;
  if (title) button.title = title;
  button.setAttribute("aria-label", title || "没有更多月份");
  button.innerHTML = CHEVRON_ICON(direction);
  if (targetMonth) {
    button.addEventListener("click", () => {
      state.expandedMonth = targetMonth;
      state.selectedDay = null;
      state.calendarFor = state.day;
      renderCalendarList();
    });
  }
  return button;
}

function selectCalendarDay(dayKey, info) {
  if (!info || state.selectedDay === dayKey) return;
  state.selectedDay = dayKey;
  state.expandedMonth = monthKeyOf(dayKey);
  state.calendarFor = dayKey;
  loadDay(dayKey, {}).catch((error) => toast(error.message, "error"));
}

function renderDayChrome() {
  dom.day_label.textContent = fmt.formatDayLabel(state.day);
  dom.day_weekday.textContent = fmt.formatWeekday(state.day);

  const total = state.clips.length;
  const hours = state.hours.length;
  dom.day_meta.textContent = total
    ? `共 ${total} 段录像 · ${hours} 小时有录像 · ${fmt.formatSumSize(
        state.clips.reduce((sum, clip) => sum + (Number(clip.size) || 0), 0)
      )}`
    : "";

  const index = state.days.findIndex((item) => item.day === state.day);
  dom.btn_prev_day.disabled = index < 0 || index >= state.days.length - 1;
  dom.btn_next_day.disabled = index <= 0;

  // 同步左栏高亮与展开状态
  renderCalendarList();
}

function renderHourStrip() {
  dom.hour_strip.textContent = "";

  for (let h = 0; h < 24; h += 1) {
    const hour = padHour(h);
    const info = state.hours.find((item) => item.hour === hour);
    const cell = document.createElement("button");
    cell.type = "button";
    cell.className = "hour-cell";
    cell.textContent = hour;

    if (info) {
      cell.classList.add("has-data");
      if (info.count < 58) cell.classList.add("partial");
      cell.title = `${hour}:00 · ${info.count} 段录像`;
      cell.addEventListener("click", () => {
        openHour(hour, { autoplay: true }).catch((error) => toast(error.message, "error"));
      });
    } else {
      cell.disabled = true;
      cell.title = "这一小时没有录像";
    }

    dom.hour_strip.appendChild(cell);
  }

  renderHourStripActive();
}

function renderHourStripActive() {
  const cells = dom.hour_strip.querySelectorAll(".hour-cell");
  cells.forEach((cell, index) => {
    cell.classList.toggle("active", padHour(index) === state.hour);
  });
}

function updateTimelineForHour() {
  const hourStart = fmt.hourStartEpoch(state.day, state.hour);
  timeline.setRange(hourStart, hourStart + 3600);

  const key = hourKey(state.day, state.hour);
  const clips = state.clips.filter((clip) => clip.hour === key);
  timeline.setClips(clips);

  const count = clips.length;
  const totalBytes = clips.reduce((sum, clip) => sum + (Number(clip.size) || 0), 0);
  const sizeText = fmt.formatSumSize(totalBytes);
  dom.timeline_title.textContent =
    `${fmt.formatDayLabel(state.day)} ${state.hour}:00 这一小时 · ${count} 段录像` +
    (sizeText ? ` · 共 ${sizeText}` : "");
  if (!count) timeline.setPlayhead(null);
}

function clearTimeline(text) {
  dom.timeline_title.textContent = text;
  timeline.setClips([]);
  timeline.setPlayhead(null);
}

// ---------------------------------------------------------------- 播放器事件

function onPlayerChange(event) {
  switch (event.type) {
    case "loading":
      setLoading(true, player.streamMode ? "正在转码这段录像…" : "正在读取录像…");
      stageMessage("");
      break;

    case "loaded":
      setLoading(false);
      state.errorStreak = 0;
      hideStageError();
      if (!event.autoplay && !player.playing) showPlayPrompt("点击开始播放");
      break;

    case "play":
      hideOverlay();
      setPlayingUI(true);
      scheduleControlsDim();
      break;

    case "pause":
      setPlayingUI(false);
      showControls();
      break;

    case "time":
      state.cursorEpoch = event.epoch;
      updateClock(event.epoch);
      timeline.setPlayhead(event.epoch);
      ensureHour(event.clip);
      break;

    case "buffering":
      break;

    case "blocked":
      showPlayPrompt("点一下开始播放");
      break;

    case "error":
      handlePlaybackError(event);
      break;

    case "end":
      handleSequenceEnd();
      break;

    default:
      break;
  }
}

function ensureHour(clip) {
  if (!clip) return;
  const hour = clip.hour.slice(8, 10);
  if (hour !== state.hour) {
    state.hour = hour;
    renderHourStripActive();
    updateTimelineForHour();
  }
}

function updateClock(epoch) {
  dom.cur_clock.textContent = fmt.formatClock(epoch);
  const hourStart = epoch - (epoch % 3600);
  dom.cur_relative.textContent = fmt.formatOffset(epoch - hourStart);

  const now = Math.floor(Date.now() / 1000);
  dom.live_dot.hidden = !(now - epoch > -30 && now - epoch < 300);
}

function handlePlaybackError(event) {
  setLoading(false);
  const message = event.message || "片段读取失败";
  showStageError(message);
  toast(message, "error", 5000);

  state.errorStreak += 1;
  if (state.errorStreak <= MAX_AUTO_SKIP) {
    window.setTimeout(() => {
      player.skipNext(true).catch(() => {});
    }, 700);
    return;
  }

  state.errorStreak = 0;
  toast("连续多个片段读取失败，请检查 NAS 连接后点重试用", "error", 6000);
}

async function handleSequenceEnd() {
  const index = state.days.findIndex((item) => item.day === state.day);
  // days 是倒序（最新在前），下标减一才是更晚的一天
  const next = index > 0 ? state.days[index - 1].day : null;

  if (!next) {
    setPlayingUI(false);
    toast("这一天的录像看完了", "info");
    return;
  }

  toast(`这一天的录像播完了，接着看 ${fmt.formatDayLabel(next)}`, "info");
  await loadDay(next, { hour: null, autoplay: false });
  const firstHour = state.hours.length ? state.hours[0].hour : null;
  if (firstHour) await openHour(firstHour, { autoplay: true });
}

function setPlayingUI(playing) {
  dom.btn_play.classList.toggle("is-playing", playing);
  dom.btn_play.title = playing ? "暂停（空格）" : "播放（空格）";
}

// ---------------------------------------------------------------- 舞台 UI

function setLoading(show, text) {
  dom.stage_loading.hidden = !show;
  if (text && dom.stage_loading_text) dom.stage_loading_text.textContent = text;
}

function showStageError(message) {
  dom.stage_error.hidden = false;
  dom.stage_error_text.textContent = message;
}

function hideStageError() {
  dom.stage_error.hidden = true;
}

function stageMessage(text) {
  if (!text) {
    hideOverlay();
    return;
  }
  showPlayPrompt(text, { clickable: false });
}

function showPlayPrompt(text, { clickable = true } = {}) {
  dom.stage_empty.classList.remove("hidden");
  dom.stage_empty_text.textContent = text;
  dom.stage_play_badge.classList.toggle("clickable", clickable);
  dom.stage_play_badge.dataset.clickable = clickable ? "1" : "0";
}

function hideOverlay() {
  dom.stage_empty.classList.add("hidden");
}

function showControls() {
  dom.controls.classList.remove("dimmed");
  if (controlsTimer) {
    window.clearTimeout(controlsTimer);
    controlsTimer = null;
  }
}

function scheduleControlsDim() {
  showControls();
  if (!player || !player.playing) return;
  controlsTimer = window.setTimeout(() => {
    dom.controls.classList.add("dimmed");
  }, 2600);
}

// ---------------------------------------------------------------- 交互绑定

function bindUI() {
  dom.btn_change_root.addEventListener("click", () => browser.open(state.root));
  dom.btn_pick_root.addEventListener("click", () => browser.open(state.root));

  dom.encoder_toggle.addEventListener("change", onEncoderChange);

  dom.btn_refresh.addEventListener("click", () => {
    refreshAll().catch((error) => toast(error.message, "error"));
  });

  dom.btn_prev_day.addEventListener("click", () => {
    const index = state.days.findIndex((item) => item.day === state.day);
    const target = state.days[index + 1];
    if (target) loadDay(target.day, {});
  });

  dom.btn_next_day.addEventListener("click", () => {
    const index = state.days.findIndex((item) => item.day === state.day);
    const target = state.days[index - 1];
    if (target) loadDay(target.day, {});
  });

  dom.device_select.addEventListener("change", () => {
    if (dom.device_select.value) {
      selectDevice(dom.device_select.value).catch((error) => toast(error.message, "error"));
    }
  });

  dom.btn_play.addEventListener("click", () => {
    player.togglePlay().catch(() => {});
  });

  dom.stage_play_badge.addEventListener("click", () => {
    if (dom.stage_play_badge.dataset.clickable !== "1") return;
    player.togglePlay().catch(() => {});
  });

  dom.video.addEventListener("click", () => {
    player.togglePlay().catch(() => {});
  });

  dom.rate_select.addEventListener("change", () => {
    player.setRate(dom.rate_select.value);
  });

  dom.btn_mute.addEventListener("click", () => {
    player.setMuted(!player.muted);
    dom.btn_mute.classList.toggle("muted", player.muted);
    dom.btn_mute.title = player.muted ? "取消静音" : "静音";
  });

  dom.btn_fullscreen.addEventListener("click", toggleFullscreen);
  dom.btn_retry.addEventListener("click", retryCurrent);
  dom.btn_jump.addEventListener("click", handleJumpInput);

  dom.jump_input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      handleJumpInput();
    }
  });

  dom.stage.addEventListener("pointermove", scheduleControlsDim);

  document.addEventListener("keydown", onKeyDown);

  // 每秒刷新一次"录制中"指示
  clockTimer = window.setInterval(() => {
    if (state.cursorEpoch !== null) updateClock(state.cursorEpoch);
  }, 1000);

  window.addEventListener("beforeunload", () => {
    if (clockTimer) window.clearInterval(clockTimer);
  });
}

/**
 * 显卡加速开关。
 * 先写配置（服务端会校验本机到底有没有可用的硬编），写成功才真正换编码器，
 * 然后立刻用新编码器重取当前位置，避免用户还要自己拖一下才生效。
 */
async function onEncoderChange() {
  const want = dom.encoder_toggle.checked ? "hardware" : "software";
  const previous = state.encoder;

  dom.encoder_switch.classList.add("is-busy");
  const saved = await withBusy(() => api.saveConfig({ encoder: want }), "设置没保存上");
  dom.encoder_switch.classList.remove("is-busy");

  if (!saved) {
    dom.encoder_toggle.checked = previous === "hardware";
    return;
  }

  const actual = saved.encoder === "hardware" ? "hardware" : "software";
  if (actual !== want) {
    dom.encoder_toggle.checked = actual === "hardware";
    toast("这台机器用不了显卡编码，已退回 CPU", "error", 5000);
    return;
  }

  state.encoder = actual;
  toast(actual === "hardware" ? "已切到显卡编码，正在重取画面" : "已切回 CPU 编码，正在重取画面", "info", 3000);

  if (!player || !player.clip) return;
  const epoch = player.currentEpoch;
  if (epoch === null) return;
  player.jumpTo(epoch, { autoplay: player.playing }).catch(() => {});
}

async function refreshAll() {
  if (!state.root) {
    toast("先选录像目录", "error");
    return;
  }
  const currentDay = state.day;
  const currentHour = state.hour;
  const cursor = state.cursorEpoch;

  const data = await withBusy(() => api.getDevices(state.root), "刷新失败");
  if (!data) return;
  state.devices = data.devices || [];
  renderDevicePill();

  if (!state.device || !state.devices.some((item) => item.mac === state.device)) {
    if (state.devices.length) await selectDevice(state.devices[0].mac);
    return;
  }

  const days = await withBusy(() => api.getDays(state.root, state.device), "刷新失败");
  if (!days) return;
  state.days = days.days || [];
  renderCalendarList();

  if (!state.days.length) {
    toast("这台摄像头还没有录像", "info");
    return;
  }

  const day = state.days.some((item) => item.day === currentDay) ? currentDay : state.days[0].day;
  const hour = state.days.some((item) => item.day === day) ? currentHour : null;
  await loadDay(day, { hour, targetEpoch: cursor, autoplay: false });

  toast("已重新扫描", "ok");
}

function handleJumpInput() {
  const epoch = fmt.parseJumpInput(dom.jump_input.value, state.day);
  if (epoch === null) {
    toast("时间格式看不懂：试试 03:12:40 或 2026-09-15 03:12:40", "error");
    return;
  }
  jumpToEpoch(epoch);
}

function retryCurrent() {
  hideStageError();
  if (!player || !player.clip) {
    if (state.hour) openHour(state.hour, { autoplay: true });
    return;
  }
  const epoch = player.currentEpoch;
  if (epoch === null) return;
  player.jumpTo(epoch, { autoplay: true }).then(handleJumpResult).catch(() => {});
}

function toggleFullscreen() {
  const target = dom.stage;
  if (!document.fullscreenElement) {
    if (target.requestFullscreen) {
      target.requestFullscreen().catch(() => toast("全屏被浏览器拒绝", "error"));
    }
  } else if (document.exitFullscreen) {
    document.exitFullscreen().catch(() => {});
  }
}

function onKeyDown(event) {
  const target = event.target;
  if (target && target.closest && target.closest("input, select, textarea")) return;
  if (!dom.browser_modal.hidden) return;

  if (event.code === "Space") {
    // 焦点在按钮上时交给浏览器处理，避免一次空格触发两次
    if (target && target.closest && target.closest("button")) return;
    event.preventDefault();
    player.togglePlay().catch(() => {});
    return;
  }
  if (event.code === "ArrowLeft" || event.code === "ArrowRight") {
    event.preventDefault();
    const step = event.shiftKey ? 60 : 10;
    player.seekRelative(event.code === "ArrowLeft" ? -step : step).catch(() => {});
    return;
  }
  if (event.code === "KeyM") {
    event.preventDefault();
    dom.btn_mute.click();
    return;
  }
  if (event.code === "KeyF") {
    event.preventDefault();
    toggleFullscreen();
  }
}

// ---------------------------------------------------------------- 杂项

window.addEventListener("error", (event) => {
  const message = event && event.message ? event.message : "脚本异常";
  toast(`界面出错：${message}`, "error", 6000);
});

window.addEventListener("unhandledrejection", (event) => {
  const reason = event && event.reason;
  const message = reason && reason.message ? reason.message : String(reason || "");
  if (message) toast(message, "error", 5000);
});

boot();
