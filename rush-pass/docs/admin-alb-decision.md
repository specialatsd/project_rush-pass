# 관리자 ALB를 분리한 이유

## 문제

손님이 들어오는 nginx가 `/api/`로 시작하는 요청을 전부 API 서버(`was`)로 넘기고 있었습니다. 그래서 손님 주소만 알면 관리 화면을 열 수 있었고, 관리 API를 직접 불러 Pod를 지울 수도 있는 상태였습니다.

## 비교한 방법

| 항목 | ALB 1개 공유 | ALB 2개로 분리 (선택) |
| --- | --- | --- |
| IP 제한 위치 | ALB 규칙의 경로 + 출발지 IP 조건 | 관리자 ALB 자체 (`inboundCIDRs`) |
| 안전하려면 | 규칙 순서, IP 조건, nginx 차단이 모두 맞아야 함 | 관리자 ALB의 IP 목록을 맞게 넣기 |
| EKS Auto Mode에서 동작 | IP 조건이 적용되는지 확인되지 않음 | AWS 문서에 나온 방식 |
| 추가 비용 | 없음 | 하루 약 $1 |

## 결정

ALB를 2개로 나눴습니다. 공유 방식은 IP 조건이 무시되더라도 오류가 나지 않아, 관리 화면이 열려 있어도 모르고 지나갈 수 있다는 점이 가장 걸렸습니다.

| 입구 | 들어올 수 있는 사람 | 관련 파일 |
| --- | --- | --- |
| 손님용 | 누구나. 관리 API 경로(`scaling`, `pods`, `metrics`, `system`)는 403 | `cd/k8s/base/ingress.yaml`, `ci/apps/web/nginx.conf` |
| 관리자용 | 허용한 IP만 | `cd/k8s/base/admin-ingress*.yaml`, `ci/apps/admin-web/nginx.conf` |

## 나누고 나서

인프라를 내릴 때 관리자용 ALB가 남았습니다. 입구는 둘로 늘렸는데 삭제 스크립트는 하나일 때 그대로였기 때문입니다. 그래서 삭제 스크립트(`ci/scripts/ops/linux/destroy.sh`)가 손님용과 관리자용 ALB를 모두 지운 뒤 `terraform destroy`를 실행하도록 고쳤습니다.
