FROM node:26.13.1-trixie

# Install Chrome

RUN set -x \
    && wget -q -O - https://dl.google.com/linux/linux_signing_key.pub | gpg --dearmor -o /usr/share/keyrings/google-chrome.gpg \
    && echo 'deb [arch=amd64 signed-by=/usr/share/keyrings/google-chrome.gpg] https://dl.google.com/linux/chrome/deb/ stable main' > /etc/apt/sources.list.d/google-chrome.list \
    && apt-get update \
    && apt-get install -y --no-install-recommends google-chrome-stable \
    && rm -rf /var/lib/apt/lists/*

ENV CHROME_BIN=/usr/bin/google-chrome

# Pin npm to the exact version recorded in package.json's packageManager
# field, the same way CI's use_node step does.
RUN npm install -g npm@11.20.0

# Log versions

RUN set -x \
    && node -v \
    && npm -v \
    && google-chrome --version

WORKDIR /bitcore

ADD . .

# npm checks root devEngines before installing dependencies.
RUN npm ci --include=optional --foreground-scripts
