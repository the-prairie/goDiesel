"""Review screenshots and audit captures are evidence for one run, not source.

AGENTS.md: proposals, reports, screenshots, and test artifacts are evidence,
not product truth. Screenshots taken while reviewing or auditing a change
belong in the pull request or the run's result, not in the tree. Reviewed e2e
baselines (app/e2e/**-snapshots/), product images under app/public/, and
durable references under docs/ are source and stay tracked.
"""

import fnmatch
import subprocess
from pathlib import Path

ROOT = Path(__file__).parent

# Directories that only ever held review or audit captures.
EVIDENCE_ONLY = (
    ".impeccable/review/*",
    "app/.ux-audits/*.png",
)

FIX = (
    "Untrack them with `git rm --cached <path>` (both directories are in "
    ".gitignore) and attach the images to the pull request or the run's result "
    "instead. A screenshot that must stay as a durable reference belongs under docs/."
)


def tracked_evidence(root: Path = ROOT) -> list[str]:
    tracked = subprocess.run(
        ["git", "ls-files", "-z"], cwd=root, capture_output=True, text=True, check=True
    ).stdout.split("\0")
    return sorted(
        path
        for path in tracked
        if path and any(fnmatch.fnmatch(path, pattern) for pattern in EVIDENCE_ONLY)
    )


def ignored(path: str, root: Path = ROOT) -> bool:
    return (
        subprocess.run(
            ["git", "check-ignore", "-q", "--no-index", path], cwd=root
        ).returncode
        == 0
    )


def test_review_and_audit_screenshots_are_not_tracked():
    tracked = tracked_evidence()
    assert not tracked, f"{len(tracked)} review/audit capture(s) are tracked:\n" + "\n".join(
        f"  {path}" for path in tracked
    ) + "\n" + FIX


def test_new_review_and_audit_screenshots_are_ignored():
    for path in (
        ".impeccable/review/new-capture.png",
        ".impeccable/review/nested/capture.png",
        "app/.ux-audits/2026-12-10-audit/01-start.png",
    ):
        assert ignored(path), f"{path} is not ignored. {FIX}"
    assert not ignored(".impeccable/config.json")
    assert not ignored("app/.ux-audits/2026-12-10-audit/AUDIT.md")
