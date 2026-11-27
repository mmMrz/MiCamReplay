/**
 * 时间工具。
 *
 * 全部时间按北京时间（UTC+8）解释，与浏览器本地时区无关：
 * 这样即使电脑时区设置不对，界面显示和跳转计算也不会错位。
 */

const CST_OFFSET = 8 * 3600;

const WEEKDAYS = ["星期日", "星期一", "星期二", "星期三", "星期四", "星期五", "星期六"];

export function pad2(value) {
  return String(value).padStart(2, "0");
}

/** epoch -> { y, m, d, hh, mi, ss, weekday }（北京时间字段） */
export function partsOf(epoch) {
  const shift = new Date((epoch + CST_OFFSET) * 1000);
  return {
    y: shift.getUTCFullYear(),
    m: shift.getUTCMonth() + 1,
    d: shift.getUTCDate(),
    hh: shift.getUTCHours(),
    mi: shift.getUTCMinutes(),
    ss: shift.getUTCSeconds(),
    weekday: shift.getUTCDay(),
  };
}

/** "HH:MM:SS" */
export function formatClock(epoch) {
  const p = partsOf(epoch);
  return `${pad2(p.hh)}:${pad2(p.mi)}:${pad2(p.ss)}`;
}

/** "2026-09-15 00:12:38" */
export function formatFull(epoch) {
  const p = partsOf(epoch);
  return `${p.y}-${pad2(p.m)}-${pad2(p.d)} ${pad2(p.hh)}:${pad2(p.mi)}:${pad2(p.ss)}`;
}

/** "20260915" */
export function dayKeyOf(epoch) {
  const p = partsOf(epoch);
  return `${p.y}${pad2(p.m)}${pad2(p.d)}`;
}

/** "2026-09-15" */
export function formatDayLabel(day) {
  if (!day || day.length !== 8) return day || "--";
  return `${day.slice(0, 4)}-${day.slice(4, 6)}-${day.slice(6, 8)}`;
}

/** "星期二" */
export function formatWeekday(day) {
  if (!day || day.length !== 8) return "";
  const epoch = dayStartEpoch(day);
  return WEEKDAYS[partsOf(epoch).weekday] || "";
}

/** 某天 00:00:00（北京时间）的 epoch */
export function dayStartEpoch(day) {
  const y = Number(day.slice(0, 4));
  const m = Number(day.slice(4, 6)) - 1;
  const d = Number(day.slice(6, 8));
  return Math.floor(Date.UTC(y, m, d, 0, 0, 0) / 1000) - CST_OFFSET;
}

/** 某天某小时的起始 epoch */
export function hourStartEpoch(day, hour) {
  return dayStartEpoch(day) + Number(hour) * 3600;
}

/** 相对本小时的偏移显示 "12:38" */
export function formatOffset(seconds) {
  const total = Math.max(0, Math.floor(seconds));
  const mm = Math.floor(total / 60);
  const ss = total % 60;
  return `${pad2(mm)}:${pad2(ss)}`;
}

/** 文件大小 "12.1 MB" */
export function formatSize(bytes) {
  if (!bytes || bytes <= 0) return "-";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** 累计体积，给时间轴标题用："512.3 兆" / "1.24 GB" */
export function formatSumSize(bytes) {
  if (!bytes || bytes <= 0) return "";
  const mb = bytes / (1024 * 1024);
  if (mb >= 1024) return `${(mb / 1024).toFixed(2)} GB`;
  return `${mb.toFixed(1)} 兆`;
}

function isValidDate(y, m, d) {
  const probe = new Date(Date.UTC(y, m - 1, d));
  return (
    probe.getUTCFullYear() === y &&
    probe.getUTCMonth() === m - 1 &&
    probe.getUTCDate() === d
  );
}

/**
 * 解析用户输入的时间。
 * 支持：
 *   "2026-09-15 03:12:40" / "2026-09-15 03:12"
 *   "09-15 03:12:40"（年份取当前查看的日期）
 *   "03:12:40" / "03:12"（日期取当前查看的日期）
 * 返回 epoch；无法解析返回 null。
 */
export function parseJumpInput(raw, currentDay) {
  let text = String(raw || "").trim();
  if (!text) return null;

  text = text
    .replace(/[年月]/g, "-")
    .replace(/日/g, "")
    .replace(/[．/]/g, "-")
    .replace(/：/g, ":")
    .replace(/\s+/g, " ");

  const full = text.match(
    /^(\d{4})-(\d{1,2})-(\d{1,2})[ T](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?$/
  );
  if (full) {
    return buildEpoch(
      Number(full[1]),
      Number(full[2]),
      Number(full[3]),
      Number(full[4]),
      Number(full[5]),
      Number(full[6] || 0)
    );
  }

  const shortDate = text.match(
    /^(\d{1,2})-(\d{1,2})[ T](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?$/
  );
  if (shortDate && currentDay) {
    return buildEpoch(
      Number(currentDay.slice(0, 4)),
      Number(shortDate[1]),
      Number(shortDate[2]),
      Number(shortDate[3]),
      Number(shortDate[4]),
      Number(shortDate[5] || 0)
    );
  }

  const timeOnly = text.match(/^(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?$/);
  if (timeOnly && currentDay) {
    return buildEpoch(
      Number(currentDay.slice(0, 4)),
      Number(currentDay.slice(4, 6)),
      Number(currentDay.slice(6, 8)),
      Number(timeOnly[1]),
      Number(timeOnly[2]),
      Number(timeOnly[3] || 0)
    );
  }

  return null;
}

function buildEpoch(y, m, d, hh, mi, ss) {
  if (hh > 23 || mi > 59 || ss > 59) return null;
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  if (!isValidDate(y, m, d)) return null;
  return Math.floor(Date.UTC(y, m - 1, d, hh, mi, ss) / 1000) - CST_OFFSET;
}
