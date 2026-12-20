# ───────────────────────────
# VPC
# ───────────────────────────
resource "aws_vpc" "main" {
  cidr_block           = var.vpc_cidr
  enable_dns_hostnames = true
  enable_dns_support   = true
  tags = {
    Name = "${local.cluster_name}-vpc"
  }
}

# ───────────────────────────
# IGW
# ───────────────────────────
resource "aws_internet_gateway" "public" {
  tags = {
    Name = "${local.cluster_name}-igw"
  }
  vpc_id = aws_vpc.main.id
}

# ───────────────────────────
# subet
# ───────────────────────────
resource "aws_subnet" "public" {
  # 멀티 az (2개)
  for_each                = local.public_subnets
  availability_zone       = each.value.az
  cidr_block              = each.value.cidr
  vpc_id                  = aws_vpc.main.id
  map_public_ip_on_launch = true # public
  tags = {
    Name = "${local.cluster_name}-public-${each.key}"
    # 커스텀 태그 표시 -> 쿠버네티스 식별
    "kubernetes.io/role/elb" = "1"
  }
}
resource "aws_subnet" "app" {
  for_each                = local.app_subnets
  availability_zone       = each.value.az
  cidr_block              = each.value.cidr
  vpc_id                  = aws_vpc.main.id
  map_public_ip_on_launch = false # private
  tags = {
    Name = "${local.cluster_name}-app-${each.key}"
    # 커스텀 태그 표시 -> 쿠버네티스 식별
    "kubernetes.io/role/internal-elb" = "1"
  }
}
resource "aws_subnet" "db" {
  for_each                = local.db_subnets
  availability_zone       = each.value.az
  cidr_block              = each.value.cidr
  vpc_id                  = aws_vpc.main.id
  map_public_ip_on_launch = false # private
  tags = {
    Name = "${local.cluster_name}-db-${each.key}"
  }
}

# ───────────────────────────
# nat gatway
# ───────────────────────────
resource "aws_eip" "nat" {
  # AZ중 a동만 설정 => 반복 1회 축소 (비용 절감, 빠른 인프라 구성, 실습용)
  for_each = { for key, subnet in aws_subnet.public : key => subnet if key == "a" }
  domain   = "vpc"
  tags = {
    Name = "${local.cluster_name}-nat-eip-${each.key}"
  }
  depends_on = [aws_internet_gateway.public]
}
resource "aws_nat_gateway" "nat" {
  # AZ중 a동만 설정 => 반복 1회 축소 (비용 절감, 빠른 인프라 구성, 실습용)
  for_each      = { for key, subnet in aws_subnet.public : key => subnet if key == "a" }
  allocation_id = aws_eip.nat[each.key].id
  subnet_id     = each.value.id
  tags = {
    Name = "${local.cluster_name}-nat-gw-${each.key}"
  }
  depends_on = [
    aws_internet_gateway.public
  ]
}
# ───────────────────────────
# route table/association
# ───────────────────────────
resource "aws_route_table" "public" {
  tags = {
    Name = "${local.cluster_name}-public-rt"
  }
  vpc_id = aws_vpc.main.id
  route {
    cidr_block = "0.0.0.0/0"
    gateway_id = aws_internet_gateway.public.id
  }
}
resource "aws_route_table_association" "public" {
  # public 서브넷이 az 지원으로 2개로 변경되었음 -> 대응
  for_each       = aws_subnet.public # 동적으로 2개 생성되어 있음
  subnet_id      = each.value.id     # 서브넷은 각각(a,c)
  route_table_id = aws_route_table.public.id
}
resource "aws_route_table" "app" {
  for_each = aws_subnet.app
  tags = {
    Name = "${local.cluster_name}-private-rt-${each.key}"
  }
  vpc_id = aws_vpc.main.id
  # az별로 라우트테이블과 nat 연결
  route {
    cidr_block = "0.0.0.0/0"
    # NAT Gateway는 gateway_id가 아니라 nat_gateway_id에 지정한다.
    # (gateway_id에 넣으면 AWS가 nat_gateway_id로 저장해 plan마다 변경 예정으로 표시된다)
    # nat_gateway_id = aws_nat_gateway.nat[each.key].id
    # a동의 서브넷, c동의 서브넷 모두 a동의 nat에 연결
    nat_gateway_id = aws_nat_gateway.nat["a"].id
  }
}
resource "aws_route_table_association" "app" {
  for_each       = aws_subnet.app
  subnet_id      = each.value.id
  route_table_id = aws_route_table.app[each.key].id
}
resource "aws_route_table" "db" {
  for_each = aws_subnet.db
  tags = {
    Name = "${local.cluster_name}-db-rt"
  }
  vpc_id = aws_vpc.main.id
}
resource "aws_route_table_association" "db" {
  for_each       = aws_subnet.db
  subnet_id      = each.value.id
  route_table_id = aws_route_table.db[each.key].id
}