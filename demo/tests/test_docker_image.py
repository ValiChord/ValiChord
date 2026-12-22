"""The web demo's image copies files by name, so a new import can break only the
live site. This happened twice: agreement.py (May 2026) and local_mode.py (August
2026, found 22 December). Every local module app.py reaches must be in the image."""
import ast
import os
import re

DEMO = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")


def _copied():
    with open(os.path.join(DEMO, "Dockerfile"), encoding="utf-8") as f:
        return set(re.findall(r"demo/([\w.-]+\.(?:py|json|mjs))", f.read()))


def _local_imports(name):
    with open(os.path.join(DEMO, name), encoding="utf-8") as f:
        tree = ast.parse(f.read())
    found = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            found |= {a.name.split(".")[0] for a in node.names}
        elif isinstance(node, ast.ImportFrom) and node.module and not node.level:
            found.add(node.module.split(".")[0])
    return {f"{m}.py" for m in found if os.path.exists(os.path.join(DEMO, f"{m}.py"))}


def test_every_module_app_reaches_is_in_the_image():
    seen, todo = set(), ["app.py"]
    while todo:
        name = todo.pop()
        if name not in seen:
            seen.add(name)
            todo.extend(_local_imports(name))
    assert "free_panel.py" in seen and "local_mode.py" in seen
    assert seen - _copied() == set()


def test_files_the_site_reads_are_in_the_image():
    assert {"panel_models.json", "contest-check.mjs"} <= _copied()
