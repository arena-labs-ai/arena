ACCOUNT    := $(shell aws sts get-caller-identity --query Account --output text)
REGION     ?= us-west-2
REGISTRY   := $(ACCOUNT).dkr.ecr.$(REGION).amazonaws.com
REPO_TF    := $(REGISTRY)/ares/terraform-runner
REPO_SP    := $(REGISTRY)/ares/spawner
REPO_VAL   := $(REGISTRY)/ares/validator
REPO_SCORER := $(REGISTRY)/ares/scorer

TAG        ?= latest

.PHONY: login build push build-push \
        build-terraform-runner push-terraform-runner \
        build-spawner push-spawner \
        build-validator push-validator \
        build-scorer push-scorer

login:
	aws ecr get-login-password --region $(REGION) \
	  | docker login --username AWS --password-stdin $(REGISTRY)

# ── terraform-runner ──────────────────────────────────────────────────────────

build-terraform-runner:
	docker build -t $(REPO_TF):$(TAG) -f spawner/docker/terraform-runner/Dockerfile .

push-terraform-runner:
	docker push $(REPO_TF):$(TAG)

# ── spawner ───────────────────────────────────────────────────────────────────

build-spawner:
	docker build -t $(REPO_SP):$(TAG) -f spawner/docker/spawner/Dockerfile .

push-spawner:
	docker push $(REPO_SP):$(TAG)

# ── validator ─────────────────────────────────────────────────────────────────

build-validator:
	docker build -t $(REPO_VAL):$(TAG) -f spawner/docker/validator/Dockerfile .

push-validator:
	docker push $(REPO_VAL):$(TAG)

# ── scorer ────────────────────────────────────────────────────────────────────

build-scorer:
	docker build -t $(REPO_SCORER):$(TAG) -f spawner/docker/scorer/Dockerfile .

push-scorer:
	docker push $(REPO_SCORER):$(TAG)

# ── combined targets ──────────────────────────────────────────────────────────

build: build-terraform-runner build-spawner build-validator build-scorer

push: push-terraform-runner push-spawner push-validator push-scorer

build-push: login build push
