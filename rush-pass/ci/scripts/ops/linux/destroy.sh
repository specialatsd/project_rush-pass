#!/usr/bin/env bash
set -Eeuo pipefail

PROJECT_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
INFRA_DIR="${PROJECT_ROOT}/infra"
APP_NAMESPACE="${APP_NAMESPACE:-rush-pass}"
AWS_REGION=""
CLUSTER_NAME=""

if command -v terraform >/dev/null 2>&1; then
  AWS_REGION="$(terraform -chdir="${INFRA_DIR}" output -raw aws_region 2>/dev/null || true)"
  CLUSTER_NAME="$(terraform -chdir="${INFRA_DIR}" output -raw cluster_name 2>/dev/null || true)"
fi

if [[ -n "${AWS_REGION}" && -n "${CLUSTER_NAME}" ]] && command -v aws >/dev/null 2>&1; then
  aws eks update-kubeconfig --region "${AWS_REGION}" --name "${CLUSTER_NAME}" >/dev/null 2>&1 || true
fi

# Ingress를 먼저 삭제해 EKS Auto Mode가 ALB 관련 리소스를 정리하도록 한다.
# ALB가 하나라도 남으면 terraform destroy가 VPC 삭제에서 막히므로 손님용과 관리자용을 모두 지운다.
INGRESSES=(public-alb admin-alb)
INGRESS_CLASSES=(alb alb-admin)

if command -v kubectl >/dev/null 2>&1 && kubectl cluster-info >/dev/null 2>&1; then
  ALB_ARNS=()

  # 지우기 전에 ALB ARN을 모아 둔다 (삭제 완료를 기다릴 때 사용)
  for INGRESS in "${INGRESSES[@]}"; do
    ALB_HOST="$(kubectl get ingress "${INGRESS}" -n "${APP_NAMESPACE}" \
      -o jsonpath='{.status.loadBalancer.ingress[0].hostname}' 2>/dev/null || true)"

    if [[ -n "${ALB_HOST}" && -n "${AWS_REGION}" ]] && command -v aws >/dev/null 2>&1; then
      ALB_ARN="$(aws elbv2 describe-load-balancers \
        --region "${AWS_REGION}" \
        --query "LoadBalancers[?DNSName=='${ALB_HOST}'].LoadBalancerArn | [0]" \
        --output text 2>/dev/null || true)"
      if [[ -n "${ALB_ARN}" && "${ALB_ARN}" != "None" ]]; then
        ALB_ARNS+=("${ALB_ARN}")
      fi
    fi
  done

  for INGRESS in "${INGRESSES[@]}"; do
    kubectl delete ingress "${INGRESS}" -n "${APP_NAMESPACE}" --ignore-not-found=true --wait=true || true
  done

  if (( ${#ALB_ARNS[@]} > 0 )); then
    aws elbv2 wait load-balancers-deleted \
      --region "${AWS_REGION}" \
      --load-balancer-arns "${ALB_ARNS[@]}" || true
  fi

  kubectl delete namespace "${APP_NAMESPACE}" --ignore-not-found=true --wait=true --timeout=20m || true

  for CLASS in "${INGRESS_CLASSES[@]}"; do
    kubectl delete ingressclass "${CLASS}" --ignore-not-found=true || true
    kubectl delete ingressclassparams "${CLASS}" --ignore-not-found=true || true
  done
fi

terraform -chdir="${INFRA_DIR}" destroy -auto-approve
