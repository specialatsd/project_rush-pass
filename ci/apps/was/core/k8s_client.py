# EKS Pod 내부와 local PC(kubeconfig) 환경을 자동으로 구분해서 인증함.

import logging
import os
from typing import Optional, Tuple
from kubernetes import client, config
from kubernetes.config.config_exception import ConfigException

logger = logging.getLogger("was.k8s_client")


class KubernetesClientManager:
    """
    로컬 환경(~/.kube/config)과 EKS 클러스터 내부(ServiceAccount 토큰)를
    자동으로 판별하여 Kubernetes API 클라이언트를 제공하는 매니저 클래스입니다.
    """

    def __init__(self) -> None:
        self.is_connected: bool = False
        self.auth_mode: str = "disconnected"
        self._load_configuration()

    def _load_configuration(self) -> None:
        """실행 환경에 맞는 쿠버네티스 인증 설정을 로드합니다."""
        try:
            # EKS 파드 내부 실행 시 쿠버네티스가 자동으로 주입하는 환경변수 확인
            if os.getenv("KUBERNETES_SERVICE_HOST"):
                config.load_incluster_config()
                self.auth_mode = "in-cluster"
            else:
                config.load_kube_config()
                self.auth_mode = "kubeconfig"

            self.is_connected = True
            logger.info("Kubernetes API 인증 초기화 성공 (모드: %s)", self.auth_mode)
        except ConfigException as exc:
            self.is_connected = False
            self.auth_mode = "unavailable"
            logger.warning(
                "Kubernetes 인증 정보를 찾을 수 없습니다 (로컬 단독 실행 모드): %s", exc
            )

    def get_core_v1_api(self) -> client.CoreV1Api:
        """Pod 상태 조회, 삭제(Kill), 로그 조회, Event 조회용 CoreV1Api 반환"""
        return client.CoreV1Api()

    def get_apps_v1_api(self) -> client.AppsV1Api:
        """Deployment 수동 레플리카 조절 및 리소스(CPU/Memory) 패치용 AppsV1Api 반환"""
        return client.AppsV1Api()

    def get_autoscaling_v2_api(self) -> client.AutoscalingV2Api:
        """HPA(HorizontalPodAutoscaler) 생성, 수정, 삭제용 AutoscalingV2Api 반환"""
        return client.AutoscalingV2Api()

    def get_clients(self) -> Tuple[client.CoreV1Api, client.AppsV1Api, client.AutoscalingV2Api]:
        """세 가지 주요 K8s API 클라이언트를 한 번에 튜플로 반환합니다."""
        return (
            self.get_core_v1_api(),
            self.get_apps_v1_api(),
            self.get_autoscaling_v2_api(),
        )


# 전역 K8s 클라이언트 매니저 인스턴스 생성
k8s_manager = KubernetesClientManager()