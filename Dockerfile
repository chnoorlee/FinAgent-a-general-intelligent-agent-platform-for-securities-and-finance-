FROM python:3.12-slim@sha256:c3d81d25b3154142b0b42eb1e61300024426268edeb5b5a26dd7ddf64d9daf28

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1

WORKDIR /app
COPY pyproject.toml requirements.txt requirements.lock.txt README.md ./
RUN pip install --upgrade pip && pip install -r requirements.lock.txt

COPY finagent ./finagent
COPY config ./config
COPY prompts ./prompts
COPY evals ./evals
COPY scripts ./scripts
RUN pip install --no-deps .
RUN python scripts/validate_prompt_evals.py
RUN python -m compileall -q finagent scripts

RUN useradd --create-home --uid 10001 finagent && \
    mkdir -p /app/data /app/reports && chown -R finagent:finagent /app
USER finagent

EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
  CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/ready', timeout=3)"

CMD ["uvicorn", "finagent.api:app", "--host", "0.0.0.0", "--port", "8000"]
