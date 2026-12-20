# 관리 화면(admin-web) 이미지: React 빌드 결과만 담는다 (손님 화면 없음)

# 1단계: Vite 빌드 (index.html + React 번들 생성)
FROM node:20-alpine AS builder
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY . .
RUN npm run build

# 2단계: Nginx로 정적 파일 제공 + /api/ 를 was로 전달
FROM nginx:stable-alpine

COPY nginx.conf /etc/nginx/nginx.conf
# nginx 기본 환영 페이지 제거
RUN rm -f /usr/share/nginx/html/index.html
COPY --from=builder /app/dist /usr/share/nginx/html

# 관리자용 문 (ALB 리스너는 80, 컨테이너는 8080 -> admin-web-service가 8080으로 연결)
EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8080/health || exit 1
