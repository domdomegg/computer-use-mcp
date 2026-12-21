# A small Linux desktop with a few known apps, for the e2e tests.
# Build it from the repo root: docker build --platform linux/amd64 -f e2e/Dockerfile -t computer-use-mcp-desktop .
FROM node:24-trixie-slim AS server
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --audit false --fund false
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev --audit false --fund false

FROM node:24-trixie-slim
RUN apt-get update \
	&& apt-get install -y --no-install-recommends \
		xvfb x11-utils xdotool openbox \
		pcmanfm mousepad galculator xterm firefox-esr \
		adwaita-icon-theme librsvg2-common fonts-dejavu-core libglib2.0-bin procps \
	&& rm -rf /var/lib/apt/lists/*

COPY --from=server /app/package.json /app/
COPY --from=server /app/node_modules /app/node_modules
COPY --from=server /app/dist /app/dist

COPY e2e/desktop/firefox-policies.json /etc/firefox/policies/policies.json
COPY e2e/desktop/start.sh e2e/desktop/site.mjs /desktop/
COPY --chown=node:node e2e/desktop/home/ /home/node/

USER node
WORKDIR /home/node
# gsettings writes to a plain file, so apps keep their settings without a D-Bus session.
ENV DISPLAY=:1 LANG=C.UTF-8 GSETTINGS_BACKEND=keyfile NO_AT_BRIDGE=1 GTK_THEME=Adwaita
CMD ["bash", "/desktop/start.sh"]
