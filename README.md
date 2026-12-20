# Rush-Pass

작은 업장의 **선착순 쿠폰 이벤트를 대신 운영해 주는 플랫폼**입니다. 사람이 몰리면 서버를 늘리고, 끝나면 줄이고, 쿠폰은 정해진 수량만 발급합니다.

ASAC 컨테이너 인프라 구축 팀 프로젝트 · 4명 · 2026.12

[시연 영상](https://youtu.be/_2tub32x8BU) · [발표 자료(PDF)](docs/presentation/rush-pass-presentation.pdf)

| 확인한 것 | 결과 |
| --- | --- |
| 부하 테스트 (가상 사용자 최대 1,000명, 15초) | 요청 3,824건, 실패 0건, p95 1.8초 |
| 쿠폰 발급 | 남은 999장에서 정확히 멈춤, 나머지 2,825건은 마감 안내(409) |
| 운영 비용 | 1시간 약 $0.78, 이벤트 1회(약 5시간) 약 $4 |

## 구성도

![인프라 구성도](docs/images/architecture.png)

- **인프라:** Terraform으로 VPC, EKS(Auto Mode), RDS MySQL, ECR 생성. 상태 파일은 S3에 두고 잠금을 걸어 팀원이 함께 사용
- **배포:** GitHub Actions가 바뀐 앱만 빌드해 ECR에 올리고, ArgoCD가 매니페스트대로 EKS에 반영
- **앱:** 손님 화면(`web`), 관리자 대시보드(`admin-web`), 쿠폰 발급 API(`was`, FastAPI)
- **모니터링:** Prometheus 지표를 관리자 대시보드에서 확인

![관리자 대시보드](docs/images/admin-dashboard.png)

## 역할

| 담당 | 맡은 일 |
| --- | --- |
| **김진욱** | **기획, 발표 자료, 비용 분석** |
| 김진욱 · 팀원 A | 인프라, 네트워크, 쿠버네티스 매니페스트, CI/CD |
| 팀원 B · 팀원 C | 쿠폰 발급 API, 화면, 부하·확장 제어, 모니터링 |

## 가장 고민한 것: 손님 입구와 관리자 입구 나누기

처음에는 손님과 관리자가 같은 입구(ALB)를 써서, 손님 주소만 알면 관리 API로 Pod를 지울 수도 있는 상태였습니다. 하루 약 1달러를 더 들여 관리자용 ALB를 따로 두고 허용한 IP만 받도록 바꿨습니다.

비교한 선택지와 이유는 [관리자 ALB를 분리한 이유](docs/admin-alb-decision.md)에 정리했습니다.

## 쿠폰을 정해진 수량만 발급하는 방법

요청마다 아직 발급되지 않은 코드를 하나씩 잠급니다. 다른 요청이 잠근 코드는 기다리지 않고 건너뛰므로, 같은 코드가 두 번 나가지 않습니다.

```sql
SELECT coupon_code FROM event_coupons
WHERE status = 'UNISSUED'
LIMIT 1 FOR UPDATE SKIP LOCKED;
```

## 폴더 구조

```
rush-pass/
├─ ci/                  # 원래 CI 저장소
│  ├─ apps/             # web, admin-web, was
│  ├─ bootstrap/        # 상태 파일용 S3
│  ├─ infra/            # Terraform
│  ├─ scripts/
│  └─ load-test.js      # k6 부하 테스트
├─ cd/                  # 원래 CD 저장소
│  ├─ argocd/
│  ├─ k8s/              # Kustomize 매니페스트
│  ├─ monitoring/
│  └─ scripts/
└─ docs/                # 구성도 원본, 트러블슈팅, 발표 자료
```

막혔던 것과 해결한 방법은 [트러블슈팅](docs/troubleshooting.md)에 정리했습니다.

## 한계와 다음에 할 것

| 지금 | 다음 |
| --- | --- |
| 한 사람이 여러 장 받을 수 있음 | 발급 기록에 사용자 ID를 넣고 중복 제한 |
| NAT와 RDS가 가용 영역 한 곳에만 있음 | RDS Multi-AZ, NAT 2개 |
| Pod가 사라지면 로그도 사라짐 | 로그를 Pod 밖에 따로 저장 |
| 대시보드에서 바꾼 HPA 설정을 ArgoCD `selfHeal`이 되돌려, 시연 때는 클러스터에서 끄고 진행 | HPA를 자동 되돌리기 대상에서 제외 |
| MySQL 8.0 연장 지원 요금이 운영비의 약 30% | 지원 중인 버전으로 올리기 |

## 참고

- 팀 저장소 두 개(CI, CD)를 공개용으로 합친 것입니다. 원래는 따로 있던 저장소라 이 상태로 CI/CD가 바로 돌지는 않습니다.
- 계정 번호, 인증서, IP, 계정 이름은 `<AWS_ACCOUNT_ID>` 같은 이름표나 예시 값으로 바꿨습니다. 실행하려면 `ci/infra/terraform.tfvars.example`을 복사해 값을 채워야 합니다.
- 인프라는 ASAC 강의에서 쓴 EKS 구조를 바탕으로 했고, 지금은 모두 삭제했습니다.
