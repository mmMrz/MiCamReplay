"""米家回看后端核心包。

模块划分:
    naming.py      小米录像文件名 / 目录名解析（纯函数，无 IO）
    library.py     目录索引：设备、日期、片段
    http_range.py  HTTP Range 解析与文件流式响应
    config.py      用户配置持久化（上次选择的录像根目录）
"""

__version__ = "1.0.0"
