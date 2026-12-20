# ───────────────────────────
# WEB ECR 저장소
# ───────────────────────────
resource "aws_ecr_repository" "web" {
  # 저장소의 이름
  name = "${local.cluster_name}/web"
  # 이미지 태그
  # 운영시에는 버전별로 관리가 중요 => IMMUTABLE
  image_tag_mutability = "MUTABLE" # 같은 태그를 push 할수 있다(1.0이 있는데 또 1.0 push 가능)
  # 테라폼 명령으로 destory 진행시 이미지도 같이 삭제할것인가?
  force_delete = true # 운영시에는 달라질 수 있음
  # 이미지 푸시할때 익히 알려진 취약점들 자동 검사 처리 할것인가?
  image_scanning_configuration {
    scan_on_push = true
  }
  tags = {
    Name = "${local.cluster_name}-ecr-web-repo"
  }
}

# ───────────────────────────
# WAS ECR 저장소
# ───────────────────────────
resource "aws_ecr_repository" "was" {
  name                 = "${local.cluster_name}/was"
  image_tag_mutability = "MUTABLE"
  force_delete         = true
  image_scanning_configuration {
    scan_on_push = true
  }
  tags = {
    Name = "${local.cluster_name}-ecr-was-repo"
  }
}

# ───────────────────────────
# ADMIN-WEB ECR 저장소 (관리 화면 이미지, 손님용 web과 분리)
# ───────────────────────────
resource "aws_ecr_repository" "admin_web" {
  name                 = "${local.cluster_name}/admin-web"
  image_tag_mutability = "MUTABLE"
  force_delete         = true
  image_scanning_configuration {
    scan_on_push = true
  }
  tags = {
    Name = "${local.cluster_name}-ecr-admin-web-repo"
  }
}

# ───────────────────────────
# ECR 저장에 관련된 생애주기 정책 -> 저장소에 정책 부여
# ───────────────────────────
resource "aws_ecr_lifecycle_policy" "main" {
  # 3개 저장소 반복 (web, was, admin-web)
  for_each = local.ecr_repositories

  # 정책에 영향을 받을 저장소 지정
  repository = each.value
  # 정책 구성 => HCL 작성 => json 변환 처리
  policy = jsonencode({
    rules = [
      {
        # lifecycle 규칙 실행 우선순위
        rulePriority = 1
        # 설명
        description = "최신 이미지 n개만 유지"
        # 선택
        selection = {
          # 태그 존재여부 상관없다. 모든 이미지 대상
          tagStatus = "any"
          # 기준
          countNumber = 30
          # 저장된 이미지 개수가 기준을 초과하면 오래된 이미지를 제외->최신순
          countType = "imageCountMoreThan"
        }
        # 액선
        action = {
          # 오래된 이미지 만료시켜서 삭제
          type = "expire"
        }
      }
    ]
  })
}