#!/bin/bash
# 数学发明家 PWA · 一键启动本地静态服务
# 用法：
#   ./start-pwa.sh            # 默认 http://127.0.0.1:8765
#   ./start-pwa.sh 9000       # 指定端口
#   NO_OPEN=1 ./start-pwa.sh  # 不自动打开浏览器
# 说明：PWA 无法从 file:// 安装，必须通过 http:// 访问。
set -euo pipefail
cd "$(dirname "$0")"

if ! command -v python3 >/dev/null 2>&1; then
  echo "未找到 python3。macOS 可执行：xcode-select --install" >&2
  exit 1
fi

exec python3 - "${1:-8765}" <<'PY'
import functools
import http.server
import os
import socketserver
import sys
import urllib.parse
import webbrowser

ROOT = os.getcwd()
START_PORT = int(sys.argv[1])
ENTRY = "数学发明家-学习链.html"


class Handler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {
        **http.server.SimpleHTTPRequestHandler.extensions_map,
        ".html": "text/html; charset=utf-8",
        ".js": "text/javascript; charset=utf-8",
        ".webmanifest": "application/manifest+json; charset=utf-8",
        ".png": "image/png",
        ".json": "application/json; charset=utf-8",
    }

    def end_headers(self):
        # 本地开发不做强缓存，保证改动立即生效；离线缓存由 Service Worker 负责
        self.send_header("Cache-Control", "no-cache, no-store, must-revalidate")
        self.send_header("Service-Worker-Allowed", "/")
        super().end_headers()

    def log_message(self, fmt, *args):
        sys.stderr.write("  %s - %s\n" % (self.address_string(), fmt % args))


class Server(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True


httpd = None
for port in range(START_PORT, START_PORT + 30):
    try:
        httpd = Server(("127.0.0.1", port), functools.partial(Handler, directory=ROOT))
        break
    except OSError:
        continue

if httpd is None:
    sys.exit("端口 %d-%d 都被占用，请换一个：./start-pwa.sh 9100" % (START_PORT, START_PORT + 29))

url = "http://127.0.0.1:%d/%s" % (httpd.server_address[1], urllib.parse.quote(ENTRY))
print("")
print("  数学发明家 PWA 已启动")
print("  服务目录：%s" % ROOT)
print("  入口页：  %s" % url)
print("  停止：    Ctrl + C")
print("")
print("  提示：第一次打开会预缓存全部 42 项（37 个页面 + 5 个资源），等地址栏缓存完成后即可断网使用；")
print("        安装请用 Chrome / Edge 地址栏右侧的“安装”图标，或 Safari 的“添加到主屏幕”。")
print("")

if os.environ.get("NO_OPEN") != "1":
    try:
        webbrowser.open(url)
    except Exception:
        pass

try:
    httpd.serve_forever()
except KeyboardInterrupt:
    print("\n已停止本地服务。")
finally:
    httpd.server_close()
PY
