# syntax=docker/dockerfile:1.23
ARG NODE_IMAGE=node@sha256:a1d9d671994fc2d26e297ac56b4b1522a8bc7fa71c43b14cd1b1fe6c5116f7dc
ARG POSTGRES_IMAGE=postgres@sha256:7958605b474b3d264a969cb3a123d6aa00ad1e1fe9da8a69984dabb704d93317
ARG REDIS_IMAGE=redis@sha256:2838d5524559494f6f1cd66e97e76b200d64a633a8614200620755ed395daf32
ARG APP_IMAGE=captraw:2026.10.0-auth-backup-final
FROM ${NODE_IMAGE} AS node
FROM ${POSTGRES_IMAGE} AS postgres
FROM ${REDIS_IMAGE} AS redis
FROM restic/restic@sha256:136600b6ff6843d61d355f7f71f460a166429f35de6fd11b568fece3c9a4d510 AS restic
FROM rclone/rclone@sha256:2687085f718d3c628f7fdfb77c52a1d344332aed543110bb88088f2c70d43eb5 AS rclone
FROM creativeprojects/resticprofile@sha256:2422abfaec97a56e1d7937b512fa3676d8bad3801629358eabef19f8fe99321d AS profile

FROM postgres AS manager
USER root
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates tini libstdc++6 libatomic1 && rm -rf /var/lib/apt/lists/* \
    && groupadd -g 991 captraw-backup && useradd -u 991 -g 991 -m captraw-backup
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=redis /usr/local/bin/redis-server /usr/local/bin/redis-cli /usr/local/bin/redis-check-rdb /usr/local/bin/
COPY --from=restic /usr/bin/restic /usr/local/bin/restic
COPY --from=rclone /usr/local/bin/rclone /usr/local/bin/rclone
COPY --from=profile /usr/bin/resticprofile /usr/local/bin/resticprofile
WORKDIR /backup-manager
COPY --chown=991:991 packages/backup-manager/ ./
RUN node --version && pg_dump --version && redis-cli --version && restic version && resticprofile version && rclone version
USER 991:991
HEALTHCHECK --interval=15s --timeout=5s --retries=5 CMD ["node", "--input-type=module", "-e", "const r=await fetch('http://127.0.0.1:4310/healthz');process.exit(r.ok?0:1)"]
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "src/server.mjs"]

FROM ${APP_IMAGE} AS runner
USER root
COPY --from=postgres /usr/lib/postgresql/17/ /usr/lib/postgresql/17/
COPY --from=postgres /usr/share/postgresql/ /usr/share/postgresql/
ENV PATH=/usr/lib/postgresql/17/bin:$PATH
COPY --from=redis /usr/local/bin/redis-server /usr/local/bin/redis-cli /usr/local/bin/redis-check-rdb /usr/local/bin/
RUN apt-get update && apt-get install -y --no-install-recommends libpq5 libicu76 libldap2 libxml2 libxslt1.1 libreadline8t64 liblz4-1 libzstd1 libuuid1 libssl3t64 libsasl2-2 libgssapi-krb5-2 libpam0g libedit2 libatomic1 zlib1g \
    && rm -rf /var/lib/apt/lists/*
COPY --chown=991:991 packages/backup-manager/ /backup-manager/
RUN initdb --version && pg_restore --version && redis-server --version
WORKDIR /backup-manager
USER 991:991
RUN initdb -D /tmp/captraw-pg-smoke -U rehearsal --auth=trust --encoding=UTF8 --locale=C.UTF-8 >/dev/null && rm -rf /tmp/captraw-pg-smoke
HEALTHCHECK --interval=15s --timeout=5s --retries=5 CMD ["node", "--input-type=module", "-e", "const r=await fetch('http://127.0.0.1:4311/healthz');process.exit(r.ok?0:1)"]
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "src/runner.mjs"]
