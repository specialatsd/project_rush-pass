# ───────────────────────────
# EKS Auto Mode 클러스터 생성 선언
# ───────────────────────────

resource "aws_eks_cluster" "main" {
  # 구성옵션 (자동 관리 옵션 세팅, 직접 세팅 x)
  bootstrap_self_managed_addons = false

  # eks 클러스터 이름
  name = local.cluster_name

  # 버전 (kubectl 1.37, Kubernetes 버전 1.37)
  # 하위버전 기재-> 이슈 -> 1.37
  version = var.kubernetes_version

  # 클러스터 iam role
  role_arn = aws_iam_role.eks_cluster.arn

  # EKS 접근 권한 관리 방식
  access_config {
    # kubectl => rest API => 전송
    authentication_mode = "API"
    # 테라폼으로 클러스터를 생성한 IAM 사용자/[v]Role에 최초 클러스터 관리자 권한 부여
    bootstrap_cluster_creator_admin_permissions = true
  }

  # EKS Auto Mode compute 설정
  compute_config {
    # 오토 모드에서  ec2(노드)를 자동 관리 하는 기능
    enabled = true
    # 노드 구성 => 노드 풀에서 가져와서 구성하겠다
    node_pools = [
      "general-purpose", # [v] web, was등 pod를 실행하는 용도의 node
      "system"           # 중요한 시스템 pod용
    ]
    # 오토 모드가 노드 풀의 타입에 맞춰서 용도에 맞는 node를 생성하는 -> 역활
    node_role_arn = aws_iam_role.eks_auto_mode.arn
  }
  # 쿠버네티스 네트워크 설정
  kubernetes_network_config {
    # 쿠버네티스 클러스터 내부용 사용하는 가상 IP 대역 => VPC, pod, node 사용하는 CIDR과 겹치된 x
    # 범위를 다르게 구성 => 충돌 x
    service_ipv4_cidr = "172.20.0.0/16"
    # 로드벨런스 서비스 활용
    elastic_load_balancing {
      enabled = true
    }
  }
  # 쿠버네티스 영구 스토리지 설정
  storage_config {
    # 볼륨 생성 -> pod 연결 <= 오토 모드에서 블록 스토리 관리 기능 활성화
    block_storage {
      enabled = true
    }
  }
  # EKS가 사용하는 vpc, api 엔드포인트 설정
  vpc_config {
    subnet_ids = values(aws_subnet.app)[*].id
    # VPC 내부에서 private eks api 엔드포인트 접속 허용
    endpoint_private_access = true
    # 로컬 PC에서 public eks api를 이용하여 엔드포인트 접속 허용 => OK
    endpoint_public_access = true # CLI를 이용하여 접근
    # kubectl을 통해 API 호출될때 어떤 cidr 영역에서 허가 할 것인가?
    # 컨셉상 모든 대역 오픈, 실제는 개발자 pc, 사내에서만 접근 가능하도록 제한 할수 있음
    public_access_cidrs = var.cluster_endpoint_public_access_cidrs
  }
  # 컨트롤 플레인 로그 
  enabled_cluster_log_types = [
    "api",               # API 요청
    "audit",             # 누가 어떤 작업을 수행했는가 기록
    "authenticator",     # AWS IAM 인증 처리        
    "controllerManager", # Deployment, ReplicaSet 제어 > pod 수치/증감
    "scheduler"          # Pod가 어떤 node에 배치되는가 기록
  ]
  # 태그
  tags = {
    Name = local.cluster_name
  }
  # 의존성
  depends_on = [
    aws_iam_role_policy_attachment.eks_cluster,   # 권한 -> role 완성
    aws_iam_role_policy_attachment.eks_auto_mode, # 권한 -> role 완성
    aws_route_table_association.app,              # pod 베포된 네트워크 구성완료
    aws_cloudwatch_log_group.eks                  # 컨트롤 플레인 로그기록할 세팅 완료
  ]
}

# ───────────────────────────
# metrics-server addon 구성 (CPU 사용량등 체크 => pod 증감할때 판단 지표)
# ───────────────────────────
# Node, Pod등의 CPU, 메모리, 사용량 수집 -> 모니터링 -> pod 확장/감소 -> 필요시 Node 증감 관여 판단 근거
# 향후 모니터링 기능 관제 -> 프로메테우스/그라파나등 활용 확인
resource "aws_eks_addon" "metrics_server" {
  cluster_name                = aws_eks_cluster.main.name
  addon_name                  = "metrics-server"
  resolve_conflicts_on_create = "OVERWRITE"
  resolve_conflicts_on_update = "OVERWRITE"
  tags = {
    Name = "${local.cluster_name}-metrics-server"
  }
}

# ───────────────────────────
# 추가 관리자 관리, 추가등 처리
# ───────────────────────────