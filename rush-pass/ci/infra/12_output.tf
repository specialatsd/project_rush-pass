# ───────────────────────────
# EKS 정보
# ───────────────────────────
output "aws_region" {
  value = var.aws_region
}
output "cluster_name" {
  value = aws_eks_cluster.main.name
}
output "cluster_endpoint" {
  value = aws_eks_cluster.main.endpoint
}
output "kubeconfig_command" {
  value = "aws eks update-kubeconfig --region ${var.aws_region} --name ${aws_eks_cluster.main.name}"
}
# ───────────────────────────
# ECR 정보
# ───────────────────────────
output "web_ecr_repository_url" {
  value = aws_ecr_repository.web.repository_url
}
output "was_ecr_repository_url" {
  value = aws_ecr_repository.was.repository_url
}
output "admin_web_ecr_repository_url" {
  value = aws_ecr_repository.admin_web.repository_url
}
# GitHub Actions 변수(ECR_WEB_REPOSITORY, ECR_WAS_REPOSITORY, ECR_ADMIN_WEB_REPOSITORY)용 저장소 이름
output "web_ecr_repository_name" {
  value = aws_ecr_repository.web.name
}
output "was_ecr_repository_name" {
  value = aws_ecr_repository.was.name
}
output "admin_web_ecr_repository_name" {
  value = aws_ecr_repository.admin_web.name
}
# ───────────────────────────
# RDS 정보
# ───────────────────────────
output "rds_endpoint" {
  value = aws_db_instance.mysql.address
}
output "rds_port" {
  value = aws_db_instance.mysql.port
}
output "rds_db_name" {
  value = var.db_name
}
# 비번-> 시크릿 관리자의 arn 정보 출력
output "rds_master_secret_arn" {
  value = aws_db_instance.mysql.master_user_secret[0].secret_arn
  # 민간 정보이므로 -> 숨김
  sensitive = true # 마스킹 기능
  # terraform output -raw rds_master_secret_arn
}