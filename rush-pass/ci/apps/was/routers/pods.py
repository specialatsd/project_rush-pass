# Pod status & kill & specification 변경 + logging

import logging
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from kubernetes import client
from kubernetes.client.rest import ApiException
from pydantic import BaseModel, Field
from sqlalchemy import Column, DateTime, Integer, String, Text
from sqlalchemy.orm import Session

from core.config import settings
from core.database import Base, get_db
from core.k8s_client import k8s_manager

logger = logging.getLogger("was.routers.pods")
router = APIRouter()


# ==============================================================================
# 1. SQLAlchemy ORM 모델 (어드민 명령 히스토리 영속 저장용)
# ==============================================================================
class CommandHistory(Base):
    __tablename__ = "admin_command_history"

    id = Column(Integer, primary_key=True, index=True, autoincrement=True)
    action_type = Column(String(50), nullable=False)       # 예: HPA_ENABLED, MANUAL_SCALE, POD_KILL, PARAM_UPDATE, ROLLOUT_RESTART
    target_resource = Column(String(120), nullable=False)  # 예: was, web, was-584c6c4bcf-2bx8z
    detail = Column(Text, nullable=False)                  # 실행 상세 내용
    status = Column(String(20), default="SUCCESS")         # SUCCESS | FAILED
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))


def record_command_history(
    db: Session,
    action_type: str,
    target_resource: str,
    detail: str,
    status: str = "SUCCESS",
) -> None:
    """어드민에서 실행한 제어 명령을 MySQL 히스토리 테이블에 기록합니다."""
    try:
        history_entry = CommandHistory(
            action_type=action_type,
            target_resource=target_resource,
            detail=detail,
            status=status,
        )
        db.add(history_entry)
        db.commit()
    except Exception as exc:
        db.rollback()
        logger.warning("명령 히스토리 DB 기록 실패 (기능 동작에는 영향 없음): %s", exc)


# ==============================================================================
# 2. 요청/응답 Pydantic 스키마 정의
# ==============================================================================
class PodParameterUpdateRequest(BaseModel):
    deployment_name: str = Field(..., example="was", description="대상 Deployment 이름 (예: web, was)")
    cpu_request: str = Field(..., example="250m", description="CPU 최소 보장량 (예: 250m)")
    cpu_limit: str = Field(..., example="500m", description="CPU 최대 한도 (예: 500m)")
    memory_request: str = Field(..., example="256Mi", description="메모리 최소 보장량 (예: 256Mi)")
    memory_limit: str = Field(..., example="512Mi", description="메모리 최대 한도 (예: 512Mi)")
    hpa_target_cpu: Optional[int] = Field(None, ge=10, le=95, description="연동된 HPA 목표 CPU(%) 동시 수정 시 지정")


class RolloutRestartRequest(BaseModel):
    deployment_name: str = Field(..., example="was", description="롤아웃 재시작할 Deployment 이름 (예: web, was)")


# ==============================================================================
# 3. 내부 유틸리티 함수
# ==============================================================================
def _format_age(creation_timestamp: Optional[datetime]) -> str:
    """Pod 생성 시각을 현재 UTC 시각과 비교해 읽기 쉬운 문자열(예: 2h 15m)로 변환합니다."""
    if not creation_timestamp:
        return "unknown"
    now_utc = datetime.now(timezone.utc)
    delta = now_utc - creation_timestamp
    total_seconds = int(delta.total_seconds())
    if total_seconds < 60:
        return f"{total_seconds}s"
    minutes = total_seconds // 60
    if minutes < 60:
        return f"{minutes}m"
    hours = minutes // 60
    rem_minutes = minutes % 60
    if hours < 24:
        return f"{hours}h {rem_minutes}m"
    days = hours // 24
    return f"{days}d {hours % 24}h"


