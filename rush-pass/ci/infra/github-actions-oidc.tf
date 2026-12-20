# ───────────────────────────
# OIDC 관련 -> 보안 관리 이슈 x
# 토큰 발행(발급 기관->신뢰 (발급 기관에 대한 설정))
# ───────────────────────────

# 조회, 어떤 사용자가 사용중/실행중 조회
data "aws_caller_identity" "current" {}
# AWS 영역 구분값 조회
data "aws_partition" "current" {}

# 출력
output "aws_caller_identity" {
  # 82....35 : 루트 계정의 ID
  value = data.aws_caller_identity.current.account_id
}
output "aws_partition" {
  # "aws"
  value = data.aws_partition.current.partition
}

# 위의값 기준으로 OIDC 발급하는 공급자의 arn 생성
locals {
  github_actions_oidc_provider_arn = "arn:${data.aws_partition.current.partition}:iam::${data.aws_caller_identity.current.account_id}:oidc-provider/token.actions.githubusercontent.com"

  # IAM Role에서 사용가능한 repo 주소(github)/브런치를 지정 (소유자, 저장소, 브런치)
  # 해당 정보가 일치할때 처리되도록 설정
  github_actions_ci_subject = "repo:${var.github_owner}@${var.github_owner_id}/${var.github_ci_repository}@${var.github_ci_repository_id}:ref:refs/heads/${var.github_ci_branch}"
}

output "github_actions_oidc_provider_arn" {
  # "aws"
  value = local.github_actions_oidc_provider_arn
}
output "github_actions_ci_subject" {
  # "aws"
  value = local.github_actions_ci_subject
}

# ───────────────────────────
# OIDC Provider 생성 -> ... -> IAM Role 연결 -> Github Actions에 대한 권한 부여
# ───────────────────────────
resource "aws_iam_openid_connect_provider" "github_actions" {
  # 세팅값에 의해서 설정여부 동적 구성하게 -> 1회 발급후는 비발급되게 처리
  # 변수 = 조건 ? (참일때값) : (거짓일때값)
  # 파이썬 = 변수 = (참일때값) if 조건 else (거짓일때값) 
  count          = var.enable_github_actions_ci && var.create_github_oidc_provider ? 1 : 0
  url            = "https://token.actions.githubusercontent.com" # 발급처 주소
  client_id_list = ["sts.amazonaws.com"]
  tags = {
    Name = "${local.cluster_name}-github-actions-oidc"
  }
}
# Role 구성을 위한 권한, 추가사항들을 조회
data "aws_iam_policy_document" "github_actions_ci_assume" {
  # 가용할때 세팅
  count = var.enable_github_actions_ci ? 1 : 0

  statement {
    # 정책 구분 이름
    sid = "GitHubActionsAssumeRole"
    # 허가
    effect = "Allow"
    # IAM Role의 임시 자격 증명 발급 서비스명 
    actions = ["sts:AssumeRoleWithWebIdentity"]
    # 발급 기관은 AWS가 아니라 외부 기관이다 -> 신뢰 
    principals {
      type        = "Federated"
      identifiers = [local.github_actions_oidc_provider_arn]
    }
    # 조건 : 다른 서비스용 토큰 발급 거부 
    condition {
      test     = "StringEquals"
      variable = "token.actions.githubusercontent.com:aud"
      values   = ["sts.amazonaws.com"]
    }
    # 조건 : 다른 저장소, 다른 브런치에게는 role 이용 x 
    condition {
      test     = "StringEquals"
      variable = "token.actions.githubusercontent.com:sub"
      values   = [local.github_actions_ci_subject]
    }
  }
}

# ───────────────────────────
# Role 구성 (토큰 발생, ecr 접속, ecr 푸시, .. 추가 기능 존재함)
# ───────────────────────────
resource "aws_iam_role" "github_actions_ci" {
  # 매번 생성=> 변수값으로 컨트롤
  count = var.enable_github_actions_ci ? 1 : 0
  # 고유한 이름 
  name = "${local.cluster_name}-github-actions-ci-role"
  # 정책 연결(외부 기관 임시 인증 발급, 특정 저장소/브런치에 github_action 업무만 가능)
  assume_role_policy = data.aws_iam_policy_document.github_actions_ci_assume[0].json
  # 발급한 토큰의 유효시간
  max_session_duration = 3600 # 1시간(설정)
  depends_on           = [aws_iam_openid_connect_provider.github_actions]
}

data "aws_iam_policy_document" "github_actions_ci" {
  count = var.enable_github_actions_ci ? 1 : 0

  statement {
    # ECR 로그인 권한
    sid    = "ECRLogin"
    effect = "Allow"
    # ecr중 로그인에 필요한 토큰을 획득
    actions = ["ecr:GetAuthorizationToken"]
    # 관련 모든 권한 제한 x
    resources = ["*"]
  }

  statement {
    # ECR에 이미지 푸시 권한 
    sid    = "PushApplicationImages"
    effect = "Allow"

    actions = [
      "ecr:BatchCheckLayerAvailability", # 동일 이미지 있는지 체크
      "ecr:BatchGetImage",               # 기존 이미지 조회
      "ecr:CompleteLayerUpload",         # 이미지 업로드 완료
      "ecr:DescribeImages",              # 등록된 이미지 태그 조회
      "ecr:GetDownloadUrlForLayer",      # 이미지 다운로드 주소 조회
      "ecr:InitiateLayerUpload",         # 이미지 업로드 시작
      "ecr:PutImage",                    # 이미지의 매니페이스, 태그 등록 
      "ecr:UploadLayerPart"              # 이미지를 쪼개서 부분단위로 업로드
    ]

    # 특정 리소스만 부여. 위의 권한을 부여받는 이미지는 web, was, admin-web용으로만 제한
    # 해당 저장소만 ok 
    resources = [
      aws_ecr_repository.web.arn,
      aws_ecr_repository.was.arn,
      aws_ecr_repository.admin_web.arn
    ]
  }
}

resource "aws_iam_role_policy" "github_actions_ci" {
  count = var.enable_github_actions_ci ? 1 : 0
  # 고유한 이름 
  name = "${local.cluster_name}-ecr-push-policy"
  # role 연결 
  role = aws_iam_role.github_actions_ci[0].id
  # 정책 연결 
  policy = data.aws_iam_policy_document.github_actions_ci[0].json

}

# GitHub Actions 변수(AWS_ROLE_ARN)용 CI Role ARN
# enable_github_actions_ci = false 이면 null -> output 미생성
output "github_actions_ci_role_arn" {
  value = one(aws_iam_role.github_actions_ci[*].arn)
}