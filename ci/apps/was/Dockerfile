FROM python:3.14.0-slim

# 환경변수
# PYTHON DONT WRITE BYTECODE : import 처리할 때 캐시파일(.pyc) 생성 말아라
# import 처리하면 바이트 코드로 변환돼서 제공되는데 파일로 저장 x
# PYTHON UN BUFFERED : 파이썬의 표준 출력 및 오류를 버퍼링 하지 말고 즉시 출력하라
# 파이썬 기반 Docker 기반 컨테이너 구성 시 권장 설정임
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

# 컨테이너 내부 작업 디렉터리 설정
WORKDIR /app

# 의존성 파일 먼저 복사 후 설치 (소스 코드 수정 시 Docker 레이어 캐시 재사용)
COPY requirements.txt .
RUN pip install --no-cache-dir --upgrade pip && \
    pip install --no-cache-dir -r requirements.txt

# main.py 뿐만 아니라 core/, routers/ 디렉터리까지 모두 포함되도록 전체 복사
COPY . .

# 포트 개방 (was-service가 ClusterIP 8000으로 연결, 클러스터 밖에서는 직접 접근 불가)
EXPOSE 8000

# 서버 가동 (로컬 Compose 및 EKS 파드 실행 시 main.py의 app 인스턴스를 Uvicorn으로 구동)
CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8000"]