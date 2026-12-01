"""Send captured HTTP flows to the local Observatron process."""

import base64
import json
import os
import sys
import threading

from mitmproxy import ctx, http


BODY_LIMIT = 128 * 1024
CAPTURE_BODIES = os.environ.get("OBSERVATRON_PROXY_BODIES") == "1"


def emit(message):
    print("OBSERVATRON " + json.dumps(message, ensure_ascii=True), flush=True)


def running():
    addresses = ctx.master.addons.get("proxyserver").listen_addrs()
    port = next((addr[1] for addr in addresses if addr[0] == "127.0.0.1"), None)
    if not port:
        return

    def stop_on_command():
        # The pipe also closes if the Node server exits unexpectedly.
        sys.stdin.readline()
        ctx.master.shutdown()

    threading.Thread(target=stop_on_command, daemon=True).start()
    emit({"type": "ready", "port": port})


def message_data(message):
    if message is None:
        return None
    mime = message.headers.get("content-type", "")[:512]
    raw = message.raw_content
    text = None
    encoded = None
    omitted = False
    encoding = message.headers.get("content-encoding", "identity").lower()
    if CAPTURE_BODIES and raw is not None:
        is_text = mime.lower().startswith("text/") or any(
            kind in mime.lower() for kind in ("json", "xml", "javascript", "graphql", "x-www-form-urlencoded")
        )
        if is_text:
            omitted = len(raw) > BODY_LIMIT
            if not omitted and encoding in ("identity", ""):
                text = message.get_text(strict=False)
            elif not omitted and encoding in ("gzip", "deflate", "br", "zstd"):
                # Node decodes this with an output limit, leaving the forwarded flow untouched.
                encoded = base64.b64encode(raw).decode("ascii")
            else:
                omitted = True
    return {
        "headers": [[key[:512], value[:8192]] for key, value in list(message.headers.items(multi=True))[:128]],
        "mime": mime,
        "text": text,
        "encoding": encoding,
        "encoded": encoded,
        "omitted": omitted,
    }


def capture(flow: http.HTTPFlow):
    request = flow.request
    response = flow.response
    end = (response.timestamp_end if response else flow.error.timestamp if flow.error else None)
    emit({
        "type": "flow",
        "id": flow.id,
        "url": request.url[:8192],
        "method": request.method[:24],
        "time": request.timestamp_start * 1000,
        "duration": (end - request.timestamp_start) * 1000 if end is not None else None,
        "request": message_data(request),
        "response": message_data(response),
        "status": response.status_code if response else None,
        "statusText": response.reason[:512] if response else None,
        "encodedBytes": len(response.raw_content) if response and response.raw_content is not None else None,
        "error": flow.error.msg[:2048] if flow.error else None,
    })


def response(flow: http.HTTPFlow):
    capture(flow)


def error(flow: http.HTTPFlow):
    capture(flow)


def tls_failed_client(data):
    emit({"type": "warning", "message": "Chrome could not complete a TLS connection through mitmproxy. Check that Chrome trusts the mitmproxy certificate."})


def tls_failed_server(data):
    emit({"type": "warning", "message": "mitmproxy could not establish TLS with a destination server. Review Network Errors for affected requests."})
