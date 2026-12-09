#!/usr/bin/env bash
# Prepares apt on a GitHub-hosted Ubuntu runner before
# `playwright install --with-deps`, which installs system packages.
set -euo pipefail

# Slow Azure mirror downloads can exhaust the job before tests start.
# https://github.com/actions/runner-images/issues/14823
sudo sed -i '/azure\.archive\.ubuntu\.com/d' /etc/apt/apt-mirrors.txt

# Some runners come up with no Ubuntu source: apt reads only
# packages.microsoft.com, and Playwright then fails with "Unable to locate
# package fonts-unifont" and the like. A rerun lands on a healthy runner, so
# add the Ubuntu archive only when apt read no Ubuntu index.
sudo apt-get update
origins=$(apt-get indextargets --format '$(ORIGIN)')
if ! grep -qx Ubuntu <<< "$origins"; then
  echo "::warning::apt read no Ubuntu source on this runner; adding archive.ubuntu.com."
  . /etc/os-release
  printf 'Types: deb\nURIs: http://archive.ubuntu.com/ubuntu\nSuites: %s %s-updates %s-security\nComponents: main universe restricted multiverse\nSigned-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg\n' \
    "$VERSION_CODENAME" "$VERSION_CODENAME" "$VERSION_CODENAME" |
    sudo tee /etc/apt/sources.list.d/ubuntu-fallback.sources > /dev/null
  sudo apt-get update
fi
