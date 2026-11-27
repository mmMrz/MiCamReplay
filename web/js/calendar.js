/**
 * 左栏月历：按月份折叠，展开后是七列日历。
 *
 * 只负责渲染和选择态，不碰网络请求：点日期时通过 onSelectDay 交给编排层去加载。
 * 展开规则是"切到某一天时展开它所在的月份"，用户手动折叠后不会被别处的刷新强行打开。
 */

import * as fmt from "./format.js";

const WEEKDAYS = ["一", "二", "三", "四", "五", "六", "日"];

const SVG_CALENDAR =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 9h18M8 3v4M16 3v4"/></svg>';
const SVG_CHEVRON_DOWN =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>';
const SVG_CHEVRON = (direction) =>
  `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${direction === "left" ? "M15 5l-7 7 7 7" : "M9 5l7 7-7 7"}"/></svg>`;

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

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export class CalendarView {
  /**
   * @param {{ listEl: HTMLElement, countEl: HTMLElement,
   *           onSelectDay: (day: string) => void }} options
   */
  constructor({ listEl, countEl, onSelectDay }) {
    this.listEl = listEl;
    this.countEl = countEl;
    this.onSelectDay = onSelectDay;

    this.days = [];
    this.activeDay = null;      // 正在查看的那一天
    this.expandedMonth = null;  // 展开的月份，null 表示全部折叠
    this.selectedDay = null;    // 日历里填绿的那一天
    this.syncedDay = null;      // 上次自动展开所对应的日期，防止刷新覆盖手动折叠
    this.emptyText = "";
  }

  /** 日期列表换了（换设备 / 换根目录 / 刷新），重置选择状态。 */
  setDays(days) {
    this.days = days || [];
    this.activeDay = null;
    this.expandedMonth = null;
    this.selectedDay = null;
    this.syncedDay = null;
    this.render();
  }

  /** 当前查看的日期变了：展开它所在的月份并点亮它。 */
  setActiveDay(day) {
    this.activeDay = day;
    if (!day) {
      this.selectedDay = null;
    } else if (this.syncedDay !== day) {
      this.syncedDay = day;
      this.expandedMonth = monthKeyOf(day);
      this.selectedDay = day;
    }
    this.render();
  }

  setEmptyText(text) {
    this.emptyText = text || "";
  }

  render() {
    this.listEl.textContent = "";

    if (!this.days.length) {
      this.countEl.textContent = "";
      this.listEl.appendChild(element("div", "device-empty", this.emptyText));
      return;
    }

    const totalHours = this.days.reduce((sum, item) => sum + item.hours.length, 0);
    this.countEl.textContent = `${totalHours} 小时`;

    const groups = this._groupByMonth();
    const monthKeys = groups.map((group) => group.key);
    for (const group of groups) {
      this.listEl.appendChild(this._buildMonthGroup(group, monthKeys));
    }
  }

  // -------------------------------------------------------------- 内部渲染

  _groupByMonth() {
    const map = new Map();
    for (const item of this.days) {
      const key = monthKeyOf(item.day);
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(item);
    }
    return [...map.entries()].map(([key, items]) => ({ key, items }));
  }

  _buildMonthGroup(group, monthKeys) {
    const monthHours = group.items.reduce((sum, item) => sum + item.hours.length, 0);
    const expanded = this.expandedMonth === group.key;

    const wrap = element("div", "month-group" + (expanded ? "" : " collapsed"));

    const head = element("button", "month-head");
    head.type = "button";
    head.title = expanded ? "折叠这个月" : "展开这个月";
    head.dataset.month = group.key;

    const label = element("span", "month-label");
    const icon = element("span", "month-icon");
    icon.innerHTML = SVG_CALENDAR;
    label.append(icon.firstElementChild || icon, element("span", "", monthLabelOf(group.key)));

    const meta = element("span", "month-meta");
    const chevron = element("span", "month-chevron");
    chevron.innerHTML = SVG_CHEVRON_DOWN;
    meta.append(element("span", "", `${monthHours} 小时`), chevron.firstElementChild || chevron);

    head.append(label, meta);
    head.addEventListener("click", () => {
      this.expandedMonth = expanded ? null : group.key;
      this.render();
    });
    wrap.appendChild(head);

    if (expanded) {
      const body = element("div", "month-body");
      body.appendChild(this._buildMonthCalendar(group, monthKeys));
      wrap.appendChild(body);
    }
    return wrap;
  }

  _buildMonthCalendar(group, monthKeys) {
    const year = Number(group.key.slice(0, 4));
    const month = Number(group.key.slice(4, 6));
    const index = monthKeys.indexOf(group.key);

    const cal = element("div", "month-cal");

    const bar = element("div", "cal-bar");
    bar.append(
      this._monthNav("left", monthKeys[index + 1]),
      element("strong", "", `${year} 年 ${month} 月`),
      this._monthNav("right", monthKeys[index - 1])
    );

    const weekdays = element("div", "cal-weekdays");
    for (const name of WEEKDAYS) weekdays.appendChild(element("span", "", name));

    const grid = element("div", "cal-grid");
    for (let i = 0; i < leadingBlanks(year, month); i += 1) {
      grid.appendChild(element("span", "cal-day blank"));
    }

    for (let dayNumber = 1; dayNumber <= daysInMonth(year, month); dayNumber += 1) {
      grid.appendChild(this._buildDayCell(group, year, month, dayNumber));
    }

    cal.append(bar, weekdays, grid);
    return cal;
  }

  _monthNav(direction, targetMonth) {
    const button = element("button", "cal-nav");
    button.type = "button";
    button.disabled = !targetMonth;
    button.innerHTML = SVG_CHEVRON(direction);
    button.setAttribute(
      "aria-label",
      targetMonth ? (direction === "left" ? "上一个月" : "下一个月") : "没有更多月份"
    );
    if (targetMonth) {
      button.addEventListener("click", () => {
        this.expandedMonth = targetMonth;
        this.selectedDay = null;
        this.syncedDay = this.activeDay;
        this.render();
      });
    }
    return button;
  }

  _buildDayCell(group, year, month, dayNumber) {
    const dayKey = `${group.key}${String(dayNumber).padStart(2, "0")}`;
    const info = group.items.find((item) => item.day === dayKey);
    const hourCount = info ? info.hours.length : 0;

    const cell = element("button", "cal-day");
    cell.type = "button";
    if (hourCount) cell.classList.add("has");
    if (dayKey === this.selectedDay) cell.classList.add("selected");
    else if (dayKey === this.activeDay) cell.classList.add("active");
    cell.disabled = !hourCount;
    cell.title = hourCount
      ? `${fmt.formatDayLabel(dayKey)} ${fmt.formatWeekday(dayKey)} · ${hourCount} 小时有录像`
      : `${fmt.formatDayLabel(dayKey)} 无录像`;
    cell.appendChild(element("span", "", String(dayNumber)));

    if (hourCount) {
      // 角标是当天有录像的小时数（真实数字，最多 24）
      cell.appendChild(element("small", "", String(hourCount)));
      cell.addEventListener("click", () => this._selectDay(dayKey, info));
    }
    return cell;
  }

  _selectDay(dayKey, info) {
    if (!info || this.selectedDay === dayKey) return;
    this.selectedDay = dayKey;
    this.expandedMonth = monthKeyOf(dayKey);
    this.syncedDay = dayKey;
    this.onSelectDay(dayKey);
  }
}