def _fetch_pod_live_usage(namespace: str) -> Dict[str, Dict[str, str]]:
    """
    Kubernetes Metrics Server(metrics.k8s.io)가 설치된 경우 Pod별 실시간 CPU/메모리 사용량을 조회합니다.
    미설치 시에도 에러를 내지 않고 빈 딕셔너리를 반환합니다.
    """
    usage_map: Dict[str, Dict[str, str]] = {}
    try:
        custom_api = client.CustomObjectsApi()
        metrics_data = custom_api.list_namespaced_custom_object(
            group="metrics.k8s.io",
            version="v1beta1",
            namespace=namespace,
            plural="pods",
        )
        for item in metrics_data.get("items", []):
            pod_name = item.get("metadata", {}).get("name")
            containers = item.get("containers", [])
            if pod_name and containers:
                cpu_raw = containers[0].get("usage", {}).get("cpu", "0n")
                mem_raw = containers[0].get("usage", {}).get("memory", "0Ki")
                # 나노코어(n)를 밀리코어(m)로 변환
                if cpu_raw.endswith("n"):
                    cpu_m = f"{round(int(cpu_raw[:-1]) / 1_000_000)}m"
                else:
                    cpu_m = cpu_raw
                # Ki를 Mi로 변환
                if mem_raw.endswith("Ki"):
                    mem_mi = f"{round(int(mem_raw[:-2]) / 1024)}Mi"
                else:
                    mem_mi = mem_raw
                usage_map[pod_name] = {"cpu": cpu_m, "memory": mem_mi}
    except Exception:
        pass
    return usage_map


# ==============================================================================
# 4. API 엔드포인트 정의 (고정 경로를 동적 경로 /{pod_name} 보다 먼저 선언)
# ==============================================================================
@router.get("", summary="네임스페이스 내 전체 Pod 상태 및 리소스 요약 조회")
def list_pods() -> Dict[str, Any]:
    """
    [Pod Status Management] Running/Ready/Pending/Failed 요약 카운트와 개별 Pod 목록을 반환합니다.
    """
    if not k8s_manager.is_connected:
        raise HTTPException(status_code=503, detail="Kubernetes 클러스터에 연결되어 있지 않습니다.")

    core_v1 = k8s_manager.get_core_v1_api()
    namespace = settings.TARGET_NAMESPACE

    try:
        pod_list = core_v1.list_namespaced_pod(namespace=namespace)
        live_usage_map = _fetch_pod_live_usage(namespace)

        summary = {"running": 0, "ready_pods": 0, "total_pods": len(pod_list.items), "pending": 0, "failed": 0}
        pods_response: List[Dict[str, Any]] = []

        for pod in pod_list.items:
            pod_name = pod.metadata.name
            phase = pod.status.phase or "Unknown"

            if phase == "Running":
                summary["running"] += 1
            elif phase == "Pending":
                summary["pending"] += 1
            elif phase == "Failed":
                summary["failed"] += 1

            container_statuses = pod.status.container_statuses or []
            total_containers = len(pod.spec.containers)
            ready_containers = sum(1 for cs in container_statuses if cs.ready)
            restarts = sum(cs.restart_count for cs in container_statuses)

            is_pod_ready = (total_containers > 0) and (ready_containers == total_containers)
            if is_pod_ready:
                summary["ready_pods"] += 1

            # 첫 번째 메인 컨테이너의 Request / Limit 추출
            first_container = pod.spec.containers[0]
            resources = first_container.resources or client.V1ResourceRequirements()
            requests_dict = resources.requests or {}
            limits_dict = resources.limits or {}

            live_usage = live_usage_map.get(pod_name, {})

            pods_response.append({
                "name": pod_name,
                "status": phase,
                "ready": f"{ready_containers}/{total_containers}",
                "is_ready": is_pod_ready,
                "cpu_usage": live_usage.get("cpu", "-"),
                "cpu_request": requests_dict.get("cpu", "unset"),
                "cpu_limit": limits_dict.get("cpu", "unset"),
                "memory_usage": live_usage.get("memory", "-"),
                "memory_request": requests_dict.get("memory", "unset"),
                "memory_limit": limits_dict.get("memory", "unset"),
                "restarts": restarts,
                "age": _format_age(pod.metadata.creation_timestamp),
                "node_name": pod.spec.node_name or "-",
                "pod_ip": pod.status.pod_ip or "-",
            })

        return {
            "namespace": namespace,
            "summary": summary,
            "pods": pods_response,
        }
    except ApiException as exc:
        raise HTTPException(status_code=exc.status, detail=f"Pod 목록 조회 실패: {exc.reason}") from exc


