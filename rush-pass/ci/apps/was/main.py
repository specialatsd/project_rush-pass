# 1. 모듈 가져오기
import logging
import os
import queue
import socket
import threading
from contextlib import asynccontextmanager, closing
from typing import Any, AsyncGenerator, Dict

import pymysql
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware

from core.config import settings
from core.database import check_database_connection, init_db
from core.k8s_client import k8s_manager


# 향후 2단계에서 구현할 라우터 임포트 영역
from routers import metrics, pods, scaling, user_page

# 기본 로깅 포맷 설정
logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s - %(message)s",
)
logger = logging.getLogger("was.main")

# Pod당 최대 동시 RDS 커넥션 수 제한 (HPA로 Pod가 늘어나도 RDS max_connections 초과 방지)
DB_POOL_SIZE = max(1, int(os.getenv("DB_POOL_SIZE", "12")))
_db_pool: queue.LifoQueue = queue.LifoQueue(maxsize=DB_POOL_SIZE)
_db_semaphore = threading.BoundedSemaphore(DB_POOL_SIZE)


def _close_all_pooled_connections() -> None:
    while True:
        try:
            raw_conn = _db_pool.get_nowait()
            try:
                raw_conn.close()
            except Exception:
                pass
        except queue.Empty:
            break


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncGenerator[None, None]:
    """
    FastAPI 서버 시작 및 종료 시 실행되는 수명주기 핸들러.
    서버 기동 시 DB 테이블을 초기화하고 K8s 연결 모드를 기록합니다.
    """
    logger.info(
        "WAS 애플리케이션 시작 (환경: %s, 타겟 네임스페이스: %s, DB 풀 크기: %d)",
        settings.APP_ENV,
        settings.TARGET_NAMESPACE,
        DB_POOL_SIZE,
    )
    init_db()
    yield
    _close_all_pooled_connections()
    logger.info("WAS 애플리케이션 종료")


# 2. FastAPI 객체 생성
app = FastAPI(
    title="EKS Auto Mode WAS",
    version="1.0.0-auto",
    lifespan=lifespan,
)

# 프론트엔드(React 개발 서버 및 Nginx 프록시) 통신을 위한 CORS 미들웨어 등록
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origin_list,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


# 3. 일반 커스텀 함수 (기존 로직 및 호출 방식 그대로 유지)
def required_env(name: str) -> str:
    value = os.getenv(name)
    if not value:
        raise RuntimeError(f"Missing required environment variable: {name}")
    return value


def _create_raw_connection(autocommit: bool = True):
    # DB_HOST, DB_PORT, ... 등은 인프라 구성후 출력값을 획득 -> 스크립트전달 -> 이미지 구성시 주입
    return pymysql.connect(
        host=required_env("DB_HOST"),
        port=int(os.getenv("DB_PORT", "3306")),
        user=required_env("DB_USER"),
        password=required_env("DB_PASSWORD"),
        database=required_env("DB_NAME"),
        connect_timeout=5,
        read_timeout=10,
        write_timeout=10,
        autocommit=autocommit,
        cursorclass=pymysql.cursors.DictCursor,
    )


class _PooledConnection:
    """
    기존 with closing(db_connection()) 구문을 수정하지 않고
    커넥션 풀 반납 및 동시 접속 슬롯 해제를 처리하는 래퍼 클래스.
    """

    def __init__(self, raw_conn: Any) -> None:
        self._conn = raw_conn
        self._released = False

    def __getattr__(self, name: str) -> Any:
        return getattr(self._conn, name)

    def close(self) -> None:
        if self._released:
            return
        self._released = True

        try:
            if getattr(self._conn, "open", False):
                self._conn.autocommit(True)
                _db_pool.put_nowait(self._conn)
            else:
                self._conn.close()
        except Exception:
            try:
                self._conn.close()
            except Exception:
                pass
        finally:
            _db_semaphore.release()


