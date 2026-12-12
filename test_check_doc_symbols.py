"""scripts/check-doc-symbols.mjs keeps code names in canonical docs pointing at real code.

Each test builds a small synthetic git repository, runs the real checker against
it with --root, and reads the exit status and message. The last test runs the
checker against this repository.
"""

import subprocess
from pathlib import Path


ROOT = Path(__file__).parent
CHECKER = ROOT / "scripts" / "check-doc-symbols.mjs"


def repository(tmp_path: Path, files: dict[str, str]) -> Path:
    for name, text in files.items():
        path = tmp_path / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text)
    subprocess.run(["git", "init", "-q"], cwd=tmp_path, check=True)
    subprocess.run(["git", "add", "-A"], cwd=tmp_path, check=True)
    return tmp_path


def run(root: Path) -> subprocess.CompletedProcess:
    return subprocess.run(
        ["node", str(CHECKER), "--root", str(root)], capture_output=True, text=True
    )


def test_accepts_docs_that_name_existing_symbols(tmp_path):
    root = repository(
        tmp_path,
        {
            "CONTEXT.md": "Present it through `climbLabel` and `route.elevationGainM`.\n",
            "app/src/contract.ts": "export function climbLabel() {}\nconst elevationGainM = 1;\n",
        },
    )
    result = run(root)
    assert result.returncode == 0, result.stderr


def test_names_a_symbol_the_code_no_longer_has(tmp_path):
    root = repository(
        tmp_path,
        {
            "docs/architecture/state-machines.md": "# States\n\nThumbnails use `nextThumbnailState`.\n",
            "app/src/thumbnail.ts": "export function reduceThumbnail() {}\n",
        },
    )
    result = run(root)
    assert result.returncode == 1
    assert "docs/architecture/state-machines.md:3: `nextThumbnailState`" in result.stderr


def test_ignores_plain_words_and_convention_names(tmp_path):
    root = repository(
        tmp_path,
        {
            "CONTEXT.md": "Use `Replay`, `camelCase` and `snake_case`.\n",
            "app/src/x.ts": "export {};\n",
        },
    )
    assert run(root).returncode == 0


def test_does_not_read_generated_projections_as_code(tmp_path):
    root = repository(
        tmp_path,
        {
            "CONTEXT.md": "Read `elevationStatus`.\n",
            "app/src/data/generated/routes.manifest.json": '{"elevationStatus": 1}\n',
        },
    )
    assert run(root).returncode == 1


def test_this_repository_docs_name_only_existing_symbols():
    result = subprocess.run(["node", str(CHECKER)], capture_output=True, text=True)
    assert result.returncode == 0, result.stderr
