# A small Linux desktop with a few known apps, for src/desktop.test.ts.
FROM node:24-trixie-slim
RUN apt-get update && apt-get install -y --no-install-recommends \
	xvfb x11-utils x11-xserver-utils xdotool openbox pcmanfm mousepad galculator xterm firefox-esr \
	adwaita-icon-theme librsvg2-common fonts-dejavu-core libglib2.0-bin

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build

COPY e2e/firefox-policies.json /etc/firefox/policies/policies.json
COPY e2e/page.html /
COPY --chown=node:node e2e/home/ /home/node/

USER node
WORKDIR /home/node
# gsettings writes to a plain file, so apps keep their settings without a D-Bus session.
ENV DISPLAY=:1 LANG=C.UTF-8 GSETTINGS_BACKEND=keyfile NO_AT_BRIDGE=1 GTK_THEME=Adwaita
# Openbox starts the icons itself: a window that opens before it is ready can stay hidden.
CMD Xvfb :1 -screen 0 1920x1080x24 & until xdpyinfo >/dev/null 2>&1; do sleep 0.1; done; exec openbox --startup 'pcmanfm --desktop'
