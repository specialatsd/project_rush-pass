terraform {
  required_version = ">=1.10"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~>6.0"
    }
  }

  # 상태 파일을 S3에 저장
  backend "s3" {
    bucket       = "rush-pass-tfstate-<AWS_ACCOUNT_ID>"
    key          = "infra/terraform.tfstate" # 버킷 안의 파일 경로
    region       = "ap-southeast-1"
    encrypt      = true
    use_lockfile = true # 동시에 apply 못 하게 잠금
  }
}