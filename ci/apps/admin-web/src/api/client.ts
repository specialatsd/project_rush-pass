// ==============================================================================
// WAS 백엔드 API 타입 정의 (routers/metrics, scaling, pods, user_page 매칭)
// ==============================================================================

export interface SystemStatusResponse {
  app_env: string;
  target_namespace: string;
  database_connected: boolean;
  k8s_connected: boolean;
  k8s_auth_mode: string;
}

export interface MetricPoint {
  time: string;
  timestamp: number;
  value: number;
}

export interface PodMetricSeries {
  pod: string;
  data: MetricPoint[];
}

export interface MetricsOverviewResponse {
  prometheus_connected: boolean;
  prometheus_url: string;
  namespace: string;
  error_detail?: string;
  summary: {
    total_cpu_cores: number;
    total_memory_mib: number;
  };
  cpu_series: PodMetricSeries[];
  memory_series: PodMetricSeries[];
}

export interface ScalingStatusResponse {
  deployment_name: string;
  hpa_name: string;
  hpa_enabled: boolean;
  manual_scaling_locked: boolean;
  min_replicas: number;
  max_replicas: number;
  target_cpu_utilization: number;
  desired_replicas: number;
  current_replicas: number;
  ready_replicas: number;
}

export interface HpaConfigurePayload {
  deployment_name: string;
  enabled: boolean;
  min_replicas: number;
  max_replicas: number;
  target_cpu_utilization: number;
}

export interface ManualScalePayload {
  deployment_name: string;
  replicas: number;
}

export interface PodSummary {
  running: number;
  ready_pods: number;
  total_pods: number;
  pending: number;
  failed: number;
}

export interface PodItem {
  name: string;
  status: string;
  ready: string;
  is_ready: boolean;
  cpu_usage: string;
  cpu_request: string;
  cpu_limit: string;
  memory_usage: string;
  memory_request: string;
  memory_limit: string;
  restarts: number;
  age: string;
  node_name: string;
  pod_ip: string;
}

export interface PodListResponse {
  namespace: string;
  summary: PodSummary;
  pods: PodItem[];
}

export interface DeploymentParametersResponse {
  deployment_name: string;
  container_name: string;
  cpu_request: string;
  cpu_limit: string;
  memory_request: string;
  memory_limit: string;
  replicas: number;
}

export interface PodParameterUpdatePayload {
  deployment_name: string;
  cpu_request: string;
  cpu_limit: string;
  memory_request: string;
  memory_limit: string;
  hpa_target_cpu?: number | null;
}

export interface HistoryLogItem {
  id?: number;
  source: 'ADMIN' | 'K8S';
  action_type: string;
  target: string;
  message: string;
  status: string;
  timestamp: string;
}

export interface HistoryResponse {
  active_revision: string;
  admin_history: HistoryLogItem[];
  cluster_events: HistoryLogItem[];
}

export interface LoadTestResponse {
  message: string;
  target_pod: string;
  elapsed_seconds: number;
  hash_iterations: number;
}

async function requestJson<T>(url: string, options?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    headers: {
      'Content-Type': 'application/json',
      ...(options?.headers || {}),
    },
    ...options,
  });

  if (!response.ok) {
    let errorMessage = `HTTP ${response.status} 요청 실패`;
    try {
      const errJson = await response.json();
      if (errJson?.detail) {
        errorMessage = typeof errJson.detail === 'string'
          ? errJson.detail
          : JSON.stringify(errJson.detail);
      }
    } catch {
      // 응답 본문이 JSON이 아닌 경우 기본 메시지 유지
    }
    throw new Error(errorMessage);
  }

  return response.json() as Promise<T>;
}

export const apiClient = {
  getSystemStatus: () =>
    requestJson<SystemStatusResponse>('/api/system/status'),

  getMetricsOverview: (minutes = 60, stepSeconds = 30) =>
    requestJson<MetricsOverviewResponse>(
      `/api/metrics/overview?minutes=${minutes}&step_seconds=${stepSeconds}`
    ),

  getScalingStatus: (deploymentName: string) =>
    requestJson<ScalingStatusResponse>(
      `/api/scaling/status?deployment_name=${encodeURIComponent(deploymentName)}`
    ),

  configureHpa: (payload: HpaConfigurePayload) =>
    requestJson<{ message: string; hpa_enabled: boolean; manual_scaling_locked: boolean }>(
      '/api/scaling/hpa',
      { method: 'POST', body: JSON.stringify(payload) }
    ),

  setManualReplicas: (payload: ManualScalePayload) =>
    requestJson<{ message: string; deployment_name: string; replicas: number }>(
      '/api/scaling/manual',
      { method: 'POST', body: JSON.stringify(payload) }
    ),

  listPods: () =>
    requestJson<PodListResponse>('/api/pods'),

  killPod: (podName: string) =>
    requestJson<{ message: string; deleted_pod: string }>(
      `/api/pods/${encodeURIComponent(podName)}`,
      { method: 'DELETE' }
    ),

  getPodLogs: (podName: string, tailLines = 100) =>
    requestJson<{ pod_name: string; tail_lines: number; logs: string }>(
      `/api/pods/${encodeURIComponent(podName)}/logs?tail_lines=${tailLines}`
    ),

  getDeploymentParameters: (deploymentName: string) =>
    requestJson<DeploymentParametersResponse>(
      `/api/pods/deployments/${encodeURIComponent(deploymentName)}/parameters`
    ),

  updatePodParameters: (payload: PodParameterUpdatePayload) =>
    requestJson<{ message: string; deployment_name: string }>(
      '/api/pods/parameters',
      { method: 'PATCH', body: JSON.stringify(payload) }
    ),

  rolloutRestart: (deploymentName: string) =>
    requestJson<{ message: string; restarted_at: string }>(
      '/api/pods/rollout-restart',
      { method: 'POST', body: JSON.stringify({ deployment_name: deploymentName }) }
    ),

  getHistory: (limit = 20) =>
    requestJson<HistoryResponse>(`/api/pods/history?limit=${limit}`),

  triggerLoadTest: (durationSeconds = 5, intensity = 80000) =>
    requestJson<LoadTestResponse>('/api/user/load-test', {
      method: 'POST',
      body: JSON.stringify({ duration_seconds: durationSeconds, intensity }),
    }),
};