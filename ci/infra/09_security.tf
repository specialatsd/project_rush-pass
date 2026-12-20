# ───────────────────────────
# RDS 보안그룹
# ───────────────────────────
resource "aws_security_group" "rds" {
  vpc_id = aws_vpc.main.id
  name   = "${local.cluster_name}-rds-sg"
  tags = {
    Name = "${local.cluster_name}-rds-sg"
  }
  description = "only eks cluster access"
  ingress {
    protocol  = "tcp"
    from_port = 3306
    to_port   = 3306
    # was 보안그룹 지정 -> 접근성 제한
    # EKS에서 자동으로 생성한 보안그룹 지정
    security_groups = [aws_eks_cluster.main.vpc_config[0].cluster_security_group_id]
  }
  egress {
    protocol    = "-1"
    from_port   = 0
    to_port     = 0
    cidr_blocks = ["0.0.0.0/0"]
  }
}