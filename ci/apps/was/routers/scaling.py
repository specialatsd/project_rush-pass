# HPA switch + 수동 레플리카 세팅

import logging
from typing import Any, Dict, List

from fastapi import APIRouter, Depends, HTTPException, Query
from kubernetes import client
from kubernetes.client.rest import ApiException
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from core.config import settings
from core.database import get_db
from core.k8s_client import k8s_manager
from routers.pods import record_command_history

logger = logging.getLogger("was.routers.scaling")
router = APIRouter()


# ==============================================================================
# 1. 요청 Pydantic 스키마
# ==============================================================================
class HpaConfigureRequest(BaseModel):
    deployment_name: str = Field(default=settings.WAS_DEPLOYMENT_NAME, description="HPA 대상 Deployment 이름 (web 또는 was)")
    enabled: bool = Field(..., description="True: HPA 활성화(생성/수정), False: HPA 비활성화(삭제)")
    min_replicas: int = Field(default=2, ge=1, le=20, description="최소 Pod 개수")
    max_replicas: int = Field(default=10, ge=1, le=50, description="최대 Pod 개수")
    target_cpu_utilization: int = Field(default=60, ge=10, le=95, description="목표 CPU 사용률(%)")


class ManualScaleRequest(BaseModel):
    deployment_name: str = Field(default=settings.WAS_DEPLOYMENT_NAME, description="수동 조절 대상 Deployment 이름 (web 또는 was)")
    replicas: int = Field(..., ge=1, le=30, description="목표 수동 Pod 레플리카 개수")


# ==============================================================================
# 2. 내부 헬퍼 함수
# ==============================================================================
def _get_hpa_name(deployment_name: str) -> str:
    """대상 Deployment에 대응하는 표준 HPA 리소스 이름을 반환합니다.
    CD 저장소 k8s/base/*-hpa.yaml의 metadata.name(was-hpa, web-hpa)과 같아야 한다."""
    return f"{deployment_name}-hpa"


def _find_target_hpas(
    autoscaling_v2: client.AutoscalingV2Api,
    namespace: str,
    deployment_name: str,
) -> List[client.V2HorizontalPodAutoscaler]:
    """네임스페이스 내에서 해당 Deployment(scaleTargetRef)를 가리키는 모든 HPA를 조회합니다.
    이름에 prefix/suffix가 붙은 HPA가 있더라도 누락 없이 조회/삭제할 수 있도록 보장합니다."""
    matched: List[client.V2HorizontalPodAutoscaler] = []
    try:
        hpa_list = autoscaling_v2.list_namespaced_horizontal_pod_autoscaler(namespace=namespace)
        for item in hpa_list.items:
            ref = item.spec.scale_target_ref if item.spec else None
            if ref and ref.kind == "Deployment" and ref.name == deployment_name:
                matched.append(item)
    except ApiException as exc:
        if exc.status != 404:
            raise exc
    return matched


def _build_hpa_manifest(
    hpa_name: str,
    deployment_name: str,
    namespace: str,
    min_replicas: int,
    max_replicas: int,
    target_cpu: int,
) -> client.V2HorizontalPodAutoscaler:
    """autoscaling/v2 규격의 HPA 리소스 객체를 생성합니다."""
    return client.V2HorizontalPodAutoscaler(
        api_version="autoscaling/v2",
        kind="HorizontalPodAutoscaler",
        metadata=client.V1ObjectMeta(
            name=hpa_name,
            namespace=namespace,
        ),
        spec=client.V2HorizontalPodAutoscalerSpec(
            scale_target_ref=client.V2CrossVersionObjectReference(
                api_version="apps/v1",
                kind="Deployment",
                name=deployment_name,
            ),
            min_replicas=min_replicas,
            max_replicas=max_replicas,
            metrics=[
                client.V2MetricSpec(
                    type="Resource",
                    resource=client.V2ResourceMetricSource(
                        name="cpu",
                        target=client.V2MetricTarget(
                            type="Utilization",
                            average_utilization=target_cpu,
                        ),
                    ),
                )
            ],
        ),
    )


