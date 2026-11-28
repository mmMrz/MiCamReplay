"""米家回看 —— 本地 HTTP 服务入口。

职责：
    - 提供前端静态页面
    - 提供设备 / 日期 / 片段的结构化查询接口
    - 以支持 Range 的方式输出 mp4，供浏览器任意拖动播放

安全：
    - 只监听本机回环地址（127.0.0.1），不对外网或局域网暴露
    - 所有路径参数走白名单格式校验 + resolve 父目录校验
    - 拒绝来自非本机页面的跨站请求

启动：
    python server.py              # 使用上次记住的目录
    python server.py --root "\\\\NAS\\share\\xiaomi_camera_videos"
"""

from __future__ import annotations

import argparse
import json
import re
import socket
import threading
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlparse

from replay import browse, config, library, transcode
from replay.http_range import send_file_with_range

APP_DIR = Path(__file__).resolve().parent
WEB_DIR = APP_DIR / "web"

STATIC_ROUTES: dict[str, str] = {
    "/": "index.html",
    "/index.html": "index.html",
    "/css/style.css": "css/style.css",
}

JS_ROUTE_RE = re.compile(r"^/js/[a-z0-9_-]+\.js$")
MAX_JSON_BODY = 1024 * 1024


class ReplayServer(ThreadingHTTPServer):
    """多线程服务器；视频请求会长时间占用线程，必须允许并发。"""

    daemon_threads = True
    allow_reuse_address = True


