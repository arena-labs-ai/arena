# Backend config (bucket, region, locking) is supplied at `tofu init` time via
# `-backend-config` flags, not hard-coded here. CI derives the bucket name
# (ares-tofu-state-<ACCOUNT_ID>-<REGION>) from `aws sts get-caller-identity`
# (see .github/actions/tofu-setup/). Locally, copy
# /backend-common.tfbackend.example to /backend-common.tfbackend and pass it via
# `-backend-config=backend-common.tfbackend -backend-config="key=..."`.
terraform {
  backend "s3" {}
}
