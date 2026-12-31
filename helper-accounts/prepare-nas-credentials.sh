#!/usr/bin/env bash
set -euo pipefail
mode="${1:---plan}"
if [[ "$mode" != '--plan' && "$mode" != '--prepare' ]]; then echo 'Use --plan or --prepare' >&2; exit 2; fi
portal='must-resource-center-portal'
central_id='must-helper-credentials'
central_email="${central_id}@${portal}.iam.gserviceaccount.com"
projects=('must-service-record-system' 'must-administrative-document' 'must-credit-checker' 'must-resource-platform' 'must-activity-form')
echo 'NAS helper authentication setup. No Cloud Run, Cloud Build, Artifact Registry or billing linkage.'
echo 'Creates one dedicated central service-account key. Child projects use keyless IAM signing.'
echo 'Does not create/edit student records, portal users, passwords, existing permission lists or sign-in providers.'
if [[ "$mode" == '--plan' ]]; then echo 'Plan only. Use --prepare only after reviewing NAS_SETUP.md.'; exit 0; fi
command -v gcloud >/dev/null || { echo 'Run inside Google Cloud Shell.' >&2; exit 1; }
credential_dir="${MUST_HELPER_CREDENTIAL_DIR:-${XDG_CONFIG_HOME:-$HOME/.config}/must-resource-helper}"
credential_file="$credential_dir/portal-service-account.json"
[[ ! -e "$credential_file" ]] || { echo 'Credential file already exists. Stopped without replacing or displaying it.' >&2; exit 3; }
[[ -n "$(gcloud auth list --filter=status:ACTIVE --format='value(account)')" ]] || { echo 'Sign in to Cloud Shell first.' >&2; exit 1; }
role() {
  local project_id="$1" role_id="$2" permissions="$3" check_file
  check_file="$(mktemp)"
  if gcloud iam roles describe "$role_id" --project="$project_id" --format=json >"$check_file" 2>/dev/null; then
    python3 - "$check_file" "$permissions" <<'PY'
import json,sys
with open(sys.argv[1]) as stream: role=json.load(stream)
if role.get('deleted') or set(role.get('includedPermissions',[]))!=set(sys.argv[2].split(',')):
    raise SystemExit('Existing IAM role differs; stopped without replacing it.')
PY
  else
    gcloud iam roles create "$role_id" --project="$project_id" --title='MUST NAS helper authentication' --permissions="$permissions" --stage=GA
  fi
  rm -f -- "$check_file"
}
account() {
  local project_id="$1" account_id="$2"
  if ! gcloud iam service-accounts describe "${account_id}@${project_id}.iam.gserviceaccount.com" --project="$project_id" >/dev/null 2>&1; then
    gcloud iam service-accounts create "$account_id" --project="$project_id" --display-name='MUST NAS helper authentication'
  fi
}
# IAM APIs have no cloud-compute deployment step. Any API error stops this
# script; it never links billing, upgrades a plan, or enables paid compute APIs.
gcloud services enable iam.googleapis.com iamcredentials.googleapis.com --project="$portal"
account "$portal" "$central_id"
role "$portal" mustHelperNasAccounts 'firebaseauth.users.get,firebaseauth.users.create,firebaseauth.users.update,datastore.databases.get,datastore.entities.get,datastore.entities.create,datastore.entities.update,datastore.entities.delete'
gcloud projects add-iam-policy-binding "$portal" --member="serviceAccount:${central_email}" --role="projects/${portal}/roles/mustHelperNasAccounts" --condition=None >/dev/null
for project_id in "${projects[@]}"; do
  gcloud services enable iam.googleapis.com iamcredentials.googleapis.com --project="$project_id"
  account "$project_id" must-helper-signer
  role "$project_id" mustHelperNasBridge 'firebaseauth.users.get,firebaseauth.users.create,datastore.databases.get,datastore.entities.get,datastore.entities.create,datastore.entities.update'
  role "$project_id" mustHelperNasSign 'iam.serviceAccounts.signBlob'
  gcloud projects add-iam-policy-binding "$project_id" --member="serviceAccount:${central_email}" --role="projects/${project_id}/roles/mustHelperNasBridge" --condition=None >/dev/null
  gcloud iam service-accounts add-iam-policy-binding "must-helper-signer@${project_id}.iam.gserviceaccount.com" --project="$project_id" --member="serviceAccount:${central_email}" --role="projects/${project_id}/roles/mustHelperNasSign" --condition=None >/dev/null
done
umask 077
mkdir -p -- "$credential_dir"; chmod 700 -- "$credential_dir"
gcloud iam service-accounts keys create "$credential_file" --iam-account="$central_email" --project="$portal" --quiet
chmod 600 -- "$credential_file"
printf '\nPRIVATE_CREDENTIAL_FILE=%s\n' "$credential_file"
echo 'Download this file privately and select it in the root-admin NAS setup page.'
echo 'Do NOT paste its content into chat, GitHub, shared NAS folders or Library.'
