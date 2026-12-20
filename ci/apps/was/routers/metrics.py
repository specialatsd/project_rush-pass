# 프로메테우스 차트

import logging
import time
from datetime import datetime
from typing import Any, Dict, List

import httpx
from fastapi import APIRouter, Query

from core.config import settings

logger = logging.getLogger("was.routers.metrics")
router = APIRouter()


async def _query_prometheus_range(
    prom_query: str,
    start_ts: int,
    end_ts: int,
    step_seconds: int,
) -> Dict[str, Any]:
    """
    Prometheus HTTP API(/api/v1/query_range)에 비동기 GET 요청을 보내 시계열 데이터를 조회합니다.
    """
    url = f"{settings.PROMETHEUS_URL.rstrip('/')}/api/v1/query_range"
    params = {
        "query": prom_query,
        "start": start_ts,
        "end": end_ts,
        "step": f"{step_seconds}s",
    }

    async with httpx.AsyncClient(timeout=5.0) as client_http:
        response = await client_http.get(url, params=params)
        response.raise_for_status()
        return response.json()


@router.get("/overview", summary="프로메테우스 CPU 및 메모리 시계열 그래프 데이터 조회")
async def get_prometheus_metrics_overview(
    minutes: int = Query(60, ge=5, le=360, description="조회할 최근 시간 범위(분 단위)"),
    step_seconds: int = Query(30, ge=15, le=300, description="데이터 포인트 간격(초 단위)"),
) -> Dict[str, Any]:
    """
    [프로메테우스 그래프] 대상 네임스페이스(rush-pass) 내 Pod들의 CPU 사용량(Cores)과
    메모리 사용량(MiB) 시계열 데이터를 프론트엔드 차트 포맷으로 반환합니다.
    """
    namespace = settings.TARGET_NAMESPACE
    end_ts = int(time.time())
    start_ts = end_ts - (minutes * 60)

    # 프로메테우스 cAdvisor 표준 PromQL 쿼리
    cpu_promql = (
        f'sum(rate(container_cpu_usage_seconds_total{{namespace="{namespace}", container!="", container!="POD"}}[2m])) by (pod)'
    )
    memory_promql = (
        f'sum(container_memory_working_set_bytes{{namespace="{namespace}", container!="", container!="POD"}}) by (pod) / 1024 / 1024'
    )

    try:
        cpu_raw = await _query_prometheus_range(cpu_promql, start_ts, end_ts, step_seconds)
        mem_raw = await _query_prometheus_range(memory_promql, start_ts, end_ts, step_seconds)

        cpu_series: List[Dict[str, Any]] = []
        total_latest_cpu_cores = 0.0

        for result_item in cpu_raw.get("data", {}).get("result", []):
            pod_name = result_item.get("metric", {}).get("pod", "unknown")
            points = [
                {
                    "time": datetime.fromtimestamp(float(ts)).strftime("%H:%M:%S"),
                    "timestamp": int(float(ts)),
                    "value": round(float(val), 4),
                }
                for ts, val in result_item.get("values", [])
            ]
            if points:
                total_latest_cpu_cores += points[-1]["value"]
            cpu_series.append({"pod": pod_name, "data": points})

        memory_series: List[Dict[str, Any]] = []
        total_latest_memory_mib = 0.0

        for result_item in mem_raw.get("data", {}).get("result", []):
            pod_name = result_item.get("metric", {}).get("pod", "unknown")
            points = [
                {
                    "time": datetime.fromtimestamp(float(ts)).strftime("%H:%M:%S"),
                    "timestamp": int(float(ts)),
                    "value": round(float(val), 2),
                }
                for ts, val in result_item.get("values", [])
            ]
            if points:
                total_latest_memory_mib += points[-1]["value"]
            memory_series.append({"pod": pod_name, "data": points})

        return {
            "prometheus_connected": True,
            "prometheus_url": settings.PROMETHEUS_URL,
            "namespace": namespace,
            "summary": {
                "total_cpu_cores": round(total_latest_cpu_cores, 3),
                "total_memory_mib": round(total_latest_memory_mib, 1),
            },
            "cpu_series": cpu_series,
            "memory_series": memory_series,
        }

    except Exception as exc:
        logger.warning("프로메테우스 조회 실패 (URL: %s): %s", settings.PROMETHEUS_URL, exc)
        return {
            "prometheus_connected": False,
            "prometheus_url": settings.PROMETHEUS_URL,
            "namespace": namespace,
            "error_detail": str(exc),
            "summary": {
                "total_cpu_cores": 0.0,
                "total_memory_mib": 0.0,
            },
            "cpu_series": [],
            "memory_series": [],
        }