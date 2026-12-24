"""Fails when README.md, or the notes in docs/, no longer match the code. The fix is
usually to update the document. The notes are not in the repo, so GitHub only checks
the README."""
import re

import pytest

from conftest import ROOT


notes = pytest.mark.skipif(not (ROOT / "docs" / "spec.md").exists(), reason="the notes are not in the repo")


def read(path):
    return (ROOT / path).read_text(encoding="utf-8")


def section(title):
    """The part of the spec under a heading that starts with title."""
    return re.search(rf"(?ms)^## {re.escape(title)}.*?(?=^## |\Z)", read("docs/spec.md")).group()


def first_column(title):
    """Every `name` in the first column of that section's table."""
    cells = re.findall(r"(?m)^\| (`[^|]+) \|", section(title))
    return {name for cell in cells for name in re.findall(r"`([^`]+)`", cell)}


def folders():
    ignored = {"docs", "node_modules", "__pycache__"}
    return {f"{p.name}/" for p in ROOT.iterdir() if p.is_dir() and p.name[0] != "." and p.name not in ignored}


def test_readme():
    readme = read("README.md")
    for folder in folders():
        assert f"`{folder}`" in readme, f"{folder} is missing from the README"
    links = re.findall(r'\]\(([^)#]+)|src="([^"]+)"', readme)
    for link in filter(lambda link: "://" not in link, map("".join, links)):
        assert (ROOT / link).exists(), f"the README links to {link}, which does not exist"
        assert not link.endswith(".md") and not link.startswith("docs"), f"{link} is not in the repo"


@notes
def test_parts():
    assert first_column("Parts") == folders()


@notes
def test_routes():
    code = read("server/src/app.ts") + read("server/src/index.ts")
    prefix = {"app": "", "api": "/v1", "device": "/v1/device"}
    found = re.findall(r'\b(app|api|device)\.(get|post|put|delete|all)\("(/[^"*]*)"', code)
    routes = {("POST" if verb == "all" else verb.upper()) + " " + prefix[who] + path for who, verb, path in found}
    table = "\n".join(line for line in read("docs/contract.md").splitlines() if line.startswith("| `"))
    documented = set(re.findall(r"`((?:GET|POST|PUT|DELETE) /[^`?]*)", table))
    assert len(routes) > 10
    assert documented == routes


@notes
def test_agent_tools():
    assert first_column("Agent tools") == set(re.findall(r'registerTool\(\s*"(\w+)"', read("mcp/src/server.ts")))


@notes
def test_numbers_on_the_glasses():
    lua = dict(re.findall(r"(?m)^local ([A-Z_]+) = ([\d.]+)", read("device/main.lua")))
    rows = re.findall(r"(?m)^\| `(\w+)` \| ([\d.]+) \|", section("Numbers"))
    assert len(rows) >= 6
    assert {name: lua.get(name) for name, _ in rows} == dict(rows)


@notes
def test_settings():
    code = "".join(read(f"server/src/{name}.ts") for name in ("config", "index"))
    used = set(re.findall(r"\benv\.([A-Z_]+)", code))
    used |= set(re.findall(r'environ\.get\("(\w+)"', read("bridge/__main__.py")))
    used |= set(re.findall(r"\b(HELM_[A-Z_]+)\b", read("mcp/src/stdio.ts")))
    used |= set(re.findall(r'(?:\benv\.|need\(")([A-Z_]+)', read("agents/src/model.ts")))
    used |= set(re.findall(r"\benv\.([A-Z_]+)", "".join(read(f"web/{name}.ts") for name in ("api/login", "api/power", "api/billing", "lib/access"))))
    assert first_column("Settings") == used


@notes
def test_tables():
    tables = set(re.findall(r"create table if not exists (\w+)", read("server/src/db.ts")))
    assert set(re.findall(r"`(\w+)`", section("Data"))) == tables
