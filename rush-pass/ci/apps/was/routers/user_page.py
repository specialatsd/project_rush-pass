# 발행권 대기열 및 CPU 부하 발생 관련

import asyncio
import hashlib
import logging
import math
import socket
import time
import uuid
from datetime import datetime, timezone
from typing import Any, Dict

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel, Field
from sqlalchemy import Column, DateTime, Integer, String
from sqlalchemy.orm import Session

from core.config import settings
from core.database import Base, get_db
from core.k8s_client import k8s_manager

logger = logging.getLogger("was.routers.user_page")
router = APIRouter()


# ==============================================================================
# 1. SQLAlchemy ORM 모델 (퍼블릭 페이지 대기열 발급 기록용)
# ==============================================================================
class QueueTicket(Base):
    __tablename__ = "user_queue_tickets"

    id = Column(Integer, primary_key=True, index=True, autoincrement=True)
    ticket_code = Column(String(64), unique=True, nullable=False)
    handled_pod = Column(String(255), nullable=False)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))


# ==============================================================================
# 2. 요청 Pydantic 스키마
# ==============================================================================
class LoadSimulationRequest(BaseModel):
    duration_seconds: int = Field(default=3, ge=1, le=10, description="CPU 부하 지속 시간(1~10초)")
    intensity: int = Field(default=50000, ge=10000, le=300000, description="해시 연산 반복 강도")


# ==============================================================================
# 3. CPU 연산 및 K8s 리소스 기반 처리량 계산 헬퍼
# ==============================================================================
def _run_cpu_heavy_task(duration_seconds: int, intensity: int) -> int:
    """지정된 시간 동안 SHA-256 해시 연산을 반복해 컨테이너 CPU 사용률을 끌어올립니다."""
    end_time = time.time() + duration_seconds
    iterations = 0
    seed_bytes = b"rush-pass-eks-autoscaling-stress-test"

    while time.time() < end_time:
        for _ in range(intensity):
            seed_bytes = hashlib.sha256(seed_bytes).digest()
            iterations += 1
    return iterations


def _parse_cpu_to_millicores(cpu_str: str, default_millicores: int = 500) -> int:
    """쿠버네티스 CPU 문자열(예: '250m', '1', '1.5')을 millicores 정수로 변환합니다."""
    if not cpu_str:
        return default_millicores
    raw = str(cpu_str).strip()
    try:
        if raw.endswith("m"):
            return max(50, int(float(raw[:-1])))
        return max(50, int(float(raw) * 1000))
    except ValueError:
        return default_millicores


def _parse_memory_to_mib(mem_str: str, default_mib: int = 512) -> int:
    """쿠버네티스 Memory 문자열(예: '256Mi', '1Gi')을 MiB 정수로 변환합니다."""
    if not mem_str:
        return default_mib
    raw = str(mem_str).strip()
    try:
        if raw.endswith("Gi"):
            return max(64, int(float(raw[:-2]) * 1024))
        if raw.endswith("Mi"):
            return max(64, int(float(raw[:-2])))
        if raw.endswith("Ki"):
            return max(64, int(float(raw[:-2]) / 1024))
        return max(64, int(float(raw) / (1024 * 1024)))
    except ValueError:
        return default_mib


def _get_cluster_capacity_metrics() -> Dict[str, Any]:
    """
    현재 WAS Deployment의 실시간 Pod 개수, HPA 활성 여부, CPU/Memory 리소스 스펙을 읽어
    가상 대기열의 초당 처리량(명/초)을 산출합니다.
    """
    active_was_pods = 1
    desired_was_pods = 1
    cpu_request = "250m"
    cpu_limit = "500m"
    memory_request = "256Mi"
    memory_limit = "512Mi"
    hpa_enabled = False

    if k8s_manager.is_connected:
        try:
            apps_v1 = k8s_manager.get_apps_v1_api()
            dep = apps_v1.read_namespaced_deployment(
                name=settings.WAS_DEPLOYMENT_NAME,
                namespace=settings.TARGET_NAMESPACE,
            )
            desired_was_pods = dep.spec.replicas or 1
            active_was_pods = dep.status.ready_replicas or desired_was_pods or 1

            containers = dep.spec.template.spec.containers or []
            if containers and containers[0].resources:
                reqs = containers[0].resources.requests or {}
                lims = containers[0].resources.limits or {}
                cpu_request = reqs.get("cpu", cpu_request)
                cpu_limit = lims.get("cpu", cpu_limit)
                memory_request = reqs.get("memory", memory_request)
                memory_limit = lims.get("memory", memory_limit)
        except Exception as exc:
            logger.debug("WAS Deployment 리소스 조회 실패 (기본값 사용): %s", exc)

        try:
            autoscaling_v2 = k8s_manager.get_autoscaling_v2_api()
            autoscaling_v2.read_namespaced_horizontal_pod_autoscaler(
                name=f"{settings.WAS_DEPLOYMENT_NAME}-hpa",
                namespace=settings.TARGET_NAMESPACE,
            )
            hpa_enabled = True
        except Exception:
            hpa_enabled = False

    cpu_limit_m = _parse_cpu_to_millicores(cpu_limit, 500)
    mem_limit_mi = _parse_memory_to_mib(memory_limit, 512)

    # 기준 스펙(500m CPU, 512Mi Memory) 대비 성능 배율 계산
    cpu_factor = max(0.4, cpu_limit_m / 500.0)
    mem_factor = max(0.7, min(2.0, mem_limit_mi / 512.0))

    base_rate_per_pod = 15.0  # 기준 Pod 1개당 초당 15명 처리
    per_pod_throughput = round(base_rate_per_pod * cpu_factor * mem_factor, 1)
    total_throughput_per_sec = round(max(1, active_was_pods) * per_pod_throughput, 1)

    return {
        "active_was_pods": max(1, active_was_pods),
        "desired_was_pods": max(1, desired_was_pods),
        "hpa_enabled": hpa_enabled,
        "cpu_request": cpu_request,
        "cpu_limit": cpu_limit,
        "memory_request": memory_request,
        "memory_limit": memory_limit,
        "per_pod_throughput": per_pod_throughput,
        "total_throughput_per_sec": total_throughput_per_sec,
    }


