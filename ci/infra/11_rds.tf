# ───────────────────────────
# 멀티 AZ 기반 RDS 구성
# ───────────────────────────
# db 전용 서브넷 그룹
resource "aws_db_subnet_group" "mysql" {
  name = "${lower(local.cluster_name)}-db-subnet-group"
  # 동일 결과값
  #subnet_ids = [for subnet in aws_subnet.db : subnet.id]
  subnet_ids = values(aws_subnet.db)[*].id
  tags = {
    Name = "${local.cluster_name}-DB-SUBNET-GROUP"
  }
}

# db 인스턴스 생성
resource "aws_db_instance" "mysql" {
  # 다른 인스턴스와 구분값
  identifier = "${lower(local.cluster_name)}-mysql"
  # 엔진
  engine         = "mysql"
  engine_version = "8.0"
  instance_class = var.db_instance_class

  # 저장공간 -> 20 Gib ~ 6133(?)
  allocated_storage = 20
  # 최대 증가 가능값 지정 (필요사 자동 증가)
  max_allocated_storage = 100
  # 범용 스토리지
  storage_type = "gp3"
  # 스냅샷 사용시 암호화 설정
  storage_encrypted = true

  # 초기 디비명
  db_name = var.db_name
  # 초기 사용자명 -> 현재는 관리자명
  username = var.db_username
  # 초기 비번 직접 설정 => AWS Secrets Manager (최대보안)
  manage_master_user_password = true

  # 디비의 위치 => vpc, 시크릿그룹, 서브넷, multi-az
  # AZ-a : primary mysql (운영용)
  # AZ-c : standby mysql (장애시 대응용)
  # 멀티 x
  multi_az = false
  # 퍼블릭 IP 설정 -> 인터넷등 외부에서 엑세스 x
  publicly_accessible = false
  # 서브넷 그룹
  db_subnet_group_name = aws_db_subnet_group.mysql.name
  # 보안 그룹
  vpc_security_group_ids = [aws_security_group.rds.id]
  # 백업 기간 지정 (7->0으로 수정, 백업 안함) 
  backup_retention_period = 0
  # 백업 수행 시간, UTC  시간 기준, 한국시+9시간 필요(타임존 세팅, 더해서 계산)
  backup_window = "18:00-19:00"
  # RDS 패치 시간
  maintenance_window = "sun:19:00-sun:20:00"

  # 삭제 방지등
  deletion_protection = false # 방지 않함 (현재는 IaC에 의해 생성되는 인프라와 라이프사이클 같이 진행)
  # 삭제시 스냅샷 최종 운영
  skip_final_snapshot = true # 스냅샷 않함
  # rds의 변경사항 발생시 즉시 반영
  apply_immediately = true
  # rds 삭제시 자동 백업 기능 제거 
  delete_automated_backups = true

  # 태그
  tags = {
    Name = "${local.cluster_name}-rds-mysql"
  }

}