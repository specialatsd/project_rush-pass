# ───────────────────────────
# EKS Cluster Role 생성
# Auto Mode에서 컴퓨팅, 네트워킹, LB, 스토리지 처리등등 관리하는 권한 부여
# 해당 권한을 가진 Role을 리소스에 부여 함으로써 서비가 사용에 불편함이 없이 이용하도록 작성
# ───────────────────────────

# EKS Cluster
# 1. aws_iam_policy_document 정책 조회(data)
data "aws_iam_policy_document" "eks_cluster" {
  statement {
    effect = "Allow" # 허가
    actions = [
      # EKS 서비스가 해당 Role을 인수하여 이 Role 부여된 권한을 사용하도록 허용
      "sts:AssumeRole",
      # Role 인수시 생성되는 세션(임시)에 태그를 추가할수 있도록 허용
      # 권한 제어, 요청 주체 식별, 감사 추적용도
      "sts:TagSession"
    ]
    # EKS 서비스에서만 해당 역활을 사용하도록 허가
    principals {
      type        = "Service"
      identifiers = ["eks.amazonaws.com"]
    }
  }
}
# 2. aws_iam_role 역활 생성(resource)
resource "aws_iam_role" "eks_cluster" {
  # role 이름(고유)
  name = "${local.cluster_name}-cluster-role"
  # 조회후 반영
  assume_role_policy = data.aws_iam_policy_document.eks_cluster.json
}
# 3. aws_iam_role_policy_attachment 추가정책 role 연결(resource)
# 
resource "aws_iam_role_policy_attachment" "eks_cluster" {
  for_each = local.eks_cluster_policies
  role     = aws_iam_role.eks_cluster.name
  # 5번 반복하여 policy 세팅
  policy_arn = each.value
}

# EKS Auto Mode
# 자동으로 생성되는 ec2(node 포지션)가 EKS 참여, ECR Pull할대 문제 없도록 권한 부여
# 1. aws_iam_policy_document 정책 조회(data)
data "aws_iam_policy_document" "eks_auto_mode" {
  statement {
    effect = "Allow" # 허가
    actions = [
      "sts:AssumeRole",
      #"sts:TagSession"
    ]
    principals {
      type        = "Service"
      identifiers = ["ec2.amazonaws.com"]
    }
  }
}
# 2. aws_iam_role 역활 생성(resource)
resource "aws_iam_role" "eks_auto_mode" {
  # role 이름(고유)
  name = "${local.cluster_name}-auto-mode-role"
  # 조회후 반영
  assume_role_policy = data.aws_iam_policy_document.eks_auto_mode.json
}
# 3. aws_iam_role_policy_attachment 추가정책 role 연결(resource)
resource "aws_iam_role_policy_attachment" "eks_auto_mode" {
  for_each = local.eks_auto_mode_policies
  role     = aws_iam_role.eks_auto_mode.name
  # 2번 반복하여 policy 세팅
  policy_arn = each.value
}