"""Materialize the same pinned pure Python dependencies as the native package."""
from build_package import ROOT, VENDOR_PREFIX, reject_links, vendored_files


def main():
    target = ROOT / "work" / "pinned-python"
    payload = vendored_files(ROOT / "work" / "wheels")
    for name, content in payload.items():
        path = target / name.removeprefix(VENDOR_PREFIX)
        reject_links(path)
        if not path.resolve().is_relative_to(target.resolve()):
            raise ValueError("Unexpected test dependency path")
        if path.exists():
            if path.read_bytes() != content:
                raise ValueError(f"Conflicting dependency in test directory: {name}")
            continue
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open("xb") as writer:
            writer.write(content)
    print(f"Verified {len(payload)} dependency files in {target}")


if __name__ == "__main__":
    main()
