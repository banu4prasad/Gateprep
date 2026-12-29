FROM python:3.11-slim@sha256:460ebf263e489b10d56154d7e3f4380623a3dbbb28c1c71d49a0a9766864801d

RUN useradd -m -u 1000 appuser

WORKDIR /app
COPY --chown=appuser:appuser requirements.txt .
RUN pip install --no-cache-dir --only-binary=:all: --upgrade pip "setuptools>=84.2.1" "wheel>=0.46.2" \
    && rm -f /usr/local/lib/python3.11/ensurepip/_bundled/setuptools-*.whl \
    && pip install --no-cache-dir --only-binary=:all: -r requirements.txt
COPY --chown=appuser:appuser . .
RUN mkdir -p /app/uploads && chown -R appuser:appuser /app/uploads

USER appuser
EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 CMD ["python", "-c", "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/health', timeout=3)"]
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
