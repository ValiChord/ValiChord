FROM python:3.12-slim
WORKDIR /app

COPY demo/requirements.txt /app/requirements.txt
RUN pip install --no-cache-dir -r requirements.txt

# Every module app.py reaches must be listed here: test_docker_image.py checks it.
COPY demo/app.py demo/demo_runner.py demo/custom_runner.py demo/ai_validator_cma.py demo/agreement.py \
     demo/local_mode.py demo/free_panel.py demo/ai_validator.py demo/oetp_bridge.py demo/panel_models.json \
     demo/judging.py demo/contest-check.mjs /app/demo/
# The judging result page at /r/. test_result_page.py checks this list.
COPY judging-app/result.html judging-app/result-page.mjs judging-app/result-words.mjs \
     judging-app/share-link.mjs judging-app/signed-result.mjs judging-app/qr.mjs judging-app/scan.mjs \
     judging-app/jsqr.mjs judging-app/offline.mjs /app/judging-app/
COPY demo/synthetic_study/ /app/demo/synthetic_study/
COPY demo/static/ /app/demo/static/

RUN useradd --no-create-home --shell /bin/false appuser
USER appuser

WORKDIR /app/demo
ENV PORT=8080
EXPOSE 8080

CMD ["sh", "-c", "gunicorn --bind 0.0.0.0:$PORT --workers 1 --threads 4 --timeout 180 app:app"]
