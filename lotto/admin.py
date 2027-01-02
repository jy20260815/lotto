"""읽기 전용 추천 보관함. 접속 코드는 요청 한 번에만 사용하고 세션을 발급하지 않는다."""

import hashlib
import hmac
import os
import re
import time
from collections import OrderedDict
from contextlib import closing
from pathlib import Path
from threading import Lock

from fastapi import APIRouter, FastAPI, Request
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, Response
from starlette.middleware.trustedhost import TrustedHostMiddleware

from . import admin_reserve, picks

router = APIRouter(prefix="/admin", include_in_schema=False)
_ROOT = Path(__file__).resolve().parent
_HEADERS = {
    "Cache-Control": "private, no-store",
    "Referrer-Policy": "no-referrer",
    "X-Robots-Tag": "noindex, nofollow, noarchive",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Cross-Origin-Resource-Policy": "same-origin",
    "Content-Security-Policy": (
        "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; "
        "connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'"
    ),
}
_attempts = OrderedDict()
_lock = Lock()


def _allowed(address: str) -> bool:
    # 프록시 전달 헤더를 직접 신뢰하지 않고 ASGI가 제공한 주소만 사용한다.
    with _lock:
        now = time.monotonic()
        start, count = _attempts.pop(address, (now, 0))
        if now - start >= 60:
            start, count = now, 0
        _attempts[address] = (start, count + 1)
        if len(_attempts) > 1024:
            _attempts.popitem(last=False)
        return count < 10


def _verifier(request: Request) -> str:
    # 무작위 128비트 이상의 접속 코드로 만든 검증값만 받는다.
    if hasattr(request.app.state, "local_verifier"):
        return request.app.state.local_verifier
    if "LOTTO_ADMIN_CODE_SHA256" in os.environ:
        return os.environ["LOTTO_ADMIN_CODE_SHA256"]
    if not os.environ.get("DATABASE_URL"):
        return ""
    try:
        # 운영 DB에서는 전용 테이블의 한 행만 읽는다. 연결 오류 시 열지 않는다.
        with closing(picks._connect()[0]) as db:
            row = db.execute("SELECT verifier FROM reserve_admin WHERE id = 1").fetchone()
            return row[0] if row and isinstance(row[0], str) else ""
    except Exception:
        return ""


@router.post("/initialize")
def initialize(request: Request) -> Response:
    # 1회 배포에만 사용하는 등록 영수증. 로그인 코드와 검증값은 포함하지 않는다.
    receipt = "b09220127245958f171e761f030fcce694c60e795f75f5a1144fd87f99735f7e"
    values = request.headers.getlist("authorization")
    proof = re.fullmatch(r"Bearer ([0-9a-f]{128})", values[0]) if len(values) == 1 else None
    if (time.time() >= 1798885821 or not proof or request.url.query
            or not hmac.compare_digest(hashlib.sha256(
                b"lotto-owner-init-v1:" + proof[1].encode("ascii")
            ).hexdigest(), receipt)):
        return Response(status_code=404, headers=_HEADERS)
    if "LOTTO_ADMIN_CODE_SHA256" in os.environ or hasattr(request.app.state, "local_verifier"):
        return Response(status_code=409, headers=_HEADERS)
    if not os.environ.get("DATABASE_URL"):
        return Response(status_code=503, headers=_HEADERS)
    try:
        db, ph = picks._connect()
        with closing(db):
            db.execute("CREATE TABLE IF NOT EXISTS reserve_admin (id INTEGER PRIMARY KEY CHECK (id=1), "
                       "verifier TEXT NOT NULL CHECK (length(verifier)=64))")
            inserted = db.execute(f"INSERT INTO reserve_admin (id,verifier) VALUES (1,{ph}) "
                                  "ON CONFLICT (id) DO NOTHING", (proof[1][64:],)).rowcount
            db.commit()
    except Exception:
        return Response(status_code=500, headers=_HEADERS)
    return Response(status_code=204 if inserted == 1 else 409, headers=_HEADERS)


@router.get("")
def page() -> HTMLResponse:
    return HTMLResponse((_ROOT / "admin.html").read_text(encoding="utf-8"), headers=_HEADERS)


@router.post("/reserve")
def preview(request: Request) -> Response:
    if request.url.query or request.headers.get("sec-fetch-site", "same-origin") != "same-origin":
        return Response(status_code=403, headers=_HEADERS)
    address = request.client.host if request.client else "unknown"
    if not _allowed(address):
        return Response(status_code=429, headers={**_HEADERS, "Retry-After": "60"})
    auth = request.headers.getlist("authorization")
    match = re.fullmatch(r"Bearer ([a-fA-F0-9]{32})", auth[0]) if len(auth) == 1 else None
    if not match:
        return Response(status_code=401, headers=_HEADERS)
    expected = _verifier(request)
    if not re.fullmatch("[0-9a-f]{64}", expected):
        return Response(status_code=503, headers=_HEADERS)
    if not hmac.compare_digest(hashlib.sha256(match[1].lower().encode("ascii")).hexdigest(), expected):
        return Response(status_code=401, headers=_HEADERS)
    try:
        return JSONResponse(admin_reserve.snapshot(), headers=_HEADERS)
    except (ValueError, OSError):
        return Response(status_code=503, headers=_HEADERS)


def local_app(verifier: str) -> FastAPI:
    """이 PC에서 사용자가 직접 열 때는 관리자 조회와 해당 화면의 자원만 제공한다."""
    app = FastAPI(openapi_url=None, docs_url=None, redoc_url=None)
    app.state.local_verifier = verifier
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=["127.0.0.1"])
    app.include_router(router)

    @app.get("/static/{filename:path}")
    def asset(filename: str) -> Response:
        if filename not in ("admin.css", "admin.js", "icons/icon-192.png"):
            return Response(status_code=404)
        return FileResponse(_ROOT / "static" / filename, headers=_HEADERS)

    return app


def main():
    """현재 사용자의 터미널에만 임시 코드를 띄우고 10분 후 서버를 닫는다."""
    import secrets
    import socket
    import sys
    import webbrowser
    from threading import Timer

    import uvicorn

    if not sys.stdout.isatty():
        raise SystemExit("이 PC의 터미널에서 직접 실행해 주세요.")
    code = secrets.token_hex(16)
    app = local_app(hashlib.sha256(code.encode("ascii")).hexdigest())
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        sock.listen()
        url = f"http://127.0.0.1:{sock.getsockname()[1]}/admin"
        print(f"12주 추천 보관함  {url}")
        print("이 창에서만 사용하는 임시 접속 코드")
        print(" ".join(code[i:i + 4] for i in range(0, len(code), 4)))
        del code
        print("10분 뒤 종료합니다. 지금 종료하려면 Ctrl+C를 누르세요.")
        server = uvicorn.Server(uvicorn.Config(
            app, proxy_headers=False, access_log=False, log_level="warning",
        ))
        stop = Timer(600, setattr, (server, "should_exit", True))
        stop.daemon = True
        stop.start()
        try:
            webbrowser.open_new_tab(url)
            server.run(sockets=[sock])
        finally:
            stop.cancel()


if __name__ == "__main__":
    main()
