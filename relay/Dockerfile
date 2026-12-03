FROM node:24-bookworm-slim
WORKDIR /app
RUN install -d -m 0700 -o node -g node /data && install -m 0600 -o node -g node /dev/null /data/.layout
COPY --chown=root:root package.json ./
COPY --chown=root:root src ./src
USER node
ENV RELAY_DB=/data/relay.sqlite RELAY_HOST=0.0.0.0 RELAY_PORT=8787 RELAY_BEHIND_TLS_PROXY=1
EXPOSE 8787
CMD ["node", "src/main.ts"]
