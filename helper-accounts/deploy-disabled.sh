#!/usr/bin/env bash
set -euo pipefail

# Deploy only an inactive backend. Does not enable Email/Password, publish
# rules, change any account password, migrate data, or change the frontend.
project_id='must-resource-center-portal'
region='asia-east1'
service_name='must-helper-accounts'
runtime_id='must-helper-credentials'
build_id='must-helper-build'
role_id='mustHelperCredentials'
runtime_email="${runtime_id}@${project_id}.iam.gserviceaccount.com"
build_email="${build_id}@${project_id}.iam.gserviceaccount.com"
source_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/server" && pwd)"
mode="${1:---plan}"

if [[ "$mode" != '--plan' && "$mode" != '--deploy-disabled' ]]; then
  echo 'Usage: bash helper-accounts/deploy-disabled.sh [--plan|--deploy-disabled]' >&2
  exit 2
fi
printf 'Project: %s\nService: %s\nRegion: %s\nSource: %s\n' "$project_id" "$service_name" "$region" "$source_dir"
echo 'The new service will be public at the HTTP layer, but account APIs stay disabled.'
echo 'Google login, Firebase sign-in providers, rules and all existing user/business data are unchanged.'
if [[ "$mode" == '--plan' ]]; then
  echo 'Plan only. To create the inactive backend, run with --deploy-disabled.'
  exit 0
fi

command -v gcloud >/dev/null || { echo 'Run this in Google Cloud Shell, where gcloud is installed.' >&2; exit 1; }
[[ -f "$source_dir/package-lock.json" && -f "$source_dir/Dockerfile" ]] || { echo 'Source files are incomplete.' >&2; exit 1; }
active_account="$(gcloud auth list --filter=status:ACTIVE --format='value(account)')"
[[ -n "$active_account" ]] || { echo 'Sign in to Google Cloud Shell first.' >&2; exit 1; }
gcloud projects describe "$project_id" --format='value(projectId)' >/dev/null
if gcloud run services describe "$service_name" --project="$project_id" --region="$region" --format='value(status.url)' 2>/dev/null; then
  echo 'Service already exists. Stopped without updating it; return its URL for review.' >&2
  exit 3
fi

gcloud services enable run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com iam.googleapis.com firestore.googleapis.com identitytoolkit.googleapis.com --project="$project_id"
for account_id in "$runtime_id" "$build_id"; do
  account_email="${account_id}@${project_id}.iam.gserviceaccount.com"
  if ! gcloud iam service-accounts describe "$account_email" --project="$project_id" >/dev/null 2>&1; then
    gcloud iam service-accounts create "$account_id" --project="$project_id" --display-name="MUST helper accounts ${account_id}"
  fi
done

# No Owner/Editor, account deletion, auth-provider configuration, or token signing.
permissions='firebaseauth.users.get,firebaseauth.users.create,firebaseauth.users.update,datastore.databases.get,datastore.entities.get,datastore.entities.create,datastore.entities.update,datastore.entities.delete'
if gcloud iam roles describe "$role_id" --project="$project_id" --format=json > /tmp/must-helper-role-check.json 2>/dev/null; then
  python3 - "$permissions" <<'PY'
import json, sys
with open('/tmp/must-helper-role-check.json') as stream:
    role = json.load(stream)
if role.get('deleted') or set(role.get('includedPermissions', [])) != set(sys.argv[1].split(',')):
    raise SystemExit('Existing role has unexpected permissions; stopped without replacing it.')
PY
else
  gcloud iam roles create "$role_id" --project="$project_id" --title='MUST helper credential runtime' --description='Runtime for explicit owner-scoped helper credential operations; no auth config or account deletion' --permissions="$permissions" --stage=GA
fi
gcloud projects add-iam-policy-binding "$project_id" --member="serviceAccount:${runtime_email}" --role="projects/${project_id}/roles/${role_id}" --condition=None >/dev/null
gcloud projects add-iam-policy-binding "$project_id" --member="serviceAccount:${build_email}" --role='roles/run.builder' --condition=None >/dev/null

gcloud run deploy "$service_name" --project="$project_id" --region="$region" \
  --source="$source_dir" --service-account="$runtime_email" \
  --build-service-account="projects/${project_id}/serviceAccounts/${build_email}" \
  --set-env-vars='NODE_ENV=production,HELPER_PASSWORD_ENABLED=false' \
  --allow-unauthenticated --min-instances=0 --max-instances=1 --concurrency=4 --memory=256Mi --cpu=1 --timeout=30s --quiet

service_url="$(gcloud run services describe "$service_name" --project="$project_id" --region="$region" --format='value(status.url)')"
printf '\nINACTIVE_BACKEND_URL=%s\n' "$service_url"
echo 'Deployment finished with account APIs disabled. Return this URL; it is public and contains no password or key.'
echo 'Do not enable the frontend or Email/Password until the pilot is ready.'
