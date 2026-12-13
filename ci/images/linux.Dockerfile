# The image every Linux CI job runs in, but the release's verify matrix (which
# wants clean distributions): ubuntu:22.04, the glibc floor (see
# .github/workflows/release.yml), with the jobs' apt packages, git 2.38+ from
# the git-core PPA (the engine merges with `git merge-tree --write-tree`), a
# pinned Rust with rustfmt, and the pinned Node from tool/fetch_node.sh.
#
# Never pushed anywhere: the self-hosted Linux runner builds it itself, and
# only when it has not got it yet. tool/ci_image.sh names it after a hash of
# this file and what it copies in, so a change here, in ci_apt_install.sh or in
# fetch_node.sh's pin makes the next run build a new one, and nothing else
# does. Bumping Rust is editing RUST_VERSION.
#
# The jobs still run their tool/ci_apt_install.sh lines, which return at once
# when every package is here, so a job may ask for one this list lacks.
FROM ubuntu:22.04
ENV DEBIAN_FRONTEND=noninteractive
ARG RUST_VERSION=1.100.1
COPY ci_apt_install.sh fetch_node.sh /opt/ci/
RUN bash /opt/ci/ci_apt_install.sh \
      clang cmake pkg-config libssl-dev dpkg-dev curl git unzip xz-utils ca-certificates \
      libgtk-3-0 libnss3 libnspr4 libasound2 libgbm1 \
      libxkbcommon0 libcups2 libatk1.0-0 libatk-bridge2.0-0 libatspi2.0-0 \
      libdbus-1-3 libcairo2 libpango-1.0-0 libxcomposite1 libxdamage1 \
      libxfixes3 libxrandr2 \
      xvfb xauth dbus-x11 gnupg \
 && install -d -m 0755 /etc/apt/keyrings \
 && curl -fsSL --retry 5 "https://keyserver.ubuntu.com/pks/lookup?op=get&search=0xE1DD270288B4E6030699E45FA1715D88E1DF1F24" | gpg --dearmor -o /etc/apt/keyrings/git-core.gpg \
 && echo "deb [signed-by=/etc/apt/keyrings/git-core.gpg] https://ppa.launchpadcontent.net/git-core/ppa/ubuntu jammy main" > /etc/apt/sources.list.d/git-core.list \
 && apt-get update -qq -o Acquire::Retries=3 \
 && apt-get install -y -qq -o Acquire::Retries=3 --only-upgrade git \
 && git merge-tree -h 2>&1 | grep -q -- --write-tree \
 && git --version \
 && rm -rf /var/lib/apt/lists/*
# (git is upgraded straight from the PPA: ci_apt_install.sh would skip it, as
# jammy's 2.34 is installed above, and the build fails without --write-tree.)
# Rust: the toolchain in RUSTUP_HOME, the cargo/rustc proxies on PATH. Jobs set
# CARGO_HOME to the runner's cache for the registry; the proxies stay here.
ENV RUSTUP_HOME=/usr/local/rustup CARGO_HOME=/usr/local/cargo
ENV PATH=/usr/local/cargo/bin:$PATH
RUN curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs \
      | sh -s -- -y --no-modify-path --profile minimal --default-toolchain "$RUST_VERSION" --component rustfmt \
 && rustc --version && cargo --version
# Node, where fetch_node.sh puts it for CI_PROJECT_DIR=/opt; it finds it there.
RUN CI_PROJECT_DIR=/opt bash -c 'source /opt/ci/fetch_node.sh' \
 && ln -s "$(ls -d /opt/.tool/node-v*)" /opt/node
ENV PATH=/opt/node/bin:$PATH
