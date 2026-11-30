# Tempmail Server API Dockerfile

FROM python:3.11-slim

# The unprivileged runtime user is created before anything is copied in, so the
# application can be COPY --chown'ed. Owning it afterwards with `chown -R /app`
# instead would write a layer holding a full second copy of site-packages
# (~600 MB), which needs that much free scratch space on the host and is slow
# on a small VPS.
RUN useradd -m -u 1000 tempmail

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

# Copy application code (owned by the runtime user; see the note above)
COPY --chown=tempmail:tempmail app/ ./app/
RUN chown tempmail:tempmail /app

# Expose API port
EXPOSE 8000

# Health check
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
    CMD python -c "import requests; requests.get('http://localhost:8000/api/v1/health').raise_for_status()" || exit 1

USER tempmail

# Start application
# API_HOST can be overridden via environment variable (defaults to 0.0.0.0 in container).
# Access logging is off: mailbox tokens are part of the request path, and nginx
# already logs every request with that segment redacted.
# uvicorn's worker health check stays at its default (a worker whose answer is
# more than 5 s late is replaced): a healthy worker answers in milliseconds
# however busy it is, its answer thread runs apart from the request threads.
CMD ["sh", "-c", "uvicorn app.main:app --host ${API_HOST:-0.0.0.0} --port 8000 --workers ${API_WORKERS:-1} --no-access-log"]