# ==============================================================================
# 4. API 엔드포인트 정의
# ==============================================================================
@router.get("/status", summary="퍼블릭 페이지용 현재 클러스터 처리 Pod 및 대기열 현황")
def get_public_service_status(db: Session = Depends(get_db)) -> Dict[str, Any]:
    """
    사용자 페이지 상단에 현재 응답한 WAS Pod 호스트명과 가동 중인 WAS Pod 개수를 표시합니다.
    """
    capacity = _get_cluster_capacity_metrics()

    total_issued = 0
    try:
        total_issued = db.query(QueueTicket).count()
    except Exception:
        pass

    return {
        "served_by_pod": socket.gethostname(),
        "total_queue_issued": total_issued,
        "service_status": "OPEN",
        **capacity,
    }


@router.get("/queue/status", summary="가상 대기열 실시간 처리 속도 및 예상 대기 시간 조회")
def get_virtual_queue_status(
    ahead_count: int = Query(default=600, ge=0, le=50000, description="현재 내 앞 대기 인원 수"),
) -> Dict[str, Any]:
    """
    어드민에서 조절한 HPA Pod 개수 및 Pod 리소스(CPU/Memory) 스펙을 실시간 반영하여
    현재 초당 처리량과 남은 예상 대기 시간(초)을 반환합니다.
    """
    capacity = _get_cluster_capacity_metrics()
    throughput = max(1.0, float(capacity["total_throughput_per_sec"]))
    estimated_wait_seconds = 0 if ahead_count <= 0 else max(1, math.ceil(ahead_count / throughput))

    return {
        "served_by_pod": socket.gethostname(),
        "ahead_count": ahead_count,
        "estimated_wait_seconds": estimated_wait_seconds,
        **capacity,
    }


@router.post("/queue/enter", summary="선착순 대기열 티켓 발급 요청")
def enter_waiting_queue(db: Session = Depends(get_db)) -> Dict[str, Any]:
    """
    사용자가 대기열 진입 버튼을 누를 때 순번 티켓을 DB에 발급하고 처리한 Pod 이름을 반환합니다.
    """
    ticket_code = f"RP-{uuid.uuid4().hex[:8].upper()}"
    pod_name = socket.gethostname()
    capacity = _get_cluster_capacity_metrics()

    ticket_number = 1
    try:
        new_ticket = QueueTicket(
            ticket_code=ticket_code,
            handled_pod=pod_name,
        )
        db.add(new_ticket)
        db.commit()
        db.refresh(new_ticket)
        ticket_number = new_ticket.id
    except Exception as exc:
        db.rollback()
        logger.warning("대기열 티켓 DB 저장 실패 (메모리 응답 대체): %s", exc)

    return {
        "message": "대기열 티켓이 정상 발급되었습니다.",
        "ticket_code": ticket_code,
        "queue_number": ticket_number,
        "handled_by_pod": pod_name,
        **capacity,
    }


@router.post("/load-test", summary="HPA 테스트용 의도적 CPU 부하 발생 트리거")
async def trigger_cpu_load_simulation(payload: LoadSimulationRequest) -> Dict[str, Any]:
    """
    HPA 오토스케일링 동작 시연을 위해 현재 요청을 받은 WAS Pod에 CPU 부하를 발생시킵니다.
    """
    started_at = time.time()
    pod_name = socket.gethostname()

    # 이벤트 루프 전체가 멈추지 않도록 스레드 풀에서 CPU 연산 수행
    total_iterations = await asyncio.to_thread(
        _run_cpu_heavy_task,
        payload.duration_seconds,
        payload.intensity,
    )
    elapsed = round(time.time() - started_at, 2)

    return {
        "message": f"Pod '{pod_name}'에서 {elapsed}초간 CPU 부하 테스트를 완료했습니다.",
        "target_pod": pod_name,
        "elapsed_seconds": elapsed,
        "hash_iterations": total_iterations,
    }