@router.get("/deployments/{deployment_name}/parameters", summary="Deployment 현재 CPU/Memory 파라미터 조회")
def get_deployment_parameters(deployment_name: str) -> Dict[str, Any]:
    """
    [Pod Parameter 설정] 탭 전환(web / was) 시 현재 설정된 CPU·메모리 Request/Limit 값을 반환합니다.
    """
    if not k8s_manager.is_connected:
        raise HTTPException(status_code=503, detail="Kubernetes 클러스터에 연결되어 있지 않습니다.")

    apps_v1 = k8s_manager.get_apps_v1_api()
    namespace = settings.TARGET_NAMESPACE

    try:
        deployment = apps_v1.read_namespaced_deployment(name=deployment_name, namespace=namespace)
        container = deployment.spec.template.spec.containers[0]
        resources = container.resources or client.V1ResourceRequirements()
        requests_dict = resources.requests or {}
        limits_dict = resources.limits or {}

        return {
            "deployment_name": deployment_name,
            "container_name": container.name,
            "cpu_request": requests_dict.get("cpu", "250m"),
            "cpu_limit": limits_dict.get("cpu", "500m"),
            "memory_request": requests_dict.get("memory", "256Mi"),
            "memory_limit": limits_dict.get("memory", "512Mi"),
            "replicas": deployment.spec.replicas or 1,
        }
    except ApiException as exc:
        raise HTTPException(status_code=exc.status, detail=f"Deployment 조회 실패: {exc.reason}") from exc


@router.patch("/parameters", summary="Pod CPU/Memory 리소스 스펙 변경 (롤링 업데이트)")
def update_pod_parameters(
    payload: PodParameterUpdateRequest,
    db: Session = Depends(get_db),
) -> Dict[str, Any]:
    """
    [Pod Parameter 설정] 대상 Deployment의 컨테이너 CPU/Memory Request & Limit을 수정하여 롤링 업데이트를 트리거합니다.
    """
    if not k8s_manager.is_connected:
        raise HTTPException(status_code=503, detail="Kubernetes 클러스터에 연결되어 있지 않습니다.")

    apps_v1 = k8s_manager.get_apps_v1_api()
    autoscaling_v2 = k8s_manager.get_autoscaling_v2_api()
    namespace = settings.TARGET_NAMESPACE

    try:
        # 현재 Deployment의 첫 번째 컨테이너 이름 조회
        deployment = apps_v1.read_namespaced_deployment(name=payload.deployment_name, namespace=namespace)
        container_name = deployment.spec.template.spec.containers[0].name

        patch_body = {
            "spec": {
                "template": {
                    "spec": {
                        "containers": [
                            {
                                "name": container_name,
                                "resources": {
                                    "requests": {
                                        "cpu": payload.cpu_request,
                                        "memory": payload.memory_request,
                                    },
                                    "limits": {
                                        "cpu": payload.cpu_limit,
                                        "memory": payload.memory_limit,
                                    },
                                },
                            }
                        ]
                    }
                }
            }
        }
        apps_v1.patch_namespaced_deployment(
            name=payload.deployment_name,
            namespace=namespace,
            body=patch_body,
        )

        # HPA 목표 CPU 임계치도 함께 요청된 경우 HPA가 존재할 때만 패치
        if payload.hpa_target_cpu is not None:
            # CD 저장소 *-hpa.yaml의 이름(was-hpa, web-hpa)과 같아야 한다
            hpa_name = f"{payload.deployment_name}-hpa"
            try:
                autoscaling_v2.read_namespaced_horizontal_pod_autoscaler(name=hpa_name, namespace=namespace)
                hpa_patch = {
                    "spec": {
                        "metrics": [
                            {
                                "type": "Resource",
                                "resource": {
                                    "name": "cpu",
                                    "target": {
                                        "type": "Utilization",
                                        "averageUtilization": payload.hpa_target_cpu,
                                    },
                                },
                            }
                        ]
                    }
                }
                autoscaling_v2.patch_namespaced_horizontal_pod_autoscaler(
                    name=hpa_name,
                    namespace=namespace,
                    body=hpa_patch,
                )
            except ApiException:
                pass

        detail_msg = (
            f"{payload.deployment_name} 리소스 변경 "
            f"(CPU: {payload.cpu_request}/{payload.cpu_limit}, Mem: {payload.memory_request}/{payload.memory_limit})"
        )
        record_command_history(
            db=db,
            action_type="PARAM_UPDATE",
            target_resource=payload.deployment_name,
            detail=detail_msg,
        )

        return {
            "message": "리소스 파라미터가 적용되어 롤링 업데이트가 시작되었습니다.",
            "deployment_name": payload.deployment_name,
            "applied": payload.model_dump(),
        }
    except ApiException as exc:
        raise HTTPException(status_code=exc.status, detail=f"파라미터 업데이트 실패: {exc.reason}") from exc


