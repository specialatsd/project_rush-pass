# ───────────────────────────
# EKS 클러스터 관련, 쿠버네티스의 컨트롤 플레인의 로그를 CloudWatch에 저장, 단 7일만 저장
# 로그 저장/관리/조회 => 모니터링, 분석 => 조치 
# ───────────────────────────

resource "aws_cloudwatch_log_group" "eks" {
  name              = "/aws/eks/${local.cluster_name}/cluster"
  retention_in_days = 7 # 7일간만 보관
  tags = {
    Name = "${local.cluster_name}-cluster-log"
  }
}