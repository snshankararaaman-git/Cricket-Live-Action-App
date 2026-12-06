"""Production-style server entry (Waitress). Used by service.sh."""

from __future__ import annotations

import os
import socket

from waitress import serve

from app import PORT, app


def lan_urls(port: int) -> list[str]:
    urls = [f"http://127.0.0.1:{port}"]
    try:
        hostname = socket.gethostname()
        for info in socket.getaddrinfo(hostname, None, socket.AF_INET):
            ip = info[4][0]
            if not ip.startswith("127."):
                urls.append(f"http://{ip}:{port}")
    except Exception:
        pass
    # de-dupe
    seen = set()
    out = []
    for u in urls:
        if u not in seen:
            seen.add(u)
            out.append(u)
    return out


def main():
    port = int(os.environ.get("PORT") or os.environ.get("AUCTION_PORT") or PORT or 8080)
    data_dir = os.environ.get("DATA_DIR", "/data")
    os.makedirs(data_dir, exist_ok=True)
    print("\n  Cricket Auction — shared service")
    print(f"  Listening on 0.0.0.0:{port}")
    print(f"  DATA_DIR={data_dir}")
    print("  Roles: viewer (watch) · writer (auction) · admin (access)")
    for u in lan_urls(port):
        print(f"  Open {u}")
        print(f"       {u}/ask  ·  {u}/access")
    print()
    # clear_untrusted_proxy_headers helps behind Fly's proxy
    serve(
        app,
        host="0.0.0.0",
        port=port,
        threads=8,
        ident="cricket-auction",
    )


if __name__ == "__main__":
    main()
