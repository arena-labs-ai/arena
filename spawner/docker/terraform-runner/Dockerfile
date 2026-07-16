FROM hashicorp/terraform:1.9 AS terraform

FROM debian:bookworm-slim

COPY --from=terraform /bin/terraform /usr/local/bin/terraform

RUN apt-get update && apt-get install -y --no-install-recommends \
    curl unzip jq ca-certificates \
    && curl -fsSL "https://awscli.amazonaws.com/awscli-exe-linux-x86_64.zip" -o /tmp/awscliv2.zip \
    && unzip -q /tmp/awscliv2.zip -d /tmp \
    && /tmp/aws/install \
    && rm -rf /tmp/aws /tmp/awscliv2.zip \
    && apt-get purge -y --auto-remove curl unzip \
    && apt-get clean && rm -rf /var/lib/apt/lists/*

COPY terraform/modules/ /terraform/modules/
# Some stored lab manifests reference module dirs by an alternate name.
RUN cd /terraform/modules \
    && for m in api-spa api-ssr monolithic deployer-iam control-plane; do ln -s "arena-$m" "ares-$m"; done
COPY spawner/docker/terraform-runner/entrypoint.sh /entrypoint.sh
RUN chmod +x /entrypoint.sh

# Run as non-root. `terraform init` writes .terraform/ (provider plugins + lock)
# into the module dir it runs in, so arena must own /terraform.
RUN useradd -m -u 1000 -s /bin/bash arena \
    && chown -R arena:arena /terraform
USER arena

ENTRYPOINT ["/entrypoint.sh"]
