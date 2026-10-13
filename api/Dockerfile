# Tempmail Server API Dockerfile

FROM python:3.11-slim

WORKDIR /app

# Install system dependencies.
# The Debian mirror is configurable for the same reason as the Python index
# below: deb.debian.org can be unusably slow from some networks (a mainland
# China host spent 30+ minutes on this single step). APT_MIRROR takes a mirror
# host, e.g. APT_MIRROR=mirrors.aliyun.com; leave it empty to keep the image's
# own sources.
ARG APT_MIRROR=""
RUN if [ -n "$APT_MIRROR" ]; then \
      HOST="${APT_MIRROR#http://}"; HOST="${HOST#https://}"; HOST="${HOST%/}"; \
      sed -i "s|deb.debian.org/debian-security|${HOST}/debian-security|g; \
              s|security.debian.org/debian-security|${HOST}/debian-security|g; \
              s|deb.debian.org/debian|${HOST}/debian|g" \
        /etc/apt/sources.list.d/debian.sources /etc/apt/sources.list 2>/dev/null || true; \
    fi \
    && apt-get update && apt-get install -y \
    gcc \
    postgresql-client \
    && rm -rf /var/lib/apt/lists/*

# Copy requirements and install Python dependencies.
# The index is configurable so hosts behind a slow/blocked route to pypi.org
# can use a local mirror (e.g. https://mirrors.aliyun.com/pypi/simple/).
ARG PIP_INDEX_URL=https://pypi.org/simple
COPY requirements.txt .
RUN pip install --no-cache-dir --index-url ${PIP_INDEX_URL} -r requirements.txt

# Copy application code
COPY app/ ./app/

# Expose API port
EXPOSE 8000

# Health check
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
    CMD python -c "import requests; requests.get('http://localhost:8000/api/v1/health').raise_for_status()" || exit 1

# Run as non-root user
RUN useradd -m -u 1000 tempmail && chown -R tempmail:tempmail /app
USER tempmail

# Start application
# API_HOST can be overridden via environment variable (defaults to 0.0.0.0 in container).
# Access logging is off: mailbox tokens are part of the request path, and nginx
# already logs every request with that segment redacted.
CMD ["sh", "-c", "uvicorn app.main:app --host ${API_HOST:-0.0.0.0} --port 8000 --no-access-log"]
