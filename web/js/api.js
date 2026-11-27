/** 与本地服务通信的薄封装：统一参数拼装、错误提示与超时处理。 */

export class ApiError extends Error {
  constructor(message, status = 0) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

async function request(path, { params = null, method = "GET", body = null } = {}) {
  const url = new URL(path, window.location.origin);
  if (params) {
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined && value !== null && value !== "") {
        url.searchParams.set(key, value);
      }
    }
  }

  const init = { method, headers: {} };
  if (body !== null) {
    init.headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(body);
  }

  let response;
  try {
    response = await fetch(url, init);
  } catch (error) {
    throw new ApiError("连不上本地服务，请确认那个黑色的命令行窗口还开着", 0);
  }

  let data = null;
  try {
    data = await response.json();
  } catch (error) {
    data = null;
  }

  if (!response.ok) {
    const message = (data && data.error) || `请求失败（HTTP ${response.status}）`;
    throw new ApiError(message, response.status);
  }
  return data || {};
}

export const api = {
  getConfig: () => request("/api/config"),
  /** 保存配置补丁，可只传 root，也可只传 encoder。 */
  saveConfig: (patch) => request("/api/config", { method: "POST", body: patch }),
  getDevices: (root) => request("/api/devices", { params: { root } }),
  getDays: (root, device) => request("/api/days", { params: { root, device } }),
  getClips: (root, device, day) => request("/api/clips", { params: { root, device, day } }),
  browse: (path) => request("/api/browse", { params: { path } }),
  getCapabilities: () => request("/api/capabilities"),
  /**
   * 媒体地址。
   * @param {{root:string, device:string, hour:string, file:string,
   *          format?:string|null, startSeconds?:number, encoder?:string|null}} options
   * format=h264 表示让服务端转码；startSeconds 是"从片段内第几秒开始"；
   * encoder 是 software / hardware，转码时用哪个编码器。
   */
  mediaUrl: ({ root, device, hour, file, format = null, startSeconds = 0, encoder = null }) => {
    const url = new URL("/media", window.location.origin);
    url.searchParams.set("root", root);
    url.searchParams.set("device", device);
    url.searchParams.set("hour", hour);
    url.searchParams.set("file", file);
    if (format) {
      url.searchParams.set("format", format);
      const start = Math.max(0, Math.round(Number(startSeconds) || 0));
      if (start > 0) url.searchParams.set("ss", String(start));
      if (encoder) url.searchParams.set("encoder", encoder);
    }
    return url.toString();
  },
};
