"""The judging result page at /r/: every file it loads must be served, and be in the image."""
import os
import re

import pytest

import app as web

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..")


def _read(path):
    with open(os.path.join(ROOT, path), encoding="utf-8") as f:
        return f.read()


def _files():
    """result.html and everything it reaches, as paths from the top folder."""
    seen, todo = set(), ["judging-app/result.html"]
    while todo:
        path = todo.pop()
        if path in seen:
            continue
        seen.add(path)
        found = re.findall(r"""(?:from|src=|import|import\(|register\()\s*['"](\.[^'"]+\.mjs)['"]""", _read(path))
        todo += [os.path.normpath(os.path.join(os.path.dirname(path), f)).replace(os.sep, "/") for f in found]
    return seen


@pytest.fixture
def client():
    return web.app.test_client()


def test_every_file_the_page_loads_is_served(client):
    files = _files()
    assert {"judging-app/qr.mjs", "judging-app/signed-result.mjs", "demo/contest-check.mjs"} <= files
    page = client.get("/r/")
    assert page.status_code == 200 and page.mimetype == "text/html"
    assert "frame-ancestors 'none'" in page.headers["Content-Security-Policy"]
    for path in files - {"judging-app/result.html"}:
        got = client.get("/" + path.replace("judging-app/", "r/"))
        assert got.status_code == 200, path
        assert got.mimetype == "text/javascript", path
        assert got.get_data(as_text=True).replace("\r\n", "\n") == _read(path)


def test_the_offline_copy_keeps_every_file_the_page_loads():
    kept = re.search(r"const FILES = \[(.*?)\]", _read("judging-app/offline.mjs")).group(1)
    kept = {os.path.normpath("judging-app/" + f).replace(os.sep, "/") for f in re.findall(r"'([^']+)'", kept)}
    assert kept == _files() - {"judging-app/result.html", "judging-app/offline.mjs"}


def test_every_file_the_page_loads_is_in_the_image():
    copied = set(re.findall(r"(?:demo|judging-app)/[\w.-]+\.(?:mjs|html)", _read("demo/Dockerfile")))
    assert _files() - copied == set()


@pytest.mark.parametrize("name", ["contest-notes.mjs", "README.md", "..%2Fdemo%2Fapp.py", "%2e%2e/demo/app.py"])
def test_nothing_else_is_served(client, name):
    assert client.get("/r/" + name).status_code == 404
