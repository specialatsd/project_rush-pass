# ───────────────────────────
# 공통 환경 변수
# ───────────────────────────
variable "aws_region" {
  default     = "ap-southeast-1"
  description = "AWS내 구성된 인프라의 리전(싱가포르)"
  type        = string
}
variable "environment" {
  default     = "dev"
  description = "구동환경. 단 workspace로 state 대체 가능"
  type        = string
}
variable "project_name" {
  default     = "rush-pass-eks-auto"
  description = "리소스에 적용한 프로젝트명"
  type        = string
}

# ───────────────────────────
# vpc, 서브넷(2개), AZ, CIDR 배치
# ───────────────────────────
variable "vpc_cidr" {
  default     = "10.0.0.0/16"
  description = "VPC의 CIDR 블럭 값, 앞 2자리 고정"
  type        = string
}
variable "availability_zones" {
  default     = ["ap-southeast-1a", "ap-southeast-1c"]
  description = "Multi AZ 구성에 사용할 가용 영역 2개"
  type        = list(string)
}
variable "public_subnet_cidrs" {
  default     = ["10.0.1.0/24", "10.0.2.0/24"]
  description = "public subnet CIDR 목록"
  type        = list(string)
}
variable "app_subnet_cidrs" {
  default     = ["10.0.11.0/24", "10.0.12.0/24"]
  description = "pod용 private subnet CIDR 목록"
  type        = list(string)
}
variable "db_subnet_cidrs" {
  default     = ["10.0.21.0/24", "10.0.22.0/24"]
  description = "rds 전용 private subnet CIDR 목록"
  type        = list(string)
}

# ───────────────────────────
# EKS
# ───────────────────────────
variable "kubernetes_version" {
  default     = "1.35"
  description = "최신버전 2단계 하위 사용->최신까지 변경"
  type        = string
}
variable "cluster_endpoint_public_access_cidrs" {
  default     = ["0.0.0.0/0"]
  description = "EKS public api 접근할수 있는 CIDR 범위"
  type        = list(string)
}
variable "additional_admin_role_arn" {
  default     = []
  description = "EKS에 추가 관리자 IAN ROLE ARN 목록"
  type        = set(string)
}


# ───────────────────────────
# rds
# ───────────────────────────
variable "db_instance_class" {
  default     = "db.t3.micro"
  description = "DB 인스턴스 클레스값"
  type        = string
}
variable "db_name" {
  default     = "appdb"
  description = "초기 생성될 데이터베이스 이름"
  type        = string
}
variable "db_username" {
  default     = "root"
  description = "RDS 관리자명"
  type        = string
}


# ───────────────────────────
# OIDC
# ───────────────────────────
variable "github_owner_id" {
  description = "Github Repo Owner Number ID"
  type        = string
}
variable "github_ci_repository_id" {
  description = "Github Repo Number ID"
  type        = string
}
variable "github_owner" {
  description = "깃 소유주"
  type        = string
}
variable "github_ci_repository" {
  description = "저장소명"
  type        = string
}
variable "github_ci_branch" {
  description = "대상 브런치"
  type        = string
}
variable "create_github_oidc_provider" {
  description = "AWS 계정에서 GitHub OIDC provider를 생성할지 여부. 이미 있으면 false 셋팅"
  type        = bool
  default     = false
}
variable "enable_github_actions_ci" {
  description = "Github Actions OIDC, ECR Push Role 생성 사용 여부"
  type        = bool
  default     = true
}