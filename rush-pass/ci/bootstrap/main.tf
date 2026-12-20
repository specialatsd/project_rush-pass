terraform {
  required_version = ">= 1.10"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
  }
}

provider "aws" {
  region = "ap-southeast-1"
}

# 상태 파일 저장용 버킷 (이름은 전 세계에서 유일해야 해서 계정 번호를 붙임)
resource "aws_s3_bucket" "tfstate" {
  bucket = "rush-pass-tfstate-<AWS_ACCOUNT_ID>"

  # 실수로 destroy해도 지워지지 않게 막기
  lifecycle {
    prevent_destroy = true
  }
}

# 버전 관리: 상태 파일이 덮어써져도 예전 버전으로 되돌릴 수 있게
resource "aws_s3_bucket_versioning" "tfstate" {
  bucket = aws_s3_bucket.tfstate.id
  versioning_configuration {
    status = "Enabled"
  }
}

# 암호화: 상태 파일에는 DB 주소 같은 민감한 값이 들어가서
resource "aws_s3_bucket_server_side_encryption_configuration" "tfstate" {
  bucket = aws_s3_bucket.tfstate.id
  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256"
    }
  }
}

# 외부 공개 차단
resource "aws_s3_bucket_public_access_block" "tfstate" {
  bucket                  = aws_s3_bucket.tfstate.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

