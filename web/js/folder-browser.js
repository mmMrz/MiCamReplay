/**
 * 录像目录选择器。
 *
 * 浏览器拿不到系统原生文件夹对话框，所以这里做一个服务端辅助的浏览面板：
 * 左边是"快速位置（用户目录 + 各盘符）"和"最近使用"，右边逐级点进去，
 * 也能直接粘贴完整路径（包括 NAS 的 UNC 路径）。
 * 面板会自动提示"这里就是录像根目录"。
 */

import { api } from "./api.js";
import { toast } from "./toast.js";

const FOLDER_ICON =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>';
const LIBRARY_ICON =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M10 9.5l5 2.5-5 2.5z"/></svg>';
const DEVICE_ICON =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2.5"/></svg>';
const DRIVE_ICON =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="7" width="18" height="10" rx="2"/><path d="M6 12h.01M9 12h.01"/></svg>';
const HOME_ICON =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 11l8-6 8 6v8a1 1 0 0 1-1 1h-4v-6H9v6H5a1 1 0 0 1-1-1z"/></svg>';
const RECENT_ICON =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6a2 2 0 0 1 2-2h9l5 5v9a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z"/><path d="M14 4v5h5"/></svg>';
const CHEVRON_ICON =
  '<svg class="item-chevron" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg>';

/** 去掉首尾空白和成对引号——资源管理器"复制为路径"会带引号；顺手补全光秃秃的盘符。 */
function normalizePath(raw) {
  let value = String(raw || "").trim();
  if (value.length > 1) {
    const head = value[0];
    const tail = value[value.length - 1];
    if ((head === '"' && tail === '"') || (head === "'" && tail === "'")) {
      value = value.slice(1, -1).trim();
    }
  }
  if (/^[a-zA-Z]$/.test(value)) return `${value.toUpperCase()}:\\`;
  if (/^[a-zA-Z]:$/.test(value)) return `${value[0].toUpperCase()}:\\`;
  return value;
}

/** 同一个路径的比较：Windows 不区分大小写，斜杠也常有多种写法。 */
function samePath(left, right) {
  if (!left || !right) return false;
  return left.replace(/[\\/]+/g, "\\").replace(/\\$/, "").toLowerCase() ===
    right.replace(/[\\/]+/g, "\\").replace(/\\$/, "").toLowerCase();
}

export class FolderBrowser {
  constructor({ onPick }) {
    this.onPick = onPick;

    this.modal = document.getElementById("browser-modal");
    this.pathLabel = document.getElementById("browser-path");
    this.listEl = document.getElementById("browser-list");
    this.rootsEl = document.getElementById("browser-roots");
    this.recentsEl = document.getElementById("browser-recents");
    this.recentHead = document.getElementById("browser-recent-head");
    this.flagEl = document.getElementById("browser-flag");
    this.noteEl = document.getElementById("browser-note");
    this.inputEl = document.getElementById("browser-input");
    this.upBtn = document.getElementById("browser-up");
    this.goBtn = document.getElementById("browser-go");
    this.confirmBtn = document.getElementById("browser-confirm");

    this.currentPath = "";
    this.parentPath = null;
    this.roots = [];
    this.recent = [];
    this.token = 0;

    this._bind();
  }

