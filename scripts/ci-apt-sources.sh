#!/usr/bin/env bash
# Prepares apt on a GitHub-hosted Ubuntu runner before
# `playwright install --with-deps`, which installs system packages.
set -euo pipefail

# Slow Azure mirror downloads can exhaust the job before tests start.
# https://github.com/actions/runner-images/issues/14823
sudo sed -i '/azure\.archive\.ubuntu\.com/d' /etc/apt/apt-mirrors.txt

# Playwright runs its own sudo apt-get update. Keep updates on Ubuntu
# sources only, so an unrelated feed (e.g. packages.microsoft.com) can't
# block browser setup. This config lasts for the disposable runner's job.
sudo mkdir -p /etc/apt/playwright.sources.d
if [[ -f /etc/apt/sources.list.d/ubuntu.sources ]]; then
  sudo cp /etc/apt/sources.list.d/ubuntu.sources /etc/apt/playwright.sources.d/
fi
sudo tee /etc/apt/apt.conf.d/99playwright > /dev/null <<'EOF'
Dir::Etc::sourcelist "-";
Dir::Etc::sourceparts "playwright.sources.d";
EOF

# With an Ubuntu index, leave the refresh to Playwright's --with-deps.
# On a cold runner, try the configured mirror before adding a fallback.
origins=$(apt-get indextargets --format '$(ORIGIN)')
if grep -qx Ubuntu <<< "$origins"; then
  exit 0
fi

sudo apt-get update
origins=$(apt-get indextargets --format '$(ORIGIN)')
if ! grep -qx Ubuntu <<< "$origins"; then
  echo "::warning::apt read no Ubuntu source on this runner; adding archive.ubuntu.com."
  . /etc/os-release
  printf 'Types: deb\nURIs: http://archive.ubuntu.com/ubuntu\nSuites: %s %s-updates %s-security\nComponents: main universe restricted multiverse\nSigned-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg\n' \
    "$VERSION_CODENAME" "$VERSION_CODENAME" "$VERSION_CODENAME" |
    sudo tee /etc/apt/playwright.sources.d/ubuntu-fallback.sources > /dev/null
fi