class Handler(BaseHTTPRequestHandler):
    server_version = "MiCamReplay/1.0"
    protocol_version = "HTTP/1.1"

    # ------------------------------------------------------------ 入口

    def do_GET(self) -> None:          # noqa: N802 (标准库命名)
        self._handle("GET")

    def do_HEAD(self) -> None:         # noqa: N802
        self._handle("HEAD")

    def do_POST(self) -> None:         # noqa: N802
        self._handle("POST")

    def log_message(self, fmt: str, *args) -> None:   # 减少控制台噪音
        status = args[1] if len(args) > 1 else ""
        if str(status).startswith(("4", "5")):
            super().log_message(fmt, *args)

    def _handle(self, method: str) -> None:
        try:
            self._dispatch(method)
        except library.LibraryError as exc:
            self._send_json(400, {"error": str(exc)})
        except (BrokenPipeError, ConnectionResetError):
            return
        except Exception as exc:   # 兜底，保证单次请求异常不会拖垮服务
            self._send_json(500, {"error": f"服务器内部错误：{exc}"})

    def _dispatch(self, method: str) -> None:
        parsed = urlparse(self.path)
        path = unquote(parsed.path)
        query = parse_qs(parsed.query, keep_blank_values=True)

        if path.startswith("/api/") or path == "/media":
            if method == "POST" and not self._origin_allowed():
                self._send_json(403, {"error": "拒绝跨站请求"})
                return

        if method == "POST":
            if path == "/api/config":
                self._api_save_config()
            else:
                self._send_json(404, {"error": "接口不存在"})
            return

        # 以下均为 GET / HEAD
        if path == "/api/health":
            self._send_json(200, {"ok": True, "version": "1.0"})
        elif path == "/api/config":
            self._api_get_config(query)
        elif path == "/api/devices":
            self._api_devices(query)
        elif path == "/api/days":
            self._api_days(query)
        elif path == "/api/clips":
            self._api_clips(query)
        elif path == "/api/browse":
            self._api_browse(query)
        elif path == "/api/capabilities":
            self._api_capabilities()
        elif path == "/media":
            self._api_media(query)
        else:
            self._serve_static(path)

    # ------------------------------------------------------------ 工具

    @staticmethod
    def _query(query: dict, key: str) -> str:
        values = query.get(key) or [""]
        return (values[0] or "").strip()

    def _send_json(self, status: int, payload: dict) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def _origin_allowed(self) -> bool:
        """只接受本机页面发起的写请求，避免任意网站操作本地服务。"""
        origin = self.headers.get("Origin")
        if not origin:
            return True
        allowed = ("http://127.0.0.1", "http://localhost", "http://[::1]")
        return origin.startswith(allowed)

    def _read_json_body(self) -> dict:
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            length = 0
        if length <= 0 or length > MAX_JSON_BODY:
            raise library.LibraryError("请求体为空或过大")
        try:
            payload = json.loads(self.rfile.read(length).decode("utf-8"))
        except (UnicodeDecodeError, ValueError) as exc:
            raise library.LibraryError("请求体不是合法 JSON") from exc
        if not isinstance(payload, dict):
            raise library.LibraryError("请求体必须是 JSON 对象")
        return payload

    def _resolve_root_param(self, query: dict) -> Path:
        """优先用请求参数里的 root，其次用配置里记住的目录。"""
        root_param = self._query(query, "root")
        if not root_param:
            root_param = config.load_config().get("root", "")
        return library.ensure_root(root_param)

    # ------------------------------------------------------------ 接口

    def _api_get_config(self, query: dict) -> None:
        cfg = config.load_config()
        root = cfg.get("root", "")
        self._send_json(
            200,
            {
                "root": root,
                "exists": bool(root) and Path(root).is_dir(),
                "encoder": cfg.get("encoder", transcode.ENCODER_SOFTWARE),
            },
        )

    def _api_save_config(self) -> None:
        payload = self._read_json_body()
        patch: dict[str, str] = {}

        if "root" in payload:
            raw_root = str(payload.get("root", "")).strip()
            patch["root"] = str(library.ensure_root(raw_root))   # 路径必须真实可访问

        if "encoder" in payload:
            encoder = str(payload.get("encoder", "")).strip()
            if encoder not in transcode.VALID_ENCODERS:
                raise library.LibraryError("encoder 只能是 software 或 hardware")
            if encoder == transcode.ENCODER_HARDWARE and not transcode.hardware_available():
                raise library.LibraryError("这台机器没有可用的显卡编码器，只能继续用 CPU")
            patch["encoder"] = encoder

        if not patch:
            raise library.LibraryError("没有可保存的配置项")

        cfg = config.save_config(patch)
        if "root" in patch:
            config.push_recent(patch["root"])
        self._send_json(
            200,
            {
                "root": cfg.get("root", ""),
                "encoder": cfg.get("encoder", transcode.ENCODER_SOFTWARE),
            },
        )

    def _api_devices(self, query: dict) -> None:
        root = self._resolve_root_param(query)
        devices = library.list_devices(root)
        self._send_json(
            200,
            {
                "root": str(root),
                "devices": [
                    {"mac": device.mac, "name": device.display_name}
                    for device in devices
                ],
            },
        )

    def _api_days(self, query: dict) -> None:
        root = self._resolve_root_param(query)
        device = library.ensure_device(root, self._query(query, "device"))
        self._send_json(200, {"days": library.list_days(device)})

    def _api_clips(self, query: dict) -> None:
        root = self._resolve_root_param(query)
        device = library.ensure_device(root, self._query(query, "device"))
        day = self._query(query, "day")
        clips = library.list_clips(device, day)
        self._send_json(200, library.build_day_summary(device, day, clips))

    def _api_media(self, query: dict) -> None:
        root = self._resolve_root_param(query)
        device = library.ensure_device(root, self._query(query, "device"))
        path = library.resolve_clip_path(
            device,
            self._query(query, "hour"),
            self._query(query, "file"),
        )

        # format=h264：把 HEVC 片段实时转成 H.264，供不支持 HEVC 的浏览器播放。
        # ss：从片段内第几秒开始转，用于转码模式下拖动定位。
        if self._query(query, "format") == "h264":
            try:
                start = float(self._query(query, "ss") or 0)
            except ValueError:
                raise library.LibraryError("ss 参数必须是数字")
            if start < 0 or start > 600:
                raise library.LibraryError("ss 参数超出范围")
            encoder = self._query(query, "encoder") or config.load_config().get(
                "encoder", transcode.ENCODER_SOFTWARE
            )
            if encoder not in transcode.VALID_ENCODERS:
                encoder = transcode.ENCODER_SOFTWARE
            if self.command == "HEAD":
                self.send_response(200)
                self.send_header("Content-Type", "video/mp4")
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
            transcode.stream_transcode(self, path, start, encoder)
            return

        send_file_with_range(self, path, content_type="video/mp4")

    def _api_capabilities(self) -> None:
        """告诉前端本机具备哪些播放能力，前端据此决定直读还是转码、开不开显卡开关。"""
        ffmpeg = transcode.find_ffmpeg()
        hardware = bool(ffmpeg) and transcode.hardware_available(ffmpeg)
        encoder = config.load_config().get("encoder", transcode.ENCODER_SOFTWARE)
        if encoder == transcode.ENCODER_HARDWARE and not hardware:
            encoder = transcode.ENCODER_SOFTWARE
        self._send_json(
            200,
            {
                "transcode": bool(ffmpeg),
                "ffmpegPath": ffmpeg or "",
                "hardwareEncoder": hardware,
                "encoder": encoder,
            },
        )

    # ------------------------------------------------------------ 目录浏览

    def _api_browse(self, query: dict) -> None:
        """目录浏览：快速位置 / 最近使用 / 当前目录的子文件夹，实现在 replay.browse。"""
        self._send_json(200, browse.browse(self._query(query, "path")))

    # ------------------------------------------------------------ 静态资源

    def _serve_static(self, path: str) -> None:
        relative = STATIC_ROUTES.get(path)
        if relative is None and JS_ROUTE_RE.match(path):
            relative = path.lstrip("/")
        if relative is None:
            self._send_json(404, {"error": "资源不存在"})
            return

        file_path = WEB_DIR / relative
        if not file_path.is_file():
            self._send_json(404, {"error": "资源不存在"})
            return

        content_type = "text/html; charset=utf-8"
        if relative.endswith(".css"):
            content_type = "text/css; charset=utf-8"
        elif relative.endswith(".js"):
            content_type = "text/javascript; charset=utf-8"
        send_file_with_range(self, file_path, content_type=content_type)


