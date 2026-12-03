"""Inventory bare Git snapshots without checking out or running upstream files."""

import argparse
import hashlib
import json
import re
import subprocess
from datetime import datetime, timezone
from pathlib import Path, PurePosixPath

REPOSITORIES = {
    "claude-code": ("anthropics/claude-code", "LicenseRef-Anthropic-Commercial-Terms"),
    "hermes-agent": ("NousResearch/hermes-agent", "MIT"),
    "codex": ("openai/codex", "Apache-2.0"),
    "rea": ("morluto/rea", "MIT"),
    "claude-plugins-official": ("anthropics/claude-plugins-official", "Apache-2.0"),
}

ASSETS = {".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".woff", ".woff2", ".svg"}
SOURCE = {".py", ".rs", ".go", ".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx", ".java", ".swift", ".kt", ".c", ".h", ".sh", ".ps1"}
MANIFEST = {"package.json", "package-lock.json", "pnpm-lock.yaml", "cargo.toml", "cargo.lock", "pyproject.toml", "uv.lock", "go.mod", "go.sum"}


def git(repo, *args):
    return subprocess.check_output(["git", "--git-dir", str(repo), *args])


def classify(path, mode, kind, content):
    parts = PurePosixPath(path.lower()).parts
    name = parts[-1]
    suffix = PurePosixPath(name).suffix
    if kind == "commit":
        return ["submodule"]
    if mode == "120000":
        return ["symbolic-link"]
    labels = []
    checks = {
        "dependency-manifest": name in MANIFEST or name.startswith("requirements"),
        "configuration": suffix in {".json", ".toml", ".yaml", ".yml", ".ini", ".cfg"},
        "source-code": suffix in SOURCE,
        "cli-definition": any(part in {"cli", "commands", "argparse"} for part in parts),
        "plugin": any("plugin" in part for part in parts),
        "skill": any(part in {"skills", "skill.md"} for part in parts),
        "agent-definition": any(part in {"agents", "agents.md"} for part in parts),
        "workflow": "workflows" in parts,
        "hook": any(part in {"hooks", "hooks.json"} for part in parts),
        "mcp-configuration": "mcp" in name and suffix in {".json", ".yaml", ".yml", ".toml"},
        "documentation": suffix in {".md", ".mdx", ".rst", ".adoc"},
        "test": any(part in {"tests", "test", "fixtures", "snapshots"} for part in parts) or bool(re.search(r"(^test_|[._]test\.)", name)),
        "build-infrastructure": name in {"makefile", "dockerfile", "justfile"} or ".github" in parts or "scripts" in parts,
        "binary-or-asset": suffix in ASSETS or b"\x00" in content,
        "security-sensitive": any(re.search(r"auth|credential|sandbox|permission|secret|security", part) for part in parts),
        "license-metadata": name.startswith(("license", "copyright", "notice", "copying")),
    }
    labels.extend(label for label, matched in checks.items() if matched)
    return labels or ["other"]


def records(repo, commit):
    with subprocess.Popen(
        ["git", "--git-dir", str(repo), "cat-file", "--batch"],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
    ) as batch:
        for entry in git(repo, "ls-tree", "-r", "-z", commit).split(b"\0"):
            if not entry:
                continue
            metadata, filename = entry.split(b"\t", 1)
            mode, kind, oid = metadata.decode("ascii").split()
            content = b""
            if kind == "blob":
                batch.stdin.write(oid.encode("ascii") + b"\n")
                batch.stdin.flush()
                actual, object_type, size = batch.stdout.readline().decode("ascii").split()
                if actual != oid or object_type != kind:
                    raise RuntimeError(f"Unexpected Git object {actual} {object_type}")
                content = batch.stdout.read(int(size))
                if len(content) != int(size) or batch.stdout.read(1) != b"\n":
                    raise RuntimeError(f"Truncated Git object {oid}")
            yield filename.decode("utf-8", "surrogateescape"), mode, kind, oid, content
        batch.stdin.close()
        if batch.wait():
            raise RuntimeError("git cat-file failed")


def write_json(filename, value):
    filename.write_text(json.dumps(value, indent=2) + "\n", encoding="utf-8")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("snapshots", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    lock = {}
    for name, (upstream, root_license) in REPOSITORIES.items():
        repo = args.snapshots / name
        commit = git(repo, "rev-parse", "HEAD").decode().strip()
        url = git(repo, "config", "--get", "remote.origin.url").decode().strip()
        if url != f"https://github.com/{upstream}.git":
            raise ValueError(f"Unexpected upstream for {name}: {url}")
        entries = []
        for filename, mode, kind, oid, content in records(repo, commit):
            labels = classify(filename, mode, kind, content)
            entries.append({
                "originalPath": filename,
                "fileType": labels[0],
                "classifications": labels,
                "gitObject": oid,
                "gitMode": mode,
                "sha256": hashlib.sha256(content).hexdigest() if kind == "blob" else None,
                "applicableLicense": root_license if filename in {"LICENSE", "LICENSE.md"} else "NOASSERTION",
                "relevantFeatures": [label for label in labels if label in {
                    "cli-definition", "plugin", "skill", "agent-definition", "workflow",
                    "hook", "mcp-configuration",
                }],
                "inspectionStatus": "gitlink-only" if kind == "commit" else "bytes-hashed-and-classified",
                "integrationDecision": "reference-only" if "documentation" in labels else "exclude-from-import",
                "shellgptDestination": None,
                "requiredTests": [],
                "riskClassification": "manual-review-required" if mode != "100644" or
                any(label in labels for label in ("security-sensitive", "hook", "plugin", "workflow", "binary-or-asset")) else "standard-review",
            })
        lock[name] = {
            "url": url,
            "branch": git(repo, "symbolic-ref", "--short", "HEAD").decode().strip(),
            "commit": commit,
            "inventoryDateUtc": datetime.now(timezone.utc).date().isoformat(),
            "rootLicense": root_license,
            "trackedEntries": len(entries),
            "submodules": [{"path": e["originalPath"], "commit": e["gitObject"], "fetched": False}
                           for e in entries if e["gitMode"] == "160000"],
            "dependencyManifests": [e["originalPath"] for e in entries if "dependency-manifest" in e["classifications"]],
            "securityDocumentation": [e["originalPath"] for e in entries if
                                      {"security-sensitive", "documentation"} <= set(e["classifications"])],
            "licenseFiles": [e["originalPath"] for e in entries if "license-metadata" in e["classifications"]],
        }
        write_json(args.output / f"{name}-inventory.json", entries)
    write_json(args.output / "commits.lock.json", lock)


if __name__ == "__main__":
    main()
