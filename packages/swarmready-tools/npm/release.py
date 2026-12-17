# Temporary bridge: remove once the shared agent-orchestration pipeline
# publishes real versions. Retirement tracked in
# https://github.com/swarm-ax/swarmready/issues/530
"""Adapt the pinned shared packer to the tools library and release assets."""
import base64
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tarfile
from tempfile import TemporaryDirectory

from tools.npm_bootstrap import Hold, NpmCommand, has_provenance, load_npm_manifest, view, view_records
from tools.npm_publish import pack

root = Path(__file__).resolve().parent
packages, trust, registry, _ = load_npm_manifest(root / "packages.json")
out = Path("assets").resolve()


class ToolsNpm(NpmCommand):
    def command(self, *args):
        # The shared manifest requires all bins to point at one launcher.
        # pnpm shims discard argv[0], so give each alias its own copy before
        # the shared packer inventories the files and computes integrity.
        if args[0] == "pack":
            source = Path(args[1])
            manifest = source / "package.json"
            data = json.loads(manifest.read_text())
            original = json.loads((root.parent / "package.json").read_text())
            data["license"] = original["license"]
            if "optionalDependencies" in data:
                for key in ("exports", "os", "engines", "description"):
                    data[key] = original[key]
                for name, path in data["bin"].items():
                    alias = "bin/" + name
                    if alias != path:
                        shutil.copy2(source / path, source / alias)
                        data["bin"][name] = alias
                shutil.copytree(root.parent / "skills", source / "skills")
                shutil.copy2(root.parent / "README.md", source)
            shutil.copy2(root.parents[2] / "LICENSE", source)
            manifest.write_text(json.dumps(data))
        return super().command(*args)


npm = ToolsNpm(["npm"], registry, packages)


def executable(package):
    return package["name"].split("/")[1]


def stage():
    out.mkdir()
    shutil.copytree(root.parent / "dist", root / "dist")
    for package in packages[1:]:
        name = executable(package)
        binary = root / "platforms" / name / "bin/swarmready"
        binary.parent.mkdir(parents=True)
        shutil.copyfile(name, binary)
        binary.chmod(0o755)
        shutil.copy2(binary, out / name)


def prepare(version):
    with TemporaryDirectory() as folder:
        batch = pack(npm, packages, trust, Path(folder), False, root, version,
                     retry=["gh", "run", "rerun", os.getenv("GITHUB_RUN_ID", "")])
        for path, _ in batch.values():
            shutil.copy2(path, out)
    for _, path, _ in inspect(version):
        subprocess.run(npm.command("publish", str(path), "--dry-run", "--ignore-scripts",
                                   "--access", "public", "--no-provenance"), check=True)


def inspect(version):
    result = []
    for package in [*packages[1:], packages[0]]:
        name = package["name"]
        path = out / f"{name[1:].replace('/', '-')}-{version}.tgz"
        with tarfile.open(path) as archive:
            data = json.load(archive.extractfile("package/package.json"))
            if (data["name"], data["version"]) != (name, version):
                raise ValueError(f"Rebuild {path.name} for {name}@{version}")
            if package is not packages[0]:
                binary = archive.extractfile("package/bin/swarmready").read()
                expected = (out / executable(package)).read_bytes()
                if hashlib.sha256(binary).digest() != hashlib.sha256(expected).digest():
                    raise ValueError(f"Repack {name} from the release executable")
        digest = base64.b64encode(hashlib.sha512(path.read_bytes()).digest()).decode()
        result.append((name, path, "sha512-" + digest))
    return result


def verified(name, version, digest):
    spec = f"{name}@{version}"
    record = view(npm, spec)
    if record is None:
        return False
    records = view_records(record)
    if len(records) != 1 or not isinstance(records[0], dict):
        raise ValueError(f"Check the single version with npm view {spec} --json")
    record = records[0]
    if (record.get("version") != version or record.get("dist", {}).get("integrity") != digest
            or not has_provenance(record, release=True)
            or record.get("dist-tags", {}).get("latest") != version):
        raise ValueError(f"Inspect integrity, latest and provenance with npm view {spec} --json")
    return True


def publish(version):
    major = version.split(".", 1)[0]
    if version == "0.0.0" or major == "999999" or len(major) > 6:
        raise ValueError("Use a stable tools-vX.Y.Z tag above 0.0.0 and below 999999.0.0")
    if (os.environ.get(trust["enable_switch"]) != "1"
            or os.environ.get("GITHUB_EVENT_NAME") != "push"
            or os.environ.get("GITHUB_REPOSITORY") != trust["repository"]
            or os.environ.get("GITHUB_REF") != "refs/tags/tools-v" + version):
        raise ValueError("Enable tools publishing and push the matching tools-v tag")
    batch = inspect(version)
    missing = [(name, path, digest) for name, path, digest in batch
               if not verified(name, version, digest)]
    for name, path, digest in missing:
        subprocess.run(npm.command("publish", str(path), "--provenance", "--ignore-scripts",
                                   "--access", "public", "--tag", "latest"), check=True)
        if not verified(name, version, digest):
            raise ValueError(f"Rerun failed jobs once npm view {name}@{version} resolves")


if __name__ == "__main__":
    try:
        mode, version = sys.argv[1:]
        if not re.fullmatch(r"(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)", version):
            raise ValueError("Use a stable X.Y.Z version without leading zeros")
        if mode == "stage":
            stage()
        else:
            # npm refuses to run inside the pnpm-only workspace (EBADDEVENGINES).
            with TemporaryDirectory() as cwd:
                os.chdir(cwd)
                {"pack": prepare, "verify": inspect, "publish": publish}[mode](version)
    except (Hold, ValueError, OSError, subprocess.CalledProcessError) as error:
        sys.exit(f"tools release: {error}")