def db_connection(autocommit: bool = True) -> _PooledConnection:
    # Pod당 최대 DB_POOL_SIZE개까지만 RDS 동시 연결 허용 (초과 요청은 대기 후 순차 진입)
    acquired = _db_semaphore.acquire(timeout=15)
    if not acquired:
        raise RuntimeError("WAS DB connection pool wait timeout")

    try:
        raw_conn = None
        while True:
            try:
                candidate = _db_pool.get_nowait()
            except queue.Empty:
                break

            try:
                if getattr(candidate, "open", False):
                    candidate.ping(reconnect=True)
                    candidate.autocommit(autocommit)
                    raw_conn = candidate
                    break
            except Exception:
                try:
                    candidate.close()
                except Exception:
                    pass

        if raw_conn is None:
            raw_conn = _create_raw_connection(autocommit=autocommit)

        return _PooledConnection(raw_conn)
    except Exception:
        _db_semaphore.release()
        raise


# 4. 라우팅 함수 (기존 헬스체크 및 연동 검증 API 보존)
# was pod의 생존여부/정상가동여부 체킹용도 -> 응답코드 200임
# pod의 응답이 여러차례, 특정 시간동안 (<-정책) 없으면 pod 교체함
@app.get("/health", tags=["Health"])
@app.get("/healthz", tags=["Health"])
def health() -> dict[str, str]:
    return {"status": "ok"}


# web -> was : 정상연동 확인, 로드밸런스가 작동중인지 확인 (요청 여러번 수행)
@app.get("/api/info", tags=["Health"])
def info() -> dict[str, str]:
    return {
        "message": "WEB Pod에서 WAS Service로 정상 연결되었습니다.",
        # Was Service에 의해 a존 or c존의 특정 pod에서 응답 -> 호스트네임이 유동적임
        "was_pod": socket.gethostname(),
        "version": "v1-eks-auto",
    }


# web -> was -> rds
@app.get("/api/db", tags=["Health"])
def db_test() -> dict:
    # 예외처리 사용 => I/O
    try:
        # I/O => 반드시 사용후 close() 해야함 => 자동처리 => with문
        with closing(db_connection()) as connection:
            # 커서 오픈
            with connection.cursor() as cursor:
                # 요청 기록을 저장하는 테이블 생성
                cursor.execute(
                    """
                    CREATE TABLE IF NOT EXISTS request_counter (
                        id BIGINT AUTO_INCREMENT PRIMARY KEY,
                        pod_name VARCHAR(255) NOT NULL,
                        requested_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
                    )
                    """
                )
                # 요청에 대한 로그 기록
                cursor.execute(
                    "INSERT INTO request_counter (pod_name) VALUES (%s)",
                    (socket.gethostname(),),
                )
                # 현재 디비 시간 기준 총 콜수, 디비시간 쿼리
                cursor.execute(
                    "SELECT COUNT(*) AS total_requests, NOW() AS database_time FROM request_counter"
                )
                # 조회 결과 1개만 획득
                result = cursor.fetchone()

        return {
            "message": "WAS Pod에서 RDS MySQL로 정상 연결되었습니다.",
            "was_pod": socket.gethostname(),
            **result,
        }
    except Exception as exc:
        raise HTTPException(status_code=503, detail=f"RDS connection failed: {exc}") from exc


# 5. 어드민 대시보드 시스템 상태 확인 API
@app.get("/api/system/status", tags=["Health"])
async def system_integration_status() -> Dict[str, Any]:
    """
    어드민 상단 상태바에 표시할 DB 및 Kubernetes API 연동 상태를 반환합니다.
    """
    db_connected = check_database_connection()
    return {
        "app_env": settings.APP_ENV,
        "target_namespace": settings.TARGET_NAMESPACE,
        "database_connected": db_connected,
        "k8s_connected": k8s_manager.is_connected,
        "k8s_auth_mode": k8s_manager.auth_mode,
    }


# 6. 2단계 라우터 등록 위치 (라우터 파일 생성 후 주석 해제)
app.include_router(metrics.router, prefix="/api/metrics", tags=["Metrics"])
app.include_router(scaling.router, prefix="/api/scaling", tags=["Scaling"])
app.include_router(pods.router, prefix="/api/pods", tags=["Pods"])
app.include_router(user_page.router, prefix="/api/user", tags=["UserPage"])


