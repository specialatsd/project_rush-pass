import os
from typing import List
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """
    애플리케이션 전역 환경변수 설정 클래스.
    로컬 실행 시 .env 파일을 읽고, EKS 환경에서는 Pod에 주입된 환경변수를 우선 사용합니다.
    """

    # 애플리케이션 실행 환경 구분 (local | dev | prod)
    APP_ENV: str = "dev"
    APP_TITLE: str = "RushPass K8s & Queue Control WAS"

    # MySQL / AWS RDS 데이터베이스 접속 정보
    DB_HOST: str = "127.0.0.1"
    DB_PORT: int = 3306
    DB_USER: str = "root"
    DB_PASSWORD: str = ""
    DB_NAME: str = "appdb"

    # 쿠버네티스 제어 대상 네임스페이스 및 Deployment 이름 (rush-pass-eks-auto 환경 기준)
    TARGET_NAMESPACE: str = "rush-pass"
    WEB_DEPLOYMENT_NAME: str = "web"
    WAS_DEPLOYMENT_NAME: str = "was"

    # 프로메테우스 서버 내부 클러스터 주소 (로컬 테스트 시 포트포워딩 주소로 오버라이드 가능)
    PROMETHEUS_URL: str = "http://prometheus-operated.monitoring.svc.cluster.local:9090"

    # CORS 허용 오리진 목록 (쉼표로 구분된 문자열)
    CORS_ORIGINS: str = "*"

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    @property
    def sqlalchemy_database_uri(self) -> str:
        """SQLAlchemy PyMySQL 접속 URI를 조립하여 반환합니다."""
        return (
            f"mysql+pymysql://{self.DB_USER}:{self.DB_PASSWORD}"
            f"@{self.DB_HOST}:{self.DB_PORT}/{self.DB_NAME}?charset=utf8mb4"
        )

    @property
    def cors_origin_list(self) -> List[str]:
        """쉼표로 구분된 CORS_ORIGINS 문자열을 리스트로 변환합니다."""
        if self.CORS_ORIGINS.strip() == "*":
            return ["*"]
        return [origin.strip() for origin in self.CORS_ORIGINS.split(",") if origin.strip()]


# 싱글톤 설정 인스턴스 생성
settings = Settings()