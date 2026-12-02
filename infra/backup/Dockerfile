# Contêiner de backup (FND-14.3): pg_dump diário às 03:30 + rclone para o R2.
FROM postgres:17-alpine
RUN apk add --no-cache rclone tzdata curl
COPY backup.sh entrypoint.sh /usr/local/bin/
RUN chmod +x /usr/local/bin/backup.sh /usr/local/bin/entrypoint.sh
ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
