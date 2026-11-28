# MiCamReplay · 米家回看

直接读 NAS / 本地磁盘上小米摄像头录像的**本地回看工具**，用来绕开米家 APP 通过 WiFi 连摄像头回看内存卡的卡顿。
选目录 → 选摄像头 → 日历定位 → 连续播放，全程本地，不上传任何画面。

## 为什么有这个东西

小米摄像头（如 `xiaomi_camera_videos` 那套固件）会把录像按「设备 MAC / 小时」写成 1 分钟一个的 mp4 片段：

```
xiaomi_camera_videos/
└── 78DF72155FC9/                   # 设备目录 = 摄像头 MAC（12 位十六进制）
    └── 2026091500/                 # YYYYMMDDHH，这一小时
        ├── 00M50S_1789401650.mp4   # 本小时内第 0 分 50 秒开始，epoch 1789401650
        └── ...
```

用米家 APP 找「某个东西什么时候出现过」要一直拖进度条，卡到不能用。这个工具直接读这些文件，
按时间轴播放，翻哪看哪。

## 功能

- 目录选择面板：快速位置（用户目录 + 盘符）、最近使用、逐级浏览、直接粘贴路径，选择自动记住
- 多摄像头识别（按 MAC 目录），顶栏切换
- 左侧**月历**定位：按月份折叠，有录像的日期格子里显示当天有录像的小时数，点日期即加载
- 内容区 24 格小时条 + 一条按真实时间比例画的片段轨道，缺片用斜纹表现，支持点击定位、拖动
- 片段之间自动连播，跨小时、跨天都会续；快捷键播放/暂停/前后 ±10s、±60s、静音、全屏
- 浏览器解不了 H.265 时自动**实时转码**成 H.264，可选显卡加速

## 技术栈与版本

刻意做得很轻：**零第三方依赖、零构建步骤**，解压就能跑。

| 部分 | 用什么 | 版本 / 说明 |
|---|---|---|
| 语言（后端） | Python（纯标准库） | 需 **3.10+**（用了 `X \| None` 类型写法）；实测 3.14，`http.server.ThreadingHTTPServer` |
| 后端框架 | 无 | 不依赖 Flask/FastAPI，`server.py` 自己写路由 |
| 语言（前端） | JavaScript（原生 ES Module） | 无框架、无 npm、无 vite/webpack，`<script type="module">` 直接加载 |
| 播放 | HTML5 `video` + 手写播放器 | 不用 MediaSource，片段之间是切源衔接 |
| 转码 | ffmpeg（可选） | 实测 9.0.2；支持 `libx264`（CPU）与 `h264_amf`（AMD 显卡） |
| 运行环境 | Windows 10/11 | 只监听 `127.0.0.1`，单机自用 |

前端不用 React/Vue 是故意的：整个 UI 就几个 JS 模块，加构建链只会让「双击即用」变成「先 npm install」。

## 目录结构

```
.
├── run.bat              双击启动（Windows）
├── server.py             HTTP 服务入口：路由分发 + 静态页 + API + 媒体输出
├── replay/
│   ├── naming.py        文件名 / 小时目录 / MAC 解析（纯函数，有测试）
│   ├── library.py       设备、日期、当天片段索引（带路径穿越防护）
│   ├── browse.py        目录选择面板数据：快速位置 / 最近使用 / 子目录分类
│   ├── http_range.py    RFC 7233 单范围 Range 响应
│   ├── transcode.py     H.265 → H.264 实时转码（ffmpeg 管道，边转边发）
│   └── config.py        配置读写（原子写）
├── web/                 前端：index.html + css + js（原生 ES Module）
│   └── js/
│       ├── main.js       界面编排：数据流、播放、快捷键
│       ├── calendar.js   左栏月历（渲染 + 选择态）
│       ├── timeline.js   片段轨道（canvas 绘制 + 点击/拖动定位）
│       ├── player.js     播放器封装（切源衔接、转码流定位）
│       ├── folder-browser.js  目录选择弹窗
│       ├── format.js     时间 / 体积格式化
│       ├── api.js        HTTP 调用
│       └── toast.js      轻提示
├── tests/               单元测试（unittest）
└── data/config.json     运行时生成：记住的目录、编码器等
```

## 怎么运行

### 前置

