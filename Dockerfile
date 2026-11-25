FROM node:22.23.4-bookworm-slim
# Use the Mozilla CA bundle shipped with this pinned Node image for Codex TLS.
ENV SSL_CERT_FILE=/etc/ssl/certs/ca-certificates.crt
RUN mkdir -p /etc/ssl/certs && node -e "require('node:fs').writeFileSync(process.env.SSL_CERT_FILE, require('node:tls').rootCertificates.join('\n') + '\n')"
RUN npm install --global @openai/codex@0.162.0 && codex --version && npm cache clean --force
RUN mkdir -p /data /home/node/.codex && chown node:node /data /home/node/.codex && chmod 700 /data /home/node/.codex
COPY --chmod=755 bin/tomo-login-key /usr/local/bin/tomo-login-key
WORKDIR /app
COPY *.mjs ./
COPY skill/ ./skill/
COPY public/ ./public/
USER node
EXPOSE 8765
CMD ["node", "server.mjs"]
