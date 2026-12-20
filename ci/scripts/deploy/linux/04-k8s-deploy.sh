#!/usr/bin/env bash
set -Eeuo pipefail

SOURCE_REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
INFRA_DIR="${SOURCE_REPO_ROOT}/infra"
GITOPS_REPO_DIR="${GITOPS_REPO_DIR:-$(dirname "${SOURCE_REPO_ROOT}")/rush_pass_cd}"
K8S_SOURCE_DIR="${GITOPS_REPO_DIR}/k8s"
SOURCE_KUSTOMIZATION="${K8S_SOURCE_DIR}/overlays/dev/kustomization.yaml"
APP_NAMESPACE="${APP_NAMESPACE:-rush-pass}"
IMAGE_TAG="${IMAGE_TAG:-k8s-auto}"
for command_name in terraform aws kubectl; do
  if ! command -v "${command_name}" >/dev/null 2>&1; then
    echo "[ERROR] 필수 명령을 찾을 수 없습니다: ${command_name}" >&2
    exit 1
  fi
done

# Windows(Git Bash)의 python3는 Microsoft Store 바로가기일 수 있어 command -v로는 판별 불가
# -> 실제로 실행되는 Python을 찾는다. PYTHON_CMD를 지정하면 그 값을 사용한다.
if [[ -z "${PYTHON_CMD:-}" ]]; then
  for candidate in python3 python py; do
    if "${candidate}" -c 'import sys' >/dev/null 2>&1; then
      PYTHON_CMD="${candidate}"
      break
    fi
  done
fi
if [[ -z "${PYTHON_CMD:-}" ]] || ! "${PYTHON_CMD}" -c 'import sys' >/dev/null 2>&1; then
  echo "[ERROR] 실행 가능한 Python을 찾을 수 없습니다. PYTHON_CMD를 지정하세요." >&2
  exit 1
fi

[[ -d "${INFRA_DIR}" ]] || { echo "[ERROR] Terraform 디렉터리가 없습니다: ${INFRA_DIR}" >&2; exit 1; }
[[ -f "${SOURCE_KUSTOMIZATION}" ]] || { echo "[ERROR] Kustomize 파일이 없습니다: ${SOURCE_KUSTOMIZATION}" >&2; exit 1; }

AWS_REGION="$(terraform -chdir="${INFRA_DIR}" output -raw aws_region)"
CLUSTER_NAME="$(terraform -chdir="${INFRA_DIR}" output -raw cluster_name)"
WEB_REPO="$(terraform -chdir="${INFRA_DIR}" output -raw web_ecr_repository_url)"
WAS_REPO="$(terraform -chdir="${INFRA_DIR}" output -raw was_ecr_repository_url)"
ADMIN_WEB_REPO="$(terraform -chdir="${INFRA_DIR}" output -raw admin_web_ecr_repository_url)"
: "${AWS_REGION:?}" "${CLUSTER_NAME:?}" "${WEB_REPO:?}" "${WAS_REPO:?}" "${ADMIN_WEB_REPO:?}"

aws eks update-kubeconfig --region "${AWS_REGION}" --name "${CLUSTER_NAME}" >/dev/null

# Argo CD가 배포를 관리 중이면 수동 배포를 막는다 (selfHeal과 충돌해 Pod가 두 번 교체됨)
if [[ "${FORCE_MANUAL_DEPLOY:-false}" != "true" ]] \
  && kubectl -n argocd get application rush-pass >/dev/null 2>&1; then
  echo "[ERROR] Argo CD Application 'rush-pass'가 배포를 관리 중입니다." >&2
  echo "        수동 배포는 Argo CD와 충돌합니다. rush_pass_cd에 커밋해서 배포하세요." >&2
  echo "        비상시에만 FORCE_MANUAL_DEPLOY=true 로 실행하세요." >&2
  exit 1
fi

TEMP_ROOT="$(mktemp -d)"
trap 'rm -rf -- "${TEMP_ROOT}"' EXIT
TEMP_K8S_DIR="${TEMP_ROOT}/k8s"
TEMP_KUSTOMIZE_DIR="${TEMP_K8S_DIR}/overlays/dev"
cp -R "${K8S_SOURCE_DIR}" "${TEMP_K8S_DIR}"

# 원본 CD 저장소는 수정하지 않고 임시 overlay의 ECR 주소와 태그를 갱신한다.
"${PYTHON_CMD}" - "${TEMP_KUSTOMIZE_DIR}/kustomization.yaml" "${WEB_REPO}" "${WAS_REPO}" "${IMAGE_TAG}" "${ADMIN_WEB_REPO}" <<'PY'
import pathlib, re, sys
path = pathlib.Path(sys.argv[1])
text = path.read_text(encoding='utf-8-sig')
# ADMIN_WEB_IMAGE는 CD에 admin-web이 아직 없을 수 있어 0개도 허용한다
for name, repo, optional in [('WEB_IMAGE', sys.argv[2], False), ('WAS_IMAGE', sys.argv[3], False), ('ADMIN_WEB_IMAGE', sys.argv[5], True)]:
    pattern = rf'(?m)^([ \t]*- name:[ \t]*{name}[ \t]*\n)([ \t]*newName:[ \t]*)[^\n]+\n([ \t]*newTag:[ \t]*)[^\n]+'
    text, count = re.subn(pattern, lambda m: m[1]+m[2]+repo+'\n'+m[3]+sys.argv[4], text)
    if count != 1 and not (optional and count == 0):
        sys.exit(f'[ERROR] {name} 이미지 설정을 정확히 하나 찾을 수 없습니다.')
if 'CHANGE_ME' in text:
    sys.exit('[ERROR] CHANGE_ME remains after temporary patch.')
path.write_text(text, encoding='utf-8')
PY

echo "[INFO] Applying Kustomize overlay."
echo "       Source : ${SOURCE_KUSTOMIZATION}"
echo "       WEB    : ${WEB_REPO}:${IMAGE_TAG}"
echo "       WAS    : ${WAS_REPO}:${IMAGE_TAG}"
echo "       ADMIN  : ${ADMIN_WEB_REPO}:${IMAGE_TAG}"
kubectl apply -k "${TEMP_KUSTOMIZE_DIR}"
kubectl rollout status deployment/was -n "${APP_NAMESPACE}" --timeout=20m
kubectl rollout status deployment/web -n "${APP_NAMESPACE}" --timeout=20m
if kubectl get deployment/admin-web -n "${APP_NAMESPACE}" >/dev/null 2>&1; then
  kubectl rollout status deployment/admin-web -n "${APP_NAMESPACE}" --timeout=20m
fi

echo
kubectl get pods,svc,ingress,hpa,pdb -n "${APP_NAMESPACE}"
echo
echo "[OK] Kubernetes deployment completed."
echo "GitOps Repository: ${GITOPS_REPO_DIR}"
echo "WEB_IMAGE=${WEB_REPO}:${IMAGE_TAG}"
echo "WAS_IMAGE=${WAS_REPO}:${IMAGE_TAG}"
echo "ADMIN_WEB_IMAGE=${ADMIN_WEB_REPO}:${IMAGE_TAG}"
