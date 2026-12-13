# The image react-linux-package runs in: ubuntu:22.04 (the glibc floor, see
# .github/workflows/release.yml) with that job's apt packages already installed, so a run skips
# a minute of apt. The job still runs its tool/ci_apt_install.sh lines, which
# return at once when every package is present and install any that a newer
# job asks for, so this list may lag the job's without breaking it.
#
# Built and kept on the self-hosted Linux runner (it is never pushed): run
#   bash tool/build_ci_image.sh
# there after changing this file, and bump the tag in both places.
FROM ubuntu:22.04
ENV DEBIAN_FRONTEND=noninteractive
COPY tool/ci_apt_install.sh /usr/local/bin/ci_apt_install.sh
RUN bash /usr/local/bin/ci_apt_install.sh \
      clang cmake pkg-config libssl-dev dpkg-dev curl git unzip xz-utils ca-certificates \
      libgtk-3-0 libnss3 libnspr4 libasound2 libgbm1 \
      libxkbcommon0 libcups2 libatk1.0-0 libatk-bridge2.0-0 libatspi2.0-0 \
      libdbus-1-3 libcairo2 libpango-1.0-0 libxcomposite1 libxdamage1 \
      libxfixes3 libxrandr2 \
      xvfb xauth dbus-x11 gnupg \
 && install -d -m 0755 /etc/apt/keyrings \
 && curl -fsSL --retry 5 "https://keyserver.ubuntu.com/pks/lookup?op=get&search=0xE1DD270288B4E6030699E45FA1715D88E1DF1F24" | gpg --dearmor -o /etc/apt/keyrings/git-core.gpg \
 && echo "deb [signed-by=/etc/apt/keyrings/git-core.gpg] https://ppa.launchpadcontent.net/git-core/ppa/ubuntu jammy main" > /etc/apt/sources.list.d/git-core.list \
 && bash /usr/local/bin/ci_apt_install.sh git \
 && rm -rf /var/lib/apt/lists/*