@router.post("/rollout-restart", summary="Deployment 강제 롤아웃 재시작")
def force_rollout_restart(
    payload: RolloutRestartRequest,
    db: Session = Depends(get_db),
) -> Dict[str, Any]:
    """
    [Pod Status Management] kubectl rollout restart와 동일하게 Pod 템플릿 어노테이션을 갱신해 무중단 재시작합니다.
    """
    if not k8s_manager.is_connected:
        raise HTTPException(status_code=503, detail="Kubernetes 클러스터에 연결되어 있지 않습니다.")

    apps_v1 = k8s_manager.get_apps_v1_api()
    namespace = settings.TARGET_NAMESPACE
    restarted_at = datetime.now(timezone.utc).isoformat()

    try:
        patch_body = {
            "spec": {
                "template": {
                    "metadata": {
                        "annotations": {
                            "kubectl.kubernetes.io/restartedAt": restarted_at
                        }
                    }
                }
            }
        }
        apps_v1.patch_namespaced_deployment(
            name=payload.deployment_name,
            namespace=namespace,
            body=patch_body,
        )
        record_command_history(
            db=db,
            action_type="ROLLOUT_RESTART",
            target_resource=payload.deployment_name,
            detail=f"{payload.deployment_name} 강제 롤아웃 재시작 실행",
        )
        return {
            "message": f"{payload.deployment_name} 롤아웃 재시작이 트리거되었습니다.",
            "restarted_at": restarted_at,
        }
    except ApiException as exc:
        raise HTTPException(status_code=exc.status, detail=f"롤아웃 재시작 실패: {exc.reason}") from exc


