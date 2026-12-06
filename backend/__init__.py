"""Local writing services for Moyu."""
from http.server import ThreadingHTTPServer as _ThreadingHTTPServer

# Python 默认 TCP listen backlog 仅 5，浏览器并发加载十余个静态资源时易触发本机 SYN 丢包。
if int(getattr(_ThreadingHTTPServer, "request_queue_size", 5) or 5) < 128:
    _ThreadingHTTPServer.request_queue_size = 128
_ThreadingHTTPServer.daemon_threads = True