# ---------------------------------------------------------------- 启动


def find_free_port(host: str, start: int, attempts: int = 30) -> int:
    for offset in range(attempts):
        port = start + offset
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            try:
                sock.bind((host, port))
            except OSError:
                continue
            return port
    raise RuntimeError(f"端口 {start}~{start + attempts - 1} 均被占用")


def _is_lan_ip(ip: str) -> bool:
    """是否是常见家庭/办公局域网的私有地址（10/8、172.16~31、192.168/16）。"""
    parts = ip.split(".")
    if len(parts) != 4 or not all(part.isdigit() for part in parts):
        return False
    first, second = int(parts[0]), int(parts[1])
    return (
        first == 10
        or (first == 192 and second == 168)
        or (first == 172 and 16 <= second <= 31)
    )


def lan_address() -> str:
    """取本机局域网 IPv4，用于打印"手机/平板该访问哪个地址"。

    只认私有网段，这样能自动跳过代理/VPN 的虚拟网卡（常见 198.18/198.19 网段）。
    """
    candidates: list[str] = []
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            candidates.append(info[4][0])
    except OSError:
        pass

    candidates = [ip for ip in candidates if _is_lan_ip(ip)]
    # 家里路由器多半是 192.168 段，优先报它
    candidates.sort(key=lambda ip: (0 if ip.startswith("192.168.") else 1, ip))
    if candidates:
        return candidates[0]

    # 主机名解析不到时，退回"让系统选出口网卡"的办法
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
            sock.connect(("223.5.5.5", 80))
            address = sock.getsockname()[0]
            return address if _is_lan_ip(address) else ""
    except OSError:
        return ""


def is_loopback(host: str) -> bool:
    return host in ("localhost",) or host.startswith("127.") or host.startswith("::1")


def main() -> None:
    parser = argparse.ArgumentParser(description="米家回看本地服务")
    parser.add_argument("--root", default="", help="录像根目录 xiaomi_camera_videos")
    parser.add_argument("--port", type=int, default=8765, help="监听端口，默认 8765")
    parser.add_argument("--host", default="127.0.0.1", help="监听地址，默认仅本机")
    parser.add_argument("--no-browser", action="store_true", help="启动后不自动打开浏览器")
    args = parser.parse_args()

    if args.root:
        try:
            resolved = library.ensure_root(args.root)
            config.save_config({"root": str(resolved)})
        except library.LibraryError as exc:
            print(f"[警告] 指定的目录不可用：{exc}")

    port = find_free_port(args.host, args.port)
    server = ReplayServer((args.host, port), Handler)
    bind_host = "127.0.0.1" if is_loopback(args.host) else args.host
    url = f"http://{bind_host}:{port}/"

    print("米家回看已启动")
    print(f"  地址：{url}")
    if not is_loopback(args.host):
        lan = lan_address()
        if lan:
            print(f"  局域网：http://{lan}:{port}/  （同一 WiFi/网段的手机、平板用这个）")
        print("  注意：已对局域网开放，服务本身没有鉴权，别把这个地址暴露到公网")
    print(f"  网页目录：{WEB_DIR}")
    print("  关闭窗口或按 Ctrl+C 结束服务")

    if not args.no_browser:
        threading.Timer(0.8, lambda: webbrowser.open(url)).start()

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n已停止")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