# ==============================================================================
# 3. API 엔드포인트 정의
# ==============================================================================
@router.get("/status", summary="현재 HPA 및 수동 레플리카 상태 조회")
def get_scaling_status(
    deployment_name: str = Query(default=settings.WAS_DEPLOYMENT_NAME, description="조회할 Deployment 이름 (web 또는 was)"),
) -> Dict[str, Any]:
    """
    [HPA SWITCH & 수동 레플리카] HPA 활성화 여부, 설정값(Min/Max/Target CPU), 현재 Deployment 레플리카 수를 반환합니다.
    """
    if not k8s_manager.is_connected:
        raise HTTPException(status_code=503, detail="Kubernetes 클러스터에 연결되어 있지 않습니다.")

    apps_v1 = k8s_manager.get_apps_v1_api()
    autoscaling_v2 = k8s_manager.get_autoscaling_v2_api()
    namespace = settings.TARGET_NAMESPACE
    hpa_name = _get_hpa_name(deployment_name)

    try:
        deployment = apps_v1.read_namespaced_deployment(name=deployment_name, namespace=namespace)
        desired_replicas = deployment.spec.replicas or 1
        ready_replicas = deployment.status.ready_replicas or 0
    except ApiException as exc:
        raise HTTPException(
            status_code=exc.status,
            detail=f"Deployment('{deployment_name}', namespace='{namespace}') 조회 실패: {exc.reason}",
        ) from exc

    # HPA 존재 여부 및 상세 스펙 확인 (scaleTargetRef 기준 매칭)
    hpa_enabled = False
    min_replicas = 2
    max_replicas = 10
    target_cpu = 60
    current_replicas = ready_replicas

    try:
        matched_hpas = _find_target_hpas(autoscaling_v2, namespace, deployment_name)
        if matched_hpas:
            hpa = matched_hpas[0]
            hpa_name = hpa.metadata.name or hpa_name
            hpa_enabled = True
            min_replicas = hpa.spec.min_replicas or 1
            max_replicas = hpa.spec.max_replicas or 10
            if hpa.spec.metrics:
                first_metric = hpa.spec.metrics[0]
                if first_metric.resource and first_metric.resource.target:
                    target_cpu = first_metric.resource.target.average_utilization or 60
            if hpa.status and hpa.status.current_replicas is not None:
                current_replicas = hpa.status.current_replicas
    except ApiException as exc:
        raise HTTPException(status_code=exc.status, detail=f"HPA 조회 실패: {exc.reason}") from exc

    return {
        "deployment_name": deployment_name,
        "hpa_name": hpa_name,
        "hpa_enabled": hpa_enabled,
        "manual_scaling_locked": hpa_enabled,  # HPA ON이면 프론트 수동 레플리카 UI 잠금
        "min_replicas": min_replicas,
        "max_replicas": max_replicas,
        "target_cpu_utilization": target_cpu,
        "desired_replicas": desired_replicas,
        "current_replicas": current_replicas,
        "ready_replicas": ready_replicas,
    }


