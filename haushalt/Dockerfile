FROM node:24-bookworm-slim
WORKDIR /app
COPY server.mjs store.mjs ingress.mjs school-holidays.mjs push-reminders.mjs ./
COPY public/ ./public/
ENV HAUSHALT_INGRESS=1 HAUSHALT_DB_PATH=/data/household.sqlite TZ=Europe/Vienna
CMD ["node", "server.mjs"]