- Python 3.10 以上，命令能直接 `python` 调用（Windows 装的时候记得勾 Add to PATH）。
- 转码需要 ffmpeg，二选一：
  1. 把 `ffmpeg.exe` 放到 `tools/ffmpeg.exe`（推荐，跟着项目走）；
  2. 装到系统 PATH 里。
  仓库里**没有**放 ffmpeg.exe（单个文件 100 MB 超过 GitHub 限制），自己下一次就行，
  官方 Windows 构建：[ffmpeg.org/download.html](https://ffmpeg.org/download.html) 或 [gyan.dev](https://www.gyan.dev/ffmpeg/builds/)。

### 启动

双击 `run.bat`：会自动拉起服务并打开浏览器，**关掉那个黑色窗口就等于结束整个程序**。
重复双击不会启动第二份服务——检测到 8765 已经在跑，就直接把页面唤出来。
`run.bat` 里的提示文案是纯英文的（cmd 按系统代码页解析 bat，混中文容易炸），中文提示由 Python 打印。

命令行：

```bash
python server.py                                  # 用上次记住的目录
python server.py --root "\\NAS\xiaomi_camera_videos" --port 8765
python server.py --no-browser                     # 不自动开浏览器
```

| 参数 | 说明 |
|---|---|
| `--root` | 录像根目录，覆盖配置文件里的值 |
| `--port` | 默认 `8765`，被占用会自动往后找空闲端口 |
| `--host` | 监听地址，默认 `127.0.0.1` 仅本机；给手机看就传 `0.0.0.0` |
| `--no-browser` | 启动后不自动开浏览器 |

服务只绑 `127.0.0.1`，局域网其它机器访问不到。

### 局域网访问（手机 / 平板）

想在沙发/床上用手机看，把监听地址放开：

```bash
python server.py --host 0.0.0.0
```

启动时会多打印一行「局域网：http://192.168.x.x:8765/」，手机连同一个 WiFi 打开这个地址即可。
Windows 防火墙第一次可能要放行一次（专用网络、TCP 8765）；也可以手动加规则：

```powershell
New-NetFirewallRule -DisplayName "MiCamReplay 8765" -Direction Inbound -Action Allow `
  -Protocol TCP -LocalPort 8765 -Profile Private
```

⚠️ 这个模式**没有登录/口令**，同网段任何人知道地址就能看你的录像、拉走 mp4。只适合家里内网用，
不要把端口映射到公网，也不要在公共 WiFi 下开。

## 配置

配置写在 `data/config.json`，不存在会自动创建：

| 字段 | 类型 | 说明 |
|---|---|---|
| `root` | string | 上次使用的录像根目录 |
| `encoder` | `"software"` \| `"hardware"` | 转码用 CPU（libx264）还是显卡（h264_amf） |
| `recentRoots` | string[] | 最近使用的目录，最多 6 个，自动剔除已不存在的 |

改配置不用手工编辑，界面上的「录像目录」「显卡加速」开关会即时写回。手动改也没问题，重启生效。

## 使用

1. 点顶部「录像目录」打开选择面板：
   - 左栏「快速位置」（用户目录 + 各盘符）和「最近使用」，点一下直接跳过去；
   - 右栏逐级点文件夹，也可以粘贴完整路径（带引号也行，`d` / `D:` 会自动补成 `D:\`）后点「前往」；
   - 面板会标注哪层是 `xiaomi_camera_videos`（录像库）、哪层是摄像头目录。
2. 顶栏「摄像头」选设备（只有一台时直接显示 MAC，多台才出现下拉）。
3. 左栏月历：点月份标题折叠/展开；格子里日号在上、小数字是当天有录像的小时数。点日期即加载那一天。
4. 内容区 24 个格子是小时，有色表示有录像，右上角小黄点表示这小时有缺片。
5. 青色轨道是这一小时的片段分布（按真实时间比例），标题写着段数和总体积，斜纹是缺片。
6. 底部输入框可直接输时间：`03:12:40` 或 `2026-09-15 03:12:40`。

快捷键：`空格` 播放/暂停，`←/→` ±10 秒，`Shift+←/→` ±60 秒，`M` 静音，`F` 全屏。

## 转码与显卡加速

这批录像的真实编码是 **H.265 / HEVC（hvc1）**。Windows 上没装 HEVC Video Extensions 的 Chrome / Edge
解不了，表现为「进度在走但画面全黑」。程序检测到就自动调 ffmpeg 把片段实时转成 H.264：

- 首帧大约晚 0.6~1.2 秒，拖动定位时有一次重新取流；
- CPU 编码约 8 倍实时（Ryzen 5 5600G 实测），占用 10%~15%；
- 浏览器本身支持 HEVC 时直接读原文件，零开销。

「显卡加速」开关在有可用硬件编码器时出现：

| 模式 | 编码器 | 说明 |
|---|---|---|
| 关（默认） | `libx264` | 兼容性最好 |
| 开 | `h264_amf` | AMD 显卡；实测 8 秒 2K 片 0.86 秒编完，肉眼无差 |

个别驱动下硬编可能花屏，遇到就关掉开关或把 `encoder` 改回 `software`。

## 接口

| 路径 | 作用 |
|---|---|
| `GET /api/health` | 健康检查 |
| `GET/POST /api/config` | 读配置 / 改 `root`、`encoder` |
| `GET /api/devices?root=` | 列出设备（MAC 目录，严格 `^[0-9A-Fa-f]{12}$`） |
| `GET /api/days?root=&device=` | 列日期及每天有录像的小时 |
| `GET /api/clips?root=&device=&hour=` | 某小时片段索引（含 epoch、size） |
| `GET /api/browse?path=` | 目录浏览：`roots`、`recent`、`entries` |
| `GET /api/capabilities` | 浏览器/编码器能力 |
| `GET /media?root=&device=&hour=&file=[&format=h264&ss=N&encoder=]` | 媒体流；`format=h264` 走实时转码 |

## 测试

```bash
python -m unittest discover -s tests
```

`naming.py` 是地基，解析规则改动前先跑这组测试。

## 分支约定

| 分支 | 用途 |
|---|---|
| `master` | 正式分支，只放已验证可发布的版本 |
| `test` | 测试分支，功能开发完成后先推这里验证 |
| `dev` | 开发分支，日常开发都在这上面 |

## 已知限制

- 只读本地/网络挂载目录，不索引、不缓存、不转存任何画面。
- 片段之间是「切源」衔接，不是 MSE 级无缝，接缝处可能黑一下。
- 摄像头正在写入的文件可能短暂不可读，用右上刷新重扫。
- 转码模式下不能随机 seek，每次定位重新取一段流（对外时间轴仍然连续）。

## License

个人自用项目，未声明许可；要用请先联系作者。
