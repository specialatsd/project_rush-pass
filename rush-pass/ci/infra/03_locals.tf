# ───────────────────────────
# 반복, 상수값들, 조합 문자열등 구성
# ───────────────────────────
locals {
  # 쿠버네티스 > 데이터 플레인 > 클러스터명
  cluster_name = "${var.project_name}-${var.environment}-ct"
  # 멀티 AZ (가용영역)
  az_keys = ["a", "c"]
  # 퍼블릭 subnet의 az와 cidr 블럭 구성 (반복)
  public_subnets = {
    for index, key in local.az_keys : key => {
      az   = var.availability_zones[index]
      cidr = var.public_subnet_cidrs[index]
    }
  }
  # 출력값
  #   public_subnets={
  #     a = {
  #         as   = "ap-southeast-1a"
  #         cidr = "10.0.1.0/24"
  #     } 
  #     ...
  #   }
  # app 서브넷 
  app_subnets = {
    for index, key in local.az_keys : key => {
      az   = var.availability_zones[index]
      cidr = var.app_subnet_cidrs[index]
    }
  }
  # db 서브넷 
  db_subnets = {
    for index, key in local.az_keys : key => {
      az   = var.availability_zones[index]
      cidr = var.db_subnet_cidrs[index]
    }
  }
  # 공용 태그
  common_tags = {
    Project     = var.project_name
    Environment = var.environment
    ManageBy    = "Terraform"
  }
}

# EKS Cluser 관련 추가 정책등
locals {
  eks_cluster_policies = {
    cluster        = "arn:aws:iam::aws:policy/AmazonEKSClusterPolicy"
    compute        = "arn:aws:iam::aws:policy/AmazonEKSComputePolicy"
    block_storage  = "arn:aws:iam::aws:policy/AmazonEKSBlockStoragePolicyV2"
    load_balancing = "arn:aws:iam::aws:policy/AmazonEKSLoadBalancingPolicy"
    networking     = "arn:aws:iam::aws:policy/AmazonEKSNetworkingPolicy"
  }
}

# 워커노드(ec2)관련, ECR Pull 관련 추가 정책등
locals {
  eks_auto_mode_policies = {
    worker = "arn:aws:iam::aws:policy/AmazonEKSWorkerNodeMinimalPolicy"
    ecr    = "arn:aws:iam::aws:policy/AmazonEC2ContainerRegistryPullOnly"
  }
}

# ECR 저장소 하나로 묶음 -> 반복
locals {
  ecr_repositories = {
    web       = aws_ecr_repository.web.name
    was       = aws_ecr_repository.was.name
    admin_web = aws_ecr_repository.admin_web.name
  }
}