@router.post("/hpa", summary="HPA 자동 스케일링 ON/OFF 및 임계치 설정")
def configure_hpa(
    payload: HpaConfigureRequest,
    db: Session = Depends(get_db),
) -> Dict[str, Any]:
    """
    [HPA SWITCH 설정] enabled=True면 HPA를 생성/업데이트하고, enabled=False면 HPA를 삭제하여 수동 모드로 전환합니다.
    """
    if not k8s_manager.is_connected:
        raise HTTPException(status_code=503, detail="Kubernetes 클러스터에 연결되어 있지 않습니다.")

    if payload.min_replicas > payload.max_replicas:
        raise HTTPException(status_code=400, detail="min_replicas는 max_replicas보다 클 수 없습니다.")

    autoscaling_v2 = k8s_manager.get_autoscaling_v2_api()
    namespace = settings.TARGET_NAMESPACE
    default_hpa_name = _get_hpa_name(payload.deployment_name)

    try:
        matched_hpas = _find_target_hpas(autoscaling_v2, namespace, payload.deployment_name)

        if payload.enabled:
            target_hpa_name = matched_hpas[0].metadata.name if matched_hpas else default_hpa_name
            hpa_body = _build_hpa_manifest(
                hpa_name=target_hpa_name,
                deployment_name=payload.deployment_name,
                namespace=namespace,
                min_replicas=payload.min_replicas,
                max_replicas=payload.max_replicas,
                target_cpu=payload.target_cpu_utilization,
            )
            if matched_hpas:
                # 이미 HPA가 있으면 패치(업데이트)
                autoscaling_v2.patch_namespaced_horizontal_pod_autoscaler(
                    name=target_hpa_name,
                    namespace=namespace,
                    body=hpa_body,
                )
                action_detail = (
                    f"{target_hpa_name} 설정 업데이트 "
                    f"(Min: {payload.min_replicas}, Max: {payload.max_replicas}, Target CPU: {payload.target_cpu_utilization}%)"
                )
            else:
                # 없으면 신규 생성
                autoscaling_v2.create_namespaced_horizontal_pod_autoscaler(
                    namespace=namespace,
                    body=hpa_body,
                )
                action_detail = (
                    f"{target_hpa_name} 활성화(생성) "
                    f"(Min: {payload.min_replicas}, Max: {payload.max_replicas}, Target CPU: {payload.target_cpu_utilization}%)"
                )

            record_command_history(
                db=db,
                action_type="HPA_ENABLED",
                target_resource=payload.deployment_name,
                detail=action_detail,
            )
            return {
                "message": "HPA 오토스케일링이 활성화되었습니다. 수동 레플리카 조정이 잠깁니다.",
                "hpa_enabled": True,
                "manual_scaling_locked": True,
                "config": payload.model_dump(),
            }
        else:
            # HPA 비활성화: 대상 Deployment를 가리키는 모든 HPA 리소스 삭제
            target_names = [h.metadata.name for h in matched_hpas if h.metadata and h.metadata.name]
            if not target_names:
                target_names = [default_hpa_name]

            for name_to_delete in target_names:
                try:
                    autoscaling_v2.delete_namespaced_horizontal_pod_autoscaler(
                        name=name_to_delete,
                        namespace=namespace,
                    )
                except ApiException as del_exc:
                    if del_exc.status != 404:
                        raise del_exc

            deleted_label = ", ".join(target_names)
            record_command_history(
                db=db,
                action_type="HPA_DISABLED",
                target_resource=payload.deployment_name,
                detail=f"{deleted_label} 비활성화(삭제) - 수동 레플리카 제어 모드 전환",
            )
            return {
                "message": "HPA 오토스케일링이 비활성화되었습니다. 이제 수동 레플리카 조절이 가능합니다.",
                "hpa_enabled": False,
                "manual_scaling_locked": False,
            }
    except ApiException as exc:
        raise HTTPException(
            status_code=exc.status,
            detail=f"HPA 제어 실패 (namespace='{namespace}', deployment='{payload.deployment_name}'): {exc.reason}",
        ) from exc


@router.post("/manual", summary="수동 레플리카 개수 설정 (HPA OFF 상태 전용)")
def set_manual_replicas(
    payload: ManualScaleRequest,
    db: Session = Depends(get_db),
) -> Dict[str, Any]:
    """
    [수동 레플리카 설정] HPA가 비활성화된 상태일 때만 Deployment의 레플리카 개수를 수동으로 변경합니다.
    """
    if not k8s_manager.is_connected:
        raise HTTPException(status_code=503, detail="Kubernetes 클러스터에 연결되어 있지 않습니다.")

    apps_v1 = k8s_manager.get_apps_v1_api()
    autoscaling_v2 = k8s_manager.get_autoscaling_v2_api()
    namespace = settings.TARGET_NAMESPACE

    # 1) 인터락 검사: HPA가 켜져 있으면 수동 조절 차단
    try:
        matched_hpas = _find_target_hpas(autoscaling_v2, namespace, payload.deployment_name)
        if matched_hpas:
            raise HTTPException(
                status_code=409,
                detail="HPA가 활성화되어 있습니다. 먼저 HPA 스위치를 OFF로 전환한 뒤 수동 레플리카를 변경하세요.",
            )
    except ApiException as exc:
        raise HTTPException(status_code=exc.status, detail=f"HPA 상태 확인 실패: {exc.reason}") from exc

    # 2) Deployment Scale 패치 실행
    try:
        apps_v1.patch_namespaced_deployment_scale(
            name=payload.deployment_name,
            namespace=namespace,
            body={"spec": {"replicas": payload.replicas}},
        )
        record_command_history(
            db=db,
            action_type="MANUAL_SCALE",
            target_resource=payload.deployment_name,
            detail=f"{payload.deployment_name} 수동 레플리카 개수를 {payload.replicas}개로 변경",
        )
        return {
            "message": f"{payload.deployment_name} 레플리카가 {payload.replicas}개로 설정되었습니다.",
            "deployment_name": payload.deployment_name,
            "replicas": payload.replicas,
        }
    except ApiException as exc:
        raise HTTPException(status_code=exc.status, detail=f"수동 스케일링 실패: {exc.reason}") from exc