@router.get("/history", summary="명령 히스토리 및 쿠버네티스 최근 이벤트 통합 조회")
def get_command_and_cluster_history(
    limit: int = Query(20, ge=5, le=100),
    db: Session = Depends(get_db),
) -> Dict[str, Any]:
    """
    [명령 히스토리] 어드민 실행 이력(DB)과 K8s 네임스페이스 이벤트 로그, 현재 활성 리비전을 반환합니다.
    """
    # 1) DB에 기록된 어드민 제어 히스토리 조회
    db_logs: List[Dict[str, Any]] = []
    try:
        rows = (
            db.query(CommandHistory)
            .order_by(CommandHistory.id.desc())
            .limit(limit)
            .all()
        )
        for row in rows:
            db_logs.append({
                "id": row.id,
                "source": "ADMIN",
                "action_type": row.action_type,
                "target": row.target_resource,
                "message": row.detail,
                "status": row.status,
                "timestamp": row.created_at.strftime("%H:%M:%S") if row.created_at else "-",
            })
    except Exception as exc:
        logger.warning("DB 히스토리 조회 생략: %s", exc)

    # 2) K8s 네임스페이스 최근 시스템 이벤트 조회
    k8s_events: List[Dict[str, Any]] = []
    active_revision = "unknown"

    if k8s_manager.is_connected:
        core_v1 = k8s_manager.get_core_v1_api()
        apps_v1 = k8s_manager.get_apps_v1_api()
        namespace = settings.TARGET_NAMESPACE

        try:
            deployment = apps_v1.read_namespaced_deployment(
                name=settings.WAS_DEPLOYMENT_NAME,
                namespace=namespace,
            )
            annotations = deployment.metadata.annotations or {}
            active_revision = annotations.get("deployment.kubernetes.io/revision", "1")
        except ApiException:
            pass

        try:
            event_list = core_v1.list_namespaced_event(namespace=namespace)
            sorted_events = sorted(
                event_list.items,
                key=lambda e: e.last_timestamp or e.event_time or datetime.min.replace(tzinfo=timezone.utc),
                reverse=True,
            )[:limit]

            for ev in sorted_events:
                ts = ev.last_timestamp or ev.event_time
                k8s_events.append({
                    "source": "K8S",
                    "action_type": ev.reason or "Event",
                    "target": ev.involved_object.name if ev.involved_object else "-",
                    "message": ev.message or "",
                    "status": ev.type or "Normal",
                    "timestamp": ts.strftime("%H:%M:%S") if ts else "-",
                })
        except ApiException as exc:
            logger.warning("K8s 이벤트 조회 실패: %s", exc.reason)

    return {
        "active_revision": active_revision,
        "admin_history": db_logs,
        "cluster_events": k8s_events,
    }


@router.get("/{pod_name}/logs", summary="특정 Pod 표준 출력 로그 조회")
def get_pod_logs(
    pod_name: str,
    tail_lines: int = Query(100, ge=10, le=1000, description="조회할 최근 로그 줄 수"),
) -> Dict[str, Any]:
    """
    [Pod Status Management] 특정 Pod의 최근 콘솔 로그를 조회합니다.
    """
    if not k8s_manager.is_connected:
        raise HTTPException(status_code=503, detail="Kubernetes 클러스터에 연결되어 있지 않습니다.")

    core_v1 = k8s_manager.get_core_v1_api()
    namespace = settings.TARGET_NAMESPACE

    try:
        log_text = core_v1.read_namespaced_pod_log(
            name=pod_name,
            namespace=namespace,
            tail_lines=tail_lines,
        )
        return {
            "pod_name": pod_name,
            "tail_lines": tail_lines,
            "logs": log_text,
        }
    except ApiException as exc:
        raise HTTPException(status_code=exc.status, detail=f"Pod 로그 조회 실패: {exc.reason}") from exc


@router.delete("/{pod_name}", summary="특정 Pod 강제 종료 (Kill Pod)")
def kill_pod(pod_name: str, db: Session = Depends(get_db)) -> Dict[str, Any]:
    """
    [Pod Status Management] 선택한 Pod를 즉시 삭제하여 쿠버네티스 Self-Healing(자동 복구)을 테스트합니다.
    """
    if not k8s_manager.is_connected:
        raise HTTPException(status_code=503, detail="Kubernetes 클러스터에 연결되어 있지 않습니다.")

    core_v1 = k8s_manager.get_core_v1_api()
    namespace = settings.TARGET_NAMESPACE

    try:
        core_v1.delete_namespaced_pod(name=pod_name, namespace=namespace)
        record_command_history(
            db=db,
            action_type="POD_KILL",
            target_resource=pod_name,
            detail=f"Pod '{pod_name}' 강제 종료(Kill) 요청 실행",
        )
        return {
            "message": f"Pod '{pod_name}' 종료 요청이 전송되었습니다. 곧 새 Pod로 자동 복구됩니다.",
            "deleted_pod": pod_name,
        }
    except ApiException as exc:
        record_command_history(
            db=db,
            action_type="POD_KILL",
            target_resource=pod_name,
            detail=f"Pod '{pod_name}' 종료 실패: {exc.reason}",
            status="FAILED",
        )
        raise HTTPException(status_code=exc.status, detail=f"Pod 종료 실패: {exc.reason}") from exc