  _bind() {
    document.getElementById("browser-close").addEventListener("click", () => this.close());
    document.getElementById("browser-cancel").addEventListener("click", () => this.close());
    const backdrop = this.modal.querySelector(".modal-backdrop");
    if (backdrop) backdrop.addEventListener("click", () => this.close());

    // 根目录（盘符列表）里"上一级"没有父级，此时退回到"我的电脑"，避免卡死在某个盘里
    this.upBtn.addEventListener("click", () => this.navigate(this.parentPath || ""));

    this.goBtn.addEventListener("click", () => this._submitInput());

    this.confirmBtn.addEventListener("click", () => {
      if (!this.currentPath) {
        toast("先进入要使用的文件夹", "error");
        return;
      }
      const picked = this.currentPath;
      this.close();
      this.onPick(picked);
    });

    this.inputEl.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        this._submitInput();
      }
    });

    document.addEventListener("keydown", (event) => {
      if (this.modal.hidden) return;
      if (event.key === "Escape") {
        event.stopPropagation();
        this.close();
      }
    }, true);
  }

  _submitInput() {
    const value = normalizePath(this.inputEl.value);
    if (!value) {
      toast("先填一个路径", "error");
      return;
    }
    this.navigate(value);
  }

  open(initialPath = "") {
    this.modal.hidden = false;
    this.inputEl.value = "";
    this._setConfirmEnabled(false);

    const start = initialPath || "";
    this.navigate(start).then((ok) => {
      // 上次的目录打不开时，直接退到"我的电脑"，让用户重新挑
      if (!ok) this.navigate("");
    });
  }

  close() {
    this.modal.hidden = true;
  }

  /** 浏览某个目录；空路径代表"我的电脑"（只显示左栏快速位置）。返回是否成功。 */
  async navigate(path) {
    const token = ++this.token;
    this.listEl.textContent = "正在读取…";

    try {
      const data = await api.browse(path || "");
      if (token !== this.token) return false;
      this._render(data);
      return true;
    } catch (error) {
      if (token !== this.token) return false;
      toast(error.message || "目录无法访问", "error");
      this.listEl.textContent = "";
      this.listEl.appendChild(
        this._makeEmpty("这个路径打不开，换一个，或者从左边重新选")
      );
      return false;
    }
  }

  _render(data) {
    this.currentPath = data.path || "";
    this.parentPath = data.parent || null;
    this.roots = data.roots || [];
    this.recent = data.recent || [];

    this.pathLabel.textContent = data.path || "我的电脑";
    this.pathLabel.title = data.path || "";
    this.inputEl.value = data.path || "";
    // 没有父级时"上一级"退回"我的电脑"，所以永远可点
    this.upBtn.disabled = !data.path;
    this.upBtn.title = this.parentPath ? "返回上一级" : "回到我的电脑";
    this._setConfirmEnabled(Boolean(this.currentPath));

    this._renderSide();
    this._renderFlag(data);
    this._renderEntries(data);

    this.noteEl.textContent = data.path
      ? `当前：${data.path}`
      : "先从左边挑一个位置，或者粘贴完整路径";
  }

  /** 左栏：快速位置 + 最近使用 */
  _renderSide() {
    this.rootsEl.textContent = "";
    for (const root of this.roots) {
      const icon = root.kind === "home" ? HOME_ICON : DRIVE_ICON;
      this.rootsEl.appendChild(
        this._sideItem(root.name, root.path, icon, samePath(root.path, this.currentPath))
      );
    }

    this.recentsEl.textContent = "";
    this.recentHead.hidden = !this.recent.length;
    for (const path of this.recent) {
      this.recentsEl.appendChild(
        this._sideItem(path, path, RECENT_ICON, samePath(path, this.currentPath))
      );
    }
    if (!this.recent.length) {
      const empty = document.createElement("div");
      empty.className = "side-empty";
      empty.textContent = "还没选过目录";
      this.recentsEl.appendChild(empty);
    }
  }

  _sideItem(label, path, icon, active) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "side-item" + (active ? " active" : "");
    button.title = path;

    const iconWrap = document.createElement("span");
    iconWrap.innerHTML = icon;
    const text = document.createElement("span");
    text.textContent = label;

    button.append(iconWrap.firstElementChild || iconWrap, text);
    button.addEventListener("click", () => this.navigate(path));
    return button;
  }

  _renderFlag(data) {
    if (data.isRootCandidate) {
      this._showFlag("这个目录下发现了摄像头文件夹，可以直接拿它当录像根目录。");
    } else if (data.isDevice) {
      this._showFlag("当前目录本身就是一个摄像头文件夹，也可以直接选用。");
    } else if (data.hasLibrary) {
      this._showFlag("下面的 xiaomi_camera_videos 才是录像根目录，点进去再选。");
    } else {
      this.flagEl.hidden = true;
    }
  }

  _renderEntries(data) {
    this.listEl.textContent = "";

    if (!data.path) {
      this.listEl.appendChild(
        this._makeEmpty("从左边选一个磁盘或最近位置，也可以直接输入路径")
      );
      return;
    }

    const entries = data.entries || [];
    if (!entries.length) {
      this.listEl.appendChild(this._makeEmpty("这个文件夹里没有子文件夹"));
      return;
    }

    for (const entry of entries) {
      this.listEl.appendChild(this._makeItem(entry));
    }
  }

  _showFlag(text) {
    this.flagEl.textContent = text;
    this.flagEl.hidden = false;
  }

  _setConfirmEnabled(enabled) {
    this.confirmBtn.disabled = !enabled;
  }

  _makeItem(entry) {
    const kind = entry.kind || (entry.isDevice ? "device" : "dir");
    const button = document.createElement("button");
    button.type = "button";
    button.className = `browser-item ${kind}`;
    button.dataset.path = entry.path;

    const icon = document.createElement("span");
    icon.className = "item-icon";
    icon.innerHTML =
      kind === "library" ? LIBRARY_ICON : kind === "device" ? DEVICE_ICON : FOLDER_ICON;

    const name = document.createElement("span");
    name.className = "item-name";
    name.textContent = entry.name;

    button.append(icon, name);

    if (kind === "library") {
      const tag = document.createElement("span");
      tag.className = "item-tag";
      tag.textContent = "录像库";
      button.appendChild(tag);
    } else if (kind === "device") {
      const tag = document.createElement("span");
      tag.className = "item-tag";
      tag.textContent = "摄像头";
      button.appendChild(tag);
    }

    const chevron = document.createElement("span");
    chevron.innerHTML = CHEVRON_ICON;
    if (chevron.firstElementChild) button.appendChild(chevron.firstElementChild);

    button.addEventListener("click", () => this.navigate(entry.path));
    return button;
  }

  _makeEmpty(text) {
    const node = document.createElement("div");
    node.className = "browser-empty";
    node.textContent = text;
    return node;
  }
}
