FROM python:3.11-slim@sha256:460ebf263e489b10d56154d7e3f4380623a3dbbb28c1c71d49a0a9766864801d

RUN useradd -m -u 1000 user \
    && mkdir -p /data/uploads \
    && chown -R user:user /data /home/user \
    && pip install --no-cache-dir --only-binary=:all: --upgrade pip "setuptools>=84.2.1" "wheel>=0.46.2" \
    && rm -f /usr/local/lib/python3.11/ensurepip/_bundled/setuptools-*.whl

USER user

ENV HOME=/home/user
ENV PATH="$HOME/.local/bin:$PATH"
ENV PYTHONUNBUFFERED=1
ENV UPLOAD_DIR=/data/uploads

WORKDIR $HOME/app

COPY --chown=user:user backend/requirements.txt ./requirements.txt

RUN pip install --no-cache-dir --only-binary=:all: -r requirements.txt

COPY --chown=user:user backend/ .

EXPOSE 7860
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 CMD ["python", "-c", "import urllib.request; urllib.request.urlopen('http://127.0.0.1:7860/health', timeout=3)"]

CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "7860", "--proxy-headers", "--forwarded-allow-ips", "*"]