from http.server import ThreadingHTTPServer


class LocalHTTPServer(ThreadingHTTPServer):
    # Accept a burst from 20 clients without filling Python's small default
    # listen queue before the configured network faults take effect.
    request_queue_size = max(ThreadingHTTPServer.request_queue_size, 64)
