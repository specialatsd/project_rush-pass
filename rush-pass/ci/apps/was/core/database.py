import logging
from typing import Generator
from sqlalchemy import create_engine, text
from sqlalchemy.orm import declarative_base, sessionmaker, Session
from core.config import settings

logger = logging.getLogger("was.database")

# SQLAlchemy 엔진 생성 (커넥션 유효성 사전 검사 및 1시간 주기 재연결 포함)
engine = create_engine(
    settings.sqlalchemy_database_uri,
    pool_pre_ping=True,
    pool_recycle=3600,
    pool_size=10,
    max_overflow=20,
    echo=False,
)

# 요청 단위 DB 세션 팩토리
SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)

# ORM 모델 상속용 Base 클래스
Base = declarative_base()


def get_db() -> Generator[Session, None, None]:
    """
    FastAPI Depends()에서 사용할 데이터베이스 세션 제너레이터.
    요청 처리 완료 또는 예외 발생 시 세션을 안전하게 닫습니다.
    """
    db_session = SessionLocal()
    try:
        yield db_session
    finally:
        db_session.close()


def check_database_connection() -> bool:
    """현재 데이터베이스 연결 상태를 SELECT 1 쿼리로 확인합니다."""
    try:
        with engine.connect() as connection:
            connection.execute(text("SELECT 1"))
        return True
    except Exception as exc:
        logger.warning("데이터베이스 연결 확인 실패: %s", exc)
        return False


def init_db() -> None:
    """
    애플리케이션 시작 시 등록된 ORM 테이블을 자동 생성합니다.
    인프라 준비 지연 시에도 파드가 CrashLoopBackOff에 빠지지 않도록 예외를 로깅 처리합니다.
    """
    try:
        Base.metadata.create_all(bind=engine)
        logger.info("데이터베이스 테이블 초기화 완료 (DB: %s)", settings.DB_NAME)
    except Exception as exc:
        logger.error("데이터베이스 테이블 초기화 중 오류 발생: %s", exc)