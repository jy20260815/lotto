"""Windows 로그인과 Orca 정기 점검에서 같은 12회 잔여량을 검사한다."""

import argparse
import json
import os
import sqlite3
import subprocess
import sys
import time
from contextlib import closing
from datetime import datetime
from pathlib import Path
from uuid import UUID

from . import reserve

ROOT = Path(__file__).resolve().parent.parent
LOG = ROOT / "reserve_start.log"
CLAIM = ROOT / "reserve_dispatch.sqlite3"
PYTHON = (str(Path(sys.executable).with_name("python.exe"))
          if Path(sys.executable).name.lower() == "pythonw.exe" else sys.executable)
ORIGIN = "https://github.com/jy20260815/lotto.git"
QUIET_SECONDS = 1800


def log(message):
    line = f"{datetime.now().isoformat(timespec='seconds')} {message}"
    with LOG.open("a", encoding="utf-8") as out:
        out.write(line + "\n")
    if sys.stdout:
        print(line)


def command(*args, timeout=45):
    # 로그인 직후 대화형 인증을 요구하지 않으며 외부 명령 출력은 로그에 남기지 않는다.
    result = subprocess.run(
        args, cwd=ROOT, stdin=subprocess.DEVNULL, capture_output=True, timeout=timeout,
        env={**os.environ, "GIT_TERMINAL_PROMPT": "0", "GCM_INTERACTIVE": "Never"},
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )
    if result.returncode:
        raise RuntimeError(f"{Path(args[0]).name} {args[1]} 실패 ({result.returncode})")
    return result.stdout.decode("utf-8").strip()


def missing():
    due = []
    for product, path in (("lotto", reserve.weekly_picks.PICKS_FILE), ("pension", reserve.pension.PICKS_FILE)):
        records = reserve._records(path.read_bytes(), product, existing=True)
        if reserve._targets(reserve._calendar(product)[0], records):
            due.append(product)
    return due


def clean_main():
    return (command("git", "branch", "--show-current") == "main"
            and command("git", "remote", "get-url", "origin") == ORIGIN
            and not command("git", "status", "--porcelain"))


def ready():
    if not missing():
        log("full 두 상품 모두 다음 12회 확보")
        return False
    if not clean_main():
        log("skip 저장소 또는 미완료 작업 확인 필요")
        return False
    command("git", "pull", "--ff-only", "origin", "main")
    if not clean_main() or command("git", "rev-parse", "HEAD") != command("git", "rev-parse", "origin/main"):
        log("skip 원격 main과 일치하지 않음")
        return False
    due = []
    for product in missing():
        plan = json.loads(command(PYTHON, "-X", "utf8", "-m", "lotto.reserve", product))
        log(f"{product} {plan['status']} 대상 {len(plan['targets'])}회")
        if plan["status"] == "ready":
            due.append(product)
    return bool(due)


def claim():
    # 로그인과 정기 예약이 동시에 들어와도 한 프로세스만 AI를 시작한다.
    with closing(sqlite3.connect(CLAIM)) as db, db:
        db.execute("BEGIN IMMEDIATE")
        db.execute("CREATE TABLE IF NOT EXISTS dispatch (id INTEGER PRIMARY KEY, started REAL)")
        now = time.time()
        row = db.execute("SELECT started FROM dispatch WHERE id=1").fetchone()
        if row and now - row[0] < QUIET_SECONDS:
            return False
        db.execute("INSERT OR REPLACE INTO dispatch VALUES (1, ?)", (now,))
    return True


def dispatch(orca, job_id):
    def local(*args):
        return json.loads(command(str(orca), *args, "--environment", "local", "--json"))["result"]

    try:
        running = local("status")["runtime"]["reachable"]
    except RuntimeError:
        running = False
    if not running:
        local("open")
    task = local("automations", "show", job_id)["automation"]
    if not (task["enabled"] and task["agentId"] == "codex" and task["executionTargetType"] == "local"
            and task["workspaceId"].endswith("::" + ROOT.as_posix())
            and "lotto.reserve" in task["prompt"]):
        raise ValueError("보충 예약 대상 불일치")
    runs = local("automations", "runs", "--id", job_id, "--limit", "5")["runs"]
    if any(r["status"] in ("queued", "pending", "dispatching", "dispatched", "running", "starting") for r in runs):
        log("busy 보충 작업 진행 중")
        return
    if not claim():
        log("skip 최근 30분 이내 실행")
        return
    local("automations", "run", job_id)
    log("dispatched Orca 보충 작업 시작 요청")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    start = parser.add_mutually_exclusive_group(required=True)
    start.add_argument("--precheck", action="store_true")
    start.add_argument("--login", type=UUID)
    parser.add_argument("--orca", type=Path)
    args = parser.parse_args()
    if args.login and (not args.orca or not args.orca.is_absolute() or not args.orca.is_file()):
        parser.error("--login 실행에는 설치된 Orca CLI의 전체 경로가 필요합니다.")
    try:
        if not ready():
            return 1 if args.precheck else 0
        if args.precheck:
            if not claim():
                log("skip 최근 30분 이내 실행")
                return 1
            log("ready 정기 보충 대상 확인")
            return 0
        dispatch(args.orca, str(args.login))
        return 0
    except (ValueError, OSError, RuntimeError, KeyError, TypeError, sqlite3.Error, subprocess.TimeoutExpired) as exc:
        log("error " + (str(exc) if isinstance(exc, RuntimeError) else type(exc).__name__))
        return 2


if __name__ == "__main__":
    sys.exit(main())
