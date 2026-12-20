import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  Cpu,
  HardDrive,
  Loader2,
  Lock,
  Play,
  RefreshCw,
  Server,
  ShieldAlert,
  Sliders,
  Terminal,
  Trash2,
  Zap,
} from 'lucide-react';
import {
  apiClient,
  HistoryResponse,
  MetricsOverviewResponse,
  PodItem,
  PodListResponse,
  PodMetricSeries,
  ScalingStatusResponse,
  SystemStatusResponse,
} from '../../api/client';

// ==============================================================================
// 최소 1.5초 시각적 피드백 보장을 위한 딜레이 헬퍼
// ==============================================================================
const VISUAL_DELAY_MS = 1500;
const minDelay = (ms: number = VISUAL_DELAY_MS): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

// ==============================================================================
// 리소스 단위("250m", "512Mi") 파싱 & 포맷 헬퍼
// ==============================================================================
const parseNumericResource = (raw: string | undefined, fallback: number): number => {
  if (!raw) return fallback;
  const matched = String(raw).match(/\d+/);
  if (!matched) return fallback;
  const parsed = Number(matched[0]);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

const parseInputNumber = (rawValue: string, fallback: number): number => {
  if (rawValue.trim() === '') return fallback;
  const parsed = Number(rawValue);
  return Number.isFinite(parsed) ? parsed : fallback;
};

const getPodNameStyle = (podName: string): React.CSSProperties => {
  const lower = podName.toLowerCase();
  if (lower.includes('admin')) {
    return { fontFamily: 'monospace', fontWeight: 700, color: '#F472B6' };
  }
  if (lower.includes('web')) {
    return { fontFamily: 'monospace', fontWeight: 700, color: '#38BDF8' };
  }
  if (lower.includes('was')) {
    return { fontFamily: 'monospace', fontWeight: 700, color: '#CCFF00' };
  }
  return { fontFamily: 'monospace', fontWeight: 700, color: '#F4F4F5' };
};

// ==============================================================================
// Pod 이름 축약 포맷터 (admin-web -> Admin-web-6d, was/web -> was-6d7 / web-6d7)
// ==============================================================================
const formatShortPodName = (rawName: string): string => {
  const lower = rawName.toLowerCase();
  const parts = rawName.split('-').filter(Boolean);

  // 마지막 세그먼트(파드 랜덤 해시, 예: bpljh, gxx55) 직전 세그먼트가 ReplicaSet 해시(예: 6d5c86bbc, 6d75549d5c)인 경우가 많음
  const rsHash =
    parts.length >= 2 ? parts[parts.length - 2] : parts[parts.length - 1] ?? '';

  if (lower.startsWith('admin-web') || lower.includes('admin')) {
    const shortHash = rsHash.slice(0, 2);
    return shortHash ? `Admin-web-${shortHash}` : 'Admin-web';
  }

  if (lower.startsWith('was')) {
    const shortHash = rsHash.slice(0, 3);
    return shortHash ? `was-${shortHash}` : 'was';
  }

  if (lower.startsWith('web')) {
    const shortHash = rsHash.slice(0, 3);
    return shortHash ? `web-${shortHash}` : 'web';
  }

  const prefix = rawName.slice(0, 3);
  const shortHash = rsHash.slice(0, 3);
  return shortHash ? `${prefix}-${shortHash}` : rawName;
};

// ==============================================================================
// 프레임 내부 공통 스피너 오버레이 & 스켈레톤 블록 컴포넌트
// ==============================================================================
interface FrameSpinnerOverlayProps {
  visible: boolean;
  label?: string;
}

const FrameSpinnerOverlay: React.FC<FrameSpinnerOverlayProps> = ({
  visible,
  label = '클러스터 데이터 동기화 중...',
}) => {
  if (!visible) return null;

  return (
    <div style={styles.frameOverlay}>
      <div style={styles.spinnerPill}>
        <span style={styles.neonSpinner} />
        <span style={styles.spinnerText}>{label}</span>
      </div>
    </div>
  );
};

interface SkeletonBlockProps {
  width?: string;
  height?: string;
  borderRadius?: string;
}

const SkeletonBlock: React.FC<SkeletonBlockProps> = ({
  width = '100%',
  height = '14px',
  borderRadius = '6px',
}) => (
  <div
    style={{
      ...styles.skeletonBase,
      width,
      height,
      borderRadius,
    }}
  />
);

// ==============================================================================
// 경량 SVG 시계열 차트 컴포넌트 (외부 차트 라이브러리 없이 즉시 렌더링)
// ==============================================================================
const SERIES_COLORS = ['#CCFF00', '#38BDF8', '#F472B6', '#A78BFA', '#34D399', '#FB923C'];

const getSeriesColorByPod = (podName: string, fallbackIdx: number): string => {
  let hash = 0;
  for (let i = 0; i < podName.length; i += 1) {
    hash = (hash * 31 + podName.charCodeAt(i)) >>> 0;
  }
  return SERIES_COLORS[(hash + fallbackIdx) % SERIES_COLORS.length];
};

interface MiniLineChartProps {
  title: string;
  unit: string;
  series: PodMetricSeries[];
  connected: boolean;
  isLoading?: boolean;
  activePodNames?: Set<string>;
  maxPoints?: number;
}

const MiniLineChart: React.FC<MiniLineChartProps> = ({
  title,
  unit,
  series,
  connected,
  isLoading = false,
  activePodNames,
  maxPoints = 20,
}) => {
  const width = 520;
  const height = 104;
  const padX = 34;
  const padY = 12;

  // 시간 축적을 짧게 보이도록 최근 maxPoints개만 사용
  const trimmedSeries = series.map((s) => ({
    ...s,
    data: s.data.slice(-maxPoints),
  }));

  const allValues = trimmedSeries.flatMap((s) => s.data.map((d) => d.value));
  const maxVal = allValues.length > 0 ? Math.max(...allValues, 0.01) : 1;

  const isPodAlive = (podName: string): boolean => {
    if (!activePodNames || activePodNames.size === 0) return true;
    return activePodNames.has(podName);
  };

  return (
    <div style={{ ...styles.card, position: 'relative', overflow: 'hidden' }}>
      <FrameSpinnerOverlay visible={isLoading} label="메트릭 시계열 수집 중..." />

      <div style={styles.cardHeader}>
        <span style={styles.cardTitle}>{title}</span>
        <div style={{ display: 'flex', alignItems: 'center', gap: '5px', flexWrap: 'wrap' }}>
          {connected ? (
            <>
              <span style={styles.badgeMuted}>단위: {unit}</span>
              <span style={styles.statusOk}>Prometheus 연결됨</span>
            </>
          ) : (
            <span style={styles.badgeMuted}>Prometheus 대기 중</span>
          )}
        </div>
      </div>

      {isLoading ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', height: '104px', justifyContent: 'center' }}>
          <SkeletonBlock width="100%" height="18px" />
          <SkeletonBlock width="90%" height="18px" />
          <SkeletonBlock width="94%" height="18px" />
        </div>
      ) : !connected || trimmedSeries.length === 0 ? (
        <div style={styles.emptyChart}>
          <span>
            {connected
              ? '수집된 시계열 메트릭 데이터가 아직 없습니다.'
              : 'Prometheus 서버 연결 전입니다. Pod 실시간 상태는 아래 테이블에서 확인할 수 있습니다.'}
          </span>
        </div>
      ) : (
        <>
          <svg viewBox={`0 0 ${width} ${height}`} style={{ width: '100%', height: '104px', display: 'block' }}>
            {[0, 0.5, 1].map((ratio, idx) => {
              const y = padY + (height - padY * 2) * ratio;
              const labelVal = ((1 - ratio) * maxVal).toFixed(unit === 'Cores' ? 3 : 0);
              return (
                <g key={idx}>
                  <line
                    x1={padX}
                    y1={y}
                    x2={width - 10}
                    y2={y}
                    stroke="rgba(255,255,255,0.08)"
                    strokeDasharray="4 4"
                  />
                  <text x={4} y={y + 3} fill="#71717A" fontSize="9">
                    {labelVal}
                  </text>
                </g>
              );
            })}

            {trimmedSeries.map((s, sIdx) => {
              if (s.data.length === 0) return null;
              const alive = isPodAlive(s.pod);
              const color = getSeriesColorByPod(s.pod, sIdx);
              const pointsStr = s.data
                .map((pt, pIdx) => {
                  const x =
                    padX +
                    (pIdx / Math.max(s.data.length - 1, 1)) * (width - padX - 14);
                  const y =
                    height -
                    padY -
                    (pt.value / maxVal) * (height - padY * 2);
                  return `${x},${y}`;
                })
                .join(' ');

              return (
                <polyline
                  key={s.pod}
                  fill="none"
                  stroke={color}
                  strokeWidth={alive ? '2' : '1.5'}
                  strokeOpacity={alive ? 1 : 0.22}
                  strokeDasharray={alive ? undefined : '3 3'}
                  points={pointsStr}
                />
              );
            })}
          </svg>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', marginTop: '4px' }}>
            {trimmedSeries.map((s, idx) => {
              const alive = isPodAlive(s.pod);
              const color = getSeriesColorByPod(s.pod, idx);
              return (
                <div
                  key={s.pod}
                  title={s.pod}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '5px',
                    fontSize: '10px',
                    color: alive ? '#D4D4D8' : '#71717A',
                    opacity: alive ? 1 : 0.42,
                  }}
                >
                  <span
                    style={{
                      width: '7px',
                      height: '7px',
                      borderRadius: '9999px',
                      backgroundColor: color,
                      opacity: alive ? 1 : 0.45,
                    }}
                  />
                  <span>{formatShortPodName(s.pod)}</span>
                  {!alive && <span style={{ fontSize: '9px' }}>(종료)</span>}
                </div>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
};

// ==============================================================================
// 메인 어드민 대시보드 컴포넌트
// ==============================================================================
export const AdminDashboard: React.FC = () => {
  const [targetDeployment, setTargetDeployment] = useState<'was' | 'web'>('was');
  const [systemStatus, setSystemStatus] = useState<SystemStatusResponse | null>(null);
  const [metrics, setMetrics] = useState<MetricsOverviewResponse | null>(null);
  const [scaling, setScaling] = useState<ScalingStatusResponse | null>(null);
  const [podData, setPodData] = useState<PodListResponse | null>(null);
  const [history, setHistory] = useState<HistoryResponse | null>(null);

  // HPA & 수동 레플리카 폼 상태 (CPU 임계치는 10~80% 슬라이더로 제어)
  const [minReplicas, setMinReplicas] = useState<number>(2);
  const [maxReplicas, setMaxReplicas] = useState<number>(10);
  const [targetCpu, setTargetCpu] = useState<number>(60);
  const [manualReplicas, setManualReplicas] = useState<number>(1);

  // Pod 파라미터 폼 상태 (숫자 값만 관리, 단위는 입력칸 옆에 표시)
  const [cpuRequestNum, setCpuRequestNum] = useState<number>(250);
  const [cpuLimitNum, setCpuLimitNum] = useState<number>(500);
  const [memRequestNum, setMemRequestNum] = useState<number>(256);
  const [memLimitNum, setMemLimitNum] = useState<number>(512);

  // 프레임별 개별 로딩 상태 (스피너 & 스켈레톤 표시용)
  const [chartLoading, setChartLoading] = useState<boolean>(true);
  const [hpaLoading, setHpaLoading] = useState<boolean>(true);
  const [hpaOverlayText, setHpaOverlayText] = useState<string>('스케일링 상태 불러오는 중...');
  const [paramLoading, setParamLoading] = useState<boolean>(true);
  const [paramOverlayText, setParamOverlayText] = useState<string>('리소스 스펙 불러오는 중...');
  const [podsLoading, setPodsLoading] = useState<boolean>(true);
  const [podsOverlayText, setPodsOverlayText] = useState<string>('실시간 Pod 목록 조회 중...');
  const [historyLoading, setHistoryLoading] = useState<boolean>(true);

  // UI 피드백 & 모달 상태 (로그 뷰어 / 리액트 내부 Pod Kill 확인 모달)
  const [loading, setLoading] = useState<boolean>(false);
  const [loadTestRunning, setLoadTestRunning] = useState<boolean>(false);
  const [bannerMsg, setBannerMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [logModal, setLogModal] = useState<{ podName: string; logs: string } | null>(null);
  const [killConfirmPod, setKillConfirmPod] = useState<string | null>(null);

  // 백그라운드 폴링과 사용자 제어 요청 간 경합 방지용 Ref
  const isMutatingRef = useRef<boolean>(false);
  const fetchSeqRef = useRef<number>(0);

  // 현재 HPA 활성 여부 및 수동 조작 잠금 여부 파생 상태
  const isHpaOn = Boolean(scaling?.hpa_enabled);
  const isManualLocked = isHpaOn;
  const clampedTargetCpu = Math.min(80, Math.max(10, targetCpu));
  const activePodNames = new Set((podData?.pods ?? []).map((p) => p.name));

  const showToast = (type: 'ok' | 'err', text: string) => {
    setBannerMsg({ type, text });
    setTimeout(() => setBannerMsg(null), 4500);
  };

  // 메트릭 차트만 1초 주기로 경량 동기화
  const fetchMetricsOnly = useCallback(async () => {
    if (isMutatingRef.current) return;
    try {
      const metRes = await apiClient.getMetricsOverview(30, 30);
      if (!isMutatingRef.current) {
        setMetrics(metRes);
      }
    } catch {
      // 1초 폴링 일시 실패 시 기존 차트 화면 유지
    }
  }, []);

  // 전체 클러스터 데이터 동기화 (withVisualDelay가 true면 각 프레임에 1.5초 스피너/스켈레톤 표시)
  const fetchAllData = useCallback(
    async (syncInputs = false, withVisualDelay = false): Promise<ScalingStatusResponse | null> => {
      // 사용자 제어(HPA 토글/수동 스케일링/파라미터 변경 등) 중 백그라운드 폴링은 건너뜀
      if (!withVisualDelay && !syncInputs && isMutatingRef.current) {
        return null;
      }

      const currentSeq = ++fetchSeqRef.current;

      if (withVisualDelay) {
        setChartLoading(true);
        setHpaOverlayText(`${targetDeployment.toUpperCase()} 스케일링 정보 조회 중...`);
        setHpaLoading(true);
        setParamOverlayText(`${targetDeployment.toUpperCase()} 리소스 스펙 조회 중...`);
        setParamLoading(true);
        setPodsOverlayText('실시간 Pod 상태 동기화 중...');
        setPodsLoading(true);
        setHistoryLoading(true);
      }

      try {
        const apiCalls = Promise.all([
          apiClient.getSystemStatus(),
          apiClient.getMetricsOverview(30, 30),
          apiClient.getScalingStatus(targetDeployment),
          apiClient.listPods(),
          apiClient.getHistory(5),
          apiClient.getDeploymentParameters(targetDeployment),
        ]);

        const [[sysRes, metRes, scaleRes, podsRes, histRes, paramRes]] = await Promise.all([
          apiCalls,
          withVisualDelay ? minDelay(VISUAL_DELAY_MS) : Promise.resolve(),
        ]);

        // 더 최신 요청이 이미 시작되었거나, 조회 도중 사용자 제어 요청이 시작된 경우 오래된 응답 무시
        if (currentSeq !== fetchSeqRef.current) {
          return null;
        }
        if (!withVisualDelay && !syncInputs && isMutatingRef.current) {
          return null;
        }

        setSystemStatus(sysRes);
        setMetrics(metRes);
        setScaling(scaleRes);
        setPodData(podsRes);
        setHistory(histRes);

        if (syncInputs) {
          setMinReplicas(scaleRes.min_replicas);
          setMaxReplicas(scaleRes.max_replicas);
          setTargetCpu(Math.min(80, Math.max(10, scaleRes.target_cpu_utilization)));
          setManualReplicas(scaleRes.desired_replicas);

          setCpuRequestNum(parseNumericResource(paramRes.cpu_request, 250));
          setCpuLimitNum(parseNumericResource(paramRes.cpu_limit, 500));
          setMemRequestNum(parseNumericResource(paramRes.memory_request, 256));
          setMemLimitNum(parseNumericResource(paramRes.memory_limit, 512));
        }

        return scaleRes;
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : '클러스터 상태 조회 중 오류가 발생했습니다.';
        showToast('err', msg);
        return null;
      } finally {
        if (withVisualDelay) {
          setChartLoading(false);
          setHpaLoading(false);
          setParamLoading(false);
          setPodsLoading(false);
          setHistoryLoading(false);
        }
      }
    },
    [targetDeployment]
  );

  useEffect(() => {
    // 최초 진입 및 Deployment 탭 전환 시 1.5초 프레임별 스켈레톤 & 스피너 표시
    fetchAllData(true, true);
    // 클러스터 상태/Pod/히스토리는 5초마다 백그라운드 동기화
    const clusterTimer = setInterval(() => fetchAllData(false, false), 5000);
    // 메트릭 차트는 1초마다 갱신
    const metricsTimer = setInterval(() => fetchMetricsOnly(), 1000);
    return () => {
      clearInterval(clusterTimer);
      clearInterval(metricsTimer);
    };
  }, [fetchAllData, fetchMetricsOnly]);

  // HPA ON/OFF 토글 및 설정 저장 (HPA 카드 프레임 내 1.5초 스피너 표시)
  const handleToggleHpa = async (enableNext: boolean) => {
    const prevScaling = scaling;
    isMutatingRef.current = true;
    fetchSeqRef.current += 1;

    setLoading(true);
    setHpaOverlayText(enableNext ? 'HPA 오토스케일링 활성화 중...' : 'HPA 비활성화(수동 전환) 중...');
    setHpaLoading(true);

    // UI 토글 상태를 즉시 선반영
    setScaling((prev) =>
      prev
        ? { ...prev, hpa_enabled: enableNext, manual_scaling_locked: enableNext }
        : prev
    );

    try {
      const [res] = await Promise.all([
        apiClient.configureHpa({
          deployment_name: targetDeployment,
          enabled: enableNext,
          min_replicas: minReplicas,
          max_replicas: maxReplicas,
          target_cpu_utilization: clampedTargetCpu,
        }),
        minDelay(VISUAL_DELAY_MS),
      ]);

      const latestScale = await fetchAllData(true, false);

      if (enableNext && latestScale && !latestScale.hpa_enabled) {
        showToast(
          'err',
          '백엔드에서 HPA 활성 상태가 유지되지 않아 수동으로 복귀했습니다. (K8s 클러스터 연결 또는 HPA 리소스 생성 여부를 확인하세요.)'
        );
      } else if (!enableNext && latestScale && latestScale.hpa_enabled) {
        showToast(
          'err',
          '백엔드에서 HPA 리소스가 삭제되지 않아 자동 모드로 복귀했습니다. (HPA 리소스명 또는 RBAC delete 권한을 확인하세요.)'
        );
      } else {
        showToast('ok', res.message);
      }
    } catch (err: unknown) {
      setScaling(prevScaling);
      showToast('err', err instanceof Error ? err.message : 'HPA 설정 실패');
    } finally {
      isMutatingRef.current = false;
      setHpaLoading(false);
      setLoading(false);
    }
  };

  // 수동 레플리카 변경 (HPA & 레플리카 제어 카드 프레임 내 1.5초 스피너 표시)
  const handleManualScale = async () => {
    isMutatingRef.current = true;
    fetchSeqRef.current += 1;
    setLoading(true);
    setHpaOverlayText(`레플리카 ${manualReplicas}개로 조정 중...`);
    setHpaLoading(true);
    try {
      const [res] = await Promise.all([
        apiClient.setManualReplicas({
          deployment_name: targetDeployment,
          replicas: manualReplicas,
        }),
        minDelay(VISUAL_DELAY_MS),
      ]);
      showToast('ok', res.message);
      await fetchAllData(true, false);
    } catch (err: unknown) {
      showToast('err', err instanceof Error ? err.message : '수동 스케일링 실패');
    } finally {
      isMutatingRef.current = false;
      setHpaLoading(false);
      setLoading(false);
    }
  };

  // Pod 리소스 파라미터 적용 (리소스 카드 프레임 내 1.5초 스피너 표시)
  const handleUpdateParameters = async () => {
    const safeCpuReq = `${Math.max(10, cpuRequestNum)}m`;
    const safeCpuLim = `${Math.max(10, cpuLimitNum)}m`;
    const safeMemReq = `${Math.max(16, memRequestNum)}Mi`;
    const safeMemLim = `${Math.max(16, memLimitNum)}Mi`;

    isMutatingRef.current = true;
    fetchSeqRef.current += 1;
    setLoading(true);
    setParamOverlayText('리소스 스펙 무중단 롤링 반영 중...');
    setParamLoading(true);
    try {
      const [res] = await Promise.all([
        apiClient.updatePodParameters({
          deployment_name: targetDeployment,
          cpu_request: safeCpuReq,
          cpu_limit: safeCpuLim,
          memory_request: safeMemReq,
          memory_limit: safeMemLim,
          hpa_target_cpu: scaling?.hpa_enabled ? clampedTargetCpu : null,
        }),
        minDelay(VISUAL_DELAY_MS),
      ]);
      showToast('ok', res.message);
      await fetchAllData(true, false);
    } catch (err: unknown) {
      showToast('err', err instanceof Error ? err.message : '파라미터 변경 실패');
    } finally {
      isMutatingRef.current = false;
      setParamLoading(false);
      setLoading(false);
    }
  };

  // Deployment 롤아웃 재시작 (리소스 카드 프레임 내 1.5초 스피너 표시)
  const handleRolloutRestart = async () => {
    isMutatingRef.current = true;
    fetchSeqRef.current += 1;
    setLoading(true);
    setParamOverlayText(`${targetDeployment.toUpperCase()} Deployment 롤아웃 재시작 중...`);
    setParamLoading(true);
    try {
      const [res] = await Promise.all([
        apiClient.rolloutRestart(targetDeployment),
        minDelay(VISUAL_DELAY_MS),
      ]);
      showToast('ok', res.message);
      await fetchAllData(false, false);
    } catch (err: unknown) {
      showToast('err', err instanceof Error ? err.message : '롤아웃 재시작 실패');
    } finally {
      isMutatingRef.current = false;
      setParamLoading(false);
      setLoading(false);
    }
  };

  // 리액트 내부 확인 모달에서 확정 시 Pod 강제 종료 실행
  const handleConfirmKillPod = async () => {
    if (!killConfirmPod) return;
    const podName = killConfirmPod;
    setKillConfirmPod(null);

    isMutatingRef.current = true;
    fetchSeqRef.current += 1;
    setLoading(true);
    setPodsOverlayText('Pod 종료 및 Self-Healing 복구 감지 중...');
    setPodsLoading(true);
    try {
      const [res] = await Promise.all([
        apiClient.killPod(podName),
        minDelay(VISUAL_DELAY_MS),
      ]);
      showToast('ok', res.message);
      await fetchAllData(false, false);
    } catch (err: unknown) {
      showToast('err', err instanceof Error ? err.message : 'Pod 종료 실패');
    } finally {
      isMutatingRef.current = false;
      setPodsLoading(false);
      setLoading(false);
    }
  };

  // Pod 콘솔 로그 열기
  const handleOpenLogs = async (podName: string) => {
    try {
      const res = await apiClient.getPodLogs(podName, 120);
      setLogModal({ podName: res.pod_name, logs: res.logs || '(출력된 로그가 없습니다.)' });
    } catch (err: unknown) {
      showToast('err', err instanceof Error ? err.message : '로그 조회 실패');
    }
  };

  // HPA 동작 시연용 CPU 부하 트리거
  const handleRunCpuStress = async () => {
    setLoadTestRunning(true);
    try {
      const res = await apiClient.triggerLoadTest(5, 90000);
      showToast('ok', `${res.message} (해시 연산: ${res.hash_iterations.toLocaleString()}회)`);
      await fetchAllData(false, false);
    } catch (err: unknown) {
      showToast('err', err instanceof Error ? err.message : '부하 시뮬레이션 실패');
    } finally {
      setLoadTestRunning(false);
    }
  };

  const recentAdminHistory = (history?.admin_history ?? []).slice(0, 5);
  const recentClusterEvents = (history?.cluster_events ?? []).slice(0, 5);

  return (
    <div style={styles.page}>
      {/* 스피너 및 스켈레톤 쉬머 애니메이션 키프레임 정의 */}
      <style>{`
        @keyframes rushpassSpin {
          0% { transform: rotate(0deg); }
          100% { transform: rotate(360deg); }
        }
        @keyframes rushpassShimmer {
          0% { background-position: 200% 0; }
          100% { background-position: -200% 0; }
        }
        input[type='range'].rushpassRange {
          accent-color: #CCFF00;
          cursor: pointer;
        }
        input[type='range'].rushpassRange:disabled {
          accent-color: #52525B;
          cursor: not-allowed;
        }
      `}</style>

      {/* 상단 내비게이션 헤더 */}
      <header style={styles.header}>
        <div style={styles.headerInner}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <span style={styles.pulseDot} />
            <span style={styles.brandTitle}>
              RUSH <span style={{ color: '#CCFF00' }}>PASS</span>
            </span>
            <span style={styles.envBadge}>EKS CONTROL</span>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
            {/* 클러스터 / DB 연결 상태 */}
            <span style={systemStatus?.k8s_connected ? styles.statusOk : styles.statusErr}>
              <Server size={12} /> K8s: {systemStatus?.k8s_connected ? systemStatus.target_namespace : 'Disconnected'}
            </span>
            <span style={systemStatus?.database_connected ? styles.statusOk : styles.statusErr}>
              <HardDrive size={12} /> RDS: {systemStatus?.database_connected ? 'Connected' : 'Disconnected'}
            </span>

            {/* CPU 부하 시뮬레이션 버튼 */}
            <button
              type="button"
              onClick={handleRunCpuStress}
              disabled={loadTestRunning}
              style={styles.voltButton}
            >
              {loadTestRunning ? (
                <Loader2 size={13} style={{ animation: 'rushpassSpin 0.8s linear infinite' }} />
              ) : (
                <Zap size={13} />
              )}
              <span>{loadTestRunning ? 'CPU 부하 주입 중 (5s)...' : 'CPU 부하 시뮬레이션'}</span>
            </button>

            {/* 수동 새로고침 (클릭 시 전체 프레임 1.5초 스피너/스켈레톤 표시) & 퍼블릭 페이지 이동 */}
            <button
              type="button"
              onClick={() => fetchAllData(false, true)}
              style={styles.ghostButton}
              title="전체 프레임 새로고침"
            >
              <RefreshCw
                size={13}
                style={chartLoading ? { animation: 'rushpassSpin 0.8s linear infinite' } : undefined}
              />
            </button>
            <a href="/" style={styles.ghostLink}>
              <span>퍼블릭</span>
              <ArrowUpRight size={13} />
            </a>
          </div>
        </div>
      </header>

      <main style={styles.container}>
        {/* 알림 토스트 배너 */}
        {bannerMsg && (
          <div style={bannerMsg.type === 'ok' ? styles.toastOk : styles.toastErr}>
            {bannerMsg.type === 'ok' ? <CheckCircle2 size={14} /> : <AlertTriangle size={14} />}
            <span>{bannerMsg.text}</span>
          </div>
        )}

        {/* 상단 요약 KPI 카드 + 대상 Deployment 선택 탭 */}
        <div style={styles.topControlBar}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            <span style={{ fontSize: '12px', color: '#A1A1AA', fontWeight: 700 }}>대상:</span>
            {(['was', 'web'] as const).map((dep) => (
              <button
                key={dep}
                type="button"
                onClick={() => setTargetDeployment(dep)}
                style={targetDeployment === dep ? styles.tabActive : styles.tabInactive}
              >
                {dep.toUpperCase()}
              </button>
            ))}
          </div>

          <div style={{ display: 'flex', gap: '12px', fontSize: '12px', color: '#D4D4D8', flexWrap: 'wrap' }}>
            <span>
              Running: <strong style={{ color: '#CCFF00' }}>{podData?.summary.running ?? 0}</strong>/{podData?.summary.total_pods ?? 0}
            </span>
            <span>
              Ready: <strong style={{ color: '#34D399' }}>{podData?.summary.ready_pods ?? 0}</strong>
            </span>
            <span>
              Pending: <strong style={{ color: '#FBBF24' }}>{podData?.summary.pending ?? 0}</strong>
            </span>
            <span>
              Rev: <strong style={{ color: '#38BDF8' }}>#{history?.active_revision ?? '-'}</strong>
            </span>
          </div>
        </div>

        {/* 1. 프로메테우스 실시간 그래프 2열 (1s 갱신 / 최근 20포인트 표시 / 종료 Pod 흐림 처리) */}
        <section style={styles.gridTwo}>
          <MiniLineChart
            title="Pod별 CPU 사용량"
            unit="Cores"
            series={metrics?.cpu_series ?? []}
            connected={metrics?.prometheus_connected ?? false}
            isLoading={chartLoading}
            activePodNames={activePodNames}
            maxPoints={20}
          />
          <MiniLineChart
            title="Pod별 Memory 사용량"
            unit="MiB"
            series={metrics?.memory_series ?? []}
            connected={metrics?.prometheus_connected ?? false}
            isLoading={chartLoading}
            activePodNames={activePodNames}
            maxPoints={20}
          />
        </section>

        {/* 2. 스케일링(HPA / 수동) & Pod 파라미터 제어 2열 */}
        <section style={styles.gridTwo}>
          {/* 좌측 카드: 최상단 HPA Toggle Switch + 하단 좌(HPA ON)/우(수동 조작) 2분할 */}
          <div style={{ ...styles.card, position: 'relative', overflow: 'hidden' }}>
            <FrameSpinnerOverlay visible={hpaLoading} label={hpaOverlayText} />

            {/* 프레임 최상단: 제목 + HPA ON/OFF 토글 스위치 */}
            <div style={styles.topToggleHeader}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                <Activity size={14} color="#CCFF00" />
                <span style={styles.cardTitle}>HPA & 레플리카 ({targetDeployment.toUpperCase()})</span>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <span
                  style={{
                    fontSize: '11px',
                    fontWeight: 800,
                    color: isHpaOn ? '#CCFF00' : '#A1A1AA',
                  }}
                >
                  {isHpaOn ? 'HPA ON' : 'HPA OFF'}
                </span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={isHpaOn}
                  aria-label="HPA 오토스케일링 토글 스위치"
                  disabled={loading || hpaLoading}
                  onClick={() => handleToggleHpa(!isHpaOn)}
                  style={{
                    ...styles.switchTrack,
                    backgroundColor: isHpaOn ? '#CCFF00' : 'rgba(255,255,255,0.14)',
                    borderColor: isHpaOn ? '#CCFF00' : 'rgba(255,255,255,0.22)',
                  }}
                >
                  <span
                    style={{
                      ...styles.switchThumb,
                      transform: isHpaOn ? 'translateX(20px)' : 'translateX(2px)',
                      backgroundColor: isHpaOn ? '#09090B' : '#E4E4E7',
                    }}
                  />
                </button>
              </div>
            </div>

            {hpaLoading ? (
              <div style={styles.splitControlGrid}>
                <div style={styles.subPanelDisabled}>
                  <SkeletonBlock width="90px" height="14px" />
                  <SkeletonBlock height="34px" borderRadius="8px" />
                  <SkeletonBlock height="32px" borderRadius="8px" />
                </div>
                <div style={styles.subPanelDisabled}>
                  <SkeletonBlock width="90px" height="14px" />
                  <SkeletonBlock height="34px" borderRadius="8px" />
                  <SkeletonBlock height="32px" borderRadius="8px" />
                </div>
              </div>
            ) : (
              /* 하단 좌/우 2분할 프레임: 좌측 HPA 설정 vs 우측 수동 레플리카 조작 */
              <div style={styles.splitControlGrid}>
                {/* [좌측 서브 프레임] HPA ON 시 활성화 / HPA OFF 시 비활성화 */}
                <div style={isHpaOn ? styles.subPanelActive : styles.subPanelDisabled}>
                  <div style={styles.subPanelHeader}>
                    <span style={styles.subPanelTitle}>HPA 자동</span>
                    <span style={isHpaOn ? styles.badgeVolt : styles.badgeMuted}>
                      {isHpaOn ? 'ON' : 'OFF'}
                    </span>
                  </div>

                  <p style={styles.subPanelDesc}>
                    {isHpaOn ? 'CPU 임계치 기준 자동 스케일링' : '스위치 ON 시 임계치 조절 가능'}
                  </p>

                  <div style={styles.formGridMinMax}>
                    <label style={styles.label}>
                      <span>Min</span>
                      <input
                        type="number"
                        min={1}
                        max={20}
                        disabled={!isHpaOn || loading}
                        value={minReplicas}
                        onChange={(e) => setMinReplicas(parseInputNumber(e.target.value, 1))}
                        style={styles.input}
                      />
                    </label>
                    <label style={styles.label}>
                      <span>Max</span>
                      <input
                        type="number"
                        min={1}
                        max={50}
                        disabled={!isHpaOn || loading}
                        value={maxReplicas}
                        onChange={(e) => setMaxReplicas(parseInputNumber(e.target.value, 1))}
                        style={styles.input}
                      />
                    </label>
                  </div>

                  <div style={styles.sliderBox}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '11px' }}>
                      <span style={{ color: '#A1A1AA', fontWeight: 600 }}>목표 CPU (10~80%)</span>
                      <strong style={{ color: isHpaOn ? '#CCFF00' : '#A1A1AA', fontFamily: 'monospace' }}>
                        {clampedTargetCpu}%
                      </strong>
                    </div>
                    <input
                      type="range"
                      min={10}
                      max={80}
                      step={1}
                      disabled={!isHpaOn || loading}
                      value={clampedTargetCpu}
                      onChange={(e) => setTargetCpu(Math.min(80, Math.max(10, Number(e.target.value))))}
                      className="rushpassRange"
                      style={styles.rangeInput}
                    />
                  </div>

                  <button
                    type="button"
                    disabled={!isHpaOn || loading}
                    onClick={() => handleToggleHpa(true)}
                    style={isHpaOn ? styles.voltButtonFull : styles.disabledButtonFull}
                  >
                    <Play size={12} />
                    <span>HPA 적용</span>
                  </button>
                </div>

                {/* [우측 서브 프레임] HPA ON 시 비활성화(잠금) / HPA OFF 시 활성화 */}
                <div style={!isManualLocked ? styles.subPanelActive : styles.subPanelDisabled}>
                  <div style={styles.subPanelHeader}>
                    <span style={styles.subPanelTitle}>수동 레플리카</span>
                    {isManualLocked ? (
                      <span style={styles.statusErr}>
                        <Lock size={10} /> 잠금
                      </span>
                    ) : (
                      <span style={styles.badgeVolt}>활성</span>
                    )}
                  </div>

                  <p style={styles.subPanelDesc}>
                    {isManualLocked ? 'HPA ON 동안 수동 조작 잠김' : 'HPA OFF 상태에서 Pod 수 고정'}
                  </p>

                  <label style={styles.label}>
                    <span>목표 Pod 수</span>
                    <input
                      type="number"
                      min={1}
                      max={30}
                      disabled={isManualLocked || loading}
                      value={manualReplicas}
                      onChange={(e) => setManualReplicas(parseInputNumber(e.target.value, 1))}
                      style={styles.input}
                    />
                  </label>

                  <button
                    type="button"
                    disabled={isManualLocked || loading}
                    onClick={handleManualScale}
                    style={!isManualLocked ? styles.voltButtonFull : styles.disabledButtonFull}
                  >
                    <Sliders size={12} />
                    <span>수동 적용</span>
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* 우측 카드: Pod 리소스 파라미터 & 롤아웃 재시작 (숫자만 입력 + 단위 분리) */}
          <div style={{ ...styles.card, position: 'relative', overflow: 'hidden' }}>
            <FrameSpinnerOverlay visible={paramLoading} label={paramOverlayText} />

            <div style={styles.cardHeader}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                <Sliders size={14} color="#CCFF00" />
                <span style={styles.cardTitle}>Pod 리소스 & 롤아웃 ({targetDeployment.toUpperCase()})</span>
              </div>
              <button
                type="button"
                disabled={loading}
                onClick={handleRolloutRestart}
                style={styles.ghostButton}
              >
                <RefreshCw size={12} />
                <span>Restart</span>
              </button>
            </div>

            {paramLoading ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                <div style={styles.formGridTwo}>
                  <SkeletonBlock height="44px" borderRadius="8px" />
                  <SkeletonBlock height="44px" borderRadius="8px" />
                  <SkeletonBlock height="44px" borderRadius="8px" />
                  <SkeletonBlock height="44px" borderRadius="8px" />
                </div>
                <SkeletonBlock height="32px" borderRadius="8px" />
              </div>
            ) : (
              <>
                <div style={styles.formGridTwo}>
                  <label style={styles.label}>
                    <span>CPU Request</span>
                    <div style={styles.unitInputWrap}>
                      <input
                        type="number"
                        min={10}
                        max={8000}
                        step={10}
                        value={cpuRequestNum}
                        onChange={(e) => setCpuRequestNum(parseInputNumber(e.target.value, 10))}
                        style={styles.unitInput}
                      />
                      <span style={styles.unitBadge}>m</span>
                    </div>
                  </label>
                  <label style={styles.label}>
                    <span>CPU Limit</span>
                    <div style={styles.unitInputWrap}>
                      <input
                        type="number"
                        min={10}
                        max={16000}
                        step={10}
                        value={cpuLimitNum}
                        onChange={(e) => setCpuLimitNum(parseInputNumber(e.target.value, 10))}
                        style={styles.unitInput}
                      />
                      <span style={styles.unitBadge}>m</span>
                    </div>
                  </label>
                  <label style={styles.label}>
                    <span>Memory Request</span>
                    <div style={styles.unitInputWrap}>
                      <input
                        type="number"
                        min={16}
                        max={32768}
                        step={16}
                        value={memRequestNum}
                        onChange={(e) => setMemRequestNum(parseInputNumber(e.target.value, 16))}
                        style={styles.unitInput}
                      />
                      <span style={styles.unitBadge}>Mi</span>
                    </div>
                  </label>
                  <label style={styles.label}>
                    <span>Memory Limit</span>
                    <div style={styles.unitInputWrap}>
                      <input
                        type="number"
                        min={16}
                        max={65536}
                        step={16}
                        value={memLimitNum}
                        onChange={(e) => setMemLimitNum(parseInputNumber(e.target.value, 16))}
                        style={styles.unitInput}
                      />
                      <span style={styles.unitBadge}>Mi</span>
                    </div>
                  </label>
                </div>

                <button
                  type="button"
                  disabled={loading}
                  onClick={handleUpdateParameters}
                  style={{ ...styles.voltButtonFull, marginTop: '8px' }}
                >
                  <Cpu size={13} />
                  <span>리소스 스펙 반영</span>
                </button>
              </>
            )}
          </div>
        </section>

        {/* 3. 실시간 Pod Status & Kill 관리 테이블 (내부 스크롤 없이 전체 페이지 스크롤 사용) */}
        <section style={{ ...styles.card, position: 'relative', overflow: 'hidden' }}>
          <FrameSpinnerOverlay visible={podsLoading} label={podsOverlayText} />

          <div style={styles.cardHeader}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
              <ShieldAlert size={14} color="#CCFF00" />
              <span style={styles.cardTitle}>
                실시간 Pod Status ({podData?.namespace ? podData.namespace : 'RUSH-PASS'})
              </span>
              <span style={{ fontSize: '10px', color: '#CCFF00', fontWeight: 700 }}>● WAS</span>
              <span style={{ fontSize: '10px', color: '#38BDF8', fontWeight: 700 }}>● WEB</span>
              <span style={{ fontSize: '10px', color: '#F472B6', fontWeight: 700 }}>● WEB-ADMIN</span>
            </div>
            <span style={styles.badgeMuted}>5s 자동 갱신</span>
          </div>

          <div style={{ overflowX: 'auto' }}>
            <table style={styles.table}>
              <thead>
                <tr>
                  <th style={styles.th}>Pod Name</th>
                  <th style={styles.th}>Status</th>
                  <th style={styles.th}>Ready</th>
                  <th style={styles.th}>CPU (U/R/L)</th>
                  <th style={styles.th}>Mem (U/R/L)</th>
                  <th style={styles.th}>Restarts</th>
                  <th style={styles.th}>Age</th>
                  <th style={styles.th}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {podsLoading ? (
                  [0, 1, 2].map((rowIdx) => (
                    <tr
                      key={rowIdx}
                      style={{
                        ...styles.tr,
                        backgroundColor: rowIdx % 2 === 1 ? 'rgba(255,255,255,0.035)' : 'transparent',
                      }}
                    >
                      <td style={styles.td}><SkeletonBlock width="160px" height="14px" /></td>
                      <td style={styles.td}><SkeletonBlock width="60px" height="18px" borderRadius="9999px" /></td>
                      <td style={styles.td}><SkeletonBlock width="34px" height="14px" /></td>
                      <td style={styles.td}><SkeletonBlock width="110px" height="14px" /></td>
                      <td style={styles.td}><SkeletonBlock width="120px" height="14px" /></td>
                      <td style={styles.td}><SkeletonBlock width="24px" height="14px" /></td>
                      <td style={styles.td}><SkeletonBlock width="40px" height="14px" /></td>
                      <td style={styles.td}><SkeletonBlock width="96px" height="24px" /></td>
                    </tr>
                  ))
                ) : (
                  <>
                    {(podData?.pods ?? []).map((pod: PodItem, rowIdx: number) => (
                      <tr
                        key={pod.name}
                        style={{
                          ...styles.tr,
                          backgroundColor: rowIdx % 2 === 1 ? 'rgba(255,255,255,0.035)' : 'transparent',
                        }}
                      >
                        <td style={{ ...styles.td, ...getPodNameStyle(pod.name) }}>
                          {pod.name}
                        </td>
                        <td style={styles.td}>
                          <span style={pod.status === 'Running' ? styles.statusOk : styles.statusErr}>
                            {pod.status}
                          </span>
                        </td>
                        <td style={styles.td}>{pod.ready}</td>
                        <td style={styles.td}>
                          {pod.cpu_usage} / {pod.cpu_request} / {pod.cpu_limit}
                        </td>
                        <td style={styles.td}>
                          {pod.memory_usage} / {pod.memory_request} / {pod.memory_limit}
                        </td>
                        <td style={styles.td}>{pod.restarts}</td>
                        <td style={styles.td}>{pod.age}</td>
                        <td style={{ ...styles.td, display: 'flex', gap: '4px' }}>
                          <button
                            type="button"
                            onClick={() => handleOpenLogs(pod.name)}
                            style={styles.ghostButton}
                            title="로그 보기"
                          >
                            <Terminal size={11} />
                            <span>Logs</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => setKillConfirmPod(pod.name)}
                            style={styles.dangerButtonSmall}
                            title="Pod 강제 종료"
                          >
                            <Trash2 size={11} />
                            <span>Kill</span>
                          </button>
                        </td>
                      </tr>
                    ))}
                    {(podData?.pods ?? []).length === 0 && (
                      <tr>
                        <td colSpan={8} style={{ ...styles.td, textAlign: 'center', color: '#71717A', padding: '14px' }}>
                          조회된 Pod가 없습니다.
                        </td>
                      </tr>
                    )}
                  </>
                )}
              </tbody>
            </table>
          </div>
        </section>

        {/* 4. 어드민 제어 히스토리 & 쿠버네티스 이벤트 로그 2열 (최근 5개, 내부 스크롤 없음) */}
        <section style={styles.gridTwo}>
          <div style={{ ...styles.card, position: 'relative', overflow: 'hidden' }}>
            <FrameSpinnerOverlay visible={historyLoading} label="제어 히스토리 조회 중..." />

            <div style={styles.cardHeader}>
              <span style={styles.cardTitle}>어드민 제어 히스토리</span>
              <span style={styles.badgeMuted}>최근 5개</span>
            </div>
            {historyLoading ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                <SkeletonBlock height="26px" borderRadius="8px" />
                <SkeletonBlock height="26px" borderRadius="8px" />
              </div>
            ) : (
              <div style={styles.logList}>
                {recentAdminHistory.map((item, idx) => (
                  <div
                    key={item.id ?? idx}
                    style={{
                      ...styles.logItem,
                      backgroundColor:
                        idx % 2 === 1 ? 'rgba(255,255,255,0.055)' : 'rgba(255,255,255,0.02)',
                    }}
                  >
                    <span style={styles.logTime}>{item.timestamp}</span>
                    <span style={styles.badgeVolt}>{item.action_type}</span>
                    <span style={{ color: '#E4E4E7', fontSize: '11px' }}>{item.message}</span>
                  </div>
                ))}
                {recentAdminHistory.length === 0 && (
                  <p style={{ fontSize: '11px', color: '#71717A', margin: 0 }}>아직 실행된 어드민 제어 이력이 없습니다.</p>
                )}
              </div>
            )}
          </div>

          <div style={{ ...styles.card, position: 'relative', overflow: 'hidden' }}>
            <FrameSpinnerOverlay visible={historyLoading} label="클러스터 이벤트 조회 중..." />

            <div style={styles.cardHeader}>
              <span style={styles.cardTitle}>Kubernetes 최근 이벤트</span>
              <span style={styles.badgeMuted}>최근 5개</span>
            </div>
            {historyLoading ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                <SkeletonBlock height="26px" borderRadius="8px" />
                <SkeletonBlock height="26px" borderRadius="8px" />
              </div>
            ) : (
              <div style={styles.logList}>
                {recentClusterEvents.map((ev, idx) => (
                  <div
                    key={idx}
                    style={{
                      ...styles.logItem,
                      backgroundColor:
                        idx % 2 === 1 ? 'rgba(255,255,255,0.055)' : 'rgba(255,255,255,0.02)',
                    }}
                  >
                    <span style={styles.logTime}>{ev.timestamp}</span>
                    <span style={ev.status === 'Warning' ? styles.statusErr : styles.badgeMuted}>
                      {ev.action_type}
                    </span>
                    <span style={{ color: '#D4D4D8', fontSize: '11px' }}>
                      [{ev.target}] {ev.message}
                    </span>
                  </div>
                ))}
                {recentClusterEvents.length === 0 && (
                  <p style={{ fontSize: '11px', color: '#71717A', margin: 0 }}>최근 클러스터 이벤트가 없습니다.</p>
                )}
              </div>
            )}
          </div>
        </section>
      </main>

      {/* 리액트 내부 Pod Kill 확인 모달 */}
      {killConfirmPod && (
        <div style={styles.modalBackdrop} onClick={() => setKillConfirmPod(null)}>
          <div style={styles.confirmModalBox} onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '10px' }}>
              <AlertTriangle size={18} color="#FCA5A5" />
              <span style={styles.cardTitle}>Pod 강제 종료 확인</span>
            </div>
            <p style={{ margin: '0 0 14px 0', fontSize: '12px', color: '#D4D4D8', lineHeight: 1.5 }}>
              <strong style={{ ...getPodNameStyle(killConfirmPod), fontSize: '12px' }}>{killConfirmPod}</strong> Pod를 강제 종료하시겠습니까?
              <br />
              쿠버네티스 Self-Healing에 의해 새 Pod가 자동으로 재생성됩니다.
            </p>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
              <button
                type="button"
                onClick={() => setKillConfirmPod(null)}
                style={styles.ghostButton}
              >
                취소
              </button>
              <button
                type="button"
                onClick={handleConfirmKillPod}
                style={styles.dangerButtonSmall}
              >
                <Trash2 size={12} />
                <span>강제 종료 실행</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Pod 로그 뷰어 모달 */}
      {logModal && (
        <div style={styles.modalBackdrop} onClick={() => setLogModal(null)}>
          <div style={styles.modalBox} onClick={(e) => e.stopPropagation()}>
            <div style={styles.cardHeader}>
              <span style={styles.cardTitle}>Pod Logs: {logModal.podName}</span>
              <button type="button" onClick={() => setLogModal(null)} style={styles.ghostButton}>
                닫기
              </button>
            </div>
            <pre style={styles.logPre}>{logModal.logs}</pre>
          </div>
        </div>
      )}
    </div>
  );
};

