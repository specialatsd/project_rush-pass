import http from 'k6/http';
import { check, sleep } from 'k6';
import { Counter } from 'k6/metrics';

// 손님(Public) AWS ALB 엔드포인트
const DEFAULT_PUBLIC_URL = "https://rush-pass.example.com"
const BASE_URL = (__ENV.BASE_URL || DEFAULT_PUBLIC_URL).replace(/\/$/, '');

// 최대 동시 접속 가상 유저 수
const MAX_VUS = Number(__ENV.VUS || 1000);

// 시연 결과 확인용 커스텀 카운터 (발급 성공 vs 재고 소진)
const issuedOkCounter = new Counter('coupon_issued_200');
const soldOutCounter = new Counter('coupon_sold_out_409');

// 재고 소진(409)도 백엔드가 정상 처리한 응답으로 집계
http.setResponseCallback(http.expectedStatuses(200, 409));

export const options = {
  noConnectionReuse: true, // ALB가 새로 뜬 WAS Pod로도 고르게 트래픽을 분산하도록 설정
  stages: [
    { duration: '5s', target: MAX_VUS },   // 2단계(3~8초): 5초 만에 1,500명까지 수직 폭등
    { duration: '10s', target: MAX_VUS },  // 3단계(8~22초): 1,500명 집중 스파이크 유지
  ],
  thresholds: {
    http_req_failed: ['rate<0.05'], // 타임아웃 및 5xx 에러 5% 미만 목표
  },
};

export default function () {
  // 오직 쿠폰 발급 엔드포인트만 호출
  const issueRes = http.post(`${BASE_URL}/api/coupons/issue`, null, {
    headers: { 'Content-Type': 'application/json' },
    timeout: '55s',
  });

  if (issueRes.status === 200) {
    issuedOkCounter.add(1);
  } else if (issueRes.status === 409) {
    soldOutCounter.add(1);
  }

  check(issueRes, {
    '쿠폰 발급 성공(200) 또는 재고 소진(409)': (r) =>
      r.status === 200 || r.status === 409,
  });

  // 25초 안에 CPU 부하를 확 꽂기 위해 대기 간격 0.5초 유지
  sleep(0.5);
}