# 7. 사용자화면 티켓 조회
@app.get("/api/coupons", tags=["Coupons"])
def get_coupons() -> dict:
    try:
        with closing(db_connection()) as connection:
            with connection.cursor() as cursor:
                # 1) 발급상태별 개수 조회
                cursor.execute(
                    """
                    SELECT
                        COALESCE(SUM(CASE WHEN status = 'UNISSUED' THEN 1 ELSE 0 END), 0) AS unissued_count,
                        COALESCE(SUM(CASE WHEN status = 'ISSUED' THEN 1 ELSE 0 END), 0) AS issued_count,
                        COALESCE(SUM(CASE WHEN status = 'USED' THEN 1 ELSE 0 END), 0) AS used_count,
                        COUNT(*) AS total_count
                    FROM event_coupons
                    """
                )
                counts = cursor.fetchone() or {}

                # 2) 쿠폰 상세 목록 조회
                cursor.execute(
                    """
                    SELECT coupon_code, status, issued_at, created_at
                    FROM event_coupons
                    ORDER BY created_at DESC, coupon_code ASC
                    """
                )
                coupons = cursor.fetchall()

        issued_total = int(counts.get("issued_count", 0)) + int(counts.get("used_count", 0))

        return {
            "message": "쿠폰 정보 및 개수 조회에 성공했습니다.",
            "was_pod": socket.gethostname(),
            "total_queue_issued": issued_total,
            "remaining_count": int(counts.get("unissued_count", 0)),
            "counts": counts,
            "coupons": coupons,
        }
    except Exception as exc:
        raise HTTPException(status_code=503, detail=f"RDS coupon lookup failed: {exc}") from exc


# 8. 사용자화면 티켓 발급
@app.post("/api/coupons/issue", tags=["Coupons"])
def issue_coupon() -> dict:
    # 예외처리 사용 => I/O
    try:
        # FOR UPDATE SKIP LOCKED 행 잠금이 commit() 전까지 유지되도록 autocommit=False 사용
        with closing(db_connection(autocommit=False)) as connection:
            try:
                # 커서 오픈
                with connection.cursor() as cursor:
                    # 미발급 쿠폰 1건 행 잠금 조회 (잠긴 행은 건너뛰고 다음 미발급 행 선점)
                    cursor.execute(
                        """
                        SELECT coupon_code, status, issued_at, created_at
                        FROM event_coupons
                        WHERE status = 'UNISSUED'
                        ORDER BY created_at ASC, coupon_code ASC
                        LIMIT 1
                        FOR UPDATE SKIP LOCKED
                        """
                    )
                    target = cursor.fetchone()

                    if not target:
                        connection.rollback()
                        raise HTTPException(status_code=409, detail="발급 가능한 잔여 쿠폰이 없습니다.")

                    coupon_code = target["coupon_code"]

                    # 발급 상태로 업데이트
                    cursor.execute(
                        """
                        UPDATE event_coupons
                        SET status = 'ISSUED', issued_at = NOW()
                        WHERE coupon_code = %s AND status = 'UNISSUED'
                        """,
                        (coupon_code,),
                    )
                    if cursor.rowcount != 1:
                        connection.rollback()
                        raise HTTPException(status_code=409, detail="쿠폰 발급 중 충돌이 발생했습니다.")

                    # 발급된 쿠폰 정보 및 남은 미발급 개수 조회
                    cursor.execute(
                        """
                        SELECT coupon_code, status, issued_at, created_at
                        FROM event_coupons
                        WHERE coupon_code = %s
                        """,
                        (coupon_code,),
                    )
                    issued_coupon = cursor.fetchone()

                    cursor.execute(
                        "SELECT COUNT(*) AS remaining_count FROM event_coupons WHERE status = 'UNISSUED'"
                    )
                    remaining = cursor.fetchone()

                connection.commit()
            except Exception:
                connection.rollback()
                raise

        return {
            "message": "쿠폰이 정상 발급되었습니다.",
            "was_pod": socket.gethostname(),
            "coupon": issued_coupon,
            **remaining,
        }
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=503, detail=f"RDS coupon issue failed: {exc}") from exc