// ==============================================================================
// 다크 & 네온 라임(#CCFF00) 컴팩트 인라인 스타일 정의 (외부 CSS 충돌 0%)
// ==============================================================================
const styles: Record<string, React.CSSProperties> = {
  page: {
    minHeight: '100vh',
    backgroundColor: '#09090B',
    color: '#F4F4F5',
    fontFamily: 'Pretendard, -apple-system, BlinkMacSystemFont, sans-serif',
  },
  frameOverlay: {
    position: 'absolute',
    inset: 0,
    zIndex: 15,
    backgroundColor: 'rgba(9, 9, 11, 0.64)',
    backdropFilter: 'blur(3px)',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    padding: '10px',
  },
  spinnerPill: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '8px',
    padding: '7px 13px',
    borderRadius: '9999px',
    backgroundColor: '#121318',
    border: '1px solid rgba(204, 255, 0, 0.45)',
    boxShadow: '0 8px 24px rgba(0, 0, 0, 0.55)',
  },
  neonSpinner: {
    width: '14px',
    height: '14px',
    borderRadius: '9999px',
    border: '2px solid rgba(204, 255, 0, 0.2)',
    borderTopColor: '#CCFF00',
    animation: 'rushpassSpin 0.75s linear infinite',
  },
  spinnerText: {
    fontSize: '11px',
    fontWeight: 700,
    color: '#F4F4F5',
    letterSpacing: '-0.01em',
  },
  skeletonBase: {
    background: 'linear-gradient(90deg, rgba(255,255,255,0.04) 25%, rgba(204,255,0,0.11) 50%, rgba(255,255,255,0.04) 75%)',
    backgroundSize: '200% 100%',
    animation: 'rushpassShimmer 1.4s ease-in-out infinite',
  },
  header: {
    position: 'sticky',
    top: 0,
    zIndex: 30,
    backgroundColor: 'rgba(9, 9, 11, 0.9)',
    backdropFilter: 'blur(12px)',
    borderBottom: '1px solid rgba(255,255,255,0.1)',
  },
  headerInner: {
    maxWidth: '1440px',
    margin: '0 auto',
    padding: '8px 18px',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: '8px',
    flexWrap: 'wrap',
  },
  pulseDot: {
    width: '8px',
    height: '8px',
    borderRadius: '9999px',
    backgroundColor: '#CCFF00',
  },
  brandTitle: {
    fontWeight: 900,
    fontStyle: 'italic',
    fontSize: '16px',
    letterSpacing: '-0.02em',
  },
  envBadge: {
    padding: '2px 6px',
    borderRadius: '5px',
    backgroundColor: 'rgba(204,255,0,0.12)',
    border: '1px solid rgba(204,255,0,0.3)',
    color: '#CCFF00',
    fontSize: '10px',
    fontWeight: 800,
  },
  container: {
    maxWidth: '1440px',
    margin: '0 auto',
    padding: '12px 18px',
    display: 'flex',
    flexDirection: 'column',
    gap: '10px',
  },
  topControlBar: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: '8px',
    padding: '8px 14px',
    borderRadius: '12px',
    backgroundColor: '#121318',
    border: '1px solid rgba(255,255,255,0.1)',
  },
  tabActive: {
    padding: '4px 10px',
    borderRadius: '6px',
    border: 'none',
    backgroundColor: '#CCFF00',
    color: '#09090B',
    fontWeight: 800,
    fontSize: '11px',
    cursor: 'pointer',
  },
  tabInactive: {
    padding: '4px 10px',
    borderRadius: '6px',
    border: '1px solid rgba(255,255,255,0.12)',
    backgroundColor: 'transparent',
    color: '#A1A1AA',
    fontWeight: 700,
    fontSize: '11px',
    cursor: 'pointer',
  },
  gridTwo: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(460px, 1fr))',
    gap: '10px',
  },
  card: {
    backgroundColor: '#121318',
    border: '1px solid rgba(255,255,255,0.1)',
    borderRadius: '14px',
    padding: '12px 14px',
  },
  cardHeader: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: '8px',
    gap: '6px',
  },
  topToggleHeader: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: '8px',
    paddingBottom: '8px',
    marginBottom: '8px',
    borderBottom: '1px solid rgba(255,255,255,0.08)',
  },
  switchTrack: {
    position: 'relative',
    width: '42px',
    height: '22px',
    borderRadius: '9999px',
    border: '1px solid rgba(255,255,255,0.22)',
    padding: 0,
    cursor: 'pointer',
    transition: 'background-color 0.2s ease, border-color 0.2s ease',
  },
  switchThumb: {
    display: 'block',
    width: '16px',
    height: '16px',
    borderRadius: '9999px',
    transition: 'transform 0.2s ease, background-color 0.2s ease',
  },
  splitControlGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))',
    gap: '8px',
  },
  subPanelActive: {
    display: 'flex',
    flexDirection: 'column',
    justifyContent: 'space-between',
    gap: '7px',
    padding: '10px',
    borderRadius: '10px',
    backgroundColor: 'rgba(204, 255, 0, 0.04)',
    border: '1px solid rgba(204, 255, 0, 0.35)',
    opacity: 1,
    transition: 'opacity 0.2s ease, border-color 0.2s ease',
  },
  subPanelDisabled: {
    display: 'flex',
    flexDirection: 'column',
    justifyContent: 'space-between',
    gap: '7px',
    padding: '10px',
    borderRadius: '10px',
    backgroundColor: 'rgba(255, 255, 255, 0.02)',
    border: '1px solid rgba(255, 255, 255, 0.07)',
    opacity: 0.42,
    transition: 'opacity 0.2s ease, border-color 0.2s ease',
  },
  subPanelHeader: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: '6px',
  },
  subPanelTitle: {
    fontSize: '12px',
    fontWeight: 800,
    color: '#F4F4F5',
  },
  subPanelDesc: {
    margin: 0,
    fontSize: '10px',
    lineHeight: 1.35,
    color: '#A1A1AA',
  },
  cardTitle: {
    fontSize: '13px',
    fontWeight: 800,
    color: '#FFFFFF',
  },
  emptyChart: {
    height: '104px',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    textAlign: 'center',
    fontSize: '11px',
    color: '#71717A',
    backgroundColor: 'rgba(255,255,255,0.02)',
    borderRadius: '8px',
    padding: '10px',
  },
  formGridMinMax: {
    display: 'grid',
    gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
    gap: '6px',
  },
  sliderBox: {
    display: 'flex',
    flexDirection: 'column',
    gap: '4px',
    padding: '6px 8px',
    borderRadius: '7px',
    backgroundColor: 'rgba(255,255,255,0.03)',
    border: '1px solid rgba(255,255,255,0.08)',
  },
  rangeInput: {
    width: '100%',
    height: '16px',
    margin: 0,
  },
  formGridTwo: {
    display: 'grid',
    gridTemplateColumns: 'repeat(2, 1fr)',
    gap: '6px',
  },
  label: {
    display: 'flex',
    flexDirection: 'column',
    gap: '3px',
    fontSize: '11px',
    color: '#A1A1AA',
    fontWeight: 600,
  },
  input: {
    width: '100%',
    boxSizing: 'border-box',
    height: '30px',
    borderRadius: '7px',
    border: '1px solid rgba(255,255,255,0.14)',
    backgroundColor: '#09090B',
    color: '#FFFFFF',
    padding: '0 8px',
    fontSize: '12px',
    outline: 'none',
  },
  unitInputWrap: {
    display: 'flex',
    alignItems: 'center',
    height: '30px',
    borderRadius: '7px',
    border: '1px solid rgba(255,255,255,0.14)',
    backgroundColor: '#09090B',
    overflow: 'hidden',
  },
  unitInput: {
    flex: 1,
    minWidth: 0,
    height: '100%',
    border: 'none',
    backgroundColor: 'transparent',
    color: '#FFFFFF',
    padding: '0 8px',
    fontSize: '12px',
    outline: 'none',
  },
  unitBadge: {
    padding: '0 8px',
    height: '100%',
    display: 'inline-flex',
    alignItems: 'center',
    backgroundColor: 'rgba(255,255,255,0.06)',
    borderLeft: '1px solid rgba(255,255,255,0.1)',
    color: '#CCFF00',
    fontSize: '11px',
    fontWeight: 800,
    fontFamily: 'monospace',
  },
  voltButton: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '5px',
    padding: '6px 10px',
    borderRadius: '8px',
    border: 'none',
    backgroundColor: '#CCFF00',
    color: '#09090B',
    fontWeight: 800,
    fontSize: '11px',
    cursor: 'pointer',
  },
  voltButtonFull: {
    width: '100%',
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: '5px',
    height: '32px',
    borderRadius: '8px',
    border: 'none',
    backgroundColor: '#CCFF00',
    color: '#09090B',
    fontWeight: 800,
    fontSize: '11px',
    cursor: 'pointer',
  },
  disabledButtonFull: {
    width: '100%',
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: '5px',
    height: '32px',
    borderRadius: '8px',
    border: '1px solid rgba(255,255,255,0.1)',
    backgroundColor: 'rgba(255,255,255,0.06)',
    color: '#71717A',
    fontWeight: 700,
    fontSize: '11px',
    cursor: 'not-allowed',
  },
  ghostButton: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '4px',
    padding: '4px 8px',
    borderRadius: '6px',
    border: '1px solid rgba(255,255,255,0.14)',
    backgroundColor: 'rgba(255,255,255,0.05)',
    color: '#E4E4E7',
    fontSize: '11px',
    fontWeight: 600,
    cursor: 'pointer',
  },
  ghostLink: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '4px',
    padding: '5px 9px',
    borderRadius: '8px',
    border: '1px solid rgba(255,255,255,0.14)',
    color: '#E4E4E7',
    textDecoration: 'none',
    fontSize: '11px',
    fontWeight: 700,
  },
  dangerButtonSmall: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '3px',
    padding: '4px 8px',
    borderRadius: '6px',
    border: '1px solid rgba(239,68,68,0.4)',
    backgroundColor: 'rgba(239,68,68,0.15)',
    color: '#FCA5A5',
    fontSize: '11px',
    fontWeight: 700,
    cursor: 'pointer',
  },
  statusOk: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '4px',
    padding: '2px 8px',
    borderRadius: '9999px',
    backgroundColor: 'rgba(16,185,129,0.15)',
    border: '1px solid rgba(16,185,129,0.35)',
    color: '#6EE7B7',
    fontSize: '10px',
    fontWeight: 700,
  },
  statusErr: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '4px',
    padding: '2px 8px',
    borderRadius: '9999px',
    backgroundColor: 'rgba(239,68,68,0.15)',
    border: '1px solid rgba(239,68,68,0.35)',
    color: '#FCA5A5',
    fontSize: '10px',
    fontWeight: 700,
  },
  badgeVolt: {
    padding: '2px 6px',
    borderRadius: '5px',
    backgroundColor: 'rgba(204,255,0,0.16)',
    color: '#CCFF00',
    fontSize: '10px',
    fontWeight: 700,
    whiteSpace: 'nowrap',
  },
  badgeMuted: {
    padding: '2px 6px',
    borderRadius: '5px',
    backgroundColor: 'rgba(255,255,255,0.08)',
    color: '#A1A1AA',
    fontSize: '10px',
    fontWeight: 600,
    whiteSpace: 'nowrap',
  },
  table: {
    width: '100%',
    borderCollapse: 'collapse',
    fontSize: '12px',
  },
  th: {
    textAlign: 'left',
    padding: '6px 8px',
    borderBottom: '1px solid rgba(255,255,255,0.1)',
    color: '#A1A1AA',
    fontSize: '11px',
    fontWeight: 700,
  },
  tr: {
    borderBottom: '1px solid rgba(255,255,255,0.06)',
  },
  td: {
    padding: '6px 8px',
    color: '#D4D4D8',
    whiteSpace: 'nowrap',
  },
  logList: {
    display: 'flex',
    flexDirection: 'column',
    gap: '5px',
  },
  logItem: {
    display: 'flex',
    alignItems: 'center',
    gap: '6px',
    padding: '5px 8px',
    borderRadius: '7px',
  },
  logTime: {
    fontFamily: 'monospace',
    fontSize: '10px',
    color: '#71717A',
  },
  toastOk: {
    display: 'flex',
    alignItems: 'center',
    gap: '6px',
    padding: '8px 12px',
    borderRadius: '10px',
    backgroundColor: 'rgba(16,185,129,0.15)',
    border: '1px solid rgba(16,185,129,0.4)',
    color: '#6EE7B7',
    fontSize: '12px',
    fontWeight: 600,
  },
  toastErr: {
    display: 'flex',
    alignItems: 'center',
    gap: '6px',
    padding: '8px 12px',
    borderRadius: '10px',
    backgroundColor: 'rgba(239,68,68,0.15)',
    border: '1px solid rgba(239,68,68,0.4)',
    color: '#FCA5A5',
    fontSize: '12px',
    fontWeight: 600,
  },
  modalBackdrop: {
    position: 'fixed',
    inset: 0,
    zIndex: 50,
    backgroundColor: 'rgba(0,0,0,0.8)',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    padding: '20px',
  },
  confirmModalBox: {
    width: '100%',
    maxWidth: '420px',
    backgroundColor: '#121318',
    border: '1px solid rgba(239,68,68,0.35)',
    borderRadius: '14px',
    padding: '16px',
  },
  modalBox: {
    width: '100%',
    maxWidth: '820px',
    backgroundColor: '#121318',
    border: '1px solid rgba(255,255,255,0.15)',
    borderRadius: '14px',
    padding: '16px',
  },
  logPre: {
    backgroundColor: '#09090B',
    color: '#E4E4E7',
    padding: '12px',
    borderRadius: '8px',
    fontSize: '11px',
    lineHeight: 1.45,
    maxHeight: '420px',
    overflow: 'auto',
    whiteSpace: 'pre-wrap',
    wordBreak: 'break-all',
  },
};