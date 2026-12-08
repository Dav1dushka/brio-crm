# 1) build the React app
FROM node:22-alpine AS web
WORKDIR /web
COPY web/package.json ./
RUN npm install --no-audit --no-fund
COPY web/ ./
RUN npm run build

# 2) the FastAPI app, which also serves the built frontend: one container, one url, no CORS
FROM python:3.13-slim
WORKDIR /app
COPY backend/requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt
COPY backend/app ./app
COPY --from=web /web/dist ./web
ENV WEB_DIR=/app/web
RUN useradd --create-home brio
USER brio
EXPOSE 8000
HEALTHCHECK --interval=5s --timeout=3s --start-period=20s \
  CMD python -c "import urllib.request, sys; sys.exit(urllib.request.urlopen('http://127.0.0.1:8000/api/health').status != 200)"
# BRIO_SEED=1 creates the demo organisation on first start (it does nothing if it's already there)
CMD ["sh", "-c", "if [ \"$BRIO_SEED\" = 1 ]; then python -m app.seed; fi && exec uvicorn app.main:app --host 0.0.0.0 --port 8000 --proxy